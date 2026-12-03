import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from student_selection_benchmark import selection_spec, prerequisites, check_previous, cost_plan, queue_window


class StudentSelectionRunnerTest(unittest.TestCase):
    def test_campus_http_and_seat_model(self):
        spec=selection_spec('campus-opening',8000)
        self.assertEqual(spec['faculties']*spec['years']*spec['subjects_per_student'],spec['subjects'])
        self.assertEqual(spec['registration_students']*spec['subjects_per_student'],spec['planned_enrollments'])
        self.assertEqual(spec['practice_groups']*spec['group_capacity'],43200)
        self.assertEqual(3*spec['fresh_login_students']+2*spec['population'],spec['planned_opening_http'])
        self.assertEqual(2*spec['planned_enrollments']+spec['population'],spec['planned_registration_http'])
        self.assertEqual(spec['planned_total_http'],118000)
        with self.assertRaises(ValueError):
            selection_spec('campus-opening',2000)

    def test_population_counts_contenders_once_and_requires_matching_server(self):
        spec=selection_spec('population-5s',8000)
        self.assertEqual((spec['total_vus'],spec['hot_students'],spec['target_actions_per_second']), (8000,500,1600))
        self.assertTrue(spec['hot_in_active_cohort'])
        self.assertEqual(prerequisites(spec),[('popular-5s',2000)])
        with self.assertRaises(ValueError):
            selection_spec('population-5s',2000)
        with TemporaryDirectory() as tmp:
            root=Path(tmp)
            files={key:'old' for key in ('student_fixture.sql','gateway.go','start-memory-backend.sh',
                                         'start-sandbox.sh','sample-sandbox.sh','student_selection.js')}
            identity=dict(jar_sha256='jar',gateway_sha256='gateway',k6_sha256='k6',files=files)
            path=root/'modal-previous'/'report.json'
            path.parent.mkdir()
            path.write_text(json.dumps(dict(kind='student-selection',id=path.parent.name,qualification_identity=identity,
                status='passed',selection=selection_spec('popular-5s',2000),measure_gate={'passed':True},
                sql_invariants_passed=True,cleanup={'verified':True},evidence_volume_cleanup_verified=True)))
            self.assertEqual(check_previous(root,spec,dict(identity,files={**files,'student_selection.js':'new'})),[path.parent.name])
            with self.assertRaises(ValueError):
                check_previous(root,spec,dict(identity,jar_sha256='different'))

    def test_prerequisites_are_profile_and_build_specific(self):
        with TemporaryDirectory() as temporary:
            root=Path(temporary)
            identity={'jar':'test-A'}
            self.assertEqual(check_previous(root,selection_spec('selection',1000),identity),[])
            target=selection_spec('popular-5s',1000)
            for index,kind in enumerate(('selection','popular-60s')):
                ident=f'modal-test-{index}'
                report={'kind':'student-selection','id':ident,'qualification_identity':identity,'status':'passed',
                        'selection':selection_spec(kind,1000),'measure_gate':{'passed':True},
                        'sql_invariants_passed':True,'cleanup':{'verified':True},'evidence_volume_cleanup_verified':True}
                path=root/ident/'report.json';path.parent.mkdir();path.write_text(json.dumps(report))
            self.assertEqual(check_previous(root,target,identity),['modal-test-0','modal-test-1'])
            with self.assertRaises(ValueError):check_previous(root,target,{'jar':'test-B'})
            report['cleanup']=None
            path.write_text(json.dumps(report))
            with self.assertRaises(ValueError):check_previous(root,target,identity)
        self.assertEqual(prerequisites(selection_spec('selection',4000)),[('selection',2000)])
        with self.assertRaises(ValueError):selection_spec('popular-5s',8000)

    def test_backlog_does_not_substitute_drain_for_window(self):
        metrics={'window_started_ms':0,'window_ended_ms':300000}
        def frames(end):
            return [dict(epoch_ms=ms,prom={'portal_memory_pending':end if ms>=290000 else 0,
                                          'portal_memory_confirmed_total':ms,'portal_memory_projected_total':ms-(end if ms>=290000 else 0)})
                    for ms in range(0,300001,10000)]
        self.assertTrue(queue_window(frames(0),metrics,False,3000)['passed'])
        self.assertFalse(queue_window(frames(1500),metrics,False,3000)['passed'])
        self.assertFalse(queue_window([],metrics,False,3000)['passed'])
        self.assertFalse(queue_window(frames(0)[:2],metrics,False,3000)['passed'])
        self.assertFalse(queue_window([],metrics,True,1)['passed'])

    def test_cost_guard_bounded_even_with_single_generator(self):
        rates={'cpu_hour_cost':.04730,'mem_gib_hour_cost':.008,'cpu_hour_cost_sandbox':.14190,
               'mem_gib_hour_cost_sandbox':.024,'egress_gib_cost':.04}
        plan=cost_plan(rates)
        self.assertLess(plan['estimate_usd'],2.50)
        self.assertEqual(plan['generator_invocations_limit'],1)
        campus=cost_plan(rates,'population-5s')
        self.assertEqual((campus['generator_memory_mib'],campus['generator_seconds_reserved']),(8192,1130))
        self.assertLess(campus['estimate_usd'],2.50)
        plan=cost_plan(rates,'campus-opening')
        self.assertEqual(plan['sandbox_seconds_reserved'],1800)
        self.assertEqual(plan['generator_seconds_reserved'],1500)
        self.assertLess(plan['estimate_usd'],3)
        with self.assertRaises(ValueError):
            cost_plan({**rates,'cpu_hour_cost_sandbox':.8},'campus-opening')
        with self.assertRaises(ValueError):cost_plan({**rates,'egress_gib_cost':2})
