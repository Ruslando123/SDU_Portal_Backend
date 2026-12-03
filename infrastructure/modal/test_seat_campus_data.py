import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from seat_campus_data import campus_event, load_campus


def enrollment(actor=189, section=48, wave=3):
    serial = actor * 1000 + 12 + 2 * wave
    episode = '54efd44a-620a-4527-97ff-60f0a1c3fb67'
    return dict(operation='ENROLL', consistent=True, disposition='acknowledged', attempts=[dict(
        principal=f'81000000-0000-4000-8000-{actor:012d}', trace=f'20000000-0000-4000-8000-{serial:012d}',
        started_ms=1_000_000 + 782_890,
        response=dict(status=201, outcome='success', unexpected=False, code='ENROLLED', enrollment=episode,
                      ended_ms=1_000_000 + 782_907))], durable=dict(target=f'92000000-0000-4000-8000-{section:012d}',
        state='COMPLETED', status=201, code='ENROLLED', final_enrollment_state='ACTIVE', commit_ms=1_782_990,
        enrollment=episode))


class CampusSeatEvidenceTest(unittest.TestCase):
    def test_uses_client_response_time_and_separate_post_run_sql_proof(self):
        self.assertEqual(campus_event(enrollment(), 1_000_000), (47, [189, 782_890, 782_907]))

    def test_rejects_wrong_assigned_group_observers_wrong_trace_or_missing_ack(self):
        for operation in (enrollment(section=47), enrollment(actor=200), enrollment(wave=2)):
            with self.assertRaises(ValueError):
                campus_event(operation, 1_000_000)
        operation = enrollment()
        operation['attempts'][0]['response']['status'] = 503
        with self.assertRaises(ValueError):
            campus_event(operation, 1_000_000)

    def test_rejects_later_withdrawal_or_unknown_database_outcome(self):
        for field, value in [('final_enrollment_state', 'WITHDRAWN'), ('commit_ms', None), ('enrollment', '-')]:
            with self.subTest(field=field):
                operation = enrollment()
                operation['durable'][field] = value
                with self.assertRaises(ValueError):
                    campus_event(operation, 1_000_000)

    def test_incomplete_report_cannot_produce_seat_data(self):
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            (directory/'report.json').write_text(json.dumps({'id': directory.name, 'status': 'running'}))
            with self.assertRaisesRegex(ValueError, 'completed, passing'):
                load_campus(directory)
