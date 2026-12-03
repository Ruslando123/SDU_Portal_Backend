"""Private k6 worker for the fixed synthetic university selection experiments."""
import gzip
import json
import math
import os
from pathlib import Path
import resource
import shutil
import subprocess
import tempfile
import time
from types import SimpleNamespace

from benchmark_worker import cgroup_value, prepare_actors, session_smoke, verify_access_with_dns_retry
from worker import validate_origin

PROFILES = ('selection','switch','popular-60s','popular-5s','population-5s','login-opening','refresh-opening')


def cohort(profile, active):
    if profile not in PROFILES or type(active) is not int or active not in (1000,2000,4000,8000):
        raise ValueError('Unsupported student selection experiment')
    if profile.startswith('popular') and active > 7500:
        raise ValueError('Hot accounts cannot overlap the regular cohort')
    if profile == 'population-5s' and active != 8000:
        raise ValueError('The population workload requires all 8,000 students')
    return list(range(1, active+1)) + (list(range(7501,8001)) if profile.startswith('popular') else [])


def summarize(summary, exit_code, profile, active, ledger_present):
    data = (summary or {}).get('metrics') or {}
    def value(metric, stat='count'):
        result = data.get(metric,{}).get('values',{}).get(stat)
        return result if type(result) in (int,float) and math.isfinite(result) and result >= 0 else None
    def count(name): return value('selection_'+name)
    opening = profile.endswith('-opening')
    population = profile == 'population-5s'
    popular = population or profile.startswith('popular')
    duration = 5 if opening else 300
    cohort_size = len(cohort(profile,active))
    target_actions = active * (1 if opening else 60)
    observed = count('actors')
    epoch = value('selection_epoch','value')
    completed = count('finished') == observed == cohort_size
    regular_actions = target_actions - (500 if population else 0)
    expected_requests = regular_actions + (500 if popular else 0)
    buckets = [value('selection_regular_actions{bucket:'+str(index)+'}') for index in range(1 if opening else 10)]
    p95 = value('selection_latency','p(95)')
    received_requests = count('requests')
    counts = {name:count(name) for name in ('enrolled','withdrawn','hot_enrolled','hot_full','hot_requests','read','login','refresh')}
    gates = dict(k6_completed=exit_code == 0, whole_window=completed and epoch is not None,
                 complete_schedule=received_requests == expected_requests and count('skipped') == 0 and count('overdue') == 0,
                 bucket_pace=all(item == target_actions/len(buckets)-(500 if population and i == 4 else 0)
                                 for i,item in enumerate(buckets)),
                 no_failures=count('unexpected') == 0, dropped_observed_zero=value('dropped_iterations') == 0,
                 no_interrupted=value('iterations') == cohort_size and completed,
                 latency=p95 is not None and p95 < 1000, mutation_ledger=ledger_present,
                 regular_outcomes=counts['enrolled'] == (0 if opening else 3*active)
                     and counts['withdrawn'] == (active if profile == 'switch' else 0)
                     and counts['read'] == (0 if profile == 'login-opening' else
                         regular_actions-(0 if opening else (4 if profile == 'switch' else 3)*active)),
                 popular_outcomes=counts['hot_requests'] == (500 if popular else 0)
                     and counts['hot_enrolled'] == (100 if popular else 0) and counts['hot_full'] == (400 if popular else 0),
                 opening_outcomes=counts['login'] == (active if profile == 'login-opening' else 0)
                     and counts['refresh'] == (active if profile == 'refresh-opening' else 0))
    regular_p95 = value('selection_latency{cohort:regular}','p(95)')
    hot_p95 = value('selection_latency{cohort:popular}','p(95)')
    gates['regular_latency'] = regular_p95 is not None and regular_p95 < 1000
    if popular: gates['popular_latency'] = hot_p95 is not None and hot_p95 < 1000
    slot_counts = [value(f'selection_population_starts{{slot:{slot}}}') for slot in range(60)] if population else []
    if population:
        gates['every_five_second_slot'] = all(n == active for n in slot_counts)
    pace_counts = slot_counts if population else buckets
    metrics = dict(duration_seconds=duration if completed else None,planned_seconds=duration,
                   window_started_ms=epoch,window_ended_ms=(epoch+duration*1000 if completed and epoch is not None else None),
                   requests=received_requests,rps=received_requests/duration if completed and received_requests else None,
                   actions_per_second=sum(pace_counts)/duration if completed and all(item is not None for item in pace_counts) else None,
                   p50_ms=value('selection_latency','p(50)'),p95_ms=p95,p99_ms=value('selection_latency','p(99)'),
                   regular_p95_ms=regular_p95,hot_p95_ms=hot_p95,errors=count('unexpected'),observed_vus_peak=observed,
                   dropped_iterations=value('dropped_iterations'),k6_iterations=value('iterations'),finished_actors=count('finished'),
                   skipped_scheduled_actions=count('skipped'),late_hot_starts=count('overdue'),regular_action_buckets=buckets,
                   successful_enrollments_per_second=(counts['enrolled']+counts['hot_enrolled'])/duration
                       if completed and counts['enrolled'] is not None and counts['hot_enrolled'] is not None else None,
                   successful_withdrawals_per_second=counts['withdrawn']/duration if completed and counts['withdrawn'] is not None else None,
                   **counts)
    if population:
        metrics['actions_per_five_second_slot'] = slot_counts
    return metrics, dict(passed=all(gates.values()), checks=gates)


