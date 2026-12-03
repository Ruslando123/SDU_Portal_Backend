"""Fresh, synthetic 8,000-student selection fixture and post-drain SQL reconciliation."""
from collections import Counter
import gzip
import json

from smoke import query, save_json, VIOLATIONS
from mixed_evidence import database_ledger, reconcile
from split_topology import export_operations

HOT_SECTION = '93000000-0000-4000-8000-000000000001'
PROFILES = {'selection', 'popular-60s', 'popular-5s', 'population-5s', 'switch', 'login-opening', 'refresh-opening'}
DURABLE = """current_setting('fsync')='on' AND current_setting('synchronous_commit')='on'
             AND current_setting('full_page_writes')='on' AND current_setting('track_commit_timestamp')='on'"""


def section(actor, slot):
    return f'92000000-0000-4000-8000-{1+64*slot+(actor-1)%64:012}'


def principal(actor):
    return f'81000000-0000-4000-8000-{actor:012}'


def verify_fixture(database, secret):
    statement = f"""SELECT json_build_object(
      'students', (SELECT count(*) FROM identity.test_accounts),
      'eligible', (SELECT count(*) FROM generate_series(1,8000) AS num
        JOIN identity.test_accounts a ON a.principal_id=('81000000-0000-4000-8000-'||lpad(num::text,12,'0'))::uuid
        JOIN enrollment.student_terms st ON st.student_id=a.student_id
        JOIN students.eligibility_snapshots sn ON sn.snapshot_id=st.eligibility_snapshot_id AND sn.student_id=st.student_id
        WHERE a.enabled AND a.role='STUDENT' AND a.login_name='cloud-bench-'||lpad(num::text,greatest(3,length(num::text)),'0')
          AND st.policy_id='10000000-0000-4000-8000-000000000003' AND sn.source_version='selection-v1'
          AND sn.evidence_state='COMPLETE' AND sn.academic_status='ACTIVE'),
      'distributed', (SELECT count(*) FROM generate_series(1,192) AS num JOIN sections.course_sections s
        ON s.section_id=('92000000-0000-4000-8000-'||lpad(num::text,12,'0'))::uuid
        JOIN catalog.course_offerings o ON o.offering_id=s.offering_id
        JOIN rules.offering_policy_eligibility e ON e.offering_id=o.offering_id
        WHERE s.capacity=125 AND s.publication_status='PUBLISHED' AND o.publication_status='PUBLISHED'
          AND o.course_id=('94000000-0000-4000-8000-'||lpad(num::text,12,'0'))::uuid
          AND e.policy_id='10000000-0000-4000-8000-000000000003'),
      'popular_capacity',(SELECT s.capacity FROM sections.course_sections s
        JOIN rules.offering_policy_eligibility e ON e.offering_id=s.offering_id
        WHERE s.section_id='{HOT_SECTION}' AND s.publication_status='PUBLISHED'
        AND e.policy_id='10000000-0000-4000-8000-000000000003'),
      'episodes',(SELECT count(*) FROM enrollment.enrollments),
      'allocated',(SELECT sum(enrolled_count) FROM sections.course_sections),
      'audit',(SELECT count(*) FROM audit.audit_events),
      'outcomes',(SELECT count(*) FROM operations.idempotency_records),
      'durable',({DURABLE}))"""
    state = json.loads(query(database, ['-c', statement], secret))
    if state != dict(students=8000, eligible=8000, distributed=192, popular_capacity=100, episodes=0,
                     allocated=0, audit=0, outcomes=0, durable=True):
        raise RuntimeError('Student-selection fixture preflight mismatch: ' + str(state))
    return state


