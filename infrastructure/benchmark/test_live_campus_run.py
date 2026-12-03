"""Exercise the operator console and sample aggregation without starting a load generator."""
from contextlib import contextmanager
from datetime import datetime, timezone
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import Mock, patch

from live_campus import Console
from live_campus_run import DEFAULTS, LiveRun, Samples, validate


class ConfigTest(unittest.TestCase):
    def test_prepared_and_boundary_configurations(self):
        for cfg in [DEFAULTS, dict(students=1, faculties=1, durationMinutes=1, popularSubjects=0,
                                    contendersPerSubject=1, seatsPerSection=1),
                    dict(students=8000, faculties=24, durationMinutes=60, popularSubjects=5,
                         contendersPerSubject=1600, seatsPerSection=100)]:
            with self.subTest(cfg=cfg):
                copy = validate(cfg)
                self.assertEqual(copy, cfg)
                self.assertIsNot(copy, cfg)

    def test_invalid_dimensions_and_extra_settings(self):
        cases = [dict(students=True), dict(students=8001), dict(students=0), dict(faculties=41),
                 dict(durationMinutes='1'), dict(durationMinutes=61), dict(popularSubjects=6),
                 dict(seatsPerSection=0), dict(contendersPerSubject=41),
                 dict(popularSubjects=2, contendersPerSubject=21), dict(origin='elsewhere')]
        for patch_values in cases:
            with self.subTest(patch_values=patch_values), self.assertRaises(ValueError):
                validate(dict(DEFAULTS, **patch_values))
        with self.assertRaises(ValueError):
            validate({k:v for k,v in DEFAULTS.items() if k != 'durationMinutes'})


class SamplesTest(unittest.TestCase):
    def test_event_times_bin_across_time_zones_and_out_of_order_arrivals(self):
        data = Samples()
        self.assertEqual(data.chart(True), [])
        data.add('untracked', {})
        events = [
            ('http_started', '2026-11-27T12:00:03.200000000+05:00', 1),
            ('entered', '2026-11-27T01:30:00.479-05:30', 1),
            ('http_started', '2026-11-27T07:00:00.999999999Z', 2),
            ('enrolled', '2026-11-27T07:00:03Z', 2),
            ('full', '2026-11-27T07:00:03.001Z', 1),
            ('errors', '2026-11-27T07:00:01Z', 1),
            ('http_completed', '2026-11-27T07:00:03.999Z', 3),
        ]
        for metric, at, value in events:
            data.add('campus_live_' + metric, {'time':at, 'value':value})
        start = int(datetime(2026,11,27,7,tzinfo=timezone.utc).timestamp())
        self.assertEqual((data.first, data.last), (start, start+3))
        self.assertEqual([data.totals[k] for k in ['http','responses','entries','enrollments','denials','errors']], [3,3,1,2,1,1])
        chart = data.chart(False)
        self.assertEqual([b['second'] for b in chart], [0,1,2,3])
        self.assertEqual([b['http'] for b in chart], [2,0,0,1])
        self.assertEqual([b['entries'] for b in chart], [1,0,0,0])
        self.assertEqual([b['enrollments'] for b in chart], [0,0,0,2])
        self.assertEqual([b['denials'] for b in chart], [0,0,0,1])
        self.assertEqual([b['errors'] for b in chart], [0,1,0,0])
        with patch('live_campus_run.time.time', return_value=start+5):
            self.assertEqual([b['http'] for b in data.chart(True)], [2,0,0,1,0,0])
            self.assertEqual(data.chart(False), chart)

    def test_invalid_samples_leave_dashboard_unchanged(self):
        data = Samples()
        for value in [-1, False, 1.25, '1']:
            with self.subTest(value=value), self.assertRaises(ValueError):
                data.add('campus_live_enrolled', {'time':'2026-11-27T07:00:00Z', 'value':value})
        self.assertEqual(data.chart(False), [])
        self.assertEqual(data.totals['enrollments'], 0)


class RunLifecycleTest(unittest.TestCase):
    def test_double_start_before_first_worker_finishes_is_rejected(self):
        with TemporaryDirectory() as directory:
            live = LiveRun(directory)
            entered, release = threading.Event(), threading.Event()
            def paused_worker(_):
                entered.set()
                release.wait(5)
            with patch.object(live, 'execute', side_effect=paused_worker):
                first = live.start(DEFAULTS)
                try:
                    self.assertTrue(entered.wait(2))
                    with self.assertRaises(RuntimeError):
                        live.start(DEFAULTS)
                    self.assertEqual(live.snapshot()['runId'], first)
                    self.assertIsNone(live.snapshot()['reportUrl'])
                    live.stop()
                    with self.assertRaises(RuntimeError):
                        live.start(DEFAULTS)
                    self.assertTrue(live.stop_event.is_set())
                    self.assertEqual([p.name for p in live.root.iterdir()], [first])
                finally:
                    release.set()
                    live.thread.join(3)
                self.assertFalse(live.thread.is_alive())