def extract_ledger(log):
    if log.stat().st_size > 96*1024*1024: return None
    ledger = []
    with log.open('rb') as source:
        for line in source:
            if b'msg="SDU_START ' in line or b'msg="SDU_RESULT ' in line:
                ledger.append(line.split(b'msg="',1)[1].split(b'"',1)[0])
    return gzip.compress(b'\n'.join(ledger), compresslevel=3)


def run_selection(origin, profile, active):
    indices = cohort(profile,active)
    origin = validate_origin(origin)
    gate_key, password = os.environ['SDU_GATE_KEY'], os.environ['SDU_STUDENT_PASSWORD']
    security, allowed = verify_access_with_dns_retry(origin, '', gate_key)
    cpu, memory = cgroup_value('cpu.max') or {}, cgroup_value('memory.max')
    expected_memory = (8 if profile == 'population-5s' else 4)*1024**3
    quota_matches = bool(cpu.get('period_usec')) and cpu.get('quota_usec') == 4*cpu['period_usec'] and memory == expected_memory
    security.update(verified=allowed and os.environ.get('MODAL_REGION') == 'us-east' and quota_matches,
                    generator_quota_matches=quota_matches)
    result = dict(stage='access-validation',security=security,preparation={},resources=dict(generator_cpu_max=cpu,
                  generator_memory_max_bytes=memory),metrics={},http_gate={'passed':False},ledger=None)
    if not security['verified']: return result
    headers = {'X-SDU-Benchmark-Key':gate_key}
    result['session_smoke'] = session_smoke(origin,headers,password)
    if not result['session_smoke']['passed']:
        result['stage'] = 'session-smoke'
        return result
    case = SimpleNamespace(vus=len(indices), profile='login-burst' if profile=='login-opening' else 'mixed',
                           prep_seconds=660,instances=None)
    prep_start = time.monotonic()
    workers = 8 if profile == 'population-5s' else 4
    _, actors, counts = prepare_actors(origin,headers,password,case,actor_indices=indices,workers=workers)
    result.update(stage='session-preparation',preparation=dict(seconds=time.monotonic()-prep_start,workers=workers,**counts))
    if actors is None: return result
    with tempfile.TemporaryDirectory(prefix='selection-') as directory:
        root = Path(directory)
        sessions = root/'actors.json'; sessions.touch(mode=0o600)
        sessions.write_text(json.dumps(actors)); del actors
        binary = root/'k6'; shutil.copyfile('/opt/sdu/k6',binary); binary.chmod(0o700)
        summary_path = root/'summary.json'; log = root/'k6.log'
        env = dict(PATH='/usr/bin:/bin',K6_NO_USAGE_REPORT='true',SDU_SESSIONS=str(sessions),SDU_SUMMARY=str(summary_path),
                   SDU_ORIGIN=origin,SDU_GATE_KEY=gate_key,SDU_SELECTION_PROFILE=profile,SDU_ACTIVE=str(active))
        if profile=='login-opening': env['SDU_STUDENT_PASSWORD']=password
        cpu_start = resource.getrusage(resource.RUSAGE_CHILDREN)
        throttled_start = cgroup_value('cpu.stat','throttled_usec')
        launched = time.monotonic()
        with log.open('wb') as sink:
            try:
                code = subprocess.run([str(binary),'run','--quiet','--no-usage-report','/opt/sdu/student_selection.js'],
                        env=env,cwd=root,timeout=365,stdout=sink,stderr=subprocess.STDOUT).returncode
            except subprocess.TimeoutExpired:
                code = None
        sessions.unlink()
        wall = time.monotonic()-launched
        usage = resource.getrusage(resource.RUSAGE_CHILDREN)
        k6_cpu = usage.ru_utime + usage.ru_stime - cpu_start.ru_utime - cpu_start.ru_stime
        throttled_end = cgroup_value('cpu.stat','throttled_usec')
        result['resources'].update(k6_cpu_seconds=k6_cpu,k6_peak_rss_mib=usage.ru_maxrss/1024,
            k6_wall_seconds=wall,k6_mean_cpu_cores=k6_cpu/wall if wall else None,
            generator_throttled_seconds=(throttled_end-throttled_start)/1e6
                if throttled_end is not None and throttled_start is not None and throttled_end>=throttled_start else None)
        summary = json.loads(summary_path.read_bytes()) if summary_path.is_file() and summary_path.stat().st_size < 512*1024 else None
        ledger = extract_ledger(log)
        metrics, gate = summarize(summary,code,profile,active,ledger is not None)
        result.update(stage='finished',exit=code,metrics=metrics,http_gate=gate,ledger=ledger)
        return result