def scenario_checks(profile, active, evidence):
    if (profile not in PROFILES or not 1 <= active <= 8000
            or (profile.startswith('popular-') and active > 7500)
            or (profile == 'population-5s' and active != 8000)):
        raise ValueError('Invalid student-selection reconciliation configuration')
    opening = profile in ('login-opening','refresh-opening')
    popular = profile.startswith('popular-') or profile == 'population-5s'
    desired = set() if opening else {(principal(actor), section(actor, slot))
                                     for actor in range(1,active+1) for slot in range(3)}
    desired_switch = ({(principal(actor), section(actor,1)) for actor in range(1,active+1)}
                      if profile == 'switch' else set())
    contenders = {principal(actor) for actor in range(7501,8001)} if popular else set()
    enrolls, switched, hot = Counter(), Counter(), Counter()
    valid_enrolls = set()
    invalid = 0
    switch_targets, withdrawn = {}, Counter()
    for op in evidence['operations']:
        durable = op['durable']
        if durable is None or op['disposition']!='acknowledged' or not op['consistent']:
            invalid += 1
            continue
        actor = op['attempts'][0]['principal']
        target = durable['target']
        identity = (actor,target)
        if op['operation']=='ENROLL' and target==HOT_SECTION:
            if actor not in contenders or durable['code'] not in ('ENROLLED','SECTION_FULL'):
                invalid += 1
            elif durable['code']=='ENROLLED' and durable['final_enrollment_state']!='ACTIVE':
                invalid += 1
            elif durable['code']=='SECTION_FULL' and durable['enrollment']!=r'\N':
                invalid += 1
            hot[(actor,durable['code'])] += 1
        elif op['operation']=='ENROLL' and identity in desired:
            expected_state = 'WITHDRAWN' if identity in desired_switch else 'ACTIVE'
            if durable['code']!='ENROLLED' or durable['final_enrollment_state']!=expected_state:
                invalid += 1
            elif profile == 'population-5s':
                valid_enrolls.add(identity)
            if identity in desired_switch:
                switch_targets[(actor,durable['enrollment'])] = identity
            enrolls[identity] += 1
        elif op['operation']=='WITHDRAW':
            if durable['code']!='WITHDRAWN' or target!=durable['enrollment'] or durable['final_enrollment_state']!='WITHDRAWN':
                invalid += 1
            withdrawn[identity] += 1
        else:
            invalid += 1
    for identity, amount in withdrawn.items():
        if identity not in switch_targets:
            invalid += amount
        else:
            switched[switch_targets[identity]] += amount
    hot_actors = Counter()
    hot_codes = Counter()
    for (actor,code), amount in hot.items():
        hot_actors[actor] += amount
        hot_codes[code] += amount
    checks = dict(no_unexpected_decisions=invalid==0, planned_enrollments=enrolls==Counter(desired),
                planned_withdrawals=switched==Counter(desired_switch), distinct_hot_actors=hot_actors==Counter(contenders),
                exact_hot_outcomes=hot_codes==({'ENROLLED':100,'SECTION_FULL':400} if popular else {}),
                expected_active=len(desired)-len(desired_switch)+(100 if popular else 0),
                expected_withdrawn=len(desired_switch), expected_durable=len(desired)+len(desired_switch)+len(contenders),
                hot_enrolled=hot_codes['ENROLLED'], hot_full=hot_codes['SECTION_FULL'])
    if profile == 'population-5s':
        # Count only principals with every planned, acknowledged, active enrollment.
        # A missing course for one student cannot be offset by another student's seats.
        valid_choices = Counter(actor for actor, target in valid_enrolls if enrolls[actor, target] == 1)
        checks['regular_students_with_all_choices'] = sum(
            choices == 3 for actor, choices in valid_choices.items() if actor not in contenders)
        checks['contenders_with_all_regular_choices'] = sum(
            choices == 3 for actor, choices in valid_choices.items() if actor in contenders)
        checks['all_students_received_planned_choices'] = (
            checks['regular_students_with_all_choices'] == 7500 and checks['contenders_with_all_regular_choices'] == 500)
    return checks


def reconcile_fixture(database, secret, ledger_bytes, directory, profile, active, queue):
    rows = query(database, ['-f','/opt/sdu/invariants.sql'], secret).splitlines()
    violations = dict(zip(VIOLATIONS, map(int, rows[:len(VIOLATIONS)]), strict=True))
    counts = json.loads(query(database, ['-c', f"""SELECT json_build_object(
      'active',(SELECT count(*) FROM enrollment.enrollments WHERE status='ACTIVE'),
      'withdrawn',(SELECT count(*) FROM enrollment.enrollments WHERE status='WITHDRAWN'),
      'ledger',(SELECT sum(enrolled_count) FROM sections.course_sections),
      'hot_occupied',(SELECT enrolled_count FROM sections.course_sections WHERE section_id='{HOT_SECTION}'),
      'durable',(SELECT count(*) FROM operations.idempotency_records),
      'audit',(SELECT count(*) FROM audit.audit_events), 'durability',({DURABLE}),
      'ownership_violations',(SELECT count(*) FROM audit.audit_events a
        LEFT JOIN operations.idempotency_records r ON r.operation_id=a.operation_id
        LEFT JOIN identity.test_accounts account ON account.principal_id=a.actor_principal_id
        LEFT JOIN enrollment.enrollments e ON e.enrollment_id=a.enrollment_id
        WHERE a.actor_principal_id IS DISTINCT FROM r.principal_id OR a.target_id IS DISTINCT FROM r.target_id
          OR a.event_type IS DISTINCT FROM r.response_code OR (a.enrollment_id IS NOT NULL AND
          (e.student_id IS DISTINCT FROM account.student_id OR (a.event_type='ENROLLED' AND a.target_id<>e.section_id)
          OR (a.event_type='WITHDRAWN' AND a.target_id<>e.enrollment_id)))))"""], secret))
    if counts['durable'] > 50000 or counts['audit'] > 50000:
        raise RuntimeError('Selection evidence exceeds fixture bound')
    database_rows = export_operations(database, secret, database_ledger(50000), limit_mib=24)
    (directory/'selection-database.tsv.gz').write_bytes(gzip.compress(database_rows.encode(),compresslevel=3))
    ledgers = [ledger_bytes] if isinstance(ledger_bytes,bytes) else list(ledger_bytes)
    evidence = reconcile(ledgers,database_rows)
    with gzip.open(directory/'selection-reconciliation.json.gz','wt') as handle:
        json.dump(evidence,handle)
    summary = evidence['summary']
    scenario = scenario_checks(profile,active,evidence)
    observed_confirmed = queue.get('counters',{}).get('portal_memory_confirmed_total')
    opening = profile in ('login-opening','refresh-opening')
    confirmed_match = observed_confirmed==counts['durable'] or (opening and observed_confirmed is None and counts['durable']==0)
    checks = dict(passed=bool(ledgers) and not any(violations.values()) and not counts['ownership_violations']
                  and counts['durability'] and counts['audit']==counts['durable']==scenario['expected_durable']==summary['durable_operations']
                  and counts['active']==counts['ledger']==scenario['expected_active'] and counts['withdrawn']==scenario['expected_withdrawn']
                  and counts['hot_occupied']==scenario['hot_enrolled'] and not summary['inconsistent']
                  and not summary['unobserved_durable'] and queue.get('passed') is True and confirmed_match
                  and all(value for value in scenario.values() if isinstance(value,bool)),
                  counts=counts, violations=violations, reconciliation=summary, scenario=scenario)
    save_json(directory/'selection-sql-gate.json',checks)
    return checks
