# Live campus registration in k6

Open the local operator console at [127.0.0.1:18765](http://127.0.0.1:18765/). The archived campus presentation also links to it via **Живой k6**. This console runs a fresh test on this machine when the operator presses Start.

## Run locally

From the repository root on macOS, Linux or WSL2, run:

```sh
python3 infrastructure/benchmark/live_campus.py
```

Use Python 3.10+, a Java 21+ runtime, a PostgreSQL installation with `pgcrypto` and the `initdb`, `postgres` and `psql` programs on PATH. Use an ordinary OS user that can start a private PostgreSQL cluster. Build the executable backend JAR with `./backend/gradlew -p backend bootJar` if missing. Install k6 v2.3 (the project installer is `python3 infrastructure/benchmark/install-k6.py`) or use the existing native binary under `infrastructure/.local/benchmark/tools/k6/`. Keep the console process running during the demo. Ctrl+C stops an active run and waits for cleanup. The console can start another run after the last one finishes.

## Workload

Select student and faculty counts, the maximum number of minutes for the whole journey, and the number of popular subjects. For each popular subject set its seat capacity and the number of students drawn to it. The groups of contenders are disjoint. Everyone attempts five distinct subjects. Ordinary practical groups have up to 30 assigned students and 30 seats. The expected number of full-section answers is the number of popular subjects multiplied by the positive difference between contenders and seats. For the default settings, 40 students make 200 choices, including 10 requests for 4 popular seats. A correct outcome is 194 enrollments and six full-section answers.

k6 issues genuine API calls with per-student credentials, session cookies, CSRF and unique write keys. Actors arrive at uneven intervals and form three overlapping waves. After opening their profile, some students register immediately. Others inspect their schedule or return to the catalog. A student can receive a confirmed enrollment while later students are still logging in. The scenario ends as soon as all journeys finish or the selected deadline expires. Reusable k6 workers are capped at 512. The population field counts distinct students across the window. It is not a simultaneous-VU capacity measurement.

## Read the chart

The runner continuously consumes timestamped k6 JSON points and groups them into one-second wall-clock buckets. The UI polls about once a second. Requests are counted when k6 starts sending them. Entries are distinct authenticated student profile reads. Enrollments count successful client acknowledgements. Expected full-section answers, technical failures and incomplete journeys have separate counters. The final report contains the SQL check and cleanup status. k6's output format is documented in the [Grafana k6 JSON output reference](https://grafana.com/docs/k6/latest/results-output/real-time/json/).

The console provisions a fresh loopback-only PostgreSQL cluster and starts one Spring Boot process with JDBC sessions. This measures the local API path. It excludes browser assets, Next.js rendering, Modal ingress, Redis and RabbitMQ. Use the archived presentation to discuss the separate measured Modal architecture. Larger local configurations share the presenter's machine with k6 and can exceed its capacity.

## Verified local demonstration

On November 27, 2026, run `20261127T071033Z-e4e14bb3` used the default 40-student, two-faculty configuration with a one-minute deadline. It completed 670 HTTP requests, 40 authenticated profile entries, 194 successful enrollments and six expected full-section decisions. The popular section held four students. In 31 one-second buckets a student entered the portal and a student completed an enrollment. All 200 decisions matched PostgreSQL, all eight structural checks passed, and there were zero unexpected failures or dropped iterations. The run stopped its backend and database and removed their scratch directory.

## Evidence and cleanup

Each run gets a private directory under `infrastructure/.local/live-campus/runs/`. The summary is downloadable after completion. The operator can inspect the per-operation evidence locally. Before removing the temporary cluster, the checker reconciles each acknowledged write or full-section decision with its exact database outcome, ownership and audit, looks for overbooking and verifies occupancy of the popular sections. An interrupted run is identified as stopped and retains partial counters. The run stops its backend and database and records cleanup. The panel only accepts same-origin operator commands on loopback. There is no user-configurable request destination or cloud action.

The [English B1 defense script](live-campus-defense-b1.md) accompanies the demonstration.
