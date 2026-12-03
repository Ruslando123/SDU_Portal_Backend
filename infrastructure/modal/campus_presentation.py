"""Export an offline replay of a campus benchmark and one synthetic student's course choices."""
import argparse
import csv
import gzip
import json
import math
from pathlib import Path
import re
from datetime import datetime


BIN_MS = 5_000
MEASURE_MS = 900_000
COHORTS = 24
ENROLL_STEPS = {11, 13, 15, 17, 19}
STEPS = {0, 1, 2, 3, 4, 20, *range(10, 20)}
DEMO_STUDENT = 189
OUTCOMES = {"success", "business_denial", "rate_limited", "unavailable", "timeout", "transport", "http_error", "contract"}


def finite(value):
    return value if type(value) in (int, float) and math.isfinite(value) and value >= 0 else None


def number_fields(source, names):
    return {key: finite(source.get(key)) for key in names.split()}


def boolean(value):
    return value if type(value) is bool else None


def timeline(archive, metrics):
    epoch = finite(metrics.get("window_started_ms"))
    if epoch is None or not archive.is_file():
        return None
    bins = [[0] * 5 for _ in range(MEASURE_MS // BIN_MS)]
    # Columns represent request starts, distinct first arrivals, completed logins, enrollments and errors.
    groups = [[0] * COHORTS for _ in bins]
    waves = [[0] * 5 for _ in bins]
    student_events = []
    first_seen = set()
    samples = 0
    last_ms = 0
    outside = 0
    with gzip.open(archive, "rt", encoding="ascii", newline="") as source:
        rows = csv.DictReader(source, delimiter="\t")
        header = ["actor", "slot", "start_ms", "end_ms", "http_duration_ms", "status", "outcome"]
        if rows.fieldnames not in (header, [*header, "attempt"]):
            raise ValueError("Unexpected campus request evidence schema")
        for row in rows:
            samples += 1
            if samples > 156_000:
                raise ValueError("Request evidence exceeds the campus profile limit")
            actor, slot = int(row["actor"]), int(row["slot"])
            start, end = int(row["start_ms"]) - epoch, int(row["end_ms"]) - epoch
            if slot not in STEPS or not 1 <= actor <= 8_000 or end < start:
                raise ValueError("Invalid campus request event")
            status, attempt = int(row["status"]), int(row.get("attempt", 1))
            outcome = row["outcome"]
            if (outcome not in OUTCOMES or not (status == 0 or 100 <= status <= 599)
                or attempt not in (1, 2) or (attempt == 2 and slot not in (10, 12, 14, 16, 18))):
                raise ValueError("Invalid campus HTTP attempt")
            if actor == DEMO_STUDENT and slot >= 10:
                kind = "schedule" if slot == 20 else "enroll" if slot in ENROLL_STEPS else "sections"
                student_events.append(dict(slot=slot, kind=kind, round=(slot - 10) // 2 + 1 if slot < 20 else None,
                                           attempt=attempt, startMs=start, endMs=end, status=status, outcome=outcome))
            last_ms = max(last_ms, end)
            start_bin, end_bin = int(start // BIN_MS), int(end // BIN_MS)
            if 0 <= start_bin < len(bins):
                bins[start_bin][0] += 1
                first_slot = 3 if (actor - 1) // 20 % 4 == 0 else 0
                if slot == first_slot and actor not in first_seen:
                    bins[start_bin][1] += 1
                    first_seen.add(actor)
            if 0 <= end_bin < len(bins):
                ok = outcome == "success"
                bins[end_bin][4] += int(not ok)
                if ok and slot == 1:
                    bins[end_bin][2] += 1
                if ok and slot in ENROLL_STEPS:
                    bins[end_bin][3] += 1
                    groups[end_bin][(actor - 1) * COHORTS // 8_000] += 1
                    waves[end_bin][(slot - 11) // 2] += 1
            if not (0 <= start_bin < len(bins) and 0 <= end_bin < len(bins)):
                outside += 1
    if finite(metrics.get("requests")) is not None and samples != metrics["requests"]:
        raise ValueError("Saved HTTP request count and archived evidence disagree")
    full_window = metrics.get("duration_seconds") == MEASURE_MS / 1000
    observed_bins = len(bins) if full_window else min(len(bins), math.ceil(last_ms / BIN_MS)) if samples else 0
    return dict(bins=bins[:observed_bins], cohorts=groups[:observed_bins], waves=waves[:observed_bins], full=full_window,
                outside=outside, partialLast=not full_window and bool(last_ms % BIN_MS),
                studentEvents=sorted(student_events, key=lambda event: (event["startMs"], event["slot"], event["attempt"])))


def replay_data(directory):
    report = json.loads((directory / "report.json").read_text())
    selection = report.get("selection") or {}
    if (selection.get("profile") != "campus-opening" or report.get("kind") != "student-selection"
        or report.get("status") not in ("passed", "failed") or not report.get("finished_at")
        or not re.fullmatch(r"modal-\d{8}T\d{6}Z-[\da-f]{6}", report.get("id", ""))):
        raise ValueError("Expected a final campus-opening report")
    metrics = report.get("metrics") or {}
    sql_path = directory / "selection-sql-gate.json"
    sql = json.loads(sql_path.read_text()) if sql_path.exists() else {}
    scenario = sql.get("scenario") or report.get("selection_scenario") or {}
    counts = sql.get("counts") or report.get("selection_counts") or {}
    cohorts = {}
    for item in scenario.get("cohorts") or []:
        faculty, year = item.get("faculty"), item.get("year")
        if type(faculty) is not int or type(year) is not int or not (1 <= faculty <= 6 and 1 <= year <= 4):
            raise ValueError("Unexpected campus cohort")
        index = str((faculty - 1) * 4 + year - 1)
        if index in cohorts:
            raise ValueError("Duplicate campus cohort")
        cohorts[index] = number_fields(item, "planned_students completed_students confirmed_enrollments")
    phases = metrics.get("phases") or {}
    gate = report.get("measure_gate") or {}
    started_at = report.get("started_at")
    if started_at:
        started_at = datetime.fromisoformat(started_at).isoformat()
    db_courses = None
    distribution = directory / "campus-student-distribution.json"
    if distribution.is_file():
        student_sql = json.loads(distribution.read_text(encoding="utf-8"))
        if student_sql.get("run_id") != report["id"]:
            raise ValueError("Student SQL distribution belongs to another run")
        actor_counts = (student_sql.get("counts") or {}).get(f"actor_{DEMO_STUDENT}") or {}
        db_courses = finite(actor_counts.get("distinct_courses"))
    trace = timeline(directory / "campus-requests.tsv.gz", metrics)
    rounds = metrics.get("registration_rounds") or []
    if len(rounds) > 5:
        raise ValueError("Unexpected registration round")
    payload = dict(
        run=report["id"], result=report["status"], sql=boolean(sql.get("passed", report.get("sql_invariants_passed"))),
        startedAt=started_at, measuredAtMs=finite(metrics.get("window_started_ms")),
        waves=[dict(round=index+1, **number_fields(item, "target seen successful first_start_ms last_start_ms"))
               for index, item in enumerate(rounds)],
        student=dict(id=DEMO_STUDENT, dbCourses=db_courses, events=trace.pop("studentEvents") if trace else []),
        structural=boolean(report.get("sql_structural_passed")),
        reconciliation=number_fields(sql.get("reconciliation") or report.get("operation_reconciliation") or {},
                                     "intents durable_operations inconsistent unobserved_durable missing_mutation_responses"),
        http=boolean((gate.get("http") or {}).get("passed")), cleanup=boolean((report.get("cleanup") or {}).get("verified")),
        cost=finite((report.get("cost") or {}).get("actual_usd")),
        plan=number_fields(selection, "active_students registration_students subjects_per_student subjects lecture_streams practice_groups planned_total_http planned_enrollments"),
        measured=number_fields(metrics, "unique_actors requests login enrolled errors p95_ms unique_registrants"),
        recovery=number_fields(metrics.get("section_read_recovery") or {},
                               "primary_timeouts retry_attempts retry_successes retry_failures"),
        journeys=boolean((gate.get("http") or {}).get("journeys_passed")),
        counts=number_fields(counts, "active durable audit ownership_violations shared_lecture_over_capacity"),
        complete=finite(scenario.get("students_with_all_choices")), cohorts=cohorts,
        phases={name:number_fields(phases.get(name) or {}, "requests rps peak_requests_per_second p95_ms p99_ms errors")
                for name in ("opening", "registration")},
        trace=trace)
    if payload["http"] and payload["trace"] and not payload["trace"]["outside"]:
        trace = payload["trace"]["bins"]
        keys = ("requests", "unique_actors", "login", "enrolled", "errors")
        if any(sum(row[i] for row in trace) != payload["measured"][key] for i, key in enumerate(keys)):
            raise ValueError("Replay disagrees with the passed HTTP gate")
        for i, wave in enumerate(payload["waves"]):
            if sum(row[i] for row in payload["trace"]["waves"]) != wave["successful"]:
                raise ValueError("Replay wave disagrees with the registration report")
        if payload["sql"] and (len(cohorts) != COHORTS or any(
            sum(group[i] for group in payload["trace"]["cohorts"]) != cohorts[str(i)]["confirmed_enrollments"]
            for i in range(COHORTS)
        )):
            raise ValueError("Replay cohort counts disagree with the passed SQL gate")
    return payload


def inline_json(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":")).replace("<", "\\u003c")


def seat_view(directory, payload, hot_run):
    assets = Path(__file__).parent
    comparison = hot_run or directory.parent / "modal-20261126T184727Z-880497"
    if payload["result"] != "passed" or not (directory / "campus-student-distribution.json").is_file():
        if hot_run is not None:
            raise ValueError("The campus seat map requires a passed run with final SQL distribution evidence")
        return ""
    if hot_run is None and not (comparison / "report.json").is_file():
        return ""
    from seat_campus_data import load_campus
    from seat_hot_data import load_hot

    sources = {"hot": load_hot(comparison), "campus": load_campus(directory)}
    content = (assets / "seat_explorer.html").read_text(encoding="utf-8")
    content += '<script type="application/json" id="seat-data">' + inline_json(sources) + '</script>'
    return content + "<script>" + (assets / "seat_explorer.js").read_text(encoding="utf-8") + "</script>"


def replay_views(directory, payload, hot_run):
    assets = Path(__file__).parent
    seats = seat_view(directory, payload, hot_run)
    architecture = ""
    extra_css = ""
    if payload["result"] == "passed" and (directory / "campus-requests.tsv.gz").is_file():
        from campus_architecture_data import load_architecture
        evidence = load_architecture(directory)
        architecture = (assets / "campus_architecture.html").read_text(encoding="utf-8")
        for marker, asset in [("__ARCH_MAP__", "architecture_map.svg"), ("__ARCH_ATLAS__", "architecture_atlas.html")]:
            architecture = architecture.replace(marker, (assets / asset).read_text(encoding="utf-8"))
        architecture += '<script type="application/json" id="arch-data">' + inline_json(evidence) + '</script>'
        architecture += "<script>" + (assets / "campus_architecture.js").read_text(encoding="utf-8") + "</script>"
        extra_css = (assets / "campus_architecture.css").read_text(encoding="utf-8")
    if not seats and not architecture:
        return "", "", ""
    links = ['<a id="nav-overview" href="#overview" aria-current="page">Повтор регистрации</a>']
    if seats:
        links.append('<a id="nav-seats" href="#seats">Карта мест</a>')
    if architecture:
        links.append('<a id="nav-architecture" href="#architecture">Архитектура</a>')
    nav = '<nav class="view-links" aria-label="Разделы повтора">' + "".join(links) + "</nav>"
    navigation_script = (assets / "seat_navigation.js").read_text(encoding="utf-8")
    return (nav, (assets / "seat_explorer.css").read_text(encoding="utf-8") + extra_css,
            seats + architecture + "<script>" + navigation_script + "</script>")


def export(directory, destination, hot_run=None):
    payload = replay_data(directory)
    template_path = Path(__file__).with_name("campus_replay.html")
    page = template_path.read_text(encoding="utf-8")
    if page.count("__CAMPUS_JSON__") != 1 or page.count("__CAMPUS_PLAYER__") > 1:
        raise ValueError("Unexpected campus replay template markers")
    if "__CAMPUS_PLAYER__" in page:
        player = template_path.with_name("campus_replay.js").read_text(encoding="utf-8")
        page = page.replace("__CAMPUS_PLAYER__", player)
    navigation, styles, explorer = replay_views(directory, payload, hot_run)
    page = page.replace("__SEAT_NAV__", navigation).replace("__SEAT_STYLES__", styles)
    page = page.replace("__SEAT_EXPLORER__", explorer).replace("__CAMPUS_JSON__", inline_json(payload))
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(page, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--hot-run", type=Path, help="Archived population-5s run for the embedded seat comparison")
    args = parser.parse_args()
    export(args.directory, args.destination, args.hot_run)
