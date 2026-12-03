"""Project observed client traffic and database outcomes into a safe offline replay.

A one-second bucket is half-open. Starts and finishes use the k6 clock. A pgCommits
entry counts enrollments at the database audit transaction's commit time, so several
enrollments in a projector batch can share a timestamp. These are different clocks.
"""
import csv
import gzip
import json
from pathlib import Path

from campus_presentation import DEMO_STUDENT, MEASURE_MS, OUTCOMES
from mixed_evidence import reconcile
from seat_campus_data import campus_event

BIN_MS = 1000
ROUTES = ('initial_csrf', 'login', 'authenticated_csrf', 'profile', 'catalog', 'sections', 'enroll', 'final_schedule')
SLOTS = {0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 20: 7, **{n: 5 + (n % 2) for n in range(10, 20)}}
READ_SLOT, WRITE_SLOT = 16, 17
TRACE_PREFIX = f'20000000-0000-4000-8000-{DEMO_STUDENT:09d}'


def count_requests(rows, epoch, seconds):
    starts = [[0] * len(ROUTES) for _ in range(seconds)]
    finishes = [[0] * len(ROUTES) for _ in range(seconds)]
    errors = [0] * seconds
    totals = [0] * len(ROUTES)
    example = {'actor': DEMO_STUDENT, 'read': None, 'write': None}
    for row in rows:
        actor, slot = int(row['actor']), int(row['slot'])
        start, end = int(row['start_ms']) - epoch, int(row['end_ms']) - epoch
        status, attempt = int(row['status']), int(row.get('attempt', 1))
        outcome = row['outcome']
        if (slot not in SLOTS or not 1 <= actor <= 8000 or not 0 <= start <= end < seconds * BIN_MS
                or outcome not in OUTCOMES or not (status == 0 or 100 <= status <= 599)
                or not (attempt == 1 or (SLOTS[slot] == 5 and attempt == 2))):
            raise ValueError('Invalid campus architecture request event')
        route = SLOTS[slot]
        starts[start // BIN_MS][route] += 1
        finishes[end // BIN_MS][route] += 1
        totals[route] += 1
        errors[end // BIN_MS] += int(outcome != 'success')
        if actor == DEMO_STUDENT and slot in (READ_SLOT, WRITE_SLOT) and attempt == 1:
            kind = 'read' if slot == READ_SLOT else 'write'
            if example[kind] is not None:
                raise ValueError('Duplicate architecture example')
            example[kind] = dict(route=ROUTES[route], startMs=start, endMs=end, status=status, wallMs=end-start)
    busiest = max(range(seconds), key=lambda i: sum(starts[i]))
    return dict(starts=starts, finishes=finishes, errors=errors, totals=totals, example=example,
                peak=dict(second=busiest, requests=sum(starts[busiest])))


def read_hops(path, epoch, read):
    result = dict(gatewayAcceptedMs=None, gatewayHeadersMs=None, gatewayBodyMs=None,
                  haproxyQueueMs=None, haproxyConnectMs=None, haproxyHeadersMs=None)
    if not path.is_file():
        return result
    data = json.loads(path.read_text(encoding='utf-8'))
    witness = data.get('attempts', {}).get(TRACE_PREFIX + f'{READ_SLOT + 1:03d}')
    if witness is None:
        return result
    expected = (DEMO_STUDENT, READ_SLOT, 1, read['status'], epoch + read['startMs'], epoch + read['endMs'])
    if tuple(witness.get(key) for key in ('actor', 'slot', 'attempt', 'status', 'start_ms', 'end_ms')) != expected:
        raise ValueError('Gateway sample and stored HTTP request disagree')
    timings = {('ingress', 'accepted'): 'gatewayAcceptedMs', ('backend', 'headers'): 'gatewayHeadersMs',
               ('gateway', 'body'): 'gatewayBodyMs'}
    for observation in witness.get('gateway', []):
        field = timings.get((observation['event'], observation['reason']))
        if field is not None:
            if result[field] is not None:
                raise ValueError('Duplicate gateway hop')
            result[field] = int(observation['timestamp_ms']) - epoch
    proxy = witness.get('haproxy', [])
    if len(proxy) == 1 and proxy[0].get('status') == read['status']:
        for target, source in [('haproxyQueueMs', 'queue_ms'), ('haproxyConnectMs', 'connect_ms'),
                               ('haproxyHeadersMs', 'response_headers_ms')]:
            value = proxy[0].get(source)
            if type(value) is int and value >= 0:
                result[target] = value
    return result


def database_activity(directory, epoch, seconds, expected, write):
    archive = directory / 'final-database.tsv.gz'
    proof = dict(postgresCommitMs=None, durableOutcome=None, finalState=None)
    if not archive.is_file():
        return dict(pgCommits=None, commitsBefore=None, commitsAfter=None), proof
    trace = TRACE_PREFIX + f'{WRITE_SLOT + 1:03d}'
    buckets = [0] * seconds
    before = after = 0
    witness = []
    seen = set()
    with gzip.open(archive, 'rt', encoding='ascii') as rows:
        for line in rows:
            cols = line.rstrip('\n').split('\t')
            if (len(cols) != 14 or cols[1] != 'ENROLL' or cols[5:8] != ['COMPLETED', '201', 'ENROLLED']
                    or cols[10] != 'ACTIVE' or cols[4] in seen):
                raise ValueError('Unexpected or duplicate SQL outcome in completed campus replay')
            seen.add(cols[4])
            if cols[8] == trace:
                witness.append(line)
            second = (int(cols[12]) - epoch) // BIN_MS
            if second < 0:
                before += 1
            elif second >= seconds:
                after += 1
            else:
                buckets[second] += 1
    if len(seen) != expected or len(witness) != 1:
        raise ValueError('Final PostgreSQL outcomes do not match the run report')
    ledger_path = directory / 'measure-ledger.log.gz'
    if write is not None and ledger_path.is_file():
        with gzip.open(ledger_path, 'rb') as ledger:
            token = trace.encode('ascii')
            matching = b''.join(line for line in ledger if line.split(maxsplit=2)[1] == token)
        evidence = reconcile([gzip.compress(matching)], witness[0])
        if len(evidence['operations']) != 1:
            raise ValueError('Could not reconcile the sample enrollment')
        op = evidence['operations'][0]
        _, (actor, start, end) = campus_event(op, epoch)
        if (actor, start, end, op['durable']['status']) != (DEMO_STUDENT, write['startMs'], write['endMs'], write['status']):
            raise ValueError('SQL enrollment and client example disagree')
        proof = dict(postgresCommitMs=op['durable']['commit_ms'] - epoch, durableOutcome=op['durable']['code'],
                     finalState=op['durable']['final_enrollment_state'])
    return dict(pgCommits=buckets, commitsBefore=before, commitsAfter=after), proof


def load_architecture(run_directory):
    directory = Path(run_directory)
    report = json.loads((directory / 'report.json').read_text(encoding='utf-8'))
    if (report.get('id') != directory.name or report.get('kind') != 'student-selection'
            or report.get('status') != 'passed' or not report.get('finished_at')
            or (report.get('selection') or {}).get('profile') != 'campus-opening'
            or (report.get('measure_gate') or {}).get('passed') is not True):
        raise ValueError('Architecture playback requires a completed passing campus run')
    architecture = report.get('architecture') or {}
    workload = report.get('workload') or {}
    journal = report.get('memory_journal') or {}
    if (architecture.get('load_balancer') != 'HAProxy' or architecture.get('backend_instances') != 1
            or architecture.get('database_instances') != 1 or workload.get('session_storage') != 'redis'
            or workload.get('private_db_sidecar') is not True or journal.get('authority') != 'rabbitmq-confirmed'
            or journal.get('projection') != 'postgresql-async' or journal.get('single_owner') is not True):
        raise ValueError('The saved topology does not match this architecture diagram')
    metrics = report['metrics']
    epoch = metrics['window_started_ms']
    if type(epoch) is not int or metrics['window_ended_ms'] - epoch != MEASURE_MS:
        raise ValueError('Unexpected campus measurement window')
    seconds = MEASURE_MS // BIN_MS
    with gzip.open(directory / 'campus-requests.tsv.gz', 'rt', encoding='ascii', newline='') as trace:
        data = count_requests(csv.DictReader(trace, delimiter='\t'), epoch, seconds)
    if (data['totals'] != [metrics['per_route'][route]['calls'] for route in ROUTES]
            or sum(data['totals']) != metrics['requests'] or sum(data['errors']) != metrics['errors']):
        raise ValueError('Architecture request counts and archived k6 report disagree')
    example = data['example']
    if not (example['read'] and example['write']):
        raise ValueError('Missing student 189 fourth course choice')
    example['read'].update(read_hops(directory / 'campus-gateway-diagnostics.json', epoch, example['read']))
    db, proof = database_activity(directory, epoch, seconds, report['selection_counts']['durable'], example['write'])
    example['write'].update(proof)
    return dict(runId=report['id'], durationSeconds=seconds, binMs=BIN_MS, routes=list(ROUTES), **data, **db)
