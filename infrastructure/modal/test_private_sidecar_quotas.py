import unittest
from types import SimpleNamespace
from unittest.mock import patch

from private_db import verify_shared_sandbox_quotas


class SharedQuotaTest(unittest.TestCase):
    def setUp(self):
        self.db = SimpleNamespace(name='db', object_id='sc-db')
        self.broker = SimpleNamespace(name='broker', object_id='sc-broker')
        self.members = [self.db, self.broker]
        self.parent = SimpleNamespace(object_id='sb-test', _experimental_sidecars=SimpleNamespace(list=lambda:self.members))
        self.children = {'postgres':self.db, 'rabbit':self.broker}
        self.observed = {role:{'cpu/cpu.cfs_quota_us':1600000,'cpu/cpu.cfs_period_us':100000,
                               'memory/memory.limit_in_bytes':17408*1024**2}
                         for role in ('app','postgres','rabbit')}

    def verify(self):
        return verify_shared_sandbox_quotas(self.parent, self.children, self.observed, 16, 17408)

    @patch('private_db.execute', return_value=(0,'0 -1 100000\n',''))
    def test_shared_cap_is_distinct_from_independently_visible_cap(self, probe):
        self.observed['postgres']['cpu/cpu.cfs_quota_us'] = -1
        self.observed['postgres']['visible_logical_cpus'] = 86
        limits = self.verify()
        self.assertEqual(limits['shared_cpu_limit_cores'],16)
        db = limits['sidecars']['postgres']
        self.assertTrue(db['leaf_cpu_unlimited'])
        self.assertIsNone(db['independently_visible_cpu_cap_cores'])
        self.assertEqual(db['visible_cpu_hierarchy'][0]['period_us'],100000)
        self.assertEqual(limits['sidecars']['rabbit']['independently_visible_cpu_cap_cores'],16)
        self.assertEqual(probe.call_count,1)

    @patch('private_db.execute', return_value=(0,'0 max 100000\n1 1600000 100000\n',''))
    def test_visible_ancestor_and_finite_conflicts(self, probe):
        self.observed['postgres'] = {'cpu.max':'max 100000', 'memory.max':17408*1024**2}
        self.assertEqual(self.verify()['sidecars']['postgres']['independently_visible_cpu_cap_cores'],16)
        probe.return_value = (0,'0 max 100000\n1 400000 100000\n','')
        with self.assertRaises(RuntimeError): self.verify()

    def test_wrong_quotas_membership_or_missing_data_fail(self):
        for role, key, value in (('app','cpu/cpu.cfs_quota_us',-1),('rabbit','cpu/cpu.cfs_quota_us',3200000),
                                 ('postgres','cpu/cpu.cfs_quota_us',None),('postgres','memory/memory.limit_in_bytes',1024)):
            with self.subTest(role=role,key=key), patch.dict(self.observed[role],{key:value}):
                with self.assertRaises(RuntimeError): self.verify()
        self.members[0] = SimpleNamespace(name='db',object_id='foreign-sidecar')
        with self.assertRaises(RuntimeError): self.verify()
        self.members.pop()
        with self.assertRaises(RuntimeError): self.verify()


if __name__=='__main__':
    unittest.main()
