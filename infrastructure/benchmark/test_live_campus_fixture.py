"""The local fixture must retain unique planned assignments and preserve denied seats."""
from collections import Counter
from pathlib import Path
import tempfile
import unittest

from live_campus_fixture import LocalCampus, make_fixture, synthetic_id


def config(students=101, faculties=3, popular=2, contenders=20, seats=3):
    return dict(students=students, faculties=faculties, durationSeconds=60, popularSubjects=popular,
                hotContenders=contenders, hotSeats=seats)


class LocalFixtureTest(unittest.TestCase):
    def test_balanced_faculties_and_disjoint_popular_choices(self):
        plan, seed = make_fixture(config(students=8000,faculties=6,popular=4,contenders=500,seats=100))
        counts, hot, normal = Counter(), Counter(), Counter()
        for actor in plan['actors']:
            counts[actor['faculty']] += 1
            choices = actor['choices']
            self.assertEqual(len({c['course'] for c in choices}), 5)
            self.assertLessEqual(sum(c['hot'] for c in choices), 1)
            for c in choices:
                (hot if c['hot'] else normal)[c['section']] += 1
        self.assertEqual(max(counts.values())-min(counts.values()),1)
        self.assertEqual(sorted(hot.values()),[500]*4)
        self.assertLessEqual(max(normal.values()),30)
        self.assertFalse(hot.keys() & normal.keys())
        self.assertIn('COPY live_sections FROM STDIN;', seed)
        self.assertEqual(len({a['login'] for a in plan['actors']}),8000)

    def test_rejects_more_contenders_than_unique_students(self):
        with self.assertRaises(ValueError):
            make_fixture(config(students=4,faculties=1,popular=2,contenders=3))

    def test_missing_unexpected_or_different_durable_operation_fails(self):
        fixture = LocalCampus(Path(tempfile.gettempdir()), config(1,1,0,0,0))
        fixture.plan, _ = make_fixture(fixture.config)
        actor = fixture.plan['actors'][0]
        tags, db = [], []
        for i, choice in enumerate(actor['choices'],1):
            section, key, enrollment = choice['section'],synthetic_id(12,i),synthetic_id(13,i)
            tags.append(dict(actor='1', section=section, key=key, outcome='enrolled', enrollment=enrollment))
            db.append('\t'.join([key, actor['principal'], section, 'ENROLLED', enrollment, 't']))
        def sql(query, **opts):
            if 'FROM operations.idempotency_records r LEFT' in query:
                return '\n'.join(db)
            if 'BEGIN TRANSACTION ISOLATION LEVEL' in query:
                return '\n'.join(['0']*8)
            return '5|5|5'
        fixture.sql = sql
        self.assertTrue(fixture.verify(tags)['passed'])
        self.assertFalse(fixture.verify(tags[:-1])['passed'])
        self.assertFalse(fixture.verify(tags+[tags[0]])['passed'])
        wrong = dict(tags[0], enrollment=synthetic_id(13,88))
        self.assertEqual(fixture.verify([wrong,*tags[1:]])['unmatchedOutcomes'],1)
