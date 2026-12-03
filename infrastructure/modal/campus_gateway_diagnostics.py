"""Match bounded, sanitized hop evidence to physical campus section GET attempts."""
import csv
import gzip
import inspect
import io
import json

SECTION_SLOTS = {10, 12, 14, 16, 18}
MAX_FAILED_LOOKUPS = 32


def section_attempts(compressed_requests):
    if len(compressed_requests) > 16 * 1024**2:
        raise ValueError("Oversized campus request artifact")
    with gzip.open(io.BytesIO(compressed_requests), 'rb') as stream:
        raw = stream.read(32 * 1024**2 + 1)
    if len(raw) > 32 * 1024**2:
        raise ValueError("Oversized campus request table")
    rows = csv.DictReader(io.StringIO(raw.decode('ascii')), delimiter='\t')
    required = {'actor','slot','start_ms','end_ms','status','outcome'}
    if not required.issubset(rows.fieldnames or []):
        raise ValueError("Missing campus request columns")
    selected = {}
    attempts = {}
    failures = 0
    samples = set()
    control = None
    allowed = {'success','business_denial','rate_limited','unavailable','timeout','transport','http_error','contract'}
    for row in rows:
        actor, slot = int(row['actor']), int(row['slot'])
        if slot not in SECTION_SLOTS:
            continue
        attempt = int(row.get('attempt', 1))
        status, outcome = int(row['status']), row['outcome']
        start, end = int(row['start_ms']), int(row['end_ms'])
        if (not 1 <= actor <= 8000 or attempt not in (1,2) or outcome not in allowed
                or status != 0 and not 100 <= status <= 599 or not 0 < start <= end):
            raise ValueError("Invalid section attempt")
        logical = (actor, slot)
        if outcome != 'success':
            failures += 1
            if len(samples) < MAX_FAILED_LOOKUPS or logical in samples:
                samples.add(logical)
        if outcome == 'success' and control is None:
            control = logical
        # Preserve the first success and the previously affected student's fourth lookup as controls.
        if logical in samples or logical in (control, (189,16)) or attempt == 2:
            serial = actor * 1000 + slot + 1 + (100 if attempt == 2 else 0)
            identifier = f'20000000-0000-4000-8000-{serial:012d}'
            attempts[identifier] = dict(actor=actor, slot=slot, attempt=attempt, start_ms=start,
                                        end_ms=end, status=status, outcome=outcome)
    for trace_id, data in attempts.items():
        logical = (data['actor'], data['slot'])
        if logical in samples or logical in (control, (189,16)):
            data['selection'] = ('failed_lookup' if logical in samples else 'historical_control'
                                 if logical == (189,16) else 'successful_control')
            selected[trace_id] = data
    return dict(failed_attempts=failures, retained_failed_attempts=sum(v['outcome'] != 'success'
                for v in selected.values()), attempts=selected)


def scan_hops(trace_ids, directory, byte_limit):
    """Executed inside the sandbox. Return only enum, numeric, and termination fields."""
    import os
    import re

    entries = {trace_id: {'gateway': [], 'haproxy': []} for trace_id in trace_ids}
    wanted = {key.encode('ascii') for key in trace_ids}
    gateway = re.compile(rb'^\d{4}/\d\d/\d\d \d\d:\d\d:\d\d trace (\S+) '
                         rb'(ingress|backend|gateway) (\d{1,3}) '
                         rb'(accepted|headers|body|budget|canceled|eof|truncated|timeout|transport) (\d{13})$')
    haproxy = re.compile(rb'^sdu_haproxy (\S+) (\d{1,3}) ([A-Za-z0-9-]{4})' + (rb' ([+-]?\d{1,12})' * 8) + b'$')
    timing_fields = ('request_ms','queue_ms','connect_ms','response_headers_ms','active_ms',
                     'retries','server_queue','backend_queue')
    sources = {}
    for source, matcher, marker in [('gateway',gateway,b' trace '),('haproxy',haproxy,b'sdu_haproxy ')]:
        state = {'complete': False, 'scanned_bytes': 0, 'recognized_rows': 0, 'excess_matches': 0}
        sources[source] = state
        try:
            with open(os.path.join(directory, source+'.log'), 'rb') as handle:
                size = os.fstat(handle.fileno()).st_size
                state['snapshot_bytes'] = size
                remaining = min(size, byte_limit)
                while remaining:
                    line = handle.readline(min(16385, remaining))
                    if not line:
                        break
                    remaining -= len(line)
                    state['scanned_bytes'] += len(line)
                    if not line.endswith(b'\n'):
                        state['reason'] = 'incomplete_line_or_limit'
                        break
                    if marker not in line:
                        continue
                    match = matcher.fullmatch(line.rstrip(b'\r\n'))
                    if match is None:
                        state['unrecognized_rows'] = state.get('unrecognized_rows', 0) + 1
                        continue
                    state['recognized_rows'] += 1
                    raw_id, *values = match.groups()
                    if raw_id not in wanted:
                        continue
                    events = entries[raw_id.decode('ascii')][source]
                    if len(events) >= 8:
                        state['excess_matches'] += 1
                    elif source == 'gateway':
                        event, code, reason, stamp = values
                        events.append(dict(event=event.decode(), status=int(code), reason=reason.decode(),
                                           timestamp_ms=int(stamp)))
                    else:
                        code, termination, *timings = values
                        events.append(dict(status=int(code), termination=termination.decode(),
                                           **dict(zip(timing_fields,map(int,timings)))))
                state['complete'] = (state['scanned_bytes'] == size and 'reason' not in state
                                     and not state.get('unrecognized_rows') and not state['excess_matches'])
                if size > byte_limit:
                    state['reason'] = 'snapshot_exceeds_limit'
        except OSError as exc:
            state['reason'] = type(exc).__name__
    return {'sources': sources, 'hops': entries}


def capture_section_reads(sandbox, compressed_requests):
    """After the worker returns, before cleanup. A missing observation never implies a failed hop."""
    report = {'interpretation': 'Gateway body means buffered upstream response, not delivery to the client. '
              'HAProxy response_headers_ms is time through upstream headers. Missing events are inconclusive. '
              'Client phase timings, when available, are in metrics.section_read_diagnostics by trace ID.'}
    try:
        report.update(section_attempts(compressed_requests))
        if not report['attempts']:
            return dict(report, capture_status='no_section_read_evidence')
        code = inspect.getsource(scan_hops) + """
import json, sys
print(json.dumps(scan_hops(json.loads(sys.argv[1]), '/tmp/sdu-cloud', 512*1024**2)))
"""
        proc = sandbox.exec('python3','-c',code,json.dumps(list(report['attempts'])),timeout=60)
        raw = proc.stdout.read()
        if proc.wait() or len(raw) > 512 * 1024:
            raise ValueError("Unavailable hop evidence")
        evidence = json.loads(raw)
        report['sources'] = evidence['sources']
        for identifier, hops in evidence['hops'].items():
            report['attempts'][identifier].update(hops)
        report['coverage'] = {
            source: {
                'matched_attempts': sum(bool(item[source]) for item in evidence['hops'].values()),
                'attempts_selected': len(report['attempts']),
            } for source in ('gateway', 'haproxy')
        }
        complete = all(s['complete'] and s['recognized_rows'] > 0 for s in report['sources'].values())
        report['capture_status'] = 'complete_scan' if complete else 'incomplete_scan'
    except Exception as error:
        report.update(capture_status='unavailable', error_type=type(error).__name__)
    return report
