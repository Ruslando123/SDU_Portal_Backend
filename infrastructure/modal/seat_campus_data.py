"""Build the campus seat map from acknowledged k6 writes and final PostgreSQL rows.

Each section index identifies a zero-based practice group in course/fixture order.
Each [student, startMs, endMs] is an HTTP 201 matched to a committed, active ENROLLED
row. Times are client wall-clock offsets from the start of the 15-minute recording.
The ordering of acknowledgements is suitable for a replay, not a database seat ID.
"""
import gzip
import json
from pathlib import Path

from mixed_evidence import reconcile


MODEL = dict(faculties=6, years=4, subjects_per_student=5, practice_groups=1440,
             group_capacity=30, active_students=8000, registration_students=7600,
             opening_seconds=600, registration_seconds=300, measurement_seconds=900)
GROUPS_PER_SUBJECT = 12
TOTAL = 38_000


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def synthetic_id(value, prefix):
    stem = prefix + '-0000-4000-8000-'
    if not isinstance(value, str) or not value.startswith(stem):
        raise ValueError('Unexpected synthetic identity in seat evidence')
    tail = value[len(stem):]
    if len(tail) != 12 or not tail.isascii() or not tail.isdecimal():
        raise ValueError('Invalid synthetic identity suffix')
    return int(tail)


def campus_event(operation, epoch):
    attempts = operation['attempts']
    if (len(attempts) != 1 or operation['operation'] != 'ENROLL' or not operation['consistent']
            or operation['disposition'] != 'acknowledged' or not operation['durable']):
        raise ValueError('A campus enrollment was not acknowledged and reconciled exactly once')
    attempt = attempts[0]
    response, durable = attempt['response'], operation['durable']
    if (not response or response['status'] != 201 or response['outcome'] != 'success'
            or response['unexpected'] or response['code'] != 'ENROLLED'
            or durable['state'] != 'COMPLETED' or durable['status'] != 201
            or durable['code'] != 'ENROLLED' or durable['final_enrollment_state'] != 'ACTIVE'
            or not durable['commit_ms'] or response['enrollment'] in ('-', r'\N')
            or response['enrollment'] != durable['enrollment']):
        raise ValueError('Campus seat lacks a successful client receipt and an active durable row')
    actor = synthetic_id(attempt['principal'], '81000000')
    section = synthetic_id(durable['target'], '92000000') - 1
    if not 1 <= actor <= MODEL['active_students'] or actor % 20 == 0 or not 0 <= section < MODEL['practice_groups']:
        raise ValueError('Enrollment belongs to an unknown group or ineligible student')
    subject, group = divmod(section, GROUPS_PER_SUBJECT)
    cohort, wave = divmod(subject, MODEL['subjects_per_student'])
    cohorts = MODEL['faculties'] * MODEL['years']
    roster = MODEL['active_students']
    rank = actor - 1 - (cohort * roster + cohorts - 1) // cohorts
    if (actor - 1) * cohorts // roster != cohort or (rank + wave * 5) % GROUPS_PER_SUBJECT != group:
        raise ValueError('Database assignment disagrees with the campus schedule for this student')
    # Campus trace slots 11,13,15,17,19 correspond to the five enrollment POSTs.
    expected_trace = actor * 1000 + 12 + wave * 2
    if synthetic_id(attempt['trace'], '20000000') != expected_trace:
        raise ValueError('Enrollment trace belongs to a different student or wave')
    start = attempt['started_ms'] - epoch
    finish = response['ended_ms'] - epoch
    wave_start = 1000 * MODEL['opening_seconds'] + wave * 60_000
    if not wave_start <= start < wave_start + 60_000 or not start <= finish <= 1000 * MODEL['measurement_seconds']:
        raise ValueError('Enrollment timestamps fall outside their recorded campus window')
    return section, [actor, start, finish]


def load_campus(run_directory):
    directory = Path(run_directory)
    report = read_json(directory / 'report.json')
    spec = report.get('selection') or {}
    if (report.get('id') != directory.name or not report.get('finished_at') or report.get('status') != 'passed'
            or spec.get('profile') != 'campus-opening' or any(spec.get(k) != v for k, v in MODEL.items())
            or (report.get('measure_gate') or {}).get('passed') is not True):
        raise ValueError('Campus seat replay requires a completed, passing campus-opening measurement')
    epoch = report['metrics']['window_started_ms']
    sql = read_json(directory / 'selection-sql-gate.json')
    distribution = read_json(directory / 'campus-student-distribution.json')
    counts = distribution['counts']
    if (not isinstance(epoch, int) or not sql['passed'] or any(sql['violations'].values())
            or any(sql['counts'].get(key) != TOTAL for key in ('active', 'durable', 'audit', 'ledger'))
            or distribution.get('run_id') != report['id'] or distribution.get('passed') is not True
            or counts.get('active_enrollments') != TOTAL
            or counts.get('registrants_with_five_distinct_courses_and_five_active_rows') != MODEL['registration_students']
            or any(counts.get(key) != 0 for key in ('observers_with_enrollments', 'missing_planned_assignments',
                                                      'unexpected_active_assignments', 'roster_identity_mismatches'))):
        raise ValueError('Missing or conflicting final SQL counts for the campus replay')
    with gzip.open(directory / 'final-database.tsv.gz', 'rt', encoding='ascii') as source:
        database = source.read()
    evidence = reconcile([(directory / 'measure-ledger.log.gz').read_bytes()], database)
    summary = evidence['summary']
    if (len(evidence['operations']) != TOTAL or summary['durable_operations'] != TOTAL
            or summary['unexpected'] or summary['unobserved_durable'] or summary['inconsistent']):
        raise ValueError('Campus HTTP ledger and final database do not reconcile')

    sections = [[] for _ in range(MODEL['practice_groups'])]
    assigned = set()
    for operation in evidence['operations']:
        index, row = campus_event(operation, epoch)
        actor_course = row[0], index // GROUPS_PER_SUBJECT
        if actor_course in assigned:
            raise ValueError('Duplicate student/course assignment in seat replay')
        assigned.add(actor_course)
        sections[index].append(row)
    for group in sections:
        if len(group) > MODEL['group_capacity']:
            raise ValueError('Campus section capacity exceeded')
        group.sort(key=lambda event: (event[2], event[0]))
    subject_ids = {synthetic_id(value, '94000000') for value in counts['actor_189']['course_ids']}
    if (counts['actor_189'].get('distinct_courses') != 5
            or {subject + 1 for actor, subject in assigned if actor == 189} != subject_ids):
        raise ValueError('Student 189 assignments disagree with the independent database check')

    return dict(runId=report['id'], passed=True, capacity=MODEL['group_capacity'],
                durationMs=1000 * MODEL['measurement_seconds'], registrationStartMs=1000 * MODEL['opening_seconds'],
                facultyCount=MODEL['faculties'], years=MODEL['years'], subjectsPerCohort=MODEL['subjects_per_student'],
                groupsPerSubject=GROUPS_PER_SUBJECT, students=MODEL['active_students'],
                registrants=MODEL['registration_students'], active=len(assigned), sections=sections)
