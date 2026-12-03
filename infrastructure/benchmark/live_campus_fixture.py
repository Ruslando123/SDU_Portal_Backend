"""Isolated loopback JVM/PostgreSQL fixture for the live campus k6 presentation."""
import collections
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
COURSES = 5
HOT_BASE = 10_000_000
INVARIANTS = ('capacityLedger', 'duplicateSection', 'duplicateOffering', 'credits',
              'meetingConflict', 'nonterminalOutcome', 'missingEnrollmentAudit', 'missingWithdrawalAudit')


def synthetic_id(kind, number):
    return f'{kind:08x}-0000-4000-8000-{number:012d}'


TERM = synthetic_id(1, 1)


def check_tools():
    result = {}
    for name in ('initdb', 'postgres', 'psql', 'java'):
        path = shutil.which(name)
        if name == 'java' and os.environ.get('JAVA_HOME'):
            path = str(Path(os.environ['JAVA_HOME'])/'bin'/'java')
        if not path or not os.access(path, os.X_OK):
            raise RuntimeError(f'Missing {name}. Install PostgreSQL with pgcrypto and a Java 21+ runtime.')
        result[name] = path
    jars = [p for p in (ROOT/'backend/build/libs').glob('*.jar') if not p.name.endswith('-plain.jar')]
    if len(jars) != 1:
        raise RuntimeError('Build the backend first using ./backend/gradlew -p backend bootJar (Java 21).')
    result['jar'] = str(jars[0])
    return result


