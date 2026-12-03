# Campus registration opening

This synthetic scenario represents a ten-minute arrival period immediately followed by five minutes of course selection. The participant count, six faculties and four years come from the requested scenario. The sign-in mix, participation, subjects, timetables and demand distribution are modeling assumptions. No university roster or production traffic was imported.

## Catalog and demand

| Quantity | Model |
| --- | ---: |
| Students | 8,000 across 24 faculty/year cohorts of 333–334 |
| Students enrolling / browsing only | 7,600 / 400 |
| Returning sessions / fresh sign-ins | 2,000 / 6,000 |
| Curriculum | 5 distinct subjects per cohort, 120 catalog subjects |
| Lecture streams | 2 or 3 per subject, 300 total |
| Practical groups | 12 per subject, 1,440 total |
| Capacity | 30 per practical group, 43,200 selectable subject seats |
| Planned enrollments | 7,600 × 5 = 38,000 |

Each selectable section combines one lecture stream and one practical group. Choosing it once creates one enrollment and two required timetable meetings. The 120 subjects represent 300 lecture streams plus 1,440 practical groups, or 1,740 distinct teaching sessions in the modeled timetable. In storage the shared lecture appears in each applicable group's meeting rows. A lecture stream's modeled capacity is the sum of its four or six groups. The test assigns each registrant five nonconflicting selections, worth 15 credits, with a planned 22–28 occupied seats per practical group.

## Measured backend traffic

| Phase | HTTP actions | Total |
| --- | --- | ---: |
| Opening, 600 s | 8,000 profile reads, 8,000 catalog reads, 6,000 logins and two CSRF exchanges per fresh login | 34,000 |
| Registration, 300 s | 38,000 reads of section choices, 38,000 enrollment POSTs, 8,000 final schedule reads | 84,000 |
| Both phases | 74,000 reads, including CSRF exchanges, and 44,000 POSTs, including sign-ins | 118,000 |

The opening offers 800 arrivals per minute. Each minute of registration starts a wave of 7,600 subject choices. Clients browse during approximately 25 seconds of the minute, then send their enrollment after 1–3 seconds of think time. The first wave starts at 10:00 on the scenario clock. The planned averages are 13.33 incoming students/s, 56.67 opening HTTP requests/s, 280 registration HTTP requests/s and 126.67 enrollment POSTs/s during registration. The per-second peak is measured separately.

The model counts backend calls on the protected benchmark origin. A browser deployment would also serve approximately 8,000 page navigations if each student opens the site once. HTML, JavaScript, CSS, images, CDN caching and real-world client network latency require separate measurements. The 2,000 returning sessions are prepared before the clock starts. The six thousand fresh sign-ins run on that clock.

## Run and evidence

Use the pinned Modal Python environment. A dry run reads the workspace rates and prints the model.

```sh
python infrastructure/modal/student_selection_benchmark.py --profile campus-opening --active 8000
```

For one authorized run add `--execute --available-credit-usd "$AVAILABLE_MODAL_CREDIT"`. The runner limits the shared app/PostgreSQL/RabbitMQ Sandbox to 16 CPU and 17 GiB for 1,800 seconds. One k6 Function receives 4 CPU and 8 GiB for at most 1,450 seconds. The cost preflight includes the regional reserve, startup, scale-down, build reserve and egress allowance under a USD 3 planning ceiling. The app uses Redis sessions, authenticated TLS, one in-memory decision owner, RabbitMQ publisher confirmation and a batched PostgreSQL projector. Stop and cleanup results are recorded for the exact run.

The run directory retains `campus-requests.tsv.gz` for individual timed HTTP outcomes, the mutation ledger, queue drain, resource samples, SQL checks, and the final `report.json`. Check the observed actors, timed logins, actual waves, response bodies, client failures and request count before evaluating capacity. Reconciliation verifies each student's expected target, final schedules, operation ownership, audit, durability and capacity. Performance Lab exposes the result in **Cloud Runs → Student course selection**.

## Measured result

Run `modal-20261126T193626Z-7b3334` completed both timed phases on November 27, 2026 (Asia/Almaty). The full student-journey gate failed.

| Phase | Actual HTTP / planned | Average requests/s | Peak starts in one second | HTTP p95 / p99 | Unexpected client outcomes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 34,000 / 34,000 | 56.67 | 98 | 71.31 / 73.63 ms | 0 |
| Registration | 83,999 / 84,000 | 280.00 | 807 | 38.37 / 181.39 ms | 2 |

Exactly 800 distinct actors arrived in each of ten minutes. All 6,000 fresh logins and 8,000 profile reads succeeded. The five registration waves produced 7,600, 7,600, 7,600, 7,599 and 7,600 successful enrollments. The peak of 363 enrollment POST starts/s came from one-second bins relative to the measurement clock. For the 37,999 submitted enrollment POSTs, p95 was 12.04 ms and p99 was 94.90 ms.

The fourth subject's section-list GET for synthetic actor 189 timed out after four seconds. The generator skipped the dependent POST. The actor's final schedule returned HTTP 200 with four courses and failed the five-course expectation. Both unexpected outcomes belong to the same journey. The evidence does not identify the component responsible for the delayed GET. A separate operator-side control-plane interruption led to one missed invariant sample; 48 samples were obtained and the final database export completed.

PostgreSQL held 37,999 active enrollments, 37,999 durable decisions and 37,999 audit entries. Every submitted mutation matched its client outcome. All structural invariants passed; the 400 observers held no seats. There were no ownership violations, duplicate enrollments, timetable conflicts or capacity overruns. The largest practical group had 28 of 30 seats occupied. The sampled projector backlog peaked at 118 and drained. Both an HTTP success and the complete expected student state are required for the overall gate: 7,599 of 7,600 registrants received all five subjects. The app stopped with zero active containers and Sandboxes; the temporary evidence volume was deleted.

