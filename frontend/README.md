# SDU Student Portal — frontend

Next.js (App Router, TypeScript) client for the Spring Boot backend in `../backend`.
The browser only talks to this app; `app/api/student/[...path]` proxies to the backend's `/api/v1/*`
and forwards the `SESSION` cookie, CSRF header and `Idempotency-Key`.

## Run

```sh
npm install
# backend origin (default http://127.0.0.1:18180, the port used by infrastructure/student-demo.sh)
export SDU_BACKEND_ORIGIN=http://127.0.0.1:8080   # if you use ./gradlew bootRun
npm run dev                                        # http://127.0.0.1:3132/student
```

Backend with demo data and accounts: `bash infrastructure/student-demo.sh` from the repo root
(login `synthetic-demo`, password in the printed `credentials.env`). With `--with-portal` the script
starts this app as well.

No Java/Docker at hand? `npm run mock` starts a stand-in backend on :18180 (login `synthetic-demo` / `demo`).

## Pages

- `/student` — catalog: search, "open seats only", pagination
- `/student/browse` — registration browser: filters (department, credits, open seats, sort), course list and
  section panel side by side, enroll/withdraw in place, time-conflict and credit-limit warnings, and a weekly
  timetable that previews a section when you hover it (`?course=<id>` keeps the selection in the URL)
- `/student/courses/[id]` — sections, instructors, meetings, seats; enroll / withdraw
- `/student/schedule` — timetable, credit meter, withdraw, history

## Behaviour worth knowing

- Enroll/withdraw send a random UUID `Idempotency-Key`. It is kept in localStorage until the server gives a final
  answer; after a network error, 503 or `REQUEST_IN_PROGRESS` the same key is retried, never a new one.
- Business denials (`SECTION_FULL`, `SCHEDULE_CONFLICT`, `CREDIT_LIMIT_EXCEEDED`, …) are shown as readable messages.
- Seat counts are advisory; the server re-checks on enrollment.
- JSON readers in `lib/model.ts` accept several field spellings. If something shows as empty, use
  "Show raw data" on the course page and adjust the reader to the real field name.
