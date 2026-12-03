"""Run one isolated local k6 campus registration demonstration and collect its real samples."""
import json
import os
import shutil
import signal
import subprocess
import threading
import time
import uuid
from collections import Counter
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUNS = ROOT / 'infrastructure/.local/live-campus/runs'
SCENARIO = ROOT / 'infrastructure/k6/live-campus.js'
DEFAULTS = dict(students=40, faculties=2, durationMinutes=1, popularSubjects=1,
                contendersPerSubject=10, seatsPerSection=4)
ACTIVE = {'preparing', 'running', 'stopping', 'verifying'}
FIELDS = {'campus_live_http_started': 'http', 'campus_live_http_completed': 'responses',
          'campus_live_enrolled': 'enrollments', 'campus_live_entered': 'entries',
          'campus_live_login': 'logins', 'campus_live_full': 'denials',
          'campus_live_errors': 'errors', 'campus_live_finished': 'finished',
          'dropped_iterations': 'dropped'}


def validate(config):
    if not isinstance(config, dict) or config.keys() != DEFAULTS.keys():
        raise ValueError('Проверьте поля формы запуска.')
    for field in DEFAULTS:
        if type(config[field]) is not int:
            raise ValueError('Все параметры должны быть целыми числами.')
    students = config['students']
    bounds = dict(students=(1, 8000), faculties=(1, min(24, students)), durationMinutes=(1, 60),
                  popularSubjects=(0, min(5, students)), contendersPerSubject=(1, students),
                  seatsPerSection=(1, students))
    for field, (lower, upper) in bounds.items():
        if not lower <= config[field] <= upper:
            raise ValueError(f'{field}: допустимо от {lower} до {upper}.')
    if config['popularSubjects'] * config['contendersPerSubject'] > students:
        raise ValueError('Суммарное число претендентов на популярные предметы превышает число студентов.')
    return dict(config)


@lru_cache(maxsize=4096)
def epoch_second(stamp, zone):
    return int(datetime.fromisoformat(stamp + zone).timestamp())


class Samples:
    def __init__(self):
        self.totals = dict.fromkeys(FIELDS.values(), 0)
        self.bins = {}
        self.first = self.last = None

    def add(self, name, point):
        field = FIELDS.get(name)
        if field is None:
            return
        stamp = point['time']
        zone = '+00:00' if stamp.endswith('Z') else stamp[-6:]
        if zone[0] not in '+-' or zone[3] != ':':
            raise ValueError('Invalid k6 timestamp')
        second = epoch_second(stamp[:19], zone)
        value = point['value']
        if isinstance(value, bool) or not isinstance(value, (int, float)) or int(value) != value or value < 0:
            raise ValueError('Invalid k6 counter increment')
        self.first = min(self.first, second) if self.first is not None else second
        self.last = max(self.last, second) if self.last is not None else second
        self.bins.setdefault(second, Counter())[field] += int(value)
        self.totals[field] += int(value)

    def chart(self, in_progress):
        if self.first is None:
            return []
        end = max(self.last, int(time.time())) if in_progress else self.last
        return [dict(second=s-self.first, **{k: self.bins.get(s, {}).get(k, 0)
                    for k in ('http', 'enrollments', 'entries', 'errors', 'denials')})
                for s in range(self.first, end+1)]


def binary():
    local = ROOT / 'infrastructure/.local/benchmark/tools/k6/k6'
    if local.is_file() and os.access(local, os.X_OK):
        return str(local)
    path = shutil.which('k6')
    if not path:
        raise RuntimeError('Установите k6 или используйте infrastructure/benchmark/install-k6.py.')
    return path


def interrupt(process, sig):
    if process and process.poll() is None:
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            pass


