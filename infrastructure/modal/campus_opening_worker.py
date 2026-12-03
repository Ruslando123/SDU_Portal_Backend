"""One measured campus opening and registration window against the private synthetic backend."""
from collections import Counter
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
from student_selection_worker import extract_ledger
from worker import validate_origin

STUDENTS = 8000
OPENING, REGISTRATION = 600, 300
ROUTES = {0:'initial_csrf', 1:'login', 2:'authenticated_csrf', 3:'profile', 4:'catalog', 20:'final_schedule'}
ROUTES.update({step:('sections' if step%2==0 else 'enroll') for step in range(10,20)})
CATEGORIES = {'success','business_denial','rate_limited','unavailable','timeout','transport','http_error','contract'}
FRESH_STEPS = sum(1<<i for i in range(5))
RETURN_STEPS = (1<<3) | (1<<4)
REGISTRATION_STEPS = sum(1<<i for i in range(10,20))
MAX_HTTP_ATTEMPTS = 118000 + 38000

def returning(actor):
    return (actor-1)//20%4 == 0

def actor_mask(actor):
    opening = RETURN_STEPS if returning(actor) else FRESH_STEPS
    return opening | (REGISTRATION_STEPS if actor%20 else 0) | (1<<20)

def summary_value(summary, metric, stat='count'):
    v=(summary or {}).get('metrics',{}).get(metric,{}).get('values',{}).get(stat)
    return v if type(v) in (float,int) and math.isfinite(v) and v>=0 else None

def percentiles(values):
    values=sorted(values)
    def at(p):
        if not values: return None
        index=(len(values)-1)*p/100
        lo=math.floor(index)
        return round(values[lo]+(values[min(lo+1,len(values)-1)]-values[lo])*(index-lo),3)
    return {f'p{p}_ms':at(p) for p in (50,95,99)}

def events(log):
    rows=[]
    with log.open('rb') as f:
        for line in f:
            if b'msg="CAMPUS_REQ ' not in line:
                continue
            fields=line.split(b'msg="CAMPUS_REQ ',1)[1].split(b'"',1)[0].split()
            if len(fields) not in (7,8):raise ValueError('Invalid campus request evidence')
            actor,slot,started,ended=map(int,fields[:4])
            ms=float(fields[4]) if fields[4]!=b'-' else None
            status=int(fields[5]);kind=fields[6].decode('ascii')
            if (not 1<=actor<=STUDENTS or slot not in ROUTES or kind not in CATEGORIES or
                started<=0 or ended<started or (ms is not None and (not math.isfinite(ms) or ms<0)) or
                not (status==0 or 100<=status<=599)):
                raise ValueError('Impossible campus request evidence')
            row=(actor,slot,started,ended,ms,status,kind)
            if len(fields)==8:
                attempt=int(fields[7])
                if attempt not in (1,2) or (attempt==2 and ROUTES[slot]!='sections'):
                    raise ValueError('Unexpected campus retry')
                row+= (attempt,)
            rows.append(row)
            if len(rows)>MAX_HTTP_ATTEMPTS:raise ValueError('Excess campus request evidence')
    return rows

def section_read_diagnostics(log):
    names=('blocked','connecting','tls_handshaking','sending','waiting','receiving','duration')
    samples=[]
    total=0
    with log.open('rb') as source:
        for line in source:
            if b'msg="CAMPUS_READ_DIAG ' not in line: continue
            fields=line.split(b'msg="CAMPUS_READ_DIAG ',1)[1].split(b'"',1)[0].split()
            if len(fields)!=6+len(names): raise ValueError('Invalid section timing evidence')
            actor,slot,attempt=map(int,fields[:3])
            trace=fields[3].decode('ascii')
            status,code=map(int,fields[4:6])
            if (not 1<=actor<=STUDENTS or ROUTES.get(slot)!='sections' or attempt not in (1,2)
                    or trace!=f'20000000-0000-4000-8000-{actor*1000+slot+1+(attempt-1)*100:012d}'
                    or not (status==0 or 100<=status<=599) or code<0):
                raise ValueError('Invalid section timing identity')
            values={k:None if v==b'-' else float(v) for k,v in zip(names,fields[6:],strict=True)}
            if any(v is not None and (not math.isfinite(v) or v<0) for v in values.values()):
                raise ValueError('Invalid section timing measurement')
            total+=1
            if len(samples)<64:
                samples.append(dict(actor=actor,slot=slot,attempt=attempt,trace=trace,status=status,error_code=code,**values))
    return dict(total=total,samples=samples,truncated=total>len(samples))

