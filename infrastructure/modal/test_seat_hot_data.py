import gzip
import unittest

from mixed_evidence import parse_client_ledger
from seat_hot_data import HOT_SECTION, slot_claims


class HotSeatEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.epoch = 1_750_000_000_000
        self.starts = {}
        self.responses = {}
        self.database = []

    def add(self, actor, start, end, status, target=HOT_SECTION):
        trace = f'20000000-0000-4000-8000-{actor * 1000 + 25:012d}'
        key = f'72000000-0000-4000-8000-{actor * 1000 + 25:012d}'
        principal = f'81000000-0000-4000-8000-{actor:012d}'
        episode = f'77000000-0000-4000-8000-{actor:012d}' if status == 201 else '-'
        code = 'ENROLLED' if status == 201 else 'SECTION_FULL'
        outcome = 'success' if status == 201 else 'business_denial'
        s = self.epoch + start
        e = self.epoch + end
        client = f'SDU_START {trace} enroll {key} 1 {principal} {target} {s}\n' + \
                 f'SDU_RESULT {trace} enroll {status} {outcome} backend {s} {e} {code} {trace} 0 {episode}'
        starts, responses = parse_client_ledger(gzip.compress(client.encode('ascii')))
        self.starts.update(starts)
        self.responses.update(responses)
        self.database.append('\t'.join([principal, 'ENROLL', key, target, trace, 'COMPLETED', str(status), code,
                                        trace, episode if status == 201 else r'\N',
                                        'ACTIVE' if status == 201 else r'\N', '456', str(e + 991), str(e + 988)]))
        return trace

    def measured(self):
        return slot_claims(self.starts, self.responses, self.database, self.epoch, 5000)

    def test_client_clock_ties_and_durable_full_denials(self):
        self.add(7504, 392, 407, 201)
        self.add(7503, 401, 407, 201)
        self.add(7502, 4998, 5012, 409)
        self.add(2, 3000, 3033, 201, '92000000-0000-4000-8000-000000000001')
        hot, other = self.measured()
        self.assertEqual(hot, [[7502, 4998, 5012, 409, 'SECTION_FULL'],
                               [7503, 401, 407, 201, 'ENROLLED'], [7504, 392, 407, 201, 'ENROLLED']])
        self.assertEqual(other, [3033])

    def test_missing_ack_or_mismatched_durable_identity_cannot_occupy_a_cell(self):
        trace = self.add(7503, 10, 15, 201)
        good_row = self.database[0]
        for field, wrong in [(0, 'unrelated actor'), (2, 'other key'), (6, '409'),
                             (9, r'\N'), (10, 'WITHDRAWN'), (12, r'\N')]:
            with self.subTest(field=field):
                fields = good_row.split('\t')
                fields[field] = wrong
                self.database = ['\t'.join(fields)]
                with self.assertRaises(ValueError):
                    self.measured()
        for bad_rows in [[], [good_row, good_row]]:
            self.database = bad_rows
            with self.assertRaises(ValueError):
                self.measured()
        self.database = [good_row]
        del self.responses[trace]
        with self.assertRaises(ValueError):
            self.measured()
