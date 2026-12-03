#!/usr/bin/env python3
"""Serve the SDU live k6 operator console on the local machine."""
import argparse
import json
import re
import signal
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from live_campus_run import LiveRun, RUNS


class Console(BaseHTTPRequestHandler):
    server_version = 'SDU-Live'
    def log_message(self, *args):
        pass

    def send_body(self, code, data, content_type, attachment=None):
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; "
                         "style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; "
                         "frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        if attachment:
            self.send_header('Content-Disposition', f'attachment; filename="{attachment}"')
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def answer(self, code, value):
        self.send_body(code, json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode(),
                       'application/json; charset=utf-8')

    def host_ok(self):
        return self.headers.get('Host') in self.server.allowed_hosts

    def do_GET(self):
        if not self.host_ok():
            return self.answer(403, {'error':'Loopback host required.'})
        if self.path == '/':
            page = Path(__file__).with_name('live_campus_ui.html').read_bytes()
            return self.send_body(200, page, 'text/html; charset=utf-8')
        if self.path == '/api/state':
            return self.answer(200, self.server.live.snapshot())
        match = re.fullmatch(r'/api/report/(\d{8}T\d{6}Z-[a-f0-9]{8})', self.path)
        if match:
            report = self.server.live.root / match[1] / 'report.json'
            if report.is_file():
                return self.send_body(200, report.read_bytes(), 'application/json; charset=utf-8',
                                      'sdu-live-' + match[1] + '.json')
        return self.answer(404, {'error':'Not found'})

    def do_POST(self):
        host = self.headers.get('Host')
        if (not self.host_ok() or self.headers.get('Origin') != 'http://' + host
                or self.headers.get('X-SDU-Live') != '1' or
                self.headers.get_content_type() != 'application/json'):
            return self.answer(403, {'error':'Откройте панель на той же локальной странице.'})
        if self.path not in {'/api/start','/api/stop'}:
            return self.answer(404, {'error':'Not found'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 2048:
                raise ValueError('Некорректный размер запроса.')
            body = json.loads(self.rfile.read(length))
            if self.path == '/api/start':
                run_id = self.server.live.start(body)
                self.answer(HTTPStatus.ACCEPTED, {'runId':run_id})
            else:
                self.server.live.stop()
                self.answer(HTTPStatus.ACCEPTED, {})
        except (ValueError, UnicodeError) as error:
            self.answer(400, {'error':str(error)})
        except RuntimeError as error:
            self.answer(409, {'error':str(error)})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=18765)
    args = parser.parse_args()
    live = LiveRun(RUNS)
    with ThreadingHTTPServer(('127.0.0.1', args.port), Console) as server:
        server.live = live
        server.allowed_hosts = {f'{host}:{server.server_port}' for host in ('127.0.0.1','localhost')}
        def stop(signum, frame):
            live.stop()
            threading.Thread(target=server.shutdown, daemon=True).start()
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, stop)
        print(f'SDU live k6 console: http://127.0.0.1:{server.server_port}/', flush=True)
        try:
            server.serve_forever()
        finally:
            live.stop()
            if live.thread:
                live.thread.join()


if __name__ == '__main__':
    main()
