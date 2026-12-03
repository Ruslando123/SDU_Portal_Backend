from collections import Counter
import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from campus_fixture import ACTORS, CHOICES, COHORTS, PLANNED, REGISTERING, VIOLATIONS, cohort, reconcile_fixture, scenario_checks, section
from student_fixture import principal


def enrollment(actor, target):
    return dict(consistent=True, disposition='acknowledged', operation='ENROLL',
                attempts=[dict(principal=principal(actor))],
                durable=dict(target=target,code='ENROLLED',final_enrollment_state='ACTIVE'))


class CampusFixtureTest(unittest.TestCase):
    def test_every_cohort_has_five_subjects_and_enough_physical_seats(self):
        actors = range(1,ACTORS+1)
        sizes = Counter(cohort(a) for a in actors)
        self.assertEqual((COHORTS,ACTORS,333,334),(len(sizes),sum(sizes.values()),min(sizes.values()),max(sizes.values())))
        groups, lectures = Counter(), Counter()
        for actor in actors:
            if actor%20==0:
                continue
            for c in range(CHOICES):
                bundle = int(section(actor,c)[-12:])-1
                subject, practice = divmod(bundle,12)
                self.assertEqual(subject//CHOICES,cohort(actor))
                self.assertEqual(subject%CHOICES,c)
                streams = 2 if (subject+1)%2 else 3
                groups[bundle] += 1
                lectures[subject, practice//(12//streams)] += 1
        self.assertEqual((1440,300,PLANNED),(len(groups),len(lectures),sum(groups.values())))
        self.assertLessEqual(max(groups.values()),30)
        for (subject,_),count in lectures.items():
            self.assertLessEqual(count,180 if (subject+1)%2 else 120)

    def test_complete_selection_and_reassigned_or_unacknowledged_seat(self):
        operations = [enrollment(a,section(a,c)) for a in range(1,ACTORS+1) if a%20 for c in range(CHOICES)]
        gate = scenario_checks({'operations':operations})
        self.assertTrue(gate['planned_enrollments'])
        self.assertEqual((REGISTERING,0,COHORTS),(gate['students_with_all_choices'],gate['observers_with_enrollments'],len(gate['cohorts'])))
        self.assertEqual(PLANNED,sum(row['confirmed_enrollments'] for row in gate['cohorts']))
        operations[0]['attempts'][0]['principal'] = principal(20)
        operations[-1]['disposition'] = 'committed_without_ack'
        failed = scenario_checks({'operations':operations})
        self.assertFalse(failed['planned_enrollments'])
        self.assertEqual(1,failed['observers_with_enrollments'])
        self.assertEqual(REGISTERING-2,failed['students_with_all_choices'])

    def test_duplicate_choice_cannot_replace_a_missing_section(self):
        operations=[enrollment(1,section(1,c)) for c in [0,0,2,3,4]]
        failed=scenario_checks({'operations':operations})
        self.assertFalse(failed['planned_enrollments'])
        self.assertEqual(0,failed['students_with_all_choices'])

    def test_read_timeout_is_retained_and_only_acknowledged_planned_writes_pass_sql(self):
        actor = principal(1)
        target = section(1, 0)
        read_trace = '20000000-0000-4000-8000-000000001011'
        write_trace = '20000000-0000-4000-8000-000000001012'
        key = '72000000-0000-4000-8000-000000001012'
        episode = 'a0000000-0000-4000-8000-000000000001'
        read = f'SDU_RESULT {read_trace} sections 0 timeout unattributed 1000 5000 - - 1 -'
        start = f'SDU_START {write_trace} enroll {key} 1 {actor} {target} 5300'
        success = f'SDU_RESULT {write_trace} enroll 201 success backend 5300 5310 ENROLLED {write_trace} 0 {episode}'
        timeout = f'SDU_RESULT {write_trace} enroll 0 timeout unattributed 5300 9300 - - 1 -'
        row = '\t'.join([actor, 'ENROLL', key, target, 'b0000000-0000-4000-8000-000000000001',
                         'COMPLETED', '201', 'ENROLLED', write_trace, episode, 'ACTIVE', '1', '5309', '5301'])
        for label, writes, database_rows, passed, unexpected_writes in (
            ('read recovered, write acknowledged', [start, success], row, True, 0),
            ('write never sent', [], '', False, 0),
            ('committed write without acknowledgement', [start, timeout], row, False, 1),
            ('acknowledgement without durable row', [start, success], '', False, 0),
        ):
            with self.subTest(label):
                committed = int(bool(database_rows))
                counts = dict(active=committed, durable=committed, ledger=committed, audit=committed, withdrawn=0,
                              durability=True, shared_lecture_over_capacity=0, ownership_violations=0,
                              schedule_conflicts=0, observers_with_enrollments=0)
                queue = dict(passed=True, counters={'portal_memory_confirmed_total': committed})
                ledger = gzip.compress('\n'.join([read, *writes]).encode('ascii'))
                with (TemporaryDirectory() as temp,
                      patch.multiple('campus_fixture', ACTORS=1, REGISTERING=1, CHOICES=1, COHORTS=1, PLANNED=1),
                      patch('campus_fixture.query', side_effect=['\n'.join('0' for _ in VIOLATIONS), json.dumps(counts)]),
                      patch('campus_fixture.export_operations', return_value=database_rows)):
                    gate = reconcile_fixture(None, None, ledger, Path(temp), queue)
                    with gzip.open(Path(temp)/'selection-reconciliation.json.gz', 'rt') as handle:
                        evidence = json.load(handle)
                self.assertEqual(passed, gate['passed'])
                self.assertEqual(unexpected_writes, gate['reconciliation']['unexpected_mutation_responses'])
                self.assertEqual(unexpected_writes + 1, gate['reconciliation']['unexpected'])
                self.assertEqual(read_trace, evidence['unexpected'][0]['trace'])
