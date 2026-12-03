"""Documented Modal Sidecar database and bounded private route verification."""
from contextlib import contextmanager
import json
from pathlib import Path
import shutil
import subprocess
from threading import Event, Thread
import zipfile

from smoke import HERE, JAR, VIOLATIONS, execute, query

JDBC_PATH = "jdbc:postgresql://db:5432/portal_cloud_smoke?sslmode=verify-full&sslrootcert=/tmp/sdu-cloud/db-ca.crt"


def attach_probe(image, directory):
    directory = Path(directory)
    javac = shutil.which("javac")
    if not javac:
        raise RuntimeError("Install JDK 21 to compile the JDBC route probe")
    subprocess.run([javac, "--release", "21", "-d", directory, HERE / "JdbcRouteProbe.java"], check=True, timeout=20)
    with zipfile.ZipFile(JAR) as jar:
        drivers = [name for name in jar.namelist() if name.startswith("BOOT-INF/lib/postgresql-")]
        if len(drivers) != 1:
            raise RuntimeError("Expected exactly one PostgreSQL JDBC driver in the benchmark JAR")
        (directory / "postgresql.jar").write_bytes(jar.read(drivers[0]))
    for name in ("JdbcRouteProbe.class", "postgresql.jar"):
        image = image.add_local_file(directory / name, f"/opt/sdu/{name}")
    return image


def create(main, built_database_image, credentials):
    return main._experimental_sidecars.create(
        "bash", "-c", "exec bash /opt/sdu/split-db.sh >/tmp/sdu-private-db-startup.log 2>&1",
        name="db", image=built_database_image, secrets=[credentials], outbound_cidr_allowlist=[],
        env={"SDU_RESOURCE_DB": "1", "SDU_DB_PRIVATE_SIDECAR": "1", "SDU_DB_COMMIT_DELAY_US": "0"},
    )


def verify(backend, database, db_secret):
    statement = """SELECT
        current_setting('listen_addresses') ~ '^127[.]0[.]0[.]1,[0-9.]+$'
        AND current_setting('shared_buffers')='1GB'
        AND current_setting('effective_cache_size')='4GB'
        AND current_setting('max_connections')='60'
        AND current_setting('commit_delay')='0'
        AND (SELECT count(*)=2 AND bool_and(type='hostssl' AND auth_method='scram-sha-256'
                 AND netmask='255.255.255.255' AND error IS NULL) FROM pg_hba_file_rules);"""
    if query(database, ["-c", statement], db_secret) != "t":
        raise RuntimeError("Private database settings and exact TLS/SCRAM allowlist verification failed")
    status, checks, _ = execute(backend, "bash", "-c", """
        set -euo pipefail
        export PGPASSWORD="$DB_RUNTIME_PASSWORD" PGHOST=db PGDATABASE=portal_cloud_smoke PGUSER=portal_runtime
        export PGCONNECT_TIMEOUT=3 PGSSLROOTCERT=/tmp/sdu-cloud/db-ca.crt PGSSLMODE=verify-full
        pg() { psql -XqAt --no-password -v ON_ERROR_STOP=1 -c "$1"; }
        [[ "$(pg 'SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')" == t ]]
        reject() {
          local expected=$1 output
          shift
          if output=$("$@" psql -XqAt --no-password -v ON_ERROR_STOP=1 -c 'SELECT 1' 2>&1); then exit 1; fi
          [[ "$output" == *"$expected"* ]]
        }
        ip=$(getent ahostsv4 db | awk 'NR==1{print $1}')
        reject 'no pg_hba.conf entry' env PGSSLMODE=disable
        reject 'does not match host name' env PGHOST=wrong-db PGHOSTADDR="$ip"
        reject 'password authentication failed' env PGPASSWORD=invalid-password
        printf '%s\n' verified
    """, timeout=18, secret=db_secret)
    if status or checks.strip() != "verified" or set(backend.tunnels()) != {8080}:
        raise RuntimeError("Private database TLS and negative probes did not pass")
    status, result, _ = execute(backend, "/tmp/sdu-cloud/jre/bin/java", "-Xmx32m", "-cp",
                                "/opt/sdu:/opt/sdu/postgresql.jar", "JdbcRouteProbe", JDBC_PATH,
                                timeout=25, secret=db_secret)
    if status:
        raise RuntimeError("JDBC route probe did not complete")
    return json.loads(result)


