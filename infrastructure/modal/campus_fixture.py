"""Synthetic campus assignments, physical teaching groups and per-student decision reconciliation."""
from collections import Counter
import gzip
import json

from mixed_evidence import database_ledger, reconcile
from smoke import VIOLATIONS, query, save_json
from split_topology import export_operations
from student_fixture import DURABLE, principal

ACTORS = 8000
COHORTS = 24
CHOICES = 5
PRACTICES = 12
REGISTERING = 7600
PLANNED = REGISTERING * CHOICES


def cohort(actor):
    return (actor - 1) * COHORTS // ACTORS


def section(actor, choice):
    group = cohort(actor)
    rank = actor - 1 - (group * ACTORS + COHORTS - 1) // COHORTS
    bundle = (group * CHOICES + choice) * PRACTICES + (rank + choice * 5) % PRACTICES + 1
    return f'92000000-0000-4000-8000-{bundle:012}'


# Only the 120 campus subjects have the CAMP- prefix. The term bootstrap also has one demo course.
# A lecture is one teaching event even when multiple enrolled practice groups share its venue/time.
BUNDLES = """
WITH bundles AS (
    SELECT s.section_id,s.capacity,s.enrolled_count,s.section_code,c.course_id,o.offering_id,o.credits,
           o.term_id,right(c.course_id::text,12)::int AS subject,o.publication_status AS offering_state,
           s.publication_status AS section_state
    FROM catalog.courses c JOIN catalog.course_offerings o USING(course_id)
    JOIN sections.course_sections s USING(offering_id)
    WHERE c.code LIKE 'CAMP-%'
), classes AS (
    SELECT b.*,m.meeting_kind,m.is_required,m.venue,m.starts_at,m.ends_at FROM bundles b
    JOIN sections.section_meetings m USING(section_id)
), lectures AS (
    SELECT subject,venue,starts_at,ends_at,count(*) AS groups,sum(capacity) AS capacity,sum(enrolled_count) AS occupied
    FROM classes WHERE meeting_kind='LECTURE' GROUP BY subject,venue,starts_at,ends_at
)
"""

PREFLIGHT = BUNDLES + f"""
SELECT json_build_object(
    'students',(SELECT count(*) FROM identity.test_accounts),
    'eligible_students',(SELECT count(*) FROM generate_series(1,8000) AS n JOIN identity.test_accounts a
       ON a.principal_id=('81000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
       JOIN enrollment.student_terms st ON st.student_id=a.student_id
       JOIN students.eligibility_snapshots sn ON sn.snapshot_id=st.eligibility_snapshot_id AND sn.student_id=st.student_id
       JOIN rules.registration_policies p USING(policy_id,term_id,cohort_code)
       WHERE a.enabled AND a.role='STUDENT' AND a.login_name='cloud-bench-'||lpad(n::text,greatest(3,length(n::text)),'0')
         AND sn.source_version='campus-opening-v1' AND sn.academic_status='ACTIVE' AND sn.evidence_state='COMPLETE'
         AND p.credit_limit=18 AND st.credit_limit_override IS NULL
         AND st.cohort_code='F'||(((n-1)*24/8000)/4+1)||'-Y'||(((n-1)*24/8000)%4+1)),
    'open_cohorts',(SELECT count(*) FROM rules.registration_windows w JOIN rules.registration_policies p USING(policy_id)
       JOIN rules.term_policy_gates g USING(term_id) WHERE p.cohort_code LIKE 'F%-Y%'
       AND g.configuration_state='PUBLISHED' AND w.operation_type='ENROLL' AND NOT w.is_closed
       AND current_timestamp BETWEEN w.opens_at AND w.closes_at),
    'courses',(SELECT count(DISTINCT course_id) FROM bundles),
    'expected_bundles',(SELECT count(*) FROM generate_series(1,1440) n JOIN bundles b
       ON b.section_id=('92000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
       JOIN rules.offering_policy_eligibility e ON e.offering_id=b.offering_id AND e.term_id=b.term_id
       WHERE b.subject=(n-1)/12+1 AND b.course_id=('94000000-0000-4000-8000-'||lpad(b.subject::text,12,'0'))::uuid
       AND e.policy_id=('83100000-0000-4000-8000-'||lpad(((b.subject-1)/5+1)::text,12,'0'))::uuid
       AND b.offering_state='PUBLISHED' AND b.section_state='PUBLISHED' AND b.credits=3 AND b.capacity=30),
    'required_pairs',(SELECT count(*) FROM (SELECT section_id FROM classes GROUP BY section_id
       HAVING count(*)=2 AND count(*) FILTER(WHERE is_required AND meeting_kind='LECTURE')=1
       AND count(*) FILTER(WHERE is_required AND meeting_kind='PRACTICE')=1) pairs),
    'practice_groups',(SELECT count(DISTINCT (venue,starts_at,ends_at)) FROM classes WHERE meeting_kind='PRACTICE'),
    'lectures_180_seats',(SELECT count(*) FROM lectures WHERE subject%2=1 AND groups=6 AND capacity=180),
    'lectures_120_seats',(SELECT count(*) FROM lectures WHERE subject%2=0 AND groups=4 AND capacity=120),
    'total_seats',(SELECT sum(capacity) FROM bundles),
    'episodes',(SELECT count(*) FROM enrollment.enrollments),
    'allocated',(SELECT sum(enrolled_count) FROM sections.course_sections),
    'durable_outcomes',(SELECT count(*) FROM operations.idempotency_records),
    'audit',(SELECT count(*) FROM audit.audit_events),'durability',({DURABLE}))
"""