def make_fixture(config):
    students, faculties, hot, contenders, seats = (config[k] for k in
        ('students', 'faculties', 'popularSubjects', 'hotContenders', 'hotSeats'))
    if (any(type(v) != int for v in (students, faculties, hot, contenders, seats)) or
            not 1 <= students <= 8000 or not 1 <= faculties <= min(32, students) or not 0 <= hot <= 50 or
            not 0 <= contenders <= 8000 or not 0 <= seats <= 8000 or hot*contenders > students or
            (hot and not (contenders and seats))):
        raise ValueError('Invalid campus fixture dimensions or overlapping popular subject cohorts.')
    actors, courses, sections, student_rows = [], {}, {}, []
    for i in range(students):
        faculty, group = i % faculties + 1, (i // faculties) // 30
        number = i + 1
        student, principal, snapshot = (synthetic_id(n, number) for n in (2, 3, 4))
        login = f'live-student-{number:05d}'
        student_rows.append((number, faculty, student, principal, snapshot, login))
        choices = []
        for slot in range(COURSES):
            popular = slot == 0 and i < hot*contenders
            if popular:
                hot_group = i // contenders + 1
                course_number = section_number = HOT_BASE + hot_group
                owner, size, code, label = 0, seats, f'HOT-{hot_group}', f'Popular subject {hot_group}'
            else:
                course_number = (faculty-1)*COURSES+slot+1
                section_number = (course_number-1)*1000+group+1
                owner, size, code, label = faculty, 30, f'F{faculty}-S{slot+1}', f'Faculty {faculty}, subject {slot+1}'
            course = synthetic_id(7, course_number)
            offering = synthetic_id(8, course_number)
            section = synthetic_id(9, section_number)
            courses[course] = (course, offering, owner, slot, code, label)
            sections[section] = (section, offering, 'POPULAR' if popular else f'P{group+1}', size,
                                 synthetic_id(10, section_number), synthetic_id(11, section_number))
            choices.append(dict(course=course, section=section, hot=popular))
        actors.append(dict(login=login, student=student, principal=principal, faculty=faculty, choices=choices))
    plan = dict(config, subjectsPerStudent=COURSES, termId=TERM, actors=actors)
    tables = {
        'live_faculties': ('faculty int,policy uuid,window_id uuid',
                          [(i,synthetic_id(5,i),synthetic_id(6,i)) for i in range(1,faculties+1)]),
        'live_students': ('number int,faculty int,student uuid,principal uuid,snapshot uuid,login text',student_rows),
        'live_courses': ('course uuid,offering uuid,faculty int,slot int,code text,title text',courses.values()),
        'live_sections': ('section uuid,offering uuid,code text,capacity int,lecture uuid,practice uuid',sections.values()),
    }
    parts = ["\\set ON_ERROR_STOP on", 'BEGIN;']
    for table, (columns, rows) in tables.items():
        parts.extend([f'CREATE TEMP TABLE {table} ({columns}) ON COMMIT DROP;', f'COPY {table} FROM STDIN;'])
        parts.extend('\t'.join(map(str,row)) for row in rows)
        parts.append('\\.')
    parts.append((HERE/'live_campus_seed.sql').read_text())
    return plan, '\n'.join(parts)


def ports(count):
    # Keep all reserved sockets open until all distinct port numbers have been allocated.
    sockets = []
    try:
        for _ in range(count):
            sock = socket.socket()
            sockets.append(sock)
            sock.bind(('127.0.0.1', 0))
        return [s.getsockname()[1] for s in sockets]
    finally:
        for sock in sockets:
            sock.close()


def process_environment():
    # In particular, do not inherit PG*, SPRING_*, JAVA_TOOL_OPTIONS or production DB settings.
    return {k: os.environ[k] for k in ('PATH','HOME','TMPDIR','TMP','TEMP','SystemRoot','LANG','LC_ALL')
            if k in os.environ}


class LocalCampus:
    def __init__(self, run_dir, config, cancelled=None):
        self.run_dir, self.config, self.cancelled = Path(run_dir).resolve(), config, cancelled
        self.server = self.postgres = self.data_dir = self.scratch = None
        self.cleanup = {}
        self.k6_env = {}
        self.environment = {}

    def __enter__(self):
        return self

    def cancelled_check(self):
        if self.cancelled is not None and self.cancelled.is_set():
            raise RuntimeError('The operator stopped fixture preparation.')

    def sql(self, statement, database='live_campus', *, opts=(), env=None, timeout=90):
        variables = dict(self.env, PGPASSWORD=self.pg_password, PGCONNECT_TIMEOUT='2', **(env or {}))
        result = subprocess.run([self.tools['psql'],'-X','-w','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1',
                                 '-p',str(self.pg_port),'-U','live_migrator','-d',database,*opts],
                                input=statement,text=True,env=variables,capture_output=True,timeout=timeout)
        if result.returncode:
            # PostgreSQL logs and stderr can contain fragments of a parameterized statement.
            safe = result.stderr.replace(self.pg_password,'[redacted]').replace(self.student_password,'[redacted]')
            raise RuntimeError('Dedicated PostgreSQL: ' + safe[:550].strip())
        return result.stdout.strip()

    def spawn(self, command, env, log_name):
        with (self.scratch/log_name).open('wb') as log:
            return subprocess.Popen(command, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log)

    def wait_until(self, proc, name, ready, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.cancelled_check()
            if proc.poll() is not None:
                self.failure(name + ' exited', 'backend.log' if proc is self.server else 'postgres.log')
            try:
                if ready():
                    return
            except (OSError, RuntimeError, ValueError):
                pass
            time.sleep(.15)
        self.failure(name+' readiness deadline exceeded', 'backend.log' if proc is self.server else 'postgres.log')

    def failure(self, message, log_name):
        path = self.scratch/log_name
        if path.is_file():
            text = path.read_text(errors='replace')
            for secret in (self.pg_password,self.student_password,self.runtime_password):
                text = text.replace(secret,'[redacted]')
            (self.run_dir/('failed-'+log_name)).write_text(text[-24000:])
        raise RuntimeError(message+'. See failed-'+log_name+' in the run directory.')

    def prepare(self):
        self.cancelled_check()
        self.tools = check_tools()
        self.plan, seed = make_fixture(self.config)
        self.run_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        plan_path = self.run_dir/'plan.json'
        with plan_path.open('x',encoding='utf-8') as manifest:
            json.dump(self.plan, manifest, separators=(',',':'))
        self.scratch = Path(tempfile.mkdtemp(prefix='.campus-', dir=self.run_dir))
        self.env = process_environment()
        self.pg_port, api_port, management = ports(3)
        self.pg_password, self.runtime_password, self.student_password = [secrets.token_urlsafe(32) for _ in range(3)]
        password_file = self.scratch/'bootstrap'
        password_file.write_text(self.pg_password+'\n')
        password_file.chmod(0o600)
        self.data_dir = self.scratch/'pg'
        init = subprocess.run([self.tools['initdb'],'-D',str(self.data_dir),'-U','live_migrator','--encoding=UTF8',
                               '--locale=C','--auth=scram-sha-256','--pwfile',str(password_file)],
                              env=self.env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,timeout=90)
        password_file.unlink(missing_ok=True)
        if init.returncode:
            raise RuntimeError('initdb failed: '+init.stderr[-450:])
        self.cancelled_check()
        self.postgres = self.spawn([self.tools['postgres'],'-D',str(self.data_dir),'-h','127.0.0.1','-p',str(self.pg_port),
                                    '-c','unix_socket_directories=','-c','shared_buffers=128MB','-c','max_connections=48'],
                                   self.env,'postgres.log')
        self.wait_until(self.postgres, 'PostgreSQL', lambda: self.sql('SELECT 1;', 'postgres') == '1', 20)
        self.sql('CREATE DATABASE live_campus;', 'postgres')
        self.sql('CREATE EXTENSION pgcrypto;')
        self.cancelled_check()
        self.origin = f'http://127.0.0.1:{api_port}'
        java_env = dict(self.env, SPRING_PROFILES_ACTIVE='dev,benchmark', SERVER_ADDRESS='127.0.0.1',
                        SERVER_PORT=str(api_port), SERVER_SHUTDOWN='graceful', SPRING_LIFECYCLE_TIMEOUT_PER_SHUTDOWN_PHASE='25s',
                        MANAGEMENT_SERVER_ADDRESS='127.0.0.1', MANAGEMENT_SERVER_PORT=str(management),
                        DB_URL=f'jdbc:postgresql://127.0.0.1:{self.pg_port}/live_campus', DB_MIGRATION_USERNAME='live_migrator',
                        DB_MIGRATION_PASSWORD=self.pg_password,DB_RUNTIME_PASSWORD=self.runtime_password,DB_POOL_MAX_SIZE='16',
                        PORTAL_METRICS_PASSWORD=secrets.token_urlsafe(32),PORTAL_WRITE_BEHIND_ENABLED='false')
        self.server = self.spawn([self.tools['java'],'-Xms96m','-Xmx512m','-jar',self.tools['jar']],java_env,'backend.log')
        local_http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        def ready():
            if 'Started RegistrationApplication' not in (self.scratch/'backend.log').read_text(errors='replace'):
                return False
            with local_http.open(f'http://127.0.0.1:{management}/actuator/health/readiness',timeout=1) as response:
                return json.load(response)['status']=='UP'
        self.wait_until(self.server, 'Spring Boot', ready, 80)
        self.cancelled_check()
        self.sql('\\set student_password '+self.student_password+'\n'+seed,opts=('-v',f'term={TERM}'))
        expected = len(self.plan['actors'])
        if self.sql("SELECT count(*) FROM identity.test_accounts WHERE enabled AND role='STUDENT';") != str(expected):
            raise RuntimeError('Synthetic account count does not match the plan.')
        if self.sql("SELECT count(*) FROM enrollment.enrollments;") != '0':
            raise RuntimeError('Fixture unexpectedly contains prior enrollments.')
        self.environment = json.loads(self.sql("""SELECT json_build_object(
            'postgresVersion',current_setting('server_version'), 'fsync',current_setting('fsync'),
            'fullPageWrites',current_setting('full_page_writes'), 'synchronousCommit',current_setting('synchronous_commit'),
            'migrations',(SELECT json_agg(version ORDER BY installed_rank) FROM public.flyway_schema_history WHERE success),
            'subjects',(SELECT count(*) FROM catalog.courses), 'sections',(SELECT count(*) FROM sections.course_sections),
            'faculties',(SELECT count(*) FROM rules.registration_policies), 'students',(SELECT count(*) FROM identity.test_accounts)
            );"""))
        if any(self.environment[k] != 'on' for k in ('fsync','fullPageWrites','synchronousCommit')):
            raise RuntimeError('The dedicated PostgreSQL durability settings must remain enabled.')
        self.k6_env = dict(SDU_ORIGIN=self.origin, LIVE_PLAN=str(plan_path), SDU_STUDENT_PASSWORD=self.student_password)
        return self

    def verify(self, decisions):
        """Compare every acknowledged attempt with its exact durable key, owner, section and enrollment."""
        # Measurement has ended. Drain accepted work, including a commit whose HTTP response
        # was lost. Once the only application writer has exited, all reconciliation queries
        # see the same final state even if they are issued over separate psql connections.
        if self.server is not None:
            if self.server.poll() is not None:
                raise RuntimeError('The backend exited before post-run reconciliation.')
            self.server.terminate()
            try:
                self.server.wait(timeout=40)
            except subprocess.TimeoutExpired as error:
                raise RuntimeError('The backend did not drain before SQL reconciliation.') from error
        plan = self.plan
        assigned = {(i, c['section']):c['hot'] for i,actor in enumerate(plan['actors'],1)
                    for c in actor['choices']}
        hot_sections = {section for (_,section),is_hot in assigned.items() if is_hot}
        principal_actor = {a['principal']:i for i,a in enumerate(plan['actors'],1)}
        client, received, odd = {}, set(), 0
        for tag in decisions:
            try:
                actor, section, key, result = int(tag['actor']), tag['section'], tag['key'], tag['outcome']
                enrollment = tag.get('enrollment','') if result == 'enrolled' else ''
                if ((actor,section) not in assigned or (actor,section) in received or key in client or
                        result not in ('enrolled','full') or (result=='full' and section not in hot_sections)):
                    odd += 1
                    continue
                client[key] = actor,section,result,enrollment
                received.add((actor,section))
            except (KeyError,TypeError,ValueError):
                odd += 1
        rows = self.sql("""SELECT r.idempotency_key,r.principal_id,r.target_id,r.response_code,
                 coalesce(r.response_body->>'enrollmentId',''),
                 (r.operation_type='ENROLL' AND r.target_type='SECTION' AND r.state='COMPLETED'
                 AND r.response_body->>'code'=r.response_code
                 AND r.response_status=CASE r.response_code WHEN 'ENROLLED' THEN 201 WHEN 'SECTION_FULL' THEN 409 ELSE -1 END
                 AND a.operation_id IS NOT NULL AND a.event_type=r.response_code
                 AND a.actor_principal_id=r.principal_id AND a.target_id=r.target_id AND a.target_type='SECTION'
                 AND a.correlation_id::text=r.response_body->>'correlationId'
                 AND ((r.response_code='SECTION_FULL' AND a.enrollment_id IS NULL AND e.enrollment_id IS NULL)
                   OR (r.response_code='ENROLLED' AND e.status='ACTIVE' AND e.section_id=r.target_id
                   AND e.student_id=account.student_id AND e.enrollment_id::text=r.response_body->>'enrollmentId'
                   AND r.response_body->>'sectionId'=e.section_id::text AND r.response_body->>'status'='ACTIVE')))
                 FROM operations.idempotency_records r LEFT JOIN audit.audit_events a USING(operation_id)
                 LEFT JOIN identity.test_accounts account ON account.principal_id=r.principal_id
                 LEFT JOIN enrollment.enrollments e ON e.enrollment_id=a.enrollment_id;""",
                        opts=('-F','\t'))
        outcomes, ownership, occupied, db_accepted, db_full = {}, 0, collections.Counter(), 0, 0
        for line in rows.splitlines():
            key, principal, section, code, enrollment, consistent = line.split('\t')
            result = {'ENROLLED':'enrolled','SECTION_FULL':'full'}.get(code,code)
            if consistent != 't' or key in outcomes:
                ownership += 1
            actor = principal_actor.get(principal)
            if (actor,section) not in assigned:
                ownership += 1
            outcomes[key] = actor,section,result,enrollment
            if result == 'enrolled':
                occupied[section] += 1
                db_accepted += 1
            db_full += result == 'full'
        # Reuse the same independent SQL checks as the historic benchmarks.
        checks = self.sql((ROOT/'backend/verification/phase5-invariants.sql').read_text()).splitlines()
        structural = dict(zip(INVARIANTS, map(int,checks[:len(INVARIANTS)]),strict=True))
        active, durable, audit = map(int,self.sql("""SELECT
            (SELECT count(*) FROM enrollment.enrollments WHERE status='ACTIVE'),
            (SELECT count(*) FROM operations.idempotency_records),
            (SELECT count(*) FROM audit.audit_events);""").split('|'))
        expected_per_hot = min(plan['hotSeats'], plan['hotContenders'])
        expected_full = len(hot_sections) * (plan['hotContenders']-expected_per_hot)
        expected_enrolled = len(assigned)-expected_full
        mismatch = odd + sum(client.get(k)!=outcomes.get(k) for k in client.keys()|outcomes.keys())
        client_enrolled = sum(v[2]=='enrolled' for v in client.values())
        client_full = sum(v[2]=='full' for v in client.values())
        missing = len(assigned)-len(received)
        passed = (not missing and not mismatch and not ownership and not any(structural.values()) and
                  active==client_enrolled==db_accepted==expected_enrolled and client_full==db_full==expected_full and
                  audit==durable==len(assigned) and all(occupied[s]==expected_per_hot for s in hot_sections))
        return dict(passed=passed, expectedEnrolled=expected_enrolled, expectedFull=expected_full,
                    databaseEnrolled=active, databaseFull=db_full, clientEnrolled=client_enrolled,clientFull=client_full,
                    missingChoices=missing, unmatchedOutcomes=mismatch, ownershipOrAuditViolations=ownership,
                    structuralViolations=structural, audit=audit, durable=durable,
                    popularOccupancy={s:occupied[s] for s in sorted(hot_sections)})

    def __exit__(self, exc_type, exc_value, traceback):
        def stop(proc, first, second):
            if proc is None or proc.poll() is not None:
                return True
            for sig, timeout in ((first,9),(second,5)):
                try:
                    proc.send_signal(sig)
                    proc.wait(timeout)
                    return True
                except ProcessLookupError:
                    return True
                except subprocess.TimeoutExpired:
                    continue
            return False
        backend = stop(self.server,signal.SIGTERM,signal.SIGKILL)
        database = stop(self.postgres,signal.SIGINT,signal.SIGQUIT)
        if self.scratch and backend and database:
            try:
                shutil.rmtree(self.scratch)
            except OSError:
                pass
        removed = self.scratch is None or not self.scratch.exists()
        self.k6_env = {}
        self.cleanup = dict(passed=backend and database and removed,backendStopped=backend,
                            postgresStopped=database,ephemeralDataRemoved=removed)
        if not self.cleanup['passed'] and exc_type is None:
            raise RuntimeError('Check cleanup of the dedicated live fixture: '+str(self.cleanup))