def summarize(summary, code, rows, prepared_students):
    epoch=summary_value(summary,'campus_epoch_ms','value')
    counts=Counter(); successes=Counter(); issues=Counter(); actual=Counter(); masks=[0]*(STUDENTS+1)
    owners=set(); registrants=set(); routes={}; spans={}; arrivals=[0]*10
    first_arrival=last_arrival=None
    round_counts=[dict(target=7600,seen=0,successful=0,first_start_ms=None,last_start_ms=None) for _ in range(5)]
    per_second={'opening':Counter(),'registration':Counter()}
    duplicates=unplanned=outside=wrong_round=first_errors=0
    logical=Counter(); completed_masks=[0]*(STUDENTS+1)
    section_timeouts={}; retry_reads={}; duplicate_retries=0
    for actor,slot,start,end,ms,status,kind,*extra in rows:
        attempt=extra[0] if extra else 1
        phase='opening' if slot<10 else 'registration'
        route=ROUTES[slot]
        is_return=returning(actor)
        if not (actor_mask(actor)&(1<<slot)): unplanned+=1
        if attempt==1:
            logical[phase]+=1
            first_errors+=int(kind!='success')
            if masks[actor]&(1<<slot): duplicates+=1
            masks[actor]|=1<<slot
            if route=='sections' and kind=='timeout' and status==0:
                section_timeouts[actor,slot]=end
        else:
            duplicate_retries+=int((actor,slot) in retry_reads)
            retry_reads[actor,slot]=(start,kind)
        if kind=='success': completed_masks[actor]|=1<<slot
        owners.add(actor)
        counts[phase]+=1
        if kind=='success': successes[route]+=1
        else: issues[(phase,route,status,kind)]+=1
        route_data=routes.setdefault(route,dict(calls=0,errors=0,durations=[]))
        route_data['calls']+=1
        route_data['errors']+=int(kind!='success')
        if status and ms is not None: route_data['durations'].append(ms)
        if status and ms is not None: spans.setdefault(phase,[]).append(ms)
        if epoch is None:continue
        elapsed=int(start-epoch); second=elapsed//1000
        per_second[phase][second]+=1
        if 0<=second<900:actual[second//60]+=1
        else:outside+=1
        if slot==(3 if is_return else 0):
            if 0<=second<OPENING:arrivals[second//60]+=1
            first_arrival=elapsed if first_arrival is None else min(first_arrival,elapsed)
            last_arrival=elapsed if last_arrival is None else max(last_arrival,elapsed)
        if route=='enroll':
            registrants.add(actor)
            n=(slot-11)//2; target=round_counts[n]
            target['seen']+=1;target['successful']+=int(kind=='success')
            target['first_start_ms']=elapsed if target['first_start_ms'] is None else min(target['first_start_ms'],elapsed)
            target['last_start_ms']=elapsed if target['last_start_ms'] is None else max(target['last_start_ms'],elapsed)
            if (second-600)//60 !=n:wrong_round+=1
    phases={}
    for name,duration in [('opening',OPENING),('registration',REGISTRATION)]:
        buckets=per_second[name]
        phases[name]=dict(duration_seconds=duration,requests=counts[name],rps=counts[name]/duration,
            errors=sum(v for k,v in issues.items() if k[0]==name),peak_requests_per_second=max(buckets.values(),default=None),
            **percentiles(spans.get(name,[])))
    for item in routes.values():item.update(percentiles(item.pop('durations')))
    completed=summary_value(summary,'campus_completed_actors')
    iterations=summary_value(summary,'iterations')
    dropped=summary_value(summary,'dropped_iterations')
    full=completed==STUDENTS
    errors=sum(issues.values())
    expected=(34000,84000)
    valid_retries=not duplicate_retries and all(
        key in section_timeouts and started>=section_timeouts[key] for key,(started,_) in retry_reads.items())
    retried_ok=sum(outcome=='success' for _,outcome in retry_reads.values())
    checks=dict(generator_exit=code==0,completed=completed==iterations==STUDENTS,unique_actors=len(owners)==STUDENTS,
      source_consistency=summary_value(summary,'http_reqs')==len(rows),dropped_iterations_zero=dropped==0,
      exact_user_journeys=not duplicates and not unplanned and all(masks[i]==actor_mask(i) for i in range(1,STUDENTS+1)),
      all_login_identities=successes['login']==6000 and successes['profile']==8000 and prepared_students==2000,
      arrivals_every_minute=arrivals==[800]*10 and epoch is not None,
      correct_rounds=not wrong_round and all(r['successful']==r['seen']==7600 for r in round_counts),
      expected_volume=(logical['opening'],logical['registration'])==expected and not outside,
      valid_read_retries=valid_retries,
      all_actions_completed=all(completed_masks[i]==actor_mask(i) for i in range(1,STUDENTS+1)),
      correct_registration=successes['enroll']==38000 and len(registrants)==7600 and successes['final_schedule']==8000,
      zero_errors=errors==0,
      phase_p95=all(v['p95_ms'] is not None and v['p95_ms']<1000 for v in phases.values()))
    faults=[dict(phase=k[0],route=k[1],status=k[2],outcome=k[3],count=v) for k,v in sorted(issues.items())]
    metrics=dict(duration_seconds=900 if full else None,planned_seconds=900,window_started_ms=epoch,
      window_ended_ms=epoch+900000 if epoch and full else None,requests=len(rows),rps=len(rows)/900 if full else None,
      observed_vus_peak=summary_value(summary,'vus_max','max'),unique_actors=len(owners),finished_actors=completed,
      dropped_iterations=dropped,k6_iterations=iterations,errors=errors,first_attempt_errors=first_errors,
      logical_requests=sum(logical.values()),section_read_recovery=dict(primary_timeouts=len(section_timeouts),
          retry_attempts=len(retry_reads)+duplicate_retries,retry_successes=retried_ok,
          retry_failures=len(retry_reads)-retried_ok),enrolled=successes['enroll'],login=successes['login'],
      read=sum(successes[k] for k in ('profile','catalog','sections','final_schedule')),
      successful_enrollments_per_second=successes['enroll']/300 if full else None,
      first_arrival_offset_ms=first_arrival,last_arrival_offset_ms=last_arrival,unique_registrants=len(registrants),
      prepared_sessions=prepared_students,registration_rounds=round_counts,arrivals_by_minute=arrivals,
      requests_by_minute=[actual[k] for k in range(15)],outside_window=outside,per_route=routes,phases=phases,
      duplicate_actions=duplicates,unexpected_actions=unplanned,error_breakdown=faults,
      **percentiles([v for arr in spans.values() for v in arr]))
    journeys=all(value for name,value in checks.items() if name not in ('zero_errors','phase_p95'))
    return metrics,dict(passed=all(checks.values()),journeys_passed=journeys,checks=checks)

def run_campus(origin,profile,active):
    if (profile,active)!=('campus-opening',STUDENTS):
        raise ValueError('Unsupported campus benchmark')
    origin=validate_origin(origin)
    key,password=os.environ['SDU_GATE_KEY'],os.environ['SDU_STUDENT_PASSWORD']
    security,allowed=verify_access_with_dns_retry(origin,'',key)
    cpu,memory=cgroup_value('cpu.max') or {},cgroup_value('memory.max')
    quotas=bool(cpu.get('period_usec')) and cpu.get('quota_usec')==4*cpu['period_usec'] and memory==8*1024**3
    security.update(verified=allowed and os.environ.get('MODAL_REGION')=='us-east' and quotas,generator_quota_matches=quotas)
    result=dict(stage='access-validation',security=security,preparation={},resources=dict(generator_cpu_max=cpu,
                generator_memory_max_bytes=memory),http_gate={'passed':False},metrics={},ledger=None)
    if not security['verified']:return result
    headers={'X-SDU-Benchmark-Key':key}
    result['session_smoke']=session_smoke(origin,headers,password)
    if not result['session_smoke']['passed']:
        result['stage']='session-smoke';return result
    indices=[n for n in range(1,STUDENTS+1) if returning(n)]
    case=SimpleNamespace(vus=len(indices),profile='mixed',prep_seconds=300,instances=None)
    began=time.monotonic()
    _,actors,prep=prepare_actors(origin,headers,password,case,actor_indices=indices,workers=8)
    result.update(stage='session-preparation',preparation=dict(seconds=time.monotonic()-began,workers=8,
          fresh_logins_in_measurement=6000,**prep))
    if actors is None:return result
    prior=[None]*STUDENTS
    for actor,n in zip(actors,indices,strict=True):
        if actor['student']!=f'80000000-0000-4000-8000-{n:012d}':raise ValueError('Invalid returning actor')
        prior[n-1]=actor
    with tempfile.TemporaryDirectory(prefix='campus-') as tmp:
        work=Path(tmp);sessions=work/'sessions.json';sessions.touch(mode=0o600)
        sessions.write_text(json.dumps(prior));del actors,prior
        binary=work/'k6';shutil.copyfile('/opt/sdu/k6',binary);binary.chmod(0o700)
        out=work/'summary.json';log=work/'k6.log'
        env=dict(PATH='/usr/bin:/bin',K6_NO_USAGE_REPORT='true',SDU_ORIGIN=origin,SDU_GATE_KEY=key,
                 SDU_SESSIONS=str(sessions),SDU_SUMMARY=str(out),SDU_STUDENT_PASSWORD=password)
        start=time.monotonic();before=resource.getrusage(resource.RUSAGE_CHILDREN)
        throttled=cgroup_value('cpu.stat','throttled_usec')
        with log.open('wb') as sink:
            try:
                code=subprocess.run([str(binary),'run','--quiet','--no-usage-report','/opt/sdu/campus_opening.js'],
                   env=env,cwd=work,timeout=975,stdout=sink,stderr=subprocess.STDOUT).returncode
            except subprocess.TimeoutExpired:code=None
        sessions.unlink()
        wall=time.monotonic()-start;usage=resource.getrusage(resource.RUSAGE_CHILDREN)
        cpu_time=usage.ru_utime+usage.ru_stime-before.ru_utime-before.ru_stime
        after=cgroup_value('cpu.stat','throttled_usec')
        result['resources'].update(k6_wall_seconds=wall,k6_cpu_seconds=cpu_time,k6_mean_cpu_cores=cpu_time/wall,
                                  k6_peak_rss_mib=usage.ru_maxrss/1024,generator_throttled_seconds=
                                  (after-throttled)/1e6 if after is not None and throttled is not None and after>=throttled else None)
        if log.stat().st_size > 96*1024**2:
            result['stage']='diagnostic-log-limit';return result
        rows=events(log)
        summary=json.loads(out.read_bytes()) if out.exists() and out.stat().st_size<1024**2 else None
        metrics,gate=summarize(summary,code,rows,prep['authenticated'])
        metrics['section_read_diagnostics']=section_read_diagnostics(log)
        evidence='actor\tslot\tstart_ms\tend_ms\thttp_duration_ms\tstatus\toutcome\tattempt\n'+''.join(
            '\t'.join('-' if value is None else str(value) for value in row)+'\n' for row in rows)
        result.update(stage='finished',exit=code,http_gate=gate,metrics=metrics,ledger=extract_ledger(log),
                      campus_requests_gz=gzip.compress(evidence.encode('ascii'),compresslevel=4))
    return result
