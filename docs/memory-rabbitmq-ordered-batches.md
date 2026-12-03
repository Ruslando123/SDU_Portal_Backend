# Ordered projector batch comparison

This experiment changes the number of adjacent confirmed decisions projected in a single PostgreSQL transaction. Batch size 1 is the control; the first candidate is 8. The maximum allowed is 16. The synchronous Student Portal remains the release baseline. Do not treat any new setting as qualified at 2,500 VUs until its own complete measurement and reconciliation pass.

The last single-event run (`modal-20261111T125149Z-d9d538`) reached 2,322 VUs. Over 51.182 sampled seconds, the journal confirmed 433.55 decisions/s and projected 238.19/s; the pending limit then rejected operations. The earlier report, artifacts and conclusions remain in [the original investigation](memory-rabbitmq-projector-optimization.md).

## Local checks and cloud preflight

On 2026-11-20 two local replays of the same synthetic workload used real RabbitMQ and PostgreSQL. Each repetition warmed up both modes and then timed four windows (single, eight, eight, single), each with 128 new decisions already queued. The test counted distinct database transaction IDs and checked final enrollment and audit state. Observed rates in window order (decisions/s):

| Repetition | Single | Eight | Eight | Single |
| --- | ---: | ---: | ---: | ---: |
| 1 | 392.45 | 583.43 | 508.02 | 215.06 |
| 2 | 305.96 | 501.09 | 505.61 | 332.02 |

Across 512 decisions per setting, total decisions divided by total elapsed time gives approximately **297/s for single and 522/s for eight**. This measures draining a queued sequence into PostgreSQL; it excludes HTTP traffic, concurrent publishers, and contention with request handlers. The narrower second comparison still favored batching. Integration tests also exercised a late transaction failure, loss of the broker connection after commit but before ACK, replay with a dependent suffix, and a lone delivery with the automatic worker.

## Modal result: 2,500-VU qualification failed

Run `modal-20261120T075008Z-a4f4e0` used the verified batch setting of eight with the unchanged hardware, TLS, pool and thread limits. All 2,500 actors authenticated before load (one login transport retry). The fixture contained 5,000 synthetic students and 5,040 seats. k6 aborted at its safety threshold about 2.78 seconds into the intended 30-second plateau, after a 60-second ramp. The 120-second measurement was never started.

| Diagnostic ramp including aborted tail | Single, previous run | Eight, this run |
| --- | ---: | ---: |
| Actual peak VUs | 2,322 | 2,500 |
| k6 elapsed (s) | 56.84 | 62.78 |
| HTTP RPS including errors | 1,412.48 | 1,410.03 |
| HTTP p95 / p99 (ms) | 371.55 / 659.65 | 1,546.61 / 1,939.07 |
| HTTP 503 | 4,120 | 4,931 |
| Client-confirmed mutations/s | 400.15 | 393.49 |
| SQL decisions committed/s | 227.64 | 240.10 |

These were different ramps and abort points, not a matched steady-state A/B. In the new run 88,525 requests included 4,802 application overload responses and 129 other 503s without the application code (including reads). Three interrupted requests with status zero are separate. There were zero dropped and 2,500 interrupted iterations. Successful HTTP acknowledgements averaged 201.52 enrollments/s and 191.96 withdrawals/s. The p95 of 809.86 ms for the partial target window is not the full-ramp percentile or a passing SLO.

The accepted rate exceeded the durable rate by about 153 decisions/s. The HTTP/commit timestamp reconstruction puts the peak backlog near the 10,000 guard (cross-clock estimate). A direct in-flight sample also showed 7,817 pending. Before recovery, 24,707 confirmed decisions had drained in 4,046 transactions: 6.11 decisions/transaction, 13.61 ms mean projector time and 17.79 ms per nonempty cycle **including drain**. The saved backend sample series was empty; exact in-ramp batch occupancy and HikariCP peaks are unavailable. PostgreSQL had no sampled lock waiters across 58 samples; this does not exclude short waits. There is no per-request HAProxy evidence attributing the 129 uncoded 503s.

An independent reconstruction from the immutable audit transaction IDs and PostgreSQL commit timestamps is available even without the backend samples. During the 40–55 s interval after k6 scenario start, all **326** committed transactions contained exactly eight decisions (2,608 events = **173.87/s**); HTTP acknowledgements averaged **590.67/s**. Mean time between successive commits was 45.96 ms; the interval from the first idempotency claim in a batch to commit averaged 16.57 ms on the database clock. The difference cannot be attributed to RabbitMQ or the pool without stage-specific timings. Fully occupied batches still fell behind.

Recovery resolved 2,195/2,195 interrupted or incomplete journeys in 23.25 s. All 28,494 durable outcomes matched the audit and operation ledgers; final active enrollments and allocated seats were zero. All eight structural checks and 16 live snapshots passed, with zero missed snapshots. The App stopped, zero active Sandboxes/containers remained and the temporary evidence Volume was deleted. Modal initially attributed $0.62967030 before credits; the report holds the latest available billing snapshot. Raw ledgers and the exact configuration are in the local run directory; Performance Lab displays the failed ramp separately from sustained measurements.