def verify_fixture(database, secret):
    state = json.loads(query(database, ['-c', PREFLIGHT], secret))
    expected = dict(students=8000, eligible_students=8000, open_cohorts=24, courses=120, expected_bundles=1440,
                    required_pairs=1440, practice_groups=1440, lectures_180_seats=120, lectures_120_seats=180,
                    total_seats=43200, episodes=0, allocated=0, durable_outcomes=0, audit=0, durability=True)
    if state != expected:
        raise RuntimeError(f'Campus fixture preflight mismatch: {state}')
    return state


FINAL_COUNTS = BUNDLES + f"""
SELECT json_build_object(
    'active',(SELECT count(*) FROM enrollment.enrollments WHERE status='ACTIVE'),
    'withdrawn',(SELECT count(*) FROM enrollment.enrollments WHERE status='WITHDRAWN'),
    'ledger',(SELECT sum(enrolled_count) FROM sections.course_sections),
    'durable',(SELECT count(*) FROM operations.idempotency_records),
    'audit',(SELECT count(*) FROM audit.audit_events),
    'durability',({DURABLE}),
    'shared_lecture_over_capacity',(SELECT count(*) FROM lectures WHERE occupied>capacity),
    'peak_practice_occupancy',(SELECT max(enrolled_count) FROM bundles),
    'peak_lecture_occupancy',(SELECT max(occupied) FROM lectures),
    'observers_with_enrollments',(SELECT count(DISTINCT e.student_id) FROM generate_series(20,8000,20) AS n
       JOIN enrollment.enrollments e ON e.student_id=('80000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
       WHERE e.status='ACTIVE'),
    'ownership_violations',(SELECT count(*) FROM audit.audit_events a
       LEFT JOIN operations.idempotency_records r ON r.operation_id=a.operation_id
       LEFT JOIN identity.test_accounts account ON account.principal_id=a.actor_principal_id
       LEFT JOIN enrollment.enrollments e ON e.enrollment_id=a.enrollment_id
       WHERE a.actor_principal_id IS DISTINCT FROM r.principal_id OR a.target_id IS DISTINCT FROM r.target_id
          OR a.event_type IS DISTINCT FROM r.response_code OR (a.event_type='ENROLLED' AND
          (e.student_id IS DISTINCT FROM account.student_id OR e.section_id IS DISTINCT FROM a.target_id))),
    'schedule_conflicts',(SELECT count(*) FROM (
       SELECT student_id,starts_at,max(ends_at) OVER (
          PARTITION BY student_id ORDER BY starts_at,ends_at,meeting_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
       ) AS previous_end
       FROM enrollment.enrollments e JOIN sections.section_meetings m USING(section_id)
       WHERE e.status='ACTIVE' AND m.is_required
    ) meetings WHERE starts_at<previous_end))
"""


