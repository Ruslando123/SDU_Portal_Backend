"""One bounded student-selection experiment per invocation, on an empty private fixture."""
import argparse
from decimal import Decimal
import fcntl
import gzip
import json
import pickle
import signal

import modal
from bench_evidence import read_samples, resource_summary
from evidence_transport import read_worker_artifact, read_worker_manifest, wait_for_worker
from memory_load_evidence import batch_measurements, capture_backend_samples, drain
from prepare import ASSETS, JAR, sha
from smoke import HERE, RUNS, cli_json, save_json

PROFILES = ('selection','popular-60s','popular-5s','population-5s','switch','login-opening','refresh-opening','campus-opening')
LEVELS = (1000,2000,4000,8000)
CAP = Decimal('2.50')
CAMPUS_CAP = Decimal('3.00')
CAMPUS_SANDBOX_SECONDS = 1800
CAMPUS_GENERATOR_SECONDS = 1450
SOURCE_FILES = ('student_selection_worker.py','student_selection.js','student_fixture.sql','student_fixture.py',
                'student_selection_benchmark.py','memory_load_benchmark.py','gateway.go','start-memory-backend.sh',
                'start-sandbox.sh','sample-sandbox.sh','bench_evidence.py','benchmark_worker.py','memory_load_evidence.py')


def selection_spec(profile, active):
    if profile == 'campus-opening':
        if active != 8000:
            raise ValueError('The campus opening model has exactly 8,000 participants')
        return dict(profile=profile,active_students=8000,total_vus=8000,population=8000,
                    registration_students=7600,browse_only_students=400,preauthenticated_students=2000,
                    fresh_login_students=6000,opening_seconds=600,registration_seconds=300,
                    measurement_seconds=900,pace_seconds=None,faculties=6,years=4,cohorts=24,
                    subjects_per_student=5,subjects=120,lecture_streams=300,practice_groups=1440,
                    group_capacity=30,planned_enrollments=38000,planned_opening_http=34000,
                    planned_registration_http=84000,planned_total_http=118000,
                    request_limit=160000,response_mib=2560)
    population = profile == 'population-5s'
    if (profile not in PROFILES or active not in LEVELS or (profile.startswith('popular-') and active > 4000)
            or (population and active != 8000)):
        raise ValueError('Unsupported selection workload or actor allocation')
    hot = 500 if population or profile.startswith('popular-') else 0
    opening = profile.endswith('-opening')
    total = active if population else active + hot
    return dict(profile=profile,active_students=active,hot_students=hot,total_vus=total,population=8000,
                hot_in_active_cohort=population,
                pace_seconds=None if opening else 5,measurement_seconds=5 if opening else 300,
                target_actions_per_second=active/5,request_limit=max(80000,total*100),response_mib=2560)


def selection_identity():
    return dict(jar_sha256=sha(JAR), gateway_sha256=sha(ASSETS/'gateway'),
                k6_sha256=sha(ASSETS/'k6'),
                files={filename:sha(HERE/filename) for filename in SOURCE_FILES})


def prerequisites(spec):
    profile, active = spec['profile'], spec['active_students']
    if profile == 'campus-opening':
        # First measurement of a different catalog and a timed sign-in phase.
        return []
    if profile == 'population-5s':
        return [('popular-5s',2000)]
    if profile=='selection':
        return [] if active == 1000 else [('selection',LEVELS[LEVELS.index(active)-1])]
    needed = [('selection',active)]
    if profile=='popular-5s':
        needed.append(('popular-60s',active))
    return needed


def check_previous(root, spec, identity):
    required = prerequisites(spec)
    proved = {}
    for path in sorted(root.glob('modal-*/report.json'), reverse=True):
        if not required:
            break
        try:
            report = json.loads(path.read_text())
        except (OSError,ValueError):
            continue
        if report.get('kind')!='student-selection':
            continue
        prior = report.get('selection') or {}
        key = (prior.get('profile'),prior.get('active_students'))
        if key not in required or key in proved:
            continue
        previous_identity = report.get('qualification_identity') or {}
        if spec['profile'] == 'population-5s':
            # This is a new workload. Qualify its predecessor on the same server, database fixture,
            # gateway and k6 binary; record the new harness hashes independently.
            same_assets = all(identity.get(k) and previous_identity.get(k) == identity[k]
                              for k in ('jar_sha256','gateway_sha256','k6_sha256'))
            fixed_sources = ('student_fixture.sql','gateway.go','start-memory-backend.sh','start-sandbox.sh','sample-sandbox.sh')
            if not same_assets or not all(identity['files'].get(k) and
                    previous_identity.get('files',{}).get(k)==identity['files'][k] for k in fixed_sources):
                continue
        elif previous_identity != identity:
            continue
        if (report.get('status')!='passed' or (report.get('measure_gate') or {}).get('passed') is not True
                or report.get('sql_invariants_passed') is not True or not (report.get('cleanup') or {}).get('verified')
                or report.get('evidence_volume_cleanup_verified') is not True):
            raise ValueError(f'Most recent matching prerequisite {key} did not qualify')
        proved[key] = report['id']
    if len(proved)!=len(required):
        raise ValueError(f'Missing completed comparable prerequisite(s): {[key for key in required if key not in proved]}')
    return [proved[key] for key in required]


