import unittest

from student_fixture import HOT_SECTION, principal, scenario_checks, section


def enrollment(actor, target, episode, state='ACTIVE', code='ENROLLED'):
    return {'consistent':True, 'disposition':'acknowledged', 'operation':'ENROLL',
            'attempts':[{'principal':principal(actor)}],
            'durable':{'target':target,'code':code,'enrollment':episode,'final_enrollment_state':state}}


def background(actor, switch=False):
    ops = [enrollment(actor,section(actor,slot),f'{actor}_{slot}',
                      'WITHDRAWN' if switch and slot==1 else 'ACTIVE') for slot in range(3)]
    if switch:
        episode=ops[1]['durable']['enrollment']
        ops.append({'consistent':True,'disposition':'acknowledged','operation':'WITHDRAW',
                    'attempts':[{'principal':principal(actor)}],
                    'durable':{'target':episode,'code':'WITHDRAWN','enrollment':episode,'final_enrollment_state':'WITHDRAWN'}})
    return ops


class StudentFixtureTest(unittest.TestCase):
    def test_total_seats_are_not_a_substitute_for_exact_owner_choices(self):
        operations=background(1)+background(2)
        self.assertTrue(scenario_checks('selection',2,{'operations':operations})['planned_enrollments'])
        operations[2]['durable']['target']=section(2,2)
        gate=scenario_checks('selection',2,{'operations':operations})
        self.assertFalse(gate['planned_enrollments'])
        self.assertFalse(gate['no_unexpected_decisions'])

    def test_switch_must_withdraw_the_original_own_episode(self):
        operations=background(1,True)+background(2,True)
        self.assertTrue(scenario_checks('switch',2,{'operations':operations})['planned_withdrawals'])
        for index,foreign in ((3,'2_1'),(7,'1_1')):
            operations[index]['durable'].update(target=foreign,enrollment=foreign)
        self.assertFalse(scenario_checks('switch',2,{'operations':operations})['planned_withdrawals'])

    def test_hot_capacity_counts_once_per_distinct_eligible_contender(self):
        winners=[enrollment(actor,HOT_SECTION,str(actor)) for actor in range(7501,7601)]
        denied=[enrollment(actor,HOT_SECTION,r'\N',r'\N','SECTION_FULL') for actor in range(7601,8001)]
        operations=background(1)+winners+denied
        gate=scenario_checks('popular-5s',1,{'operations':operations})
        self.assertEqual((103,503,True,True),(gate['expected_active'],gate['expected_durable'],
                         gate['distinct_hot_actors'],gate['exact_hot_outcomes']))
        operations[-1]['attempts'][0]['principal']=principal(7999)
        self.assertFalse(scenario_checks('popular-5s',1,{'operations':operations})['distinct_hot_actors'])

    def test_full_population_contenders_also_receive_all_regular_choices(self):
        regular = [op for actor in range(1,8001) for op in background(actor)]
        hot = [enrollment(actor,HOT_SECTION,str(actor)) for actor in range(7501,7601)]
        hot += [enrollment(actor,HOT_SECTION,r'\N',r'\N','SECTION_FULL') for actor in range(7601,8001)]
        evidence = {'operations': regular + hot}
        gate = scenario_checks('population-5s',8000,evidence)
        self.assertTrue(all(value for value in gate.values() if isinstance(value,bool)))
        self.assertEqual((24100,24500,7500,500),
                         (gate['expected_active'],gate['expected_durable'],gate['regular_students_with_all_choices'],
                          gate['contenders_with_all_regular_choices']))
        regular[0]['durable']['final_enrollment_state'] = 'WITHDRAWN'
        regular[-1]['disposition'] = 'committed_without_ack'
        gate = scenario_checks('population-5s',8000,evidence)
        self.assertFalse(gate['all_students_received_planned_choices'])
        self.assertFalse(gate['no_unexpected_decisions'])
        self.assertEqual((7499,499),
                         (gate['regular_students_with_all_choices'],gate['contenders_with_all_regular_choices']))
        with self.assertRaises(ValueError):
            scenario_checks('population-5s',7500,evidence)

    def test_nonmutating_opening_and_incomplete_delivery(self):
        self.assertEqual(0,scenario_checks('login-opening',1000,{'operations':[]})['expected_durable'])
        operations=background(1)
        operations[0]['disposition']='committed_without_ack'
        self.assertFalse(scenario_checks('selection',1,{'operations':operations})['no_unexpected_decisions'])
        with self.assertRaises(ValueError):
            scenario_checks('popular-5s',7501,{'operations':[]})
