# Student course selection on Modal

The population is 8,000 synthetic students. Active students, actions started per second, HTTP requests per second, and decisions committed per second are distinct measurements. The older 2,500-VU enrollment/withdrawal loop is a stress test, not a traffic forecast for registration day.

| Active regular students | Typical action interval | Planned actions/s | Planned retained registrations in 5 min |
| ---: | ---: | ---: | ---: |
| 1,000 | 5 s | 200 | 3,000 |
| 2,000 | 5 s | 400 | 6,000 |
| 4,000 | 5 s | 800 | 12,000 |
| 8,000 | 5 s | 1,600 | 24,000 |

The action mix (three enrollments in sixty actions) is a hypothesis. Replace it with anonymized event counts, timing and course popularity distributions from a real registration period if available. Do not claim a verified campus population or capacity from this fixture alone. Each run starts with empty enrollments; the correct final state for selection is **occupied seats**, not an empty database. A separate switch scenario covers deliberate changes.

The catalog has 192 distributed offerings with 125 places each, arranged in three non-conflicting time slots, plus one popular section with 100 places. The instructor's timetable, appeal procedures and production traffic are not simulated. In the `popular-60s` and `popular-5s` profiles, 500 additional eligible students compete for 100 places alongside a background cohort drawn from the same population. Opening login and refresh are separate scenarios.

### Full population with an overlapping five-second spike

`--profile population-5s --active 8000` prepares 8,000 distinct authenticated synthetic sessions. All 8,000 act once per five-second slot for 300 seconds. At 120–125 seconds, students 7,501 through 8,000 spend their scheduled action on the popular section. An ordinary enrollment that conflicts with this slot moves to slot 36 for that student. Everyone retains three planned distributed enrollments. The 500 contenders are included in the 8,000. The server, database seed, message broker and projector match the qualified 2,000-background-plus-500 run. The single four-core generator has an 8 GiB limit; session preparation precedes measurement.

The schedule contains 480,000 HTTP actions, including 24,000 distributed enrollments and 500 popular-section claims. The five-second spike schedules 536 ordinary enrollments alongside the 500 claims. Qualification requires all 60 slots, all clients, the expected request outcomes, gateway evidence that all 500 claims arrived within five seconds, and successful ordinary enrollments during that interval. PostgreSQL must match each identity, section and outcome. The expected final state is 24,100 active enrollments, 400 full-section denials and 24,500 durable decisions after the projector drains. Reports retain the measured counts even when a check fails.

Use the pinned Python/Modal environment in [the deployment guide](modal-deployment.md). Build the verified JAR and run `python infrastructure/modal/prepare.py` when changing the gateway or build. Obtain the live-cost plan first:

```sh
python infrastructure/modal/student_selection_benchmark.py --profile selection --active 1000
```

For one paid attempt, add `--execute --available-credit-usd "$AVAILABLE_MODAL_CREDIT"` with the current verified spending allowance. Never pass a token in that argument. The runner checks prerequisite evidence, an idle workspace, and current pricing. There is no public launch control. The next ordinary step is `--profile selection --active 2000`. Use `--profile popular-60s` and then `--profile popular-5s` with the qualified background size. Each invocation starts its own fixture and stops its resources; perform a new budget check between runs. Stop the ladder at a failed gate. Opening or high-concurrency scenarios require their own evidence.

Performance Lab → **Cloud runs → Student course selection** reads saved reports. Missing measurements remain absent. Historical smoke, stress and local replay reports stay separate. The test topology still has one RAM decision owner, Redis sessions, a private PostgreSQL Sidecar, one RabbitMQ broker, and a bounded batch of eight. Successful lab checks do not establish host-loss durability.

## Local validation

Every paid benchmark first checks the filesystem containing the local run reports. It requires at least 256 MiB available and writes, flushes and syncs a private 96 MiB disposable file there. A short write, quota error or failed sync stops the launch before allocating cloud resources. The probe is removed immediately; existing reports are never deleted. This is a point-in-time check, not a reservation: keep the host disk free during evidence export. Read-only plans do not write the probe.

The seeded PostgreSQL 18 database, unchanged JVM and RabbitMQ owner reached readiness with all 8,000 eligible students. A local HTTP check verified CSRF/session handling and three enrollments in different slots. In a separate low-concurrency correctness check, 500 distinct contenders received exactly 100 enrollments and 400 `SECTION_FULL` responses. One ordinary student kept three other enrollments: 103 active seats, 503 decisions and 503 audit records, with matching actors and keys. This checks correctness only; it does not measure a five-second spike. The temporary local validation services were stopped.

## Controlled cloud measurements (2026-11-20)

| Run ID | Regular actors | HTTP requests / actions per second | HTTP p95 / p99 (ms) | Final seats / durable decisions | Outcome |
| --- | ---: | ---: | ---: | ---: | --- |
| `modal-20261120T090651Z-5a11a3` | 1,000 | 60,000 / 200 | 21.09 / 22.45 | 3,000 / 3,000 | Passed |
| `modal-20261120T091539Z-b82f6e` | 2,000 | 120,000 / 400 | 43.00 / 44.31 | 6,000 / 6,000 | Failed evidence gate |
| `modal-20261120T092706Z-24fa6e` | 2,000 | 120,000 / 400 | 45.49 / 47.32 | 6,000 / 6,000 | Passed |

All three measured the full 300 seconds, with no HTTP failures, skipped actions, dropped or interrupted iterations. SQL, ownership, audit and durable outcomes matched on every run. On the first 2,000-actor attempt the backend sampler could not be saved locally; a write probe in the report directory reproduced ENOSPC. It is retained as failed. After clearing a regenerable local build cache, the unchanged repeat passed the entire gate. Both qualified runs had 59 in-window backlog observations, peak pending 1 and zero net growth. HikariCP pending and PostgreSQL lock waiters were zero in the samples, not a guarantee that no short waits occurred. The qualified 2,000-actor run averaged **20 successful enrollments/s**, distinct from its 400 HTTP requests/s.

## Full-population result (2026-11-26 UTC)

Run `modal-20261126T184727Z-880497` completed the 300-second measurement with 8,000 authenticated actors. The exact schedule gate **failed**. k6 sent 479,999 of 480,000 requests, recorded one skipped action and zero unexpected responses, client timeouts or dropped iterations. The missing action was student 6,520's first catalog read. The first two five-second start buckets contained 7,998 and 8,001 actions; each of the remaining 58 contained 8,000. Measured throughput was 1,599.997 HTTP requests/s with client p95 of 13.20 ms and p99 of 436.05 ms.

All 500 popular-section claims reached the gateway within 4,890 ms. The clients saw 100 successful enrollments and 400 expected `SECTION_FULL` outcomes. The other 7,500 actors made 6,964 successful reads and 536 successful enrollments in that scheduled slot. Of those enrollments, 534 arrived between the first and last popular claim.

PostgreSQL reconciliation passed for every one of the 24,500 decisions, with matching audit records and no retries or unresolved operations. All 8,000 students retained their three distributed seats, including the 400 students whose extra popular choice was full. The database contained 24,100 active enrollments. The projector drained, its sampled backlog peaked at three decisions, and all structural invariants passed. The prior allocation `modal-20261126T184349Z-50ea30` stopped during the quota preflight before dispatching the generator. Both apps stopped, with no active Sandboxes or containers and both temporary evidence volumes removed. The per-run `report.json` records Modal's metered billing as it becomes available.