class LiveRun:
    def __init__(self, run_dir=RUNS):
        self.root = Path(run_dir)
        self.lock = threading.RLock()
        self.thread = self.process = self.run_id = None
        self.stop_event = threading.Event()
        self.config = dict(DEFAULTS)
        self.status = 'idle'
        self.message = ''
        self.samples = Samples()
        self.verification = self.cleanup = None
        self.code = None
        self.report_ready = False

    def snapshot(self):
        with self.lock:
            series = self.samples.chart(self.status == 'running')
            return dict(runId=self.run_id, status=self.status, message=self.message,
                        config=dict(self.config), elapsedSeconds=series[-1]['second'] if series else 0,
                        series=series, totals=dict(self.samples.totals), verification=self.verification,
                        cleanup=self.cleanup, exitCode=self.code,
                        reportUrl=f'/api/report/{self.run_id}' if self.report_ready else None)

    def start(self, config):
        config = validate(config)
        with self.lock:
            if self.status in ACTIVE or (self.thread and self.thread.is_alive()):
                raise RuntimeError('Уже выполняется тест или очистка стенда.')
            self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
            self.run_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ-') + uuid.uuid4().hex[:8]
            directory = self.root / self.run_id
            directory.mkdir(mode=0o700)
            self.config, self.status, self.message = config, 'preparing', 'Подготовка синтетических студентов и изолированной базы.'
            self.code = self.cleanup = self.verification = None
            self.report_ready = False
            self.samples, self.stop_event = Samples(), threading.Event()
            self.thread = threading.Thread(target=self.execute, args=(directory,), name='live-campus')
            self.thread.start()
            return self.run_id

    def stop(self):
        with self.lock:
            if self.status not in ACTIVE:
                return
            if self.status != 'verifying':
                self.status, self.message = 'stopping', 'Остановка генератора и завершение стенда.'
                self.stop_event.set()
                interrupt(self.process, signal.SIGINT)

    def collect(self, target, env, directory, duration):
        log_path = directory / 'k6.log'
        with log_path.open('wb') as log, (directory / 'decisions.jsonl').open('w') as ledger:
            # The standard NDJSON output is consumed as a pipe, without retaining high-volume built-in samples.
            command = [target, 'run', '--quiet', '--no-color', '--summary-mode', 'disabled', '--no-usage-report', '--address', '',
                       '--out', 'json=-', str(SCENARIO)]
            with self.lock:
                if self.stop_event.is_set():
                    return None
                proc = subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.PIPE, stderr=log, start_new_session=True)
                self.process = proc
                self.status, self.message = 'running', 'k6 выполняет реальные HTTP-запросы.'
            timer = threading.Timer(duration+120, lambda: interrupt(proc, signal.SIGKILL))
            timer.start()
            try:
                for line in proc.stdout:
                    if b'campus_live_' not in line and b'dropped_iterations' not in line:
                        continue
                    row = json.loads(line)
                    if row.get('type') != 'Point':
                        continue
                    name, point = row['metric'], row['data']
                    if name == 'campus_live_decision':
                        ledger.write(json.dumps(point['tags'], separators=(',', ':')) + '\n')
                    elif name in FIELDS:
                        with self.lock:
                            self.samples.add(name, point)
                return proc.wait()
            finally:
                timer.cancel()
                interrupt(proc, signal.SIGKILL)
                proc.wait()
                proc.stdout.close()
                with self.lock:
                    self.process = None

    def execute(self, directory):
        status, message = 'failed', 'Тест не завершён.'
        stack = None
        try:
            from live_campus_fixture import LocalCampus
            target = binary()
            cfg = self.config
            duration = cfg['durationMinutes'] * 60
            settings = dict(students=cfg['students'], faculties=cfg['faculties'], durationSeconds=duration,
                            popularSubjects=cfg['popularSubjects'], hotContenders=cfg['contendersPerSubject'],
                            hotSeats=cfg['seatsPerSection'])
            stack = LocalCampus(directory, settings, cancelled=self.stop_event)
            with stack:
                stack.prepare()
                if not self.stop_event.is_set():
                    # Do not inherit target overrides, proxy credentials, remote k6 outputs or cloud settings.
                    base = {k: os.environ[k] for k in ('PATH','HOME','TMPDIR','LANG','LC_ALL','TZ') if k in os.environ}
                    env = dict(base, NO_PROXY='localhost,127.0.0.1', no_proxy='localhost,127.0.0.1', **stack.k6_env)
                    self.code = self.collect(target, env, directory, duration)
                    if not self.stop_event.is_set():
                        with self.lock:
                            self.status, self.message = 'verifying', 'Сверяем ответы студентов с PostgreSQL.'
                        with (directory / 'decisions.jsonl').open() as rows:
                            self.verification = stack.verify(json.loads(row) for row in rows)
                        totals = self.samples.totals
                        if (self.code == 0 and self.verification.get('passed') is True and
                                totals['finished'] == totals['entries'] == cfg['students'] and
                                totals['http'] == totals['responses'] and totals['errors'] == totals['dropped'] == 0):
                            status, message = 'completed', 'Тест завершён. Ответы k6 сверены с PostgreSQL.'
                        else:
                            message = 'Проверка HTTP, завершённых маршрутов или данных PostgreSQL не прошла.'
        except Exception as error:
            # The fixture and runner raise operator-readable errors. Never serialize process environments.
            message = str(error) if isinstance(error, (RuntimeError, FileNotFoundError, ValueError)) else type(error).__name__
        finally:
            if stack is not None:
                self.cleanup = stack.cleanup
            if self.stop_event.is_set():
                status, message = 'stopped', 'Оператор остановил тест.'
            if self.cleanup is not None and not self.cleanup.get('passed'):
                status, message = 'failed', 'Не удалось подтвердить завершение всех временных ресурсов.'
            with self.lock:
                self.status, self.message = status, message
                report = self.snapshot()
                report.update(environment=stack.environment if stack is not None else None,
                              topology='Local k6 → Spring Boot → PostgreSQL; JDBC sessions',
                              firstSampleUnixSecond=self.samples.first, lastSampleUnixSecond=self.samples.last)
                try:
                    tmp = directory / 'report.json.tmp'
                    tmp.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
                    tmp.replace(directory / 'report.json')
                    self.report_ready = True
                except OSError:
                    self.status, self.message = 'failed', 'Не удалось сохранить локальный отчёт.'