def wait_ready(database):
    status, _, _ = execute(database, "bash", "-c", """
        for ((attempt=0;attempt<45;attempt++)); do
          [[ ! -f /tmp/sdu-cloud/failed ]] || exit 2
          [[ ! -f /tmp/sdu-cloud/ready ]] || exit 0
          sleep 1
        done
        exit 1
    """, timeout=50)
    if status:
        raise RuntimeError(f"PostgreSQL Sidecar readiness failed with code {status}")


def verify_fixture(database, secret, case):
    state = json.loads(query(database, ["-c", """SELECT json_build_object(
        'students', (SELECT count(*) FROM identity.test_accounts WHERE role='STUDENT' AND login_name LIKE 'cloud-bench-%'),
        'sections', count(*), 'capacity', coalesce(sum(capacity),0), 'min_capacity', min(capacity),
        'active', (SELECT count(*) FROM enrollment.enrollments WHERE status='ACTIVE'),
        'durable', current_setting('fsync')='on' AND current_setting('synchronous_commit')='on'
                   AND current_setting('full_page_writes')='on')
        FROM sections.course_sections WHERE section_code LIKE 'BENCH%';"""], secret))
    if (state["students"] != case.students or state["sections"] != 20 or state["capacity"] != 20 * case.section_capacity
            or state["min_capacity"] < (case.vus + 19) // 20 or state["active"] or not state["durable"]):
        raise RuntimeError("Private benchmark fixture, per-section headroom or durability preflight failed")
    return state


def verify_quotas(quota, limits):
    for role, (cores, mib) in limits.items():
        observed = quota.get(role) or {}
        v2 = observed.get("cpu.max", "").split() if isinstance(observed.get("cpu.max"), str) else []
        numerator, period = (map(int, v2) if len(v2) == 2 and v2[0].isdigit() and v2[1].isdigit()
                             else (observed.get("cpu/cpu.cfs_quota_us"), observed.get("cpu/cpu.cfs_period_us")))
        memory = observed.get("memory.max", observed.get("memory/memory.limit_in_bytes"))
        if not numerator or not period or numerator != period * cores or memory != mib * 1024**2:
            raise RuntimeError(f"Private benchmark quota mismatch for {role}")


def _visible_cpu_hierarchy(sidecar):
    """Read only the current cgroup and ancestors exposed in this container's mounted hierarchy."""
    code, output, _ = execute(sidecar, "bash", "-c", r"""
        set -eu
        member=$(awk -F: '(","$2",") ~ /,cpu,/ {print $3; exit}' /proc/self/cgroup)
        kind=cgroup
        if [[ -z "$member" ]]; then
          member=$(awk -F: '$1=="0" && $2=="" {print $3; exit}' /proc/self/cgroup)
          kind=cgroup2
        fi
        [[ "$member" == /* && "$member/" != */../* ]] || exit 1
        read -r root mountpoint < <(awk -v kind="$kind" '
          { split($0, parts, " - "); split(parts[2], fs, " ");
            if (fs[1]==kind && (kind=="cgroup2" || ("," fs[3] ",") ~ /,cpu,/)) {print $4,$5; exit} }
        ' /proc/self/mountinfo)
        [[ "$mountpoint" == /sys/fs/cgroup || "$mountpoint" == /sys/fs/cgroup/* ]] || exit 1
        if [[ "$member" == "/" || "$member" == "$root" ]]; then dir=$mountpoint
        elif [[ "$root" == "/" ]]; then dir=$mountpoint$member
        elif [[ "$member" == "$root/"* ]]; then dir=$mountpoint/${member#"$root/"}
        else exit 1; fi
        for ((depth=0; depth<64; depth++)); do
          if [[ "$kind" == cgroup2 ]]; then read -r quota period < "$dir/cpu.max" || break
          else read -r quota < "$dir/cpu.cfs_quota_us" && read -r period < "$dir/cpu.cfs_period_us" || break; fi
          printf '%d %s %s\n' "$depth" "$quota" "$period"
          [[ "$dir" != "$mountpoint" ]] || break
          dir=${dir%/*}
        done
    """, timeout=5)
    if code:
        return []
    visible = []
    for line in output.splitlines():
        fields = line.split()
        if len(fields) != 3:
            continue
        depth, quota, period = fields
        if depth.isdigit() and (quota in ("max", "-1") or quota.isdigit()) and period.isdigit() and int(period)>0:
            visible.append(dict(depth=int(depth), quota_us=None if quota in ("max", "-1") else int(quota),
                                period_us=int(period)))
    return visible


def verify_shared_sandbox_quotas(parent, sidecars, observed, cores, mib):
    """Verify a scoped SDK resource allocation and distinguish it from per-container cgroup observations."""
    verify_quotas(observed, {"app": (cores, mib)})
    names = {"postgres":"db", "rabbit":"broker"}
    if set(sidecars) != set(names):
        raise RuntimeError("Expected PostgreSQL and RabbitMQ Sidecars")
    members = {child.name:child.object_id for child in parent._experimental_sidecars.list()}
    if set(members) != set(names.values()) or any(not ident for ident in members.values()):
        raise RuntimeError("Unexpected active Sidecar membership")
    result = dict(sandbox_id=parent.object_id, shared_cpu_limit_cores=cores, shared_memory_limit_mib=mib,
                  source="Modal parent Sandbox allocation and live scoped Sidecar membership",
                  documentation="https://modal.com/docs/guide/sandbox-sidecars#resource-configuration",
                  sidecars={})
    for role, child in sidecars.items():
        if child.name != names[role] or members[child.name] != child.object_id:
            raise RuntimeError(f"Sidecar membership mismatch for {role}")
        quota = observed.get(role) or {}
        v2 = quota.get("cpu.max")
        if v2 is not None:
            fields = str(v2).split()
            unlimited = len(fields)==2 and fields[0]=="max" and fields[1].isdigit() and int(fields[1])>0
        else:
            period = quota.get("cpu/cpu.cfs_period_us")
            unlimited = quota.get("cpu/cpu.cfs_quota_us")==-1 and type(period) is int and period>0
        memory_bytes = quota.get("memory.max", quota.get("memory/memory.limit_in_bytes"))
        if memory_bytes != mib * 1024**2:
            raise RuntimeError(f"Shared Sandbox memory limit mismatch for {role}")
        visible = []
        independent = cores
        if unlimited:
            visible = _visible_cpu_hierarchy(child)
            finite = [row for row in visible if row["quota_us"] is not None]
            if any(row["quota_us"] < row["period_us"] * cores or
                   (row["depth"]==0 and row["quota_us"] != row["period_us"] * cores) for row in finite):
                raise RuntimeError(f"Visible cgroup CPU limit mismatch for {role}")
            independent = cores if any(row["quota_us"]==row["period_us"] * cores for row in finite) else None
        else:
            verify_quotas(observed, {role:(cores,mib)})
        result["sidecars"][role] = dict(name=child.name, id=child.object_id, raw_cgroup=quota,
                                        leaf_cpu_unlimited=unlimited, visible_cpu_hierarchy=visible,
                                        independently_visible_cpu_cap_cores=independent)
    return result


@contextmanager
def invariant_watch(database, edge, secret, state):
    """Sample committed PostgreSQL state without taking locks on writes."""
    ended = Event()

    def watch():
        consecutive_misses = 0
        while not ended.is_set():
            reason = None
            try:
                rows = query(database, ["-c", "SET statement_timeout='3s'", "-f", "/opt/sdu/invariants.sql"], secret).splitlines()
                counts = dict(zip(VIOLATIONS, map(int, rows[:len(VIOLATIONS)]), strict=True))
                state["snapshots"] += 1
                consecutive_misses = 0
                if any(counts.values()):
                    reason = "SQL invariant violation"
                    state["violations"] = counts
            except Exception:
                state["missed_snapshots"] += 1
                consecutive_misses += 1
                if consecutive_misses == 3:
                    reason = "SQL safety observations unavailable"
            if reason and not ended.is_set():
                state["stop_reason"] = reason
                try:
                    # Halt requests while retaining the edge and PostgreSQL evidence.
                    status, _, _ = execute(edge, "bash", "-c", """
                        if [[ -r /tmp/sdu-cloud/edge-gateway.pid ]]; then
                          read -r pid < /tmp/sdu-cloud/edge-gateway.pid
                          if [[ "$pid" =~ ^[0-9]+$ && "$(cat /proc/$pid/comm)" == gateway ]]; then
                            kill -STOP "$pid" && exit 0
                          fi
                        fi
                        for file in /proc/[0-9]*/comm; do
                          if read -r name < "$file" && [[ "$name" == haproxy ]]; then
                            pid=${file#/proc/}
                            kill -STOP "${pid%/comm}" && exit 0
                          fi
                        done
                        exit 1
                    """, timeout=5)
                    state["edge_halted"] = status == 0
                except Exception:
                    state["edge_halted"] = False
                return
            if ended.wait(20):
                return

    state.update(snapshots=0, missed_snapshots=0)
    worker = Thread(target=watch, name="private-db-invariants", daemon=True)
    worker.start()
    try:
        yield
    finally:
        ended.set()
        worker.join(timeout=20)