RUN_ID = '20261127T070000Z-a81d3230'


@contextmanager
def console():
    with TemporaryDirectory() as directory, ThreadingHTTPServer(('127.0.0.1', 0), Console) as server:
        live = Mock(root=Path(directory))
        live.snapshot.return_value = {'status':'idle'}
        live.start.return_value = RUN_ID
        host = '127.0.0.1:' + str(server.server_port)
        server.allowed_hosts = {host, 'localhost:' + str(server.server_port)}
        server.live = live
        thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval':.01}, daemon=True)
        thread.start()
        def request(method, path, *, headers=None, payload=None):
            client = HTTPConnection('127.0.0.1', server.server_port, timeout=2)
            try:
                client.request(method, path, body=payload,
                               headers={'Host':host, **(headers or {})})
                response = client.getresponse()
                return response.status, dict(response.getheaders()), response.read()
            finally:
                client.close()
        try:
            yield live, request, host
        finally:
            server.shutdown()
            thread.join(2)


class OperatorConsoleTest(unittest.TestCase):
    def test_operator_commands_require_loopback_host_same_origin_and_control_headers(self):
        with console() as (live, request, host):
            valid = {'Origin':'http://' + host, 'X-SDU-Live':'1', 'Content-Type':'application/json'}
            for change, absent in [({'Host':'example.invalid'}, None), ({'Origin':'https://example.invalid'}, None),
                                   ({'Origin':'null'}, None), ({}, 'Origin'), ({}, 'X-SDU-Live'),
                                   ({'Content-Type':'text/plain'}, None)]:
                headers = dict(valid, **change)
                if absent:
                    del headers[absent]
                with self.subTest(change=change, absent=absent):
                    status, _, _ = request('POST','/api/start',headers=headers,payload=json.dumps(DEFAULTS))
                    self.assertEqual(status, 403)
            live.start.assert_not_called()
            status, _, body = request('POST','/api/start',headers=valid,payload=json.dumps(DEFAULTS))
            self.assertEqual((status, json.loads(body)), (202, {'runId':RUN_ID}))
            live.start.assert_called_once_with(DEFAULTS)
            status, _, _ = request('POST','/api/stop',headers=valid,payload='{}')
            self.assertEqual(status, 202)
            live.stop.assert_called_once_with()

    def test_command_errors_do_not_start_worker(self):
        with console() as (live, request, host):
            headers = {'Origin':'http://' + host,'X-SDU-Live':'1','Content-Type':'application/json'}
            for body in ['', '{', ' ' * 2050]:
                with self.subTest(len=len(body)):
                    self.assertEqual(request('POST','/api/start',headers=headers,payload=body)[0], 400)
            live.start.assert_not_called()
            live.start.side_effect = RuntimeError('Already running')
            self.assertEqual(request('POST','/api/start',headers=headers,payload=json.dumps(DEFAULTS))[0], 409)

    def test_report_endpoint_exposes_only_the_finished_json_report(self):
        with console() as (live, request, _):
            run = live.root / RUN_ID
            run.mkdir()
            summary = b'{"status":"completed","runId":"example"}'
            (run / 'report.json').write_bytes(summary)
            (run / 'decisions.jsonl').write_text('private evidence')
            (live.root / 'private.txt').write_text('private evidence')
            route = '/api/report/' + RUN_ID
            status, headers, body = request('GET', route)
            self.assertEqual((status, body), (200, summary))
            self.assertIn(RUN_ID, headers['Content-Disposition'])
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
            for path in [route + '/decisions.jsonl', '/api/report/private.txt', '/decisions.jsonl',
                         '/api/report/20261127T070000Z-eeeeeeee', route + '?file=decisions.jsonl']:
                with self.subTest(path=path):
                    status, _, body = request('GET', path)
                    self.assertEqual(status, 404)
                    self.assertNotIn(b'private evidence', body)
            self.assertEqual(request('GET', route, headers={'Host':'example.invalid'})[0], 403)


if __name__ == '__main__':
    unittest.main()
