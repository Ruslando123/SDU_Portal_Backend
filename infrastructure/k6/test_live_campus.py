"""Run the real k6 program against a small loopback HTTP contract double."""
from collections import Counter
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import unittest
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4


HERE = Path(__file__).resolve().parent
K6 = os.environ.get('K6_BIN') or shutil.which('k6') or HERE.parent / '.local/benchmark/tools/k6/k6'
PASSWORD = 'loopback-http-test-only'


def fixture():
    hot_course, hot_section = str(uuid4()), str(uuid4())
    actors = []
    for i in range(4):
        choices = [dict(course=str(uuid4()), section=str(uuid4()), hot=False) for _ in range(5)]
        if i < 2:
            choices[0] = dict(course=hot_course, section=hot_section, hot=True)
        actors.append(dict(login=f'live-student-{i+1:05}', student=str(uuid4()), principal=str(uuid4()), choices=choices))
    return dict(students=4, subjectsPerStudent=5, faculties=2, durationSeconds=8, termId=str(uuid4()),
                popularSubjects=1, hotContenders=2, hotSeats=1, actors=actors)


def run_contract(fail_read=False):
    plan = fixture()
    sessions, mutations, held, wire = {}, {}, {}, []
    by_login = {a['login']: a for a in plan['actors']}
    sections = {c['course']: c['section'] for a in plan['actors'] for c in a['choices']}
    hot_section = plan['actors'][0]['choices'][0]['section']

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def answer(self, status, obj, cookie=None):
            data = json.dumps(obj).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            if cookie:
                self.send_header('Set-Cookie', f'SESSION={cookie}; Path=/; HttpOnly')
            self.end_headers()
            self.wfile.write(data)

        def dispatch(self):
            endpoint = urlsplit(self.path).path
            trace = self.headers['X-Correlation-Id']
            UUID(trace)
            jar = SimpleCookie(self.headers.get('Cookie', ''))
            cookie = jar['SESSION'].value if 'SESSION' in jar else None
            login = sessions.get(cookie)
            wire.append((self.command, endpoint, login, trace))
            if endpoint.endswith('/auth/csrf'):
                if not cookie:
                    cookie = str(uuid4())
                    sessions[cookie] = None
                return self.answer(200, dict(headerName='X-CSRF-TOKEN', token=cookie), cookie)
            if endpoint.endswith('/auth/login'):
                form = parse_qs(self.rfile.read(int(self.headers['Content-Length'])).decode())
                login = form['username'][0]
                if not cookie or self.headers['X-CSRF-TOKEN'] != cookie or form['password'][0] != PASSWORD or login not in by_login:
                    return self.answer(403, {})
                sessions.pop(cookie)
                cookie = str(uuid4())
                sessions[cookie] = login
            if not login:
                return self.answer(401, {})
            actor = by_login[login]
            if endpoint.endswith(('/me', '/login')):
                return self.answer(200, dict(studentId=actor['student'], principalId=actor['principal'], role='STUDENT'), cookie)
            if endpoint.endswith('/courses'):
                return self.answer(200, dict(items=[{'id': course} for course in sections]))
            if endpoint.endswith('/sections'):
                course = endpoint.split('/')[-2]
                if fail_read and login == plan['actors'][0]['login'] and course == actor['choices'][2]['course']:
                    return self.answer(503, dict(code='TEMPORARILY_UNAVAILABLE'))
                return self.answer(200, dict(sections=[dict(id=sections[course])]))
            if endpoint.endswith('/enrollments'):
                section = endpoint.split('/')[-2]
                key = self.headers['Idempotency-Key']
                UUID(key)
                if not key or key in mutations or self.headers['X-CSRF-TOKEN'] != cookie:
                    return self.answer(403, {})
                if section == hot_section and any(v['section'] == section for v in held.values()):
                    mutations[key] = ('full', section)
                    return self.answer(409, dict(code='SECTION_FULL', correlationId=trace))
                enrollment = str(uuid4())
                held[enrollment] = dict(login=login, section=section)
                mutations[key] = ('enrolled', section)
                return self.answer(201, dict(code='ENROLLED', status='ACTIVE', sectionId=section,
                                              termId=plan['termId'], enrollmentId=enrollment, correlationId=trace))
            if endpoint.endswith('/me/schedule'):
                items = [dict(sectionId=v['section']) for v in held.values() if v['login'] == login]
                return self.answer(200, dict(termId=plan['termId'], credits=3*len(items), enrollments=items))
            self.answer(404, {})

        do_GET = do_POST = dispatch

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server, tempfile.TemporaryDirectory() as directory:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        folder = Path(directory)
        (folder / 'plan.json').write_text(json.dumps(plan))
        result = subprocess.run([str(K6), 'run', '--quiet', '--out', 'json=' + str(folder / 'points.json'),
                                 str(HERE / 'live-campus.js')],
                                cwd=folder, capture_output=True, text=True, timeout=30,
                                env={**os.environ, 'K6_NO_USAGE_REPORT':'true', 'K6_NO_COLOR':'true',
                                     'SDU_ORIGIN':f'http://127.0.0.1:{server.server_port}',
                                     'LIVE_PLAN':str(folder / 'plan.json'), 'SDU_STUDENT_PASSWORD':PASSWORD,
                                     'NO_PROXY':'127.0.0.1', 'no_proxy':'127.0.0.1'})
        server.shutdown()
        if not (folder / 'points.json').exists():
            raise AssertionError(result.stderr)
        points = [json.loads(row) for row in (folder / 'points.json').read_text().splitlines()]
    totals = Counter()
    ledger = {}
    for point in points:
        if point['type'] != 'Point':
            continue
        metric, value = point['metric'], point['data']
        if metric.startswith('campus_live_'):
            totals[metric.removeprefix('campus_live_')] += value['value']
        if metric == 'campus_live_decision':
            t = value['tags']
            assert 'enrollment' not in t or t['enrollment'] in held
            assert t['section'] in {c['section'] for c in plan['actors'][int(t['actor'])-1]['choices']}
            ledger[t['key']] = (t['outcome'], t['section'])
    return result, totals, ledger, mutations, wire


@unittest.skipUnless(shutil.which(str(K6)), 'Install the pinned k6 binary or set K6_BIN')
class RealK6Contract(unittest.TestCase):
    def test_overlapping_students_and_expected_full(self):
        result, totals, ledger, expected, wire = run_contract()
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertEqual(totals['http_started'], 67)
        self.assertEqual(totals['http_completed'], len(wire))
        self.assertEqual(len(wire), len({r[3] for r in wire}))
        self.assertEqual([totals[k] for k in ['login','entered','enrolled','full','errors','finished']], [4,4,19,1,0,4])
        self.assertEqual(ledger, expected)
        self.assertLess(next(i for i,r in enumerate(wire) if r[1].endswith('/enrollments')),
                        max(i for i,r in enumerate(wire) if r[1].endswith('/auth/login')))
        paths = [r[1] for r in wire if r[2] == 'live-student-00002']
        self.assertLess(paths.index('/api/v1/me/schedule'), next(i for i,v in enumerate(paths) if v.endswith('/enrollments')))
        self.assertEqual(sum(r[1] == '/api/v1/courses' and r[2] == 'live-student-00003' for r in wire), 2)

    def test_failed_section_lookup_does_not_create_enrollment_or_finish_journey(self):
        result, totals, ledger, expected, wire = run_contract(fail_read=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual([totals[k] for k in ['http_started','http_completed','decision','errors','finished']], [66,66,19,1,3])
        self.assertEqual(ledger, expected)
        self.assertEqual(len(wire), 66)


if __name__ == '__main__':
    unittest.main()
