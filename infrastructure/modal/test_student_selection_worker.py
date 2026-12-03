import unittest
from student_selection_worker import cohort, summarize


class SelectionWorkerTest(unittest.TestCase):
    def test_nonoverlapping_cohorts(self):
        people = cohort('popular-5s',4000)
        self.assertEqual(people[:4000],list(range(1,4001)))
        self.assertEqual(people[4000:],list(range(7501,8001)))
        with self.assertRaises(ValueError): cohort('popular-5s',8000)
        with self.assertRaises(ValueError): cohort('selection',2500)
        self.assertEqual(cohort('population-5s',8000),list(range(1,8001)))
        with self.assertRaises(ValueError): cohort('population-5s',4000)

    def test_population_replaces_one_slot_for_each_contender(self):
        counts = dict(actors=8000,finished=8000,requests=480000,enrolled=24000,withdrawn=0,
                      hot_requests=500,hot_enrolled=100,hot_full=400,read=455500,login=0,refresh=0,
                      skipped=0,overdue=0,unexpected=0)
        metrics = {'selection_'+key:{'values':{'count':n}} for key,n in counts.items()}
        for name in ('selection_latency','selection_latency{cohort:regular}','selection_latency{cohort:popular}'):
            metrics[name] = {'values':{'p(95)':60}}
        metrics.update(selection_epoch={'values':{'value':100}},dropped_iterations={'values':{'count':0}},
                       iterations={'values':{'count':8000}})
        for i in range(10):
            metrics[f'selection_regular_actions{{bucket:{i}}}'] = {'values':{'count':47500 if i==4 else 48000}}
        for i in range(60):
            metrics[f'selection_population_starts{{slot:{i}}}'] = {'values':{'count':8000}}
        def evaluate(): return summarize({'metrics':metrics},0,'population-5s',8000,True)
        observed, gate = evaluate()
        self.assertTrue(gate['passed'],gate)
        self.assertEqual(observed['actions_per_second'],1600)
        self.assertEqual(observed['rps'],1600)
        for name in ('selection_population_starts{slot:24}','selection_requests','selection_read','selection_enrolled'):
            metrics[name]['values']['count'] += 1
            self.assertFalse(evaluate()[1]['passed'],name)
            metrics[name]['values']['count'] -= 1

    def test_exact_hot_outcomes_no_drops_and_regular_pace(self):
        values = dict(actors=1500, finished=1500, requests=60500, enrolled=3000, withdrawn=0,
                      hot_requests=500,hot_enrolled=100,hot_full=400,read=57000,login=0,refresh=0,skipped=0,
                      overdue=0,unexpected=0)
        metrics = {'selection_'+key:{'values':{'count':count}} for key,count in values.items()}
        metrics.update({'selection_epoch':{'values':{'value':100}},
                        'dropped_iterations':{'values':{'count':0}},'iterations':{'values':{'count':1500}}})
        for key in ('selection_latency','selection_latency{cohort:regular}','selection_latency{cohort:popular}'):
            metrics[key]={'values':{'p(95)':60}}
        for index in range(10): metrics['selection_regular_actions{bucket:'+str(index)+'}']={'values':{'count':6000}}
        def evaluate(): return summarize({'metrics':metrics},0,'popular-5s',1000,True)
        observed, gate = evaluate()
        self.assertTrue(gate['passed'],gate)
        self.assertEqual(observed['actions_per_second'],200)
        self.assertGreater(observed['rps'],observed['actions_per_second'])
        for key in ('selection_hot_full','selection_regular_actions{bucket:1}','dropped_iterations','selection_latency{cohort:popular}'):
            original = metrics.pop(key)
            self.assertFalse(evaluate()[1]['passed'],key)
            metrics[key]=original