def queue_window(frames, metrics, opening, expected_writes):
    first, last = metrics.get('window_started_ms'),metrics.get('window_ended_ms')
    samples = [frame for frame in frames if first is not None and last is not None
               and first<=frame['epoch_ms']<=last and 'portal_memory_pending' in frame['prom']]
    if opening:
        return dict(passed=expected_writes==0,applicable=False,reason='Read/login only; zero writes verified by SQL',
                    samples=len(samples))
    if not samples:
        return dict(passed=False,reason='No Data',samples=0)
    pendings=[frame['prom']['portal_memory_pending'] for frame in samples]
    seconds=(samples[-1]['epoch_ms']-samples[0]['epoch_ms'])/1000
    def delta(key):
        return samples[-1]['prom'].get(key,0)-samples[0]['prom'].get(key,0)
    confirmed,projected=delta('portal_memory_confirmed_total'),delta('portal_memory_projected_total')
    telemetry=all(any(key in frame['prom'] for frame in samples) for key in
                  ('portal_memory_confirmed_total','portal_memory_projected_total'))
    gaps=[b['epoch_ms']-a['epoch_ms'] for a,b in zip(samples,samples[1:])]
    stable = (len(samples)>=3 and seconds >= 240 and max(gaps,default=300001)<=30000
              and expected_writes>0 and telemetry
              and pendings[-1]<=100 and pendings[-1]-pendings[0]<=100 and max(pendings)<10000)
    return dict(passed=stable,samples=len(samples),sampled_seconds=seconds,max_sample_gap_ms=max(gaps,default=None),
                peak_pending=max(pendings),backlog_growth=pendings[-1]-pendings[0],
                confirmed_per_second=confirmed/seconds if telemetry and seconds else None,
                projected_per_second=projected/seconds if telemetry and seconds else None)


