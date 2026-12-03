#!/usr/bin/env bash
# Interactive read-only load demonstration for an already prepared Phase 6 fixture.
set -euo pipefail
case "${1:-}" in
  -h|--help)
    echo 'Usage: bash infrastructure/benchmark/live-demo.sh'
    echo 'Requires the prepared local benchmark and its five Compose containers, Docker, psql, Python 3.10+ and native k6.'
    echo 'Starts stopped services, waits while you open Grafana, runs 10 read-only VUs for 90 seconds, then restores service state.'
    echo 'Prepare Windows/WSL using docs/windows-local-quickstart.md; other hosts use infrastructure/monitoring/README.md.'
    exit 0 ;;
esac
[[ $# == 0 ]] || { echo 'Use --help for usage.' >&2; exit 2; }
[[ -t 0 && -t 1 ]] || { echo 'Run in an interactive terminal.' >&2; exit 1; }
cd "$(dirname "$0")/../.."
umask 077
for tool in docker psql python3; do command -v "$tool" >/dev/null || { echo "Missing $tool." >&2; exit 1; }; done
socket="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
[[ "$socket" == unix://* && "${DOCKER_HOST:-$socket}" == unix://* ]] || { echo 'Select a local Docker Unix socket.' >&2; exit 1; }
export NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}"
export PYTHONPATH="$PWD/infrastructure/benchmark"
exec python3 - <<'PY'
import datetime as dt
import fcntl
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

import common

if sys.version_info < (3, 10):
    sys.exit('Python 3.10 or newer is required.')
try:
    engine = subprocess.run(['docker','info','--format','{{.OSType}}'], capture_output=True,
                            text=True, timeout=8)
except subprocess.TimeoutExpired:
    sys.exit('Docker Engine did not respond in 8 seconds. Start Docker Desktop and wait for Engine running.')
if engine.returncode or engine.stdout.strip() != 'linux':
    sys.exit('Start Docker Desktop with Linux containers before opening the live demo.')
local = common.LOCAL
k6 = local / 'tools/k6/k6'
for name in ('environment', 'dataset.json', 'dataset-meta.json', 'grafana-password'):
    if not (local / name).is_file():
        sys.exit('Prepared benchmark fixture missing. Follow the setup instructions in --help.')
if not os.access(k6, os.X_OK) or (local / 'RESOURCE-STOP').exists():
    sys.exit('Install the native benchmark k6 binary and resolve any existing resource stop before presenting.')
lock = (local / 'windows-local.lock').open('a')
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit('Another local benchmark helper owns this fixture.')
services = ('postgres', 'backend', 'postgres-exporter', 'prometheus', 'grafana')
stopped = []
for service in services:
    cid = common.compose('ps', '-a', '-q', service, capture_output=True).stdout.strip()
    if not cid or len(cid.splitlines()) != 1:
        sys.exit(f'Missing a unique prepared {service} container. Follow the setup instructions in --help.')
    state = subprocess.check_output(['docker', 'inspect', '--format', '{{.State.Status}}', cid], text=True).strip()
    if state in ('created', 'exited'):
        stopped.append((service,cid))
    elif state != 'running':
        sys.exit(f'Cannot demonstrate with {service} in state {state}.')

def get(url):
    with urllib.request.urlopen(url, timeout=3) as response:
        return json.load(response)

def wait_ready():
    query = '(up{job="backend"} == 1) and on() (up{job="postgres"} == 1) and on() (pg_exporter_last_scrape_error == 0)'
    deadline = time.monotonic()+120
    while time.monotonic() < deadline:
        try:
            backend = get('http://127.0.0.1:19091/actuator/health/readiness')
            grafana = get('http://127.0.0.1:13000/api/health')
            prom = get('http://127.0.0.1:19090/api/v1/query?'+urllib.parse.urlencode({'query':query}))
            if backend['status']=='UP' and grafana['database']=='ok' and prom['data']['result']:
                common.guard()
                return
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(2)
    raise SystemExit('Backend, Grafana or Prometheus targets did not become ready in 120 seconds.')

def prompt(text):
    print(text, flush=True)
    with open('/dev/tty') as tty:
        if not tty.readline():
            raise KeyboardInterrupt

def interrupted(*_):
    raise KeyboardInterrupt
signal.signal(signal.SIGTERM, interrupted)
started=[]
try:
    for service, cid in stopped:
        started.append((service,cid))
        subprocess.run(['docker','start',cid],check=True,stdout=subprocess.DEVNULL)
        if service=='postgres':
            for _ in range(30):
                if subprocess.check_output(['docker','inspect','--format','{{.State.Health.Status}}',cid],text=True).strip()=='healthy':
                    break
                time.sleep(2)
            else:
                sys.exit('PostgreSQL did not become healthy.')
    wait_ready()
    print('Open http://127.0.0.1:13000/d/portal-phase6?from=now-3m&to=now&refresh=5s')
    print('Sign in as benchmark-admin with the private password from infrastructure/.local/benchmark/grafana-password.')
    prompt('Press Enter when Grafana is on screen to prepare 10 synthetic sessions and start the 90-second read workload.')
    # Bind only the session cache to this invocation. The fixture, SQL guard and host resource-stop flag stay shared.
    with tempfile.TemporaryDirectory(dir=local,prefix='live-demo-') as scratch:
        isolated=Path(scratch)
        for source in [local/'dataset.json',local/'dataset-meta.json',local/'RESOURCE-STOP',*local.glob('manifest-*.json')]:
            (isolated/source.name).symlink_to(source)
        common.LOCAL=isolated
        import dataset
        import run
        dataset.authenticate(10)
        run_name='live-read-'+dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+str(os.getpid())
        os.environ['K6_BIN']=str(k6)
        sys.argv=['run.py','--mode','warmup','--vus','10','--max-vus','10','--resource-budget-vus','10',
                  '--duration','90s','--wall-clock-seconds','150','--name',run_name]
        run.main()
    print(f'Evidence: infrastructure/k6/results/{run_name}')
    prompt('The workload has ended. Press Enter after viewing the graphs to finish.')
except KeyboardInterrupt:
    sys.exit('Presentation interrupted.')
finally:
    failures=[]
    for service,cid in reversed(started):
        if subprocess.run(['docker','stop',cid],stdout=subprocess.DEVNULL).returncode:
            failures.append(service)
    if failures:
        sys.exit('Check shutdown of these benchmark services: '+', '.join(failures))
PY
