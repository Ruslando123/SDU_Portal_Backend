"""Read-only, optional post-measurement gateway diagnostics for the fixed popularity experiments."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import re
import time


def gateway_overlaps(lines, active, span):
    groups = {}
    duplicate = 0
    for line in lines:
        match = re.search(r' trace 20000000-0000-4000-8000-(\d{12}) (ingress|gateway) (\d{1,3}) [a-z_]+ (\d{13})$',line)
        if not match: continue
        serial, event, code, stamp = match.groups()
        index, attempt = divmod(int(serial),1000)
        if not (1<=index<=active and 1<=attempt<=60 or 7501<=index<=8000 and attempt==1): continue
        row = groups.setdefault(int(serial),{})
        if event in row: duplicate+=1
        row[event]=(int(stamp),int(code))
    hot_starts = [row['ingress'][0] for serial,row in groups.items() if serial//1000>=7501 and 'ingress' in row]
    if not hot_starts: return dict(complete=False,reason='No hot arrivals recorded')
    start, end = min(hot_starts),max(hot_starts)+1
    names = ('regular_during_hot_arrivals','regular_outside_hot_arrivals','popular')
    by_group = {name:[] for name in names}
    statuses = {name:Counter() for name in names}
    missing = 0
    for serial,row in groups.items():
        if 'gateway' not in row or 'ingress' not in row:
            missing+=1
            continue
        arrival, finish = row['ingress'][0],row['gateway'][0]
        if finish<arrival:
            missing+=1
            continue
        name = 'popular' if serial//1000>=7501 else names[0 if start<=arrival<end else 1]
        statuses[name][str(row['gateway'][1])] += 1
        by_group[name].append(finish-arrival)
    expected = active*60 + 500
    result=dict(source='authenticated gateway trace: ingress acceptance to upstream body buffered, before response to client',
                window='first through last observed popular arrival, all on gateway clock; outside includes before and after',
                requested_hot_span_seconds=span, observed_hot_arrival_span_ms=end-start-1,
                observed_hot_arrivals=len(hot_starts), predicted_trace_count=expected,
                observed_trace_count=len(groups), unmatched_or_invalid=missing, duplicate_events=duplicate,
                complete=len(groups)==expected and not missing and not duplicate and len(hot_starts)==500)
    for name,values in by_group.items():
        values.sort()
        result[name]=dict(requests=len(values), status_counts=dict(sorted(statuses[name].items())),
                p50_ms=values[math.ceil(.50*len(values))-1] if values else None,
                p95_ms=values[math.ceil(.95*len(values))-1] if values else None,
                p99_ms=values[math.ceil(.99*len(values))-1] if values else None)
    return result


def population_overlap(lines, actors=8000, steps=60, hot_count=500, hot_step=25, seats=100):
    """Pair gateway events by actor and action. The popular actions replace ordinary actions."""
    from array import array
    from collections import Counter
    import re

    expected = actors * steps
    arrivals = array('q', [0]) * expected
    finishes = array('q', [0]) * expected
    responses = array('H', [0]) * expected
    hot_boundary = (actors - hot_count) * steps
    duplicate = invalid = 0
    trace = re.compile(r' trace 20000000-0000-4000-8000-(\d{12}) (\w+) (\d{1,3}) [a-z_]+ (\d{13})$')
    for line in lines:
        if ' trace 20000000-' not in line or ' backend ' in line:
            continue
        match = trace.search(line)
        if not match:
            invalid += 1
            continue
        serial, event, code, stamp = match.groups()
        actor, step = divmod(int(serial), 1000)
        code = int(code)
        if not (1 <= actor <= actors and 1 <= step <= steps):
            invalid += 1
            continue
        index = (actor - 1) * steps + step - 1
        if event == 'ingress' and code == 0:
            times = arrivals
        elif event == 'gateway' and 100 <= code <= 599:
            times = finishes
        else:
            invalid += 1
            continue
        if times[index]:
            duplicate += 1
            continue
        times[index] = int(stamp)
        if event == 'gateway':
            responses[index] = code

    hot_arrivals = [stamp for stamp in arrivals[hot_boundary+hot_step-1::steps] if stamp]
    start = min(hot_arrivals, default=0)
    end = max(hot_arrivals, default=0)
    names = ('regular_during_hot_arrivals', 'regular_outside_hot_arrivals', 'popular')
    statuses = {name:Counter() for name in names}
    latency = {name:Counter() for name in names}
    noncontender = Counter()
    noncontender_enrolls_during = 0
    missing = incomplete = 0
    for index, (arrival, finish, code) in enumerate(zip(arrivals, finishes, responses)):
        if not (arrival or finish):
            missing += 1
            continue
        if not arrival or not finish or finish < arrival:
            incomplete += 1
            continue
        during = bool(hot_arrivals) and start <= arrival <= end
        is_hot = index >= hot_boundary and index % steps == hot_step - 1
        group = 'popular' if is_hot else names[0 if during else 1]
        statuses[group][str(code)] += 1
        latency[group][finish-arrival] += 1
        if index < hot_boundary:
            noncontender[str(code)] += 1
            if during and code == 201:
                noncontender_enrolls_during += 1

    def distribution(name):
        histogram = sorted(latency[name].items())
        n = sum(statuses[name].values())
        result = dict(requests=n, status_counts=dict(sorted(statuses[name].items())))
        cumulative = 0
        for elapsed, samples in histogram:
            cumulative += samples
            for p in (50, 95, 99):
                if cumulative * 100 >= n * p:
                    result.setdefault(f'p{p}_ms', elapsed)
        for p in (50, 95, 99):
            result.setdefault(f'p{p}_ms', None)
        return result

    complete = not (invalid or duplicate or missing or incomplete)
    span = end - start if hot_arrivals else None
    regular_errors = sum(n for group in names[:2] for code, n in statuses[group].items() if code not in ('200','201'))
    gates = dict(complete=complete, arrivals_in_five_seconds=len(hot_arrivals)==hot_count and span<=5000,
                 exact_hot_statuses=statuses['popular']=={'201':seats,'409':hot_count-seats},
                 regular_success=regular_errors==0, other_students_enrolled_during_spike=noncontender_enrolls_during>0)
    return dict(source='authenticated gateway trace, from ingress acceptance until upstream body buffered',
                window='inclusive first to last popular arrival on the gateway clock',
                requested_hot_span_seconds=5, observed_hot_arrival_span_ms=span, observed_hot_arrivals=len(hot_arrivals),
                predicted_trace_count=expected, observed_trace_count=expected-missing, missing_traces=missing,
                unmatched_or_invalid=incomplete+invalid, duplicate_events=duplicate, regular_http_failures=regular_errors,
                noncontender_status_counts=dict(sorted(noncontender.items())),
                noncontender_enrollments_during_hot_arrivals=noncontender_enrolls_during,
                complete=complete, checks=gates, passed=all(gates.values()),
                **{name:distribution(name) for name in names})


def capture_population(sandbox):
    """Read the complete log in the Sandbox after measurement; transfer only aggregate evidence."""
    import inspect
    script = inspect.getsource(population_overlap) + '''
import json
import os
path = '/tmp/sdu-cloud/gateway.log'
limit = 512 * 1024**2
size = os.stat(path).st_size
with open(path, 'rb') as source:
    def lines():
        consumed = 0
        for raw in source:
            consumed += len(raw)
            if consumed > limit:
                break
            if b' trace 20000000-' in raw:
                yield raw.decode('ascii', errors='replace')
    result = population_overlap(lines())
result['log_bytes'] = size
if size > limit:
    result.update(complete=False, passed=False, reason='Gateway log exceeds bounded capture')
    result['checks']['complete'] = False
print(json.dumps(result))
'''
    try:
        process = sandbox.exec('python3', '-c', script, timeout=60)
        raw = process.stdout.read()
        if process.wait() != 0 or len(raw) > 8192:
            raise ValueError('Gateway aggregate unavailable')
        return json.loads(raw)
    except Exception as error:
        return dict(complete=False, passed=False, reason='Gateway evidence unavailable', error_type=type(error).__name__)


def capture(directory):
    import inspect
    import modal
    report=json.loads((directory/'report.json').read_text())
    spec=report['selection']
    if report['id']!=directory.name or spec['profile'] not in ('popular-60s','popular-5s') or report['status']!='running':
        raise ValueError('Expected a running selection popularity experiment')
    sandbox=modal.Sandbox.from_id(report['sandbox_id'])
    if sandbox.poll() is not None: raise RuntimeError('Sandbox already stopped')
    threshold = time.monotonic() + 1020
    while time.monotonic()<threshold:
        state=json.loads((directory/'report.json').read_text())
        if state['status']!='running': raise RuntimeError('Run already finished')
        proc=sandbox.exec('bash','-c',
            r"""tail -c 60000 /tmp/sdu-cloud/gateway.log | awk '$3=="trace" && $4~/^20000000-/ && $4~/060$/ && $5=="gateway" {hit=1} END{print hit+0}'""",
            timeout=6)
        flag=proc.stdout.read().strip()
        if proc.wait()==0 and flag=='1': break
        time.sleep(8)
    else: raise RuntimeError('Timed out waiting for the last action slot')
    time.sleep(9)
    script = ('import re,math,json,sys,os\nfrom collections import Counter\n'+inspect.getsource(gateway_overlaps)+
              '\np="/tmp/sdu-cloud/gateway.log"\nif os.stat(p).st_size>128*1024**2: raise ValueError("Log exceeds bound")\n'
              'with open(p,encoding="ascii",errors="replace") as f: print(json.dumps(gateway_overlaps(f,int(sys.argv[1]),int(sys.argv[2]))))')
    proc=sandbox.exec('python3','-c',script,str(spec['active_students']),str(60 if spec['profile']=='popular-60s' else 5),timeout=25)
    raw=proc.stdout.read(); status=proc.wait()
    if status or len(raw)>8192: raise RuntimeError('Gateway aggregate not available')
    result=json.loads(raw)
    result['run_id']=report['id']
    path=directory/'gateway-popularity-overlap.json'
    with path.open('x') as stream: json.dump(result,stream,indent=2)
    print(json.dumps(result))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    capture(parser.parse_args().directory)