def finish_selection(report,directory,generate,origin,volume,database,secret,sandbox,broker,timeout):
    from student_fixture import reconcile_fixture
    spec=report['selection']
    report.update(stage='measure')
    save_json(directory/'report.json',report)
    print(json.dumps({'id':report['id'],'stage':'measure','selection':spec}),flush=True)
    call=generate.spawn(origin,'measure',None)
    report['measure_function_call_id']=call.object_id
    save_json(directory/'report.json',report)
    try:
        manifest=wait_for_worker(call,timeout+55)
    except Exception as error:
        manifest=read_worker_manifest(volume,prefix='measure/')
        report['measure_control_plane_recovered']=type(error).__name__
    outcome=pickle.loads(read_worker_artifact(volume,manifest,prefix='measure/'))
    metrics=outcome.get('metrics') or {}
    report.update(security=outcome.get('security'),preparation=outcome.get('preparation'),metrics=metrics or None)
    report['resources'].update(outcome.get('resources') or {})
    report['generator_stage']=outcome.get('stage')
    http=outcome.get('http_gate') or dict(passed=False,reason='Generator did not complete')
    campus = spec['profile']=='campus-opening'
    if campus:
        requests = outcome.get('campus_requests_gz')
        if isinstance(requests,bytes) and len(requests)>20:
            (directory/'campus-requests.tsv.gz').write_bytes(requests)
        else:
            http=dict(http,passed=False,missing_request_evidence=True)
    report['measure_gate']=dict(passed=False,http=http,sql=None,projection=None)
    save_json(directory/'report.json',report)
    ledger=outcome.get('ledger')
    if not isinstance(ledger,bytes):
        report.update(status='failed',stage='generator')
        return
    (directory/'measure-ledger.log.gz').write_bytes(ledger)
    arrival_ok = True
    if spec['profile'] == 'population-5s':
        from selection_gateway_overlap import capture_population
        arrivals = capture_population(sandbox)
        arrivals['run_id'] = report['id']
        save_json(directory/'gateway-popularity-overlap.json',arrivals)
        report['gateway_overlap'] = arrivals
        arrival_ok = arrivals.get('passed') is True
        save_json(directory/'report.json',report)
    queue=drain(sandbox,broker)
    save_json(directory/'measure-drain.json',queue)
    if campus:
        from campus_fixture import reconcile_fixture as reconcile_campus
        checks=reconcile_campus(database,secret,ledger,directory,queue)
        if isinstance(requests, bytes) and (directory/'campus-requests.tsv.gz').is_file():
            from campus_gateway_diagnostics import capture_section_reads
            try:
                diagnostic = capture_section_reads(sandbox, requests)
            except Exception as error:
                diagnostic = {'available': False, 'error_type': type(error).__name__}
            save_json(directory/'campus-gateway-diagnostics.json', diagnostic)
    else:
        checks=reconcile_fixture(database,secret,ledger,directory,spec['profile'],spec['active_students'],queue)
    save_json(directory/'measure-sql-gate.json',checks)
    save_json(directory/'invariants.json',dict(passed=checks['passed'],violations=checks['violations'],
              observed={'active':checks['counts']['active']},expected={'active':checks['scenario']['expected_active']}))
    summary=checks['reconciliation']
    report.update(sql_invariants_passed=checks['passed'],sql_structural_passed=not any(checks['violations'].values()),
                  operation_reconciliation=summary,selection_counts=checks['counts'],selection_scenario=checks['scenario'])
    report['memory_journal'].update(confirmed=queue['counters'].get('portal_memory_confirmed_total'),
        projected=checks['counts'].get('durable'),reconciled=checks['passed'],active_final=checks['counts'].get('active'))
    try:
        samples=capture_backend_samples(sandbox,directory,metrics.get('window_started_ms'))
    except Exception as error:
        report['measure_sample_export_error']=type(error).__name__
        samples=''
    frames=read_samples(samples)
    report['resource_window']='measure'
    report['measure_resources']=resource_summary(frames,metrics)
    report['measure_projector_batches']=batch_measurements(samples,metrics)
    projection=queue_window(frames,metrics,spec['profile'].endswith('-opening'),checks['counts'].get('durable'))
    if campus:
        start = metrics.get('window_started_ms')
        phase_resources = {}
        if start is not None:
            for name, begin, end in (('opening',0,600),('registration',600,900)):
                window=dict(window_started_ms=start+begin*1000,window_ended_ms=start+end*1000)
                phase_resources[name]=resource_summary(frames,window)
                if name=='registration':
                    projection=queue_window(frames,window,False,checks['counts'].get('durable'))
                    times=[f['epoch_ms'] for f in frames if window['window_started_ms']<=f['epoch_ms']<=window['window_ended_ms']
                           and 'portal_memory_pending' in f['prom']]
                    projection['entire_registration_window_sampled']=bool(times and
                        times[0]-window['window_started_ms']<=30000 and window['window_ended_ms']-times[-1]<=30000)
                    projection['passed']=projection['passed'] and projection['entire_registration_window_sampled']
        else:
            projection=dict(passed=False,reason='Missing timed registration window')
        report['phase_resources']=phase_resources
    watch=report['invariant_watch']
    security=report.get('security') or {}
    passed=(arrival_ok and http.get('passed') is True and checks['passed'] is True and queue['passed'] is True
            and security.get('verified') is True and security.get('generator_quota_matches') is True
            and projection['passed'] and watch['snapshots']>0 and not watch['missed_snapshots'] and not watch['stop_reason'])
    report.update(status='passed' if passed else 'failed',stage='complete' if passed else 'measure-gate',
                  measure_projection=projection,measure_gate=dict(passed=bool(passed),http=http,sql=checks['passed'],projection=projection))
    save_json(directory/'report.json',report)


def attach_database_samples(report,directory):
    archive=directory/'postgres-samples.tsv.gz'
    if not archive.exists() or not report.get('metrics'):
        return
    with gzip.open(archive,'rt',encoding='ascii') as handle:
        database_resources=resource_summary(read_samples(handle.read(32*1024*1024)),report['metrics'])
    report.setdefault('measure_resources',{}).update({key:value for key,value in database_resources.items()
                                                    if key.startswith('postgres_')})


