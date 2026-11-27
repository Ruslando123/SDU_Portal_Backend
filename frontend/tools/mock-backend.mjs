// Tiny stand-in for the Spring backend so the UI can be developed without Java/Docker.
// Field names are a best guess of the real API; run: npm run mock  (listens on 127.0.0.1:18180)
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.MOCK_PORT || 18180);
const TERM = '10000000-0000-4000-8000-000000000002';
const sessions = new Map(); // sessionId -> { csrf, user }
const courses = [
  ['CSC-210', 'Data Structures', 3, 'A01', 'Demo Instructor A', 30, 0],
  ['CSC-240', 'Database Systems', 4, 'A01', 'Demo Instructor B', 24, 0],
  ['MAT-205', 'Discrete Mathematics', 3, 'A01', 'Demo Instructor C', 20, 0],
  ['CSC-310', 'Software Architecture', 5, 'A01', 'Demo Instructor A', 18, 0],
  ['QA-101', 'Single-seat Workshop', 1, 'A01', 'Demo Instructor A', 1, 0],
].map(([code, title, credits, sectionCode, instructor, capacity, taken], i) => ({
  courseId: `c000000${i}-0000-4000-8000-000000000000`, offeringId: `o000000${i}-0000-4000-8000-000000000000`,
  sectionId: `5e000000-0000-4000-8000-00000000000${i}`, code, title, credits, sectionCode, instructor, capacity, taken,
  start: new Date(Date.now() + (i + 2) * 86400000).toISOString(),
}));
const enrollments = []; // { enrollmentId, sectionId, offeringId, status, enrolledAt, withdrawnAt }
const replays = new Map();


