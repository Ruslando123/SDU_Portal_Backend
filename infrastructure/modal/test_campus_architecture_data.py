import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from campus_architecture_data import ROUTES, count_requests, database_activity, load_architecture, read_hops


class ArchitectureEvidenceTest(unittest.TestCase):
    def test_requests_and_responses_use_separate_half_open_buckets(self):
        epoch = 1_000_000
        def row(slot, start, end, outcome='success', attempt=1):
            status = 0 if outcome != 'success' else (201 if slot == 17 else 200)
            return dict(actor='189', slot=str(slot), start_ms=str(epoch + start), end_ms=str(epoch + end),
                        status=str(status), outcome=outcome, attempt=str(attempt))
        data = count_requests([row(16, 100, 1000, 'timeout'), row(16, 1010, 1100, attempt=2),
                               row(17, 1200, 2100)], epoch, 3)
        read, write = ROUTES.index('sections'), ROUTES.index('enroll')
        self.assertEqual([b[read] for b in data['starts']], [1, 1, 0])
        self.assertEqual([b[read] for b in data['finishes']], [0, 2, 0])
        self.assertEqual([b[write] for b in data['starts']], [0, 1, 0])
        self.assertEqual([b[write] for b in data['finishes']], [0, 0, 1])
        self.assertEqual(data['errors'], [0, 1, 0])
        self.assertEqual(data['peak'], {'second': 1, 'requests': 2})
        self.assertEqual(data['example']['read']['status'], 0)
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            count_requests([row(16, 10, 20), row(16, 10, 20)], epoch, 3)

    def test_missing_observation_differs_from_observed_zero_and_timestamps_must_match(self):
        read = dict(startMs=10, endMs=45, status=200)
        with TemporaryDirectory() as temp:
            path = Path(temp)/'gateway.json'
            self.assertIsNone(read_hops(path, 1000, read)['haproxyQueueMs'])
            observation = dict(actor=189, slot=16, attempt=1, status=200, start_ms=1010, end_ms=1045,
                               gateway=[dict(event='backend', reason='headers', timestamp_ms=1033)],
                               haproxy=[dict(status=200, queue_ms=0, response_headers_ms=3, connect_ms=-1)])
            path.write_text(json.dumps(dict(attempts={'20000000-0000-4000-8000-000000189017': observation})))
            result = read_hops(path, 1000, read)
            self.assertEqual(result['gatewayHeadersMs'], 33)
            self.assertEqual(result['haproxyQueueMs'], 0)
            self.assertIsNone(result['gatewayBodyMs'])
            self.assertIsNone(result['haproxyConnectMs'])
            with self.assertRaisesRegex(ValueError, 'disagree'):
                read_hops(path, 1001, read)

    def test_database_counts_enrollments_in_a_batch_and_keeps_out_of_window_rows(self):
        epoch = 1_000_000
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            missing, _ = database_activity(directory, epoch, 3, 4, None)
            self.assertIsNone(missing['pgCommits'])
            with gzip.open(directory/'final-database.tsv.gz', 'wt') as file:
                for i, stamp in enumerate([-10, 1008, 1008, 3001]):
                    correlation = '20000000-0000-4000-8000-000000189018' if i == 1 else f'other-{i}'
                    file.write('\t'.join(['principal', 'ENROLL', 'key', 'target', str(i), 'COMPLETED', '201',
                                         'ENROLLED', correlation, 'episode', 'ACTIVE', 'same-xid', str(epoch + stamp),
                                         str(epoch)]) + '\n')
            activity, proof = database_activity(directory, epoch, 3, 4, None)
            self.assertEqual(activity, dict(pgCommits=[0, 2, 0], commitsBefore=1, commitsAfter=1))
            self.assertIsNone(proof['postgresCommitMs'])

    def test_rejects_a_different_architecture_before_reading_traffic(self):
        with TemporaryDirectory() as temp:
            path = Path(temp)
            report = dict(id=path.name, kind='student-selection', status='passed', finished_at='now',
                          selection=dict(profile='campus-opening'), measure_gate=dict(passed=True),
                          architecture=dict(load_balancer='none'))
            (path/'report.json').write_text(json.dumps(report))
            with self.assertRaisesRegex(ValueError, 'topology'):
                load_architecture(path)