def cost_plan(rates, profile=None):
    from memory_load_benchmark import cost_plan as legacy_cost_plan
    if profile == 'campus-opening':
        from memory_load_benchmark import CPU, MIB, GEN_CPU
        from smoke import RATE_KEYS
        r={k:Decimal(str(rates[k])) for k in RATE_KEYS}
        if any(not rate.is_finite() or rate<=0 for rate in r.values()):
            raise ValueError('Missing valid workspace rates')
        seconds=CAMPUS_GENERATOR_SECONDS+45+5
        sandbox=(CPU*r['cpu_hour_cost_sandbox']+Decimal(MIB)/1024*r['mem_gib_hour_cost_sandbox'])*CAMPUS_SANDBOX_SECONDS/3600
        generator=(GEN_CPU*r['cpu_hour_cost']+8*r['mem_gib_hour_cost'])*seconds/3600
        compute=(sandbox+generator)*Decimal('1.75')
        egress=4*r['egress_gib_cost']
        total=compute+egress+Decimal('0.08')
        if total>CAMPUS_CAP:
            raise ValueError('Campus benchmark exceeds USD 3.00 per attempt')
        return dict(rates={k:str(v) for k,v in r.items()},estimate_usd=float(total),actual_usd=None,
                    regional_multiplier=1.75,compute_usd=float(compute),build_reserve_usd=.08,
                    egress_allowance_usd=float(egress),generator_invocations_limit=1,
                    generator_seconds_reserved=seconds,generator_memory_mib=8192,sandbox_seconds_reserved=CAMPUS_SANDBOX_SECONDS)
    # Use the existing four-invocation allowance: 3,200 generator-seconds exceeds one bounded 1,130s call.
    plan=legacy_cost_plan(rates)
    plan['generator_seconds_reserved']=3200
    plan['generator_invocations_limit']=1
    if profile == 'population-5s':
        from memory_load_benchmark import CPU, MIB, SECONDS, GEN_CPU
        sandbox = (CPU*Decimal(str(rates['cpu_hour_cost_sandbox'])) +
                   Decimal(MIB)/1024*Decimal(str(rates['mem_gib_hour_cost_sandbox']))) * SECONDS/3600
        generator = (GEN_CPU*Decimal(str(rates['cpu_hour_cost'])) +
                     8*Decimal(str(rates['mem_gib_hour_cost']))) * 1130/3600
        compute = (sandbox + generator)*Decimal(str(plan['regional_multiplier']))
        total = compute + Decimal(str(plan['egress_allowance_usd'])) + Decimal(str(plan['build_reserve_usd']))
        if total > CAP:
            raise ValueError('Population benchmark exceeds USD 2.50')
        plan.update(compute_usd=float(compute),estimate_usd=float(total),generator_seconds_reserved=1130,
                    generator_memory_mib=8192)
    return plan


def main():
    from memory_load_benchmark import run
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile',choices=PROFILES,required=True)
    parser.add_argument('--active',type=int,choices=LEVELS,required=True)
    parser.add_argument('--available-credit-usd',type=Decimal)
    parser.add_argument('--execute',action='store_true')
    args=parser.parse_args()
    spec=selection_spec(args.profile,args.active)
    available=args.available_credit_usd
    cap=CAMPUS_CAP if args.profile=='campus-opening' else CAP
    if args.execute and (available is None or not available.is_finite() or available<cap):
        parser.error(f'Confirmed available credits of at least USD {cap} required')
    plan=cost_plan(modal.Workspace.from_context().billing.rates(),args.profile)
    print(json.dumps(dict(cost=plan,workload=spec,prerequisites=prerequisites(spec),execute=args.execute)),flush=True)
    if not args.execute:
        return
    def interrupt(_signal,_frame):
        raise KeyboardInterrupt()
    signal.signal(signal.SIGTERM,interrupt)
    RUNS.mkdir(parents=True,exist_ok=True)
    with (RUNS/'.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if (any(row.get('state')!='stopped' for row in cli_json('app','list')) or cli_json('container','list')
                or any(box.poll() is None for box in modal.Sandbox.list())):
            raise RuntimeError('Expected idle Modal environment')
        if not run(plan,available,8,selection=(args.profile,args.active)):
            raise SystemExit(1)


if __name__=='__main__':
    main()