def scenario_checks(evidence):
    intended = {principal(i): i for i in range(1, ACTORS+1)}
    expected = {(i,section(i,c)) for i in range(1, ACTORS+1) if i%20 for c in range(CHOICES)}
    observed = Counter()
    observers = set()
    invalid = 0
    for op in evidence['operations']:
        actor = intended.get(op['attempts'][0]['principal'])
        durable = op['durable']
        if (not actor or not durable or not op['consistent'] or op['disposition'] != 'acknowledged'
                or op['operation'] != 'ENROLL' or durable['code'] != 'ENROLLED'
                or durable['final_enrollment_state'] != 'ACTIVE'):
            invalid += 1
            continue
        if not actor%20:
            observers.add(actor)
        observed[actor,durable['target']] += 1
    valid = Counter(actor for actor,target in expected if observed[actor,target] == 1)
    per_cohort = []
    for g in range(COHORTS):
        actors = [a for a in range(1,ACTORS+1) if cohort(a)==g and a%20]
        completed = sum(valid[a]==CHOICES for a in actors)
        per_cohort.append(dict(faculty=g//4+1, year=g%4+1, planned_students=len(actors),
                               completed_students=completed, confirmed_enrollments=sum(valid[a] for a in actors)))
    return dict(planned_enrollments=invalid==0 and observed==Counter(expected),
                students_with_all_choices=sum(g['completed_students'] for g in per_cohort),
                observers_with_enrollments=len(observers), expected_active=PLANNED, expected_durable=PLANNED,
                expected_withdrawn=0, invalid_decisions=invalid, cohorts=per_cohort)


def reconcile_fixture(database, secret, ledger_bytes, directory, queue):
    rows = query(database, ['-f','/opt/sdu/invariants.sql'], secret).splitlines()
    violations = dict(zip(VIOLATIONS,map(int,rows[:len(VIOLATIONS)]),strict=True))
    counts = json.loads(query(database, ['-c', FINAL_COUNTS], secret))
    if max(counts['audit'],counts['durable']) > 50000:
        raise RuntimeError('Campus operation count exceeds bounded SQL export')
    database_rows = export_operations(database, secret, database_ledger(50000), limit_mib=32)
    (directory/'selection-database.tsv.gz').write_bytes(gzip.compress(database_rows.encode(),compresslevel=3))
    evidence = reconcile([ledger_bytes],database_rows)
    summary = evidence['summary']
    # A failed sections read has no database outcome. HTTP attempt accounting retains it.
    summary['unexpected_mutation_responses'] = sum(
        row['method'] in ('POST', 'DELETE') for row in evidence['unexpected'])
    with gzip.open(directory/'selection-reconciliation.json.gz','wt') as output:
        json.dump(evidence,output)
    scenario = scenario_checks(evidence)
    scenario['observers_with_enrollments'] = counts['observers_with_enrollments']
    passed = (scenario['planned_enrollments'] and not counts['observers_with_enrollments']
              and scenario['students_with_all_choices']==REGISTERING
              and not any(violations.values()) and counts['durability'] and counts['withdrawn']==0
              and counts['shared_lecture_over_capacity']==counts['ownership_violations']==counts['schedule_conflicts']==0
              and counts['ledger']==counts['active']==counts['audit']==counts['durable']==PLANNED
              and summary['intents']==summary['durable_operations']==PLANNED and not summary['missing_mutation_responses']
              and not summary['unobserved_durable'] and not summary['inconsistent'] and not summary['unexpected_mutation_responses']
              and queue.get('passed') is True and queue['counters'].get('portal_memory_confirmed_total')==PLANNED)
    verified = dict(passed=passed, counts=counts, violations=violations, reconciliation=summary, scenario=scenario)
    save_json(directory/'selection-sql-gate.json',verified)
    return verified
