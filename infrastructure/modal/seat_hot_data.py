"""Recorded seat demand in action slot 25 of the synthetic population-5s benchmark."""
import gzip
import json
from pathlib import Path
import re

from mixed_evidence import UUID, parse_client_ledger


HOT_SECTION = '93000000-0000-4000-8000-000000000001'
CONTENDERS = range(7501, 8001)
TRACE = re.compile(r'^20000000-0000-4000-8000-(\d{12})$')


def slot_claims(starts, responses, db_lines, origin, duration):
    """Join the k6 attempts to PostgreSQL by correlation, principal, key and target."""
    hot = []
    other_ends = []
    actors = set()
    claims = {}
    for trace, request in starts.items():
        match = TRACE.fullmatch(trace)
        if not match:
            raise ValueError('Unexpected synthetic traffic identity')
        actor, slot = divmod(int(match[1]), 1000)
        popular = request['target'] == HOT_SECTION
        if popular != (actor in CONTENDERS and slot == 25):
            raise ValueError('Popular section actor or action slot mismatch')
        if slot != 25:
            continue
        if (not 1 <= actor <= 8000 or actor in actors or request['attempt'] != 1
                or request['route'] != 'enroll' or request['principal'] != f'81000000-0000-4000-8000-{actor:012d}'):
            raise ValueError('Unexpected enrollment identity or duplicate slot request')
        actors.add(actor)
        response = responses.get(trace)
        if (not response or response['unexpected'] or response['source'] != 'backend'
                or response['response_correlation'] != trace or response['outcome'] not in ('success', 'business_denial')):
            raise ValueError('Missing or unacknowledged client result')
        claims[trace] = (request, response, actor, popular)

    matched = set()
    for line in db_lines:
        principal, operation, key, target, _, state, status, code, trace, episode, final, _, commit, *rest = line.rstrip('\n').split('\t')
        if trace not in claims:
            if target == HOT_SECTION:
                raise ValueError('A durable popular decision has no client request')
            continue
        request, response, actor, popular = claims[trace]
        if (trace in matched or operation != 'ENROLL' or state != 'COMPLETED' or not commit.isdigit()
                or (principal, key, target) != (request['principal'], request['key'], request['target'])
                or (int(status), code) != (response['status'], response['code'])):
            raise ValueError('Durable decision disagrees with the client request or response')
        if code == 'ENROLLED':
            if (not UUID.fullmatch(episode) or (status, final, episode, response['outcome'])
                    != ('201', 'ACTIVE', response['enrollment'], 'success')):
                raise ValueError('Missing active enrollment or mismatched enrollment identity')
        elif not (popular and code == 'SECTION_FULL' and status == '409' and episode == final == r'\N'
                  and response['outcome'] == 'business_denial' and response['enrollment'] == '-'):
            raise ValueError('Unrecognized PostgreSQL enrollment outcome')
        matched.add(trace)
        start, end = request['started_ms'] - origin, response['ended_ms'] - origin
        if not (0 <= start < duration and start <= end):
            raise ValueError('Request lies outside the recorded demand window')
        if popular:
            hot.append([actor, start, end, int(status), code])
        else:
            other_ends.append(end)
    if matched != claims.keys():
        raise ValueError('Missing PostgreSQL decision for a recorded request')
    # Actor order is a stable identifier only. Client clocks have millisecond resolution.
    return sorted(hot), sorted(other_ends)


def load_hot(run_directory):
    """Return synthetic [actor, sendMs, receiptMs, HTTP status, SQL code] per contender.

    Times are relative to the scheduled slot start on the k6 clock. otherEndsMs holds
    receipt times of successful regular enrollments with the same action index. The
    durable status is a final SQL observation; receipt order is not DB allocation order.
    """
    directory = Path(run_directory)
    report = json.loads((directory / 'report.json').read_text())
    gateway = json.loads((directory / 'gateway-slot-25-observation.json').read_text())
    sql = json.loads((directory / 'selection-sql-gate.json').read_text())
    spec, metrics = report['selection'], report['metrics']
    if (report['id'] != directory.name or gateway['run_id'] != report['id'] or report['kind'] != 'student-selection'
            or spec['profile'] != 'population-5s' or gateway['profile'] != spec['profile']
            or report['status'] not in ('passed', 'failed') or not report.get('finished_at')):
        raise ValueError('Expected evidence from one completed population-5s run')
    slot = gateway['scheduled_slot']
    if slot['one_based_action'] != 25 or slot['scheduled_start_seconds'] != 120 or slot['scheduled_end_exclusive_seconds'] != 125:
        raise ValueError('Unexpected source window for the popular section')
    origin = metrics['window_started_ms'] + slot['scheduled_start_seconds'] * 1000
    duration = (slot['scheduled_end_exclusive_seconds'] - slot['scheduled_start_seconds']) * 1000
    starts, responses = parse_client_ledger((directory / 'measure-ledger.log.gz').read_bytes())
    with gzip.open(directory / 'selection-database.tsv.gz', 'rt', encoding='ascii') as database:
        events, other_ends = slot_claims(starts, responses, database, origin, duration)
    enrolled = sum(status == 201 for _, _, _, status, _ in events)
    full = len(events) - enrolled
    hot, other = gateway['popular'], gateway['other_students_whole_scheduled_slot']
    capacity = report['fixture']['popular_capacity']
    final_occupied = sql['counts']['hot_occupied']
    if (set(row[0] for row in events) != set(CONTENDERS) or enrolled > capacity
            or enrolled != metrics['hot_enrolled'] or full != metrics['hot_full'] or enrolled != final_occupied
            or hot['status_counts'] != {'201': enrolled, '409': full} or hot['ingress'] != len(events)
            or len(other_ends) != other['status_counts']['201'] or sql['passed'] != report['sql_invariants_passed']):
        raise ValueError('Per-actor receipts disagree with SQL, gateway or k6 totals')
    observed = metrics['requests']
    planned = spec['population'] * (spec['measurement_seconds'] // spec['pace_seconds'])
    skipped = metrics['skipped_scheduled_actions']
    if observed + skipped != planned:
        raise ValueError('Incomplete evidence for whole-run scheduling outcome')
    return dict(runId=report['id'], status=report['status'], sqlPassed=sql['passed'], capacity=capacity,
                durationMs=max(duration, max(row[2] for row in events), max(other_ends, default=0)),
                scheduledDurationMs=duration, originMs=origin, events=events, otherEndsMs=other_ends,
                population=spec['population'], expectedActions=planned, observedActions=observed,
                skippedActions=skipped, unexpectedErrors=metrics['errors'], finalOccupied=final_occupied,
                otherReads=other['status_counts']['200'], strictSchedulePassed=report['measure_gate']['http']['checks']['complete_schedule'])