Keep batching opt-in. Before spending on another run, profile the serial projector under concurrent HTTP traffic: separate the time to pull deliveries, acquire the JDBC connection, run ordered SQL, commit, and ACK. Compare batches at a fixed arrival rate before another mixed ramp. Raising the pending limit would delay rejection without increasing durable throughput.

Billing update, 2026-11-20 08:07 UTC: **$0.64509428 before credits**. The memory runner now uses bounded compressed transfer for backend samples and retains the last valid local copy on failure. This export fix passed the local tests; it cannot reconstruct the missing timeline after Sandbox shutdown.

Use the pinned Python 3.12 / Modal 1.6.3 environment and JDK 21 described in [deployment](modal-deployment.md). Use synthetic fixtures only. From the repository root:

```sh
(cd backend && ./gradlew test bootJar)
python infrastructure/modal/prepare.py
python -m unittest discover -s infrastructure/modal -p 'test_*.py'
go test infrastructure/modal/gateway.go infrastructure/modal/gateway_test.go
python infrastructure/modal/memory_load_benchmark.py --projector-batch-size 8
```

The last command only fetches current Workspace rates and prints the plan. It creates no Modal resources and needs no credit estimate as input. Check the actual available balance in [Modal Usage & Billing](https://modal.com/settings/usage); a billing report gives metered usage and does not establish available wallet credits. Never place credentials in the command line or report.

Only after local correctness tests pass and available credit covers the complete attempt:

```sh
python infrastructure/modal/memory_load_benchmark.py --projector-batch-size 8 \
  --available-credit-usd "${CONFIRMED_AVAILABLE_CREDIT_USD:?enter verified available credit}" --execute
```

An invocation runs one setting; there is no automatic A/B suite, retry or escalation. For a new independent single-event control, use `--projector-batch-size 1` with a separately confirmed remaining allowance. The plan includes a 1,440-second 16 CPU / 17 GiB Sandbox, up to four sequential 4 CPU / 4 GiB Function invocations (two phases and optional recovery), the existing 1.75 regional multiplier, build reserve and egress allowance. On 2026-11-20 the live Workspace rates produced **$2.45896889 before credits per attempt**. The runner rejects plans over $2.50 and execution with less than $2.50 confirmed. This is a conservative estimate, not a provider-enforced spending limit.

## What to compare

Both settings use the same JAR, 5,000-student fixture, 20 sections, original timeouts, one ordered owner, HAProxy, Redis sessions, PostgreSQL/RabbitMQ Sidecars, 80 Tomcat threads and 24 JDBC connections. The runner records the requested batch size, JAR/binary and source hashes, verifies the effective setting against the private backend metric before k6, and uses separate result directories. No credentials, students, keys or SQL strings are added to metrics.

- Compare successful registration and withdrawal rates, HTTP p95/p99, 503s, interrupted/dropped iterations, backlog growth and projected decisions/s in identical measurement windows. An aborted ramp is evidence of a failed run; its rates cannot stand in for a steady-state result.
- Each window includes `warmup_projector_batches` or `measure_projector_batches`: acknowledged events, projector transaction count, estimated mean events per batch, mean time inside the projector per transaction and mean nonempty receive/project/ACK cycle time. Counter deltas share sample boundaries, so sampling concurrent with an ACK can differ by one batch. The cycle excludes empty-poll sleep; it is not a per-request latency. Missing observations remain null.
- Batch 8 is a maximum, not a forced fill. Under light load the measured average may be close to one. Compare batch occupancy before attributing a throughput change to transaction batching. Preserve the original per-event timer semantics for batch size 1.
- HTTP qualification still requires the full 30-second target warmup and 120-second measurement, 57,000 and 228,000 iterations respectively, no unexpected errors, no dropped or interrupted iterations, p95 < 1,000 ms and p99 <= 2,000 ms. k6 explicitly exports its existing dropped-iterations counter even when zero. Missing drop telemetry cannot qualify this runner.
- The broker must drain before and after recovery. SQL invariants, matching confirmed decisions/durable outcomes/audits, no unexplained active enrollment and the existing bounded-lag gate remain mandatory. Acknowledged events may be redelivered after a lost consumer ACK; replay must preserve the permanent event hash, seat count and audit identity. Recovery does not erase original HTTP failures.

After export, use `python infrastructure/modal/memory_load_analysis.py RUN_ID` on the new result only and `python infrastructure/modal/billing.py --date YYYY-MM-DD --run-id RUN_ID` for later attribution. Verify the App stopped, Sidecars terminated with the Sandbox, zero remaining App containers, and the evidence Volume was deleted. See [Modal billing](https://modal.com/docs/guide/billing) and [the runbook](memory-rabbitmq-load.md) for accounting and emergency cleanup. An ephemeral single-broker host is not a production durability guarantee.
