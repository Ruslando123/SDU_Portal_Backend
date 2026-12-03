import gzip
import json
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from campus_gateway_diagnostics import capture_section_reads, scan_hops, section_attempts


HEADER = 'actor\tslot\tstart_ms\tend_ms\thttp_duration_ms\tstatus\toutcome'
PRIMARY = '20000000-0000-4000-8000-000000189017'
RETRY = '20000000-0000-4000-8000-000000189117'


def table(rows, new=True):
    header = HEADER + ('\tattempt' if new else '')
    return gzip.compress((header+'\n'+'\n'.join(rows)+'\n').encode('ascii'))


class SectionDiagnosticsTests(unittest.TestCase):
    def test_related_successful_retry_is_kept_with_distinct_trace(self):
        result = section_attempts(table([
            '189\t16\t1000\t5000\t4000\t0\ttimeout\t1',
            '189\t16\t5100\t5120\t20\t200\tsuccess\t2',
            '189\t17\t5121\t5131\t10\t201\tsuccess\t1']))
        self.assertEqual(result['failed_attempts'],1)
        self.assertEqual(list(result['attempts']),[PRIMARY,RETRY])
        self.assertEqual(result['attempts'][RETRY]['outcome'],'success')
        self.assertEqual(result['attempts'][RETRY]['selection'],'failed_lookup')

    def test_old_trace_and_coverage_controls(self):
        result = section_attempts(table(['189\t16\t1000\t1010\t10\t200\tsuccess'],new=False))
        self.assertEqual(result['failed_attempts'],0)
        self.assertEqual(result['attempts'][PRIMARY]['selection'],'historical_control')

    def test_bounded_failed_sample_and_unknown_outcome(self):
        rows = [f'{i}\t16\t1000\t5000\t4000\t0\ttimeout\t1' for i in range(1,51)]
        result = section_attempts(table(rows))
        self.assertEqual(result['failed_attempts'],50)
        self.assertEqual(result['retained_failed_attempts'],32)
        with self.assertRaises(ValueError):
            section_attempts(table(['189\t16\t1000\t5000\t4000\t0\tpassword=secret\t1']))

    def test_exact_hops_only_and_no_unsanitized_text(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            (base/'gateway.log').write_text(f'2026/11/27 09:10:11 trace {PRIMARY} ingress 0 accepted 1795767011000\n'
              f'2026/11/27 09:10:11 trace {PRIMARY} backend 200 headers 1795767011020\n'
              f'2026/11/27 09:10:11 trace {PRIMARY} gateway 200 body 1795767011021\n'
              f'2026/11/27 09:10:11 trace {RETRY} gateway 502 canceled 1795767011022\n'
              'unrelated log password=secret\n')
            (base/'haproxy.log').write_text(f'sdu_haproxy {PRIMARY} 200 ---- 0 0 1 18 20 0 0 0\n'
                                           f'sdu_haproxy {RETRY} 503 sC-- 1 0 -1 -1 2001 0 0 0\n')
            result = scan_hops([PRIMARY],directory,32768)
            self.assertTrue(all(r['complete'] for r in result['sources'].values()))
            self.assertEqual(result['hops'][PRIMARY]['haproxy'][0]['response_headers_ms'],18)
            self.assertEqual([event['reason'] for event in result['hops'][PRIMARY]['gateway']],['accepted','headers','body'])
            self.assertNotIn(RETRY,json.dumps(result))
            self.assertNotIn('secret',json.dumps(result))

    def test_incomplete_scan_and_missing_file_explain_absence(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory)/'haproxy.log').write_text(f'sdu_haproxy {PRIMARY} 200 ---- 0 0 0 2 3 0 0 0\n')
            result = scan_hops([PRIMARY],directory,15)
            self.assertFalse(result['sources']['gateway']['complete'])
            self.assertFalse(result['sources']['haproxy']['complete'])
            self.assertEqual(result['sources']['haproxy']['reason'],'snapshot_exceeds_limit')
            self.assertEqual(result['hops'][PRIMARY],dict(gateway=[],haproxy=[]))

    def test_collector_executes_its_standalone_scan(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory)/'gateway.log').write_text(
                f'2026/11/27 09:10:11 trace {PRIMARY} gateway 200 body 1795767011021\n')
            (Path(directory)/'haproxy.log').write_text(f'sdu_haproxy {PRIMARY} 200 ---- 0 0 0 2 3 0 0 0\n')
            class Sandbox:
                def exec(self, interpreter, flag, code, identifiers, timeout):
                    code = code.replace("'/tmp/sdu-cloud'", repr(directory))
                    result = subprocess.run([sys.executable, flag, code, identifiers], capture_output=True,
                                            check=True, text=True, timeout=timeout)
                    class Process:
                        stdout = io.StringIO(result.stdout)
                        def wait(self):
                            return result.returncode
                    return Process()
            event = table(['189\t16\t1000\t5000\t4000\t0\ttimeout\t1'])
            output = capture_section_reads(Sandbox(),event)
            self.assertEqual(output['capture_status'],'complete_scan')
            self.assertEqual(output['coverage']['haproxy']['matched_attempts'],1)
            self.assertEqual(output['attempts'][PRIMARY]['haproxy'][0]['status'],200)
            self.assertEqual(output['attempts'][PRIMARY]['status'],0)

    def test_collection_failure_keeps_client_evidence_without_leaking_errors(self):
        class Unavailable:
            def exec(self,*args,**kwargs):
                raise RuntimeError('secret')
        output=capture_section_reads(Unavailable(),table(['189\t16\t1000\t5000\t4000\t0\ttimeout'],new=False))
        self.assertEqual(output['capture_status'],'unavailable')
        self.assertEqual(output['attempts'][PRIMARY]['status'],0)
        self.assertNotIn('secret',json.dumps(output))


if __name__ == '__main__':
    unittest.main()