// ---- academic records (mirrors /api/v1/me/grades|transcript|attendance|curriculum) ----
const h = (str) => { // FNV-1a with a final avalanche so near-identical inputs spread out
  let x = 2166136261;
  for (const ch of str) x = Math.imul(x ^ ch.charCodeAt(0), 16777619) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x45d9f3b) >>> 0; x ^= x >>> 16;
  return x >>> 0;
};
const SCALE = [[95, 'A', 4], [90, 'A-', 3.67], [85, 'B+', 3.33], [80, 'B', 3], [75, 'B-', 2.67], [70, 'C+', 2.33], [65, 'C', 2], [60, 'C-', 1.67], [55, 'D+', 1.33], [50, 'D', 1], [0, 'F', 0]];
const grade = (score) => SCALE.find(([min]) => score >= min);
const PLAN = [
  ['MAT-101', 'Calculus I', 1, 'REQUIRED'], ['CSC-101', 'Introduction to Programming', 1, 'REQUIRED'], ['ENG-101', 'Academic English I', 1, 'REQUIRED'], ['HIS-101', 'History of Kazakhstan', 1, 'REQUIRED'], ['PHY-101', 'Physics I', 1, 'ELECTIVE'],
  ['MAT-102', 'Calculus II', 2, 'REQUIRED'], ['CSC-102', 'Object-Oriented Programming', 2, 'REQUIRED'], ['ENG-102', 'Academic English II', 2, 'REQUIRED'], ['PHL-101', 'Philosophy', 2, 'REQUIRED'], ['KAZ-101', 'Kazakh Language', 2, 'ELECTIVE'],
  ['MAT-201', 'Linear Algebra', 3, 'REQUIRED'], ['CSC-201', 'Computer Architecture', 3, 'REQUIRED'], ['CSC-205', 'Web Development', 3, 'ELECTIVE'], ['SOC-201', 'Sociology', 3, 'ELECTIVE'],
  ['MAT-202', 'Probability and Statistics', 4, 'REQUIRED'], ['CSC-220', 'Operating Systems', 4, 'REQUIRED'], ['CSC-230', 'Computer Networks', 4, 'REQUIRED'], ['ECO-201', 'Economics', 4, 'ELECTIVE'],
  ['CSC-320', 'Machine Learning', 6, 'ELECTIVE'], ['CSC-330', 'Information Security', 6, 'REQUIRED'], ['CSC-340', 'Mobile Development', 6, 'ELECTIVE'],
  ['CSC-410', 'Distributed Systems', 7, 'REQUIRED'], ['CSC-420', 'Cloud Computing', 7, 'ELECTIVE'], ['CSC-430', 'Compiler Construction', 7, 'ELECTIVE'],
  ['CSC-490', 'Senior Project', 8, 'REQUIRED', 10], ['CSC-495', 'Internship', 8, 'REQUIRED', 10],
];
const TERMS = { 1: 'FALL-2024', 2: 'SPRING-2025', 3: 'FALL-2025', 4: 'SPRING-2026' };
const PROGRAM = { programCode: 'CS-BSC', title: 'Computer Science', degree: 'Bachelor of Science', totalCredits: '240.00', admissionYear: 2024, advisor: 'Demo Advisor A' };
const transcriptLines = (user) => PLAN.filter((p) => p[2] <= 4).map(([code, title, sem, , cr = 5]) => {
  const score = h(user + code + 'f') % 29 === 0 ? 41 : 58 + (h(user + code) % 43);
  const [, letter, points] = grade(score);
  return { sem, code, title, credits: cr, score, letter, points };
});
function transcript(user) {
  let tc = 0, tq = 0;
  const terms = Object.entries(TERMS).map(([sem, termCode]) => {
    const lines = transcriptLines(user).filter((l) => l.sem === Number(sem));
    const c = lines.reduce((a, l) => a + l.credits, 0), q = lines.reduce((a, l) => a + l.credits * l.points, 0);
    tc += c; tq += q;
    return { termCode, credits: c, gpa: (q / c).toFixed(2), cumulativeCredits: tc, cumulativeGpa: (tq / tc).toFixed(2),
      courses: lines.map(({ code, title, credits, score, letter, points }) => ({ code, title, credits, score, letter, points: points.toFixed(2) })) };
  });
  return { program: PROGRAM, terms, totalCredits: tc, gpa: (tq / tc).toFixed(2) };
}
function gradesFor(user) {
  return active().map((e) => {
    const c = courses.find((x) => x.sectionId === e.sectionId);
    const components = [['MIDTERM_1', 30, true], ['MIDTERM_2', 30, true], ['FINAL', 40, false]].map(([component, max, rec]) => ({
      component, maxScore: max, score: rec ? Math.round(max * (0.55 + (h(user + c.offeringId + component) % 46) / 100) * 10) / 10 : null,
      recordedAt: rec ? new Date(Date.now() - 86400000 * 20).toISOString() : null,
    }));
    const recorded = components.filter((x) => x.score !== null);
    return { offeringId: c.offeringId, code: c.code, title: c.title, credits: c.credits, components,
      earned: recorded.reduce((a, x) => a + x.score, 0), possible: 100, recordedPossible: recorded.reduce((a, x) => a + x.maxScore, 0),
      complete: false, total: null, letter: null };
  });
}
function attendanceFor(user) {
  return active().map((e) => {
    const c = courses.find((x) => x.sectionId === e.sectionId);
    const marks = Array.from({ length: 8 }, (_, k) => {
      const startsAt = new Date(Date.parse(c.start) - (8 - k) * 7 * 86400000).toISOString();
      const r = h(user + c.sectionId + k) % 100;
      return { meetingId: `${c.sectionId}-${k}`, startsAt, type: 'LECTURE', status: r < 80 ? 'PRESENT' : r < 88 ? 'LATE' : r < 92 ? 'EXCUSED' : 'ABSENT' };
    });
    const cnt = (s) => marks.filter((m) => m.status === s).length;
    const attended = cnt('PRESENT') + cnt('LATE') + cnt('EXCUSED');
    return { offeringId: c.offeringId, code: c.code, title: c.title, total: marks.length, marked: marks.length,
      present: cnt('PRESENT'), late: cnt('LATE'), excused: cnt('EXCUSED'), absent: cnt('ABSENT'),
      percent: ((attended * 100) / marks.length).toFixed(1), marks };
  });
}
function curriculum(user) {
  const done = Object.fromEntries(transcriptLines(user).map((l) => [l.code, l.letter]));
  const enrolled = new Set(active().map((e) => courses.find((x) => x.sectionId === e.sectionId).code));
  const items = [...PLAN.map(([code, title, semester, requirement, cr = 5]) => ({ code, title, semester, requirement, credits: cr })),
    ...courses.map((c) => ({ code: c.code, title: c.title, semester: c.code.startsWith('CSC-3') ? 6 : 5, requirement: c.code.startsWith('QA') ? 'ELECTIVE' : 'REQUIRED', credits: c.credits }))];
  const status = (code) => { const l = done[code]; return l && l !== 'F' ? 'COMPLETED' : enrolled.has(code) ? 'IN_PROGRESS' : l === 'F' ? 'FAILED' : 'PLANNED'; };
  const sems = [...new Set(items.map((i) => i.semester))].sort((a, b) => a - b).map((semester) => {
    const list = items.filter((i) => i.semester === semester).map(({ semester: _s, ...i }) => ({ ...i, letter: done[i.code] ?? null, status: status(i.code) }));
    return { semester, credits: list.reduce((a, i) => a + i.credits, 0), courses: list };
  });
  const all = sems.flatMap((s) => s.courses);
  return { program: PROGRAM, semesters: sems, completedCredits: all.filter((i) => i.status === 'COMPLETED').reduce((a, i) => a + i.credits, 0), plannedCredits: all.reduce((a, i) => a + i.credits, 0) };
}

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const readBody = (req) => new Promise((r) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => r(d)); });
const cookieOf = (req) => /SESSION=([^;]+)/.exec(req.headers.cookie || '')?.[1];
const active = () => enrollments.filter((e) => e.status === 'ACTIVE');
const credits = () => active().reduce((s, e) => s + courses.find((c) => c.sectionId === e.sectionId).credits, 0);

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname.replace(/^\/api\/v1/, '');
  let sid = cookieOf(req);
  let session = sid && sessions.get(sid);
  const newCookie = {};
  if (!session) {
    sid = randomUUID();
    session = { csrf: randomUUID(), user: null };
    sessions.set(sid, session);
    newCookie['set-cookie'] = `SESSION=${sid}; Path=/; HttpOnly; SameSite=Lax`;
  }
  const unsafe = req.method !== 'GET';
  if (unsafe && req.headers['x-csrf-token'] !== session.csrf) return json(res, 403, { error: 'Forbidden' }, newCookie);
  const needUser = () => (session.user ? true : (json(res, 401, { code: 'AUTHENTICATION_REQUIRED', message: 'Sign in first', retryable: false }), false));

  if (path === '/auth/csrf') return json(res, 200, { token: session.csrf, headerName: 'X-CSRF-TOKEN', parameterName: '_csrf' }, newCookie);
  if (path === '/auth/login') {
    const f = new URLSearchParams(await readBody(req));
    if (!['synthetic-demo', 'synthetic-peer'].includes(f.get('username')) || f.get('password') !== 'demo') return json(res, 401, { code: 'AUTHENTICATION_FAILED', message: 'Bad credentials' });
    session.user = f.get('username'); session.csrf = randomUUID();
    return json(res, 200, { principalId: session.user, studentId: '10000000-0000-4000-8000-000000000001', role: 'STUDENT' });
  }
  if (path === '/auth/logout') { session.user = null; session.csrf = randomUUID(); return json(res, 200, { code: 'LOGGED_OUT' }); }
  if (path === '/me' || path === '/auth/me') return needUser() && json(res, 200, { principalId: session.user, studentId: '10000000-0000-4000-8000-000000000001', role: 'STUDENT' });
  if (!needUser()) return;

  if (path === '/terms') return json(res, 200, [{ termId: TERM, code: 'FALL-2026', startDate: '2026-09-01', endDate: '2026-12-20', timezone: 'Asia/Almaty', creditLimit: '18.00' }]);
  if (path === '/courses') {
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const avail = url.searchParams.get('available') === 'true';
    const items = courses.filter((c) => (!q || `${c.code} ${c.title}`.toLowerCase().includes(q)) && (!avail || c.capacity > c.taken))
      .map((c) => ({ courseId: c.courseId, offeringId: c.offeringId, code: c.code, title: c.title, credits: c.credits }));
    return json(res, 200, { items, hasMore: false });
  }
  let m = /^\/courses\/([^/]+)\/sections$/.exec(path);
  if (m) {
    const c = courses.find((x) => x.courseId === m[1]);
    if (!c) return json(res, 404, { code: 'RESOURCE_NOT_FOUND', message: 'Not found' });
    return json(res, 200, {
      observedAt: new Date().toISOString(), cache: false, timezone: 'Asia/Almaty',
      sections: [{ sectionId: c.sectionId, capacity: c.capacity, availableSeats: c.capacity - c.taken,
        meetings: [{ startsAt: c.start, endsAt: new Date(Date.parse(c.start) + 5400000).toISOString(), type: 'LECTURE', location: 'Demo Campus' }] }],
      sectionDetails: [{ sectionId: c.sectionId, sectionCode: c.sectionCode, instructorName: c.instructor }],
    });
  }
  if (path === '/me/enrollments') return json(res, 200, enrollments);
  if (path === '/me/schedule') {
    const act = active();
    return json(res, 200, {
      termId: TERM, timezone: 'Asia/Almaty', observedAt: new Date().toISOString(), credits: String(credits()),
      enrollments: act,
      meetings: act.map((e) => { const c = courses.find((x) => x.sectionId === e.sectionId); return { sectionId: c.sectionId, startsAt: c.start, endsAt: new Date(Date.parse(c.start) + 5400000).toISOString(), type: 'LECTURE', location: 'Demo Campus' }; }),
      courseTitles: Object.fromEntries(act.map((e) => [e.offeringId, courses.find((x) => x.sectionId === e.sectionId).title])),
    });
  }
  if (path === '/me/profile') return json(res, 200, { studentId: '10000000-0000-4000-8000-000000000001', studentNumber: session.user, displayName: session.user === 'synthetic-peer' ? 'Synthetic Demo Peer' : 'Synthetic Demo Student', status: 'ACTIVE', registeredOn: '2024-08-18', program: PROGRAM });
  if (path === '/me/grades') return json(res, 200, { termId: TERM, courses: gradesFor(session.user) });
  if (path === '/me/transcript') return json(res, 200, transcript(session.user));
  if (path === '/me/attendance') return json(res, 200, { termId: TERM, courses: attendanceFor(session.user) });
  if (path === '/me/curriculum') return json(res, 200, curriculum(session.user));
  const key = req.headers['idempotency-key'];
  if (unsafe && !key) return json(res, 400, { code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Idempotency-Key required', retryable: false });
  if (key && replays.has(key)) { const r = replays.get(key); return json(res, r.status, r.body, { 'idempotency-replayed': 'true' }); }
  const done = (status, body) => { replays.set(key, { status, body }); json(res, status, body, { 'idempotency-replayed': 'false' }); };
  m = /^\/sections\/([^/]+)\/enrollments$/.exec(path);
  if (m && req.method === 'POST') {
    if (process.env.MOCK_FLAKY && Math.random() < 0.5) return json(res, 503, { code: 'TEMPORARILY_UNAVAILABLE', message: 'Try again', retryable: true });
    const c = courses.find((x) => x.sectionId === m[1]);
    if (active().some((e) => e.sectionId === m[1])) return done(409, { code: 'ALREADY_ENROLLED', message: 'Already enrolled', retryable: false });
    if (c.capacity - c.taken <= 0) return done(409, { code: 'SECTION_FULL', message: 'Section full', retryable: false });
    if (credits() + c.credits > 18) return done(409, { code: 'CREDIT_LIMIT_EXCEEDED', message: 'Credit limit', retryable: false });
    c.taken++;
    const e = { enrollmentId: randomUUID(), sectionId: c.sectionId, offeringId: c.offeringId, termId: TERM, status: 'ACTIVE', enrolledAt: new Date().toISOString(), withdrawnAt: null };
    enrollments.push(e);
    return done(201, { code: 'ENROLLED', enrollmentId: e.enrollmentId, sectionId: e.sectionId, termId: TERM, status: 'ACTIVE', decidedAt: e.enrolledAt, retryable: false });
  }
  m = /^\/(?:me\/)?enrollments\/([^/]+)$/.exec(path);
  if (m && req.method === 'DELETE') {
    const e = enrollments.find((x) => x.enrollmentId === m[1]);
    if (!e) return json(res, 404, { code: 'RESOURCE_NOT_FOUND', message: 'Not found' });
    if (e.status === 'ACTIVE') { e.status = 'WITHDRAWN'; e.withdrawnAt = new Date().toISOString(); courses.find((c) => c.sectionId === e.sectionId).taken--; }
    return done(200, { code: 'WITHDRAWN', enrollmentId: e.enrollmentId, status: 'WITHDRAWN', retryable: false });
  }
  json(res, 404, { code: 'RESOURCE_NOT_FOUND', message: 'Unknown route' });
}).listen(PORT, '127.0.0.1', () => console.log(`Mock backend on http://127.0.0.1:${PORT} (login synthetic-demo / demo)`));
