import unittest

from selection_gateway_overlap import population_overlap


class PopulationOverlapTest(unittest.TestCase):
    @staticmethod
    def trace(actor, step, event, code, stamp):
        serial = actor * 1000 + step
        return f'test trace 20000000-0000-4000-8000-{serial:012d} {event} {code} body {stamp}\n'

    def records(self, span=4980):
        origin = 1800000000000
        for actor in range(1, 5):
            for step in range(1, 4):
                hot = actor in (3, 4) and step == 2
                offset = (actor-3)*span if hot else actor*100
                stamp = origin + step * 10000 + offset
                code = 201 if (actor, step) in ((3, 2),(1, 2)) else 409 if hot else 200
                yield self.trace(actor, step, 'ingress', 0, stamp)
                yield self.trace(actor, step, 'backend', code, stamp + 3)
                yield self.trace(actor, step, 'gateway', code, stamp + 5)

    @staticmethod
    def summarize(events):
        return population_overlap(events, actors=4, steps=3, hot_count=2, hot_step=2, seats=1)

    def test_only_one_action_of_each_contender_is_popular(self):
        result = self.summarize(reversed(list(self.records())))
        self.assertTrue(result['passed'])
        self.assertEqual(result['observed_trace_count'], 12)
        self.assertEqual(result['popular']['status_counts'], {'201':1, '409':1})
        self.assertEqual(result['regular_during_hot_arrivals']['requests'], 2)
        self.assertEqual(result['noncontender_status_counts'], {'201':1, '200':5})
        self.assertEqual(result['noncontender_enrollments_during_hot_arrivals'], 1)
        self.assertEqual(result['regular_outside_hot_arrivals']['requests'], 8)
        self.assertEqual(result['popular']['p95_ms'], 5)

    def test_bad_coverage_and_duplicates_fail_without_discarding_valid_decisions(self):
        events = list(self.records())[3:-1]
        events.append(events[0])
        events.append(self.trace(5, 1, 'ingress', 0, 1800000000000))
        result = self.summarize(events)
        self.assertFalse(result['passed'])
        self.assertFalse(result['complete'])
        self.assertEqual(result['missing_traces'], 1)
        self.assertEqual(result['unmatched_or_invalid'], 2)
        self.assertEqual(result['duplicate_events'], 1)
        self.assertEqual(result['popular']['requests'], 2)

    def test_span_and_ordinary_operation_failures_have_separate_gates(self):
        late = self.summarize(self.records(span=5001))
        self.assertTrue(late['complete'])
        self.assertFalse(late['checks']['arrivals_in_five_seconds'])
        self.assertFalse(late['passed'])
        broken = [line.replace('gateway 201', 'gateway 503') if '000000001002 ' in line else line
                  for line in self.records()]
        result = self.summarize(broken)
        self.assertTrue(result['checks']['exact_hot_statuses'])
        self.assertEqual(result['regular_http_failures'], 1)
        self.assertFalse(result['checks']['other_students_enrolled_during_spike'])
        self.assertFalse(result['passed'])

    def test_missing_popular_work_stays_unmeasured(self):
        result = self.summarize([])
        self.assertIsNone(result['observed_hot_arrival_span_ms'])
        self.assertIsNone(result['popular']['p99_ms'])
        self.assertEqual(result['missing_traces'], 12)
        self.assertFalse(result['passed'])


if __name__ == '__main__':
    unittest.main()