## Section lookup diagnosis and repeat

The original request from student 189 started at 19:54:08.479 UTC on November 26. Trace `20000000-0000-4000-8000-000000189017` ended four seconds later with client status 0. The recorded HTTP transfer duration was zero. The archive lacked per-phase network timings and a matching gateway trace. During that interval 1,215 other section-list reads succeeded, including 54 for the same course and term. The surrounding resource samples showed zero pending Hikari connections. These observations leave the location of the original network delay unresolved.

The client previously advanced to its next choice when a section lookup timed out. Consequently it never sent the fourth enrollment, and its final schedule check correctly rejected the four-course result. The campus client now retries that authenticated GET once after a 100–199 ms delay. Each attempt retains its four-second timeout and its own trace. A second timeout, an HTTP error, or a response missing the intended section skips the write and fails the journey. The student’s enrollment POST is issued only after validating the returned section, with the original idempotency key.

Every wire attempt contributes to the HTTP timings and error count. A recovered timeout can complete the student's journey and still fail the zero-error HTTP gate. The final SQL check requires all 38,000 assignments, an acknowledged and durable write for each assignment, the expected students' ownership and matching audit. The request archive adds an `attempt` column. The detailed report records client phase timings for failed lookups. The gateway diagnostics file retains matched hop data for a bounded sample of failed lookups and the previously affected student's lookup.

In the Student Portal, a section-list read has a four-second first attempt. A retry shares an 18-second overall deadline with the first attempt and backoff. Switching courses cancels the earlier lookup, and the Next.js proxy forwards cancellation upstream. Only a client-side deadline triggers a retry. In the k6 scenario both attempts retain the original four-second wire timeout, so two timeouts can consume about 8.2 seconds of one student's five-minute registration phase.

### Repeat result

Run `modal-20261127T060159Z-6ed083` passed on November 27, 2026. Both the HTTP and SQL gates passed. The repeat used the same fixture, arrival schedule, five selection waves, backend JAR, k6 binary, region and resource limits as the original run.

| Observed result | Original | Repeat |
| --- | ---: | ---: |
| Completed student journeys with five assigned subjects in PostgreSQL | 7,599 | 7,600 |
| Acknowledged enrollment POSTs with matching durable decisions | 37,999 | 38,000 |
| Unexpected client outcomes | 2 | 0 |
| Section-list timeouts on first attempt | 1 | 0 |
| Registration HTTP p95 / p99 | 38.37 / 181.39 ms | 22.78 / 31.50 ms |
| Registration requests/s, average / peak one-second starts | 280.00 / 807 | 280.00 / 611 |

The repeat completed 118,000 HTTP requests and all 8,000 final schedule checks, with zero dropped iterations. Each of the five waves yielded 7,600 HTTP 201 enrollment responses. Student 189's fourth lookup returned HTTP 200 in 51 ms of client wall time. The corresponding HAProxy row measured 5 ms to upstream headers and zero queue time. No lookup required a retry. Local fault-injection tests separately forced the original timeout and verified recovery in k6 and the Student Portal.

A separate read-only query on the live PostgreSQL sidecar after the queue drained confirmed 7,600 distinct students with five active rows and five distinct assigned courses each. There were exactly 38,000 active rows, no missing or unexpected assignments, and zero active rows for all 400 observers. All 38,000 durable decisions matched an acknowledged write and there were 38,000 audit records. Fifty live invariant snapshots completed without a missed observation. The app stopped with zero active Sandboxes and containers, and its temporary evidence volume was removed. Modal reported USD 1.53285341 before credits for this run.

The run directory contains `campus-student-distribution.json` with the independent SQL and its result, `campus-gateway-diagnostics.json` with selected lookup traces, and `report.json` with both gates and billing. Open `output/sdu-campus-opening-repeat.html` for the interactive replay. It starts at 10:00 on the experiment clock when students begin selecting courses. The five-minute registration phase plays in 25 seconds at the default 12× speed. The chart shows mean rates in five-second intervals and the wave counters count completed HTTP acknowledgements. The student, faculty and SQL tabs show results from the full run. For a presentation without playback controls, use `output/sdu-campus-registration-replay.mp4`.

The **Карта мест** tab in the same offline HTML opens the seat explorer. Its popular-section view uses the independent `population-5s` run `modal-20261126T184727Z-880497`. The campus view uses the 1,440 groups from the campus run above. Each cell represents a confirmed enrollment, ordered by client response time. Ties within a millisecond have no measured ordering. Clicking an occupied cell shows the synthetic student, request and response time, status and final database outcome. The timeline and event filters use only events observed up to the cursor.

The **Архитектура** tab contains a zoomable and downloadable system map. The component explorer follows the browser through the Next.js proxy, the independent k6 ingress, session validation, registration, and monitoring. It distinguishes the synchronous SQL registration mode from the RAM owner and RabbitMQ projector used for the measured campus run. In this run a broker publisher confirm permits the HTTP acknowledgement. The projector acknowledges its message after its PostgreSQL transaction commits.

Open **Поток HTTP** to replay the archive or step through student 189's actual fourth section lookup and subsequent enrollment. Counters use the full archived observations. Moving dots sample the traffic and illustrate the internal route. The SQL series counts enrollment rows by the audit transaction's commit timestamp. k6 and PostgreSQL timestamps come from different clocks. Only timings captured by the respective client, gateway or proxy are reported. The page and its SVG export work offline.
