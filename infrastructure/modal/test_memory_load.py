"""Pure local safety checks. Never creates Modal resources."""
import unittest
import gzip
import tempfile
import json
from pathlib import Path
from evidence_transport import checkpoint_worker, read_worker_artifact
from unittest.mock import patch
from memory_load_benchmark import CASE, cost_plan, projector_configuration, verify_projector
from memory_load_evidence import batch_measurements, capture_backend_samples, projection_stability, measurement_gate, require_dropped_count

class MemoryLoadSafety(unittest.TestCase):
    def test_backend_sample_transfer_extends_evidence_without_replacing_it_on_failure(self):
        original = b'T\t100\nM\tportal_memory_pending 7\n'
        extended = original + b'T\t105\nM\tportal_memory_pending 9\n'
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            path = directory/'samples.tsv'
            def capture(body, since=100, announced=None):
                blob = gzip.compress(body)
                sizes = f'{len(body) if announced is None else announced} {len(blob)}'
                with patch('memory_load_evidence.execute', return_value=(0,sizes,'')), \
                        patch('split_topology.read_binary_export', return_value=blob):
                    return capture_backend_samples(object(),directory,since)
            self.assertEqual(capture(original), original.decode())
            self.assertEqual(capture(extended+b'M\tunfinished',105), extended.decode())
            for body, since, announced in [(b'',0,None),(b'T\t110\n',0,None),
                    (original,100,None),(extended,110,None),(extended,100,len(extended)+1)]:
                with self.assertRaises(ValueError):
                    capture(body,since,announced)
                self.assertEqual(path.read_bytes(),extended)

    def test_only_the_requested_bounded_live_projector_can_run(self):
        for size in [0, 17, True, 1.5]:
            with self.assertRaises(ValueError): projector_configuration(size)
        for size in [1, 8, 16]:
            self.assertEqual(str(size), projector_configuration(size)['PORTAL_WRITE_BEHIND_PROJECTOR_BATCH_SIZE'])
        healthy = 'portal_memory_ready 1\nportal_memory_projector_sql 1\n'
        for metrics in [healthy, healthy+'portal_memory_projector_batch_size 1', 'portal_memory_projector_batch_size 8']:
            with self.assertRaises(RuntimeError): verify_projector(metrics, 8)
        verify_projector(healthy+'portal_memory_projector_batch_size 8', 8)

    def test_batch_timings_use_window_deltas_and_keep_missing_data_unknown(self):
        def frame(timestamp, events, batches, sql, cycle):
            return (f'T\t{timestamp}\nM\tportal_memory_projected_total {events}\n'
                    f'M\tportal_memory_projection_batch_seconds_count {batches}\nM\tportal_memory_projection_batch_seconds_sum {sql}\n'
                    f'M\tportal_memory_projection_cycle_seconds_count {batches}\nM\tportal_memory_projection_cycle_seconds_sum {cycle}\n')
        samples = frame(0, 20, 10, 1, 2)+frame(1000, 28, 11, 1.25, 2.50)+frame(2000, 30, 12, 1.5, 3)
        window = dict(window_started_ms=0, window_ended_ms=2000)
        self.assertEqual(dict(acked_events=8, batches=1, mean_events_per_batch=8, mean_projector_ms_per_batch=250,
                              mean_nonempty_cycle_ms_per_batch=500), batch_measurements(samples, window))
        self.assertIsNone(batch_measurements('', window)['mean_projector_ms_per_batch'])

    def test_missing_drop_telemetry_cannot_qualify_a_memory_run(self):
        for value, passed in [(0, True), (1, False), (None, False)]:
            gate = require_dropped_count(dict(passed=True, checks={}), {'dropped_iterations': value})
            self.assertEqual(passed, gate['passed'])
        self.assertFalse(require_dropped_count(dict(passed=False, checks={}), {'dropped_iterations': 0})['passed'])
    def test_fixed_resources_and_cost_include_four_bounded_invocations(self):
        rates=dict(cpu_hour_cost=.0473,mem_gib_hour_cost=.008,cpu_hour_cost_sandbox=.1419,mem_gib_hour_cost_sandbox=.024,egress_gib_cost=.04)
        self.assertAlmostEqual(2.4589688888888888,cost_plan(rates)['estimate_usd'])
        self.assertEqual((2500,24,80,5000),(CASE.vus,CASE.pool_size,CASE.tomcat_threads,CASE.students))
        with self.assertRaises(ValueError): cost_plan({**rates,'cpu_hour_cost_sandbox':10})
    def test_large_private_checkpoint_returns_only_a_small_manifest(self):
        class Volume:
            def commit(self): pass
            def read_file(self, name):
                yield (root/name.lstrip('/')).read_bytes()
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);(root/'warmup').mkdir()
            payload=b'private session evidence' * 100000
            volume=Volume()
            manifest=checkpoint_worker(volume,root/'warmup',lambda:payload)
            self.assertLess(len(json.dumps(manifest)),256)
            self.assertNotIn('private session',json.dumps(manifest))
            self.assertEqual(payload,read_worker_artifact(volume,manifest,prefix='warmup/'))
            with self.assertRaises(FileExistsError): checkpoint_worker(volume,root/'warmup',lambda:payload)

    def test_backlog_growth_cannot_pass_as_throughput(self):
        def samples(growth):
            return ''.join(f'T\t{n*5000}\nM\tportal_memory_pending {growth*n}\nM\tportal_memory_confirmed_total {n*1000}\nM\tportal_memory_projected_total {n*(1000-growth)}\n' for n in range(24))
        metrics=dict(window_started_ms=0,window_ended_ms=120000,duration_seconds=120)
        self.assertTrue(projection_stability(samples(0),metrics)['passed'])
        self.assertFalse(projection_stability(samples(50),metrics)['passed'])
        self.assertFalse(projection_stability('',metrics)['passed'])
    def test_short_measurement_or_http_failure_does_not_pass(self):
        values=dict(duration_seconds=120,window_started_ms=1,window_ended_ms=120001,observed_vus_peak=2500,
                    requests=300000,errors=0,all_unexpected=0,interrupted_iterations=0,dropped_iterations=0,
                    p95_ms=500,p99_ms=700,offered_iterations=228000)
        payload=dict(exit=0,ledger=b'evidence',recovery=dict(pending=0,resolved=0))
        with patch('benchmark_worker.phase_metrics',return_value=values):
            self.assertTrue(measurement_gate(CASE,payload)['passed'])
            values['all_unexpected']=1
            self.assertFalse(measurement_gate(CASE,payload)['passed'])
            values['all_unexpected']=0;values['duration_seconds']=30
            self.assertFalse(measurement_gate(CASE,payload)['passed'])
if __name__=='__main__': unittest.main()
