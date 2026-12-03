// Tiny stand-in for the Spring backend so the UI can be developed without Java/Docker.
// Field names are a best guess of the real API; run: npm run mock  (listens on 127.0.0.1:18180)
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.MOCK_PORT || 18180);
const TERM = '10000000-0000-4000-8000-000000000002';
const sessions = new Map(); // sessionId -> { csrf, user }
// Each row is one section; several sections can share a course (same courseId/offeringId).
// slot: [weekday 0=Mon..5=Sat, first SDU hour (8 => 08:30–09:20), consecutive hours, type, room].
// Times follow the SDU grid: classes start at HH:30 and every academic hour ends at HH:20.
const CATALOG = [
  ['CSS 305', 'Computer Vision', 3, 5, 'REQUIRED', [
    ['01', 'Demo Instructor A', 28, 19, [[0, 8, 2, 'LECTURE', 'F-104'], [3, 15, 2, 'LAB', 'Lab E-212']]],
    ['02', 'Demo Instructor A', 28, 26, [[1, 13, 2, 'LECTURE', 'F-104'], [4, 10, 2, 'LAB', 'Lab E-212']]]]],
  ['CSS 318', 'Blockchain and Smart Contracts', 3, 5, 'ELECTIVE', [
    ['01', 'Demo Instructor B', 24, 9, [[1, 17, 2, 'LECTURE', 'G-201'], [3, 17, 1, 'PRACTICE', 'G-201']]]]],
  ['CSS 327', 'Game Engine Development', 3, 5, 'ELECTIVE', [
    ['01', 'Demo Instructor C', 18, 14, [[0, 12, 1, 'LECTURE', 'D-310'], [2, 14, 3, 'LAB', 'Lab D-015']]],
    ['02', 'Demo Instructor K', 18, 5, [[5, 10, 3, 'LAB', 'Lab D-015'], [3, 12, 1, 'LECTURE', 'D-310']]]]],
  ['CSS 341', 'Human–Computer Interaction', 2, 4, 'REQUIRED', [
    ['01', 'Demo Instructor D', 35, 21, [[1, 10, 1, 'LECTURE', 'A-402'], [4, 13, 1, 'PRACTICE', 'A-402']]],
    ['02', 'Demo Instructor D', 35, 35, [[2, 18, 2, 'LECTURE', 'Online (Teams)']]]]],
  ['MAT 310', 'Cryptography and Number Theory', 3, 5, 'REQUIRED', [
    ['01', 'Demo Instructor E', 30, 11, [[0, 10, 2, 'LECTURE', 'B-117'], [3, 8, 1, 'PRACTICE', 'B-117']]],
    ['02', 'Demo Instructor L', 30, 24, [[2, 11, 2, 'LECTURE', 'B-210'], [4, 15, 1, 'PRACTICE', 'B-210']]]]],
  ['INF 356', 'Natural Language Processing', 3, 5, 'ELECTIVE', [
    ['01', 'Demo Instructor F', 22, 17, [[1, 15, 2, 'LECTURE', 'F-305'], [4, 8, 2, 'LAB', 'Lab F-019']]]]],
  ['CSS 363', 'Quantum Computing Fundamentals', 2, 4, 'ELECTIVE', [
    ['01', 'Demo Instructor G', 16, 6, [[3, 10, 2, 'LECTURE', 'E-501']]]]],
  ['ROB 220', 'Embedded Systems and Robotics', 3, 5, 'ELECTIVE', [
    ['01', 'Demo Instructor H', 14, 12, [[0, 15, 2, 'LECTURE', 'E-108'], [5, 13, 3, 'LAB', 'Robotics Lab']]],
    ['02', 'Demo Instructor H', 14, 3, [[2, 8, 2, 'LECTURE', 'E-108'], [4, 16, 2, 'LAB', 'Robotics Lab']]]]],
  ['DES 210', 'UI/UX Prototyping Studio', 2, 4, 'ELECTIVE', [
    ['01', 'Demo Instructor I', 20, 8, [[1, 8, 2, 'PRACTICE', 'Design Hub 2']]]]],
  ['CSS 372', 'DevOps and Cloud Infrastructure', 3, 5, 'REQUIRED', [
    ['01', 'Demo Instructor J', 32, 28, [[0, 13, 1, 'LECTURE', 'F-210'], [2, 16, 2, 'LAB', 'Lab F-118']]],
    ['02', 'Demo Instructor M', 32, 10, [[3, 13, 1, 'LECTURE', 'F-210'], [5, 9, 2, 'LAB', 'Lab F-118']]]]],
  ['BUS 240', 'Tech Entrepreneurship', 2, 4, 'ELECTIVE', [
    ['01', 'Demo Instructor N', 45, 39, [[4, 18, 2, 'PRACTICE', 'Business School 3']]]]],
  ['MUS 105', 'Sound Design for Interactive Media', 1, 2, 'ELECTIVE', [
    ['01', 'Demo Instructor O', 12, 4, [[3, 18, 2, 'PRACTICE', 'Media Lab']]]]],
];
const WEEK = Date.parse('2026-12-07T00:00:00+05:00');
const pad2 = (n) => String(n).padStart(2, '0');
const courses = CATALOG.flatMap(([code, title, credits, ects, requirement, sections], i) => sections.map(([sectionCode, instructor, capacity, taken, slots], j) => ({
  courseId: `c00000${pad2(i)}-0000-4000-8000-000000000000`, offeringId: `a00000${pad2(i)}-0000-4000-8000-000000000000`,
  sectionId: `5e000000-0000-4000-8000-00000000${pad2(i)}0${j}`, code, title, credits, ects, requirement, sectionCode, instructor, capacity, taken,
  meetings: slots.map(([day, hour, hours, type, location]) => {
    const s = WEEK + day * 86400000 + (hour * 60 + 30) * 60000;
    return { startsAt: new Date(s).toISOString(), endsAt: new Date(s + (hours * 60 - 10) * 60000).toISOString(), type, location };
  }),
})).map((c) => ({ ...c, start: c.meetings[0].startsAt })));
const uniqueCourses = () => [...new Map(courses.map((c) => [c.courseId, c])).values()];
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
  ['MAT 101', 'Calculus I', 1, 'REQUIRED'], ['CSC 101', 'Introduction to Programming', 1, 'REQUIRED'], ['ENG 101', 'Academic English I', 1, 'REQUIRED'], ['HIS 101', 'History of Kazakhstan', 1, 'REQUIRED'], ['PHY 101', 'Physics I', 1, 'ELECTIVE'],
  ['MAT 102', 'Calculus II', 2, 'REQUIRED'], ['CSC 102', 'Object-Oriented Programming', 2, 'REQUIRED'], ['ENG 102', 'Academic English II', 2, 'REQUIRED'], ['PHL 101', 'Philosophy', 2, 'REQUIRED'], ['KAZ 101', 'Kazakh Language', 2, 'ELECTIVE'],
  ['MAT 201', 'Linear Algebra', 3, 'REQUIRED'], ['CSC 201', 'Computer Architecture', 3, 'REQUIRED'], ['CSC 205', 'Web Development', 3, 'ELECTIVE'], ['SOC 201', 'Sociology', 3, 'ELECTIVE'],
  ['MAT 202', 'Probability and Statistics', 4, 'REQUIRED'], ['CSC 220', 'Operating Systems', 4, 'REQUIRED'], ['CSC 230', 'Computer Networks', 4, 'REQUIRED'], ['ECO 201', 'Economics', 4, 'ELECTIVE'],
  ['CSC 320', 'Machine Learning', 6, 'ELECTIVE'], ['CSC 330', 'Information Security', 6, 'REQUIRED'], ['CSC 340', 'Mobile Development', 6, 'ELECTIVE'],
  ['CSC 410', 'Distributed Systems', 7, 'REQUIRED'], ['CSC 420', 'Cloud Computing', 7, 'ELECTIVE'], ['CSC 430', 'Compiler Construction', 7, 'ELECTIVE'],
  ['CSC 490', 'Senior Project', 8, 'REQUIRED', 10], ['CSC 495', 'Internship', 8, 'REQUIRED', 10],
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
// 15-week semester, 10 weeks already marked; each course gets its own absence tendency so some approach the 30% limit.
const WEEKS_TOTAL = 15, WEEKS_DONE = 10;
function attendanceFor(user) {
  return active().map((e) => {
    const c = courses.find((x) => x.sectionId === e.sectionId);
    const cut = [5, 18, 33, 47][h(user + c.offeringId + 'bias') % 4]; // % chance of ABSENT per class
    const marks = [];
    for (let w = 0; w < WEEKS_TOTAL; w++) for (const [k, mt] of c.meetings.entries()) {
      const startsAt = new Date(Date.parse(mt.startsAt) - (WEEKS_DONE - w) * 7 * 86400000).toISOString();
      const r = h(user + c.sectionId + w + ':' + k) % 100;
      const status = w >= WEEKS_DONE ? null : r < cut ? 'ABSENT' : r < cut + 7 ? 'LATE' : r < cut + 10 ? 'EXCUSED' : 'PRESENT';
      marks.push({ meetingId: `${c.sectionId}-${w}-${k}`, startsAt, type: mt.type, status });
    }
    const cnt = (s) => marks.filter((m) => m.status === s).length;
    const marked = marks.filter((m) => m.status).length;
    const attended = cnt('PRESENT') + cnt('LATE') + cnt('EXCUSED');
    return { offeringId: c.offeringId, code: c.code, title: c.title, credits: c.credits, total: marks.length, marked,
      present: cnt('PRESENT'), late: cnt('LATE'), excused: cnt('EXCUSED'), absent: cnt('ABSENT'),
      percent: ((attended * 100) / marked).toFixed(1), marks: marks.filter((m) => m.status).reverse() };
  });
}
function curriculum(user) {
  const done = Object.fromEntries(transcriptLines(user).map((l) => [l.code, l.letter]));
  const enrolled = new Set(active().map((e) => courses.find((x) => x.sectionId === e.sectionId).code));
  const hours = (code) => { const x = h(code + 'hrs'); return { teor: 1 + (x % 2), pr: `${(x >> 3) % 2}+${1 + ((x >> 5) % 2)}` }; };
  const items = [...PLAN.map(([code, title, semester, requirement, ects = 5]) => ({ code, title, semester, requirement, credits: ects >= 10 ? 6 : 3, ects, ...hours(code) })),
    ...uniqueCourses().map((c) => ({ code: c.code, title: c.title, semester: / 3/.test(c.code) ? 6 : 5, requirement: c.requirement, credits: c.credits, ects: c.ects, ...hours(c.code) }))];
  const status = (code) => { const l = done[code]; return l && l !== 'F' ? 'COMPLETED' : enrolled.has(code) ? 'IN_PROGRESS' : l === 'F' ? 'FAILED' : 'PLANNED'; };
  const sems = [...new Set(items.map((i) => i.semester))].sort((a, b) => a - b).map((semester) => {
    const list = items.filter((i) => i.semester === semester).map(({ semester: _s, ...i }) => ({ ...i, letter: done[i.code] ?? null, status: status(i.code) }));
    return { semester, credits: list.reduce((a, i) => a + i.credits, 0), ects: list.reduce((a, i) => a + i.ects, 0), courses: list };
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
    const items = uniqueCourses().filter((c) => (!q || `${c.code} ${c.title}`.toLowerCase().includes(q)) && (!avail || courses.some((x) => x.courseId === c.courseId && x.capacity > x.taken)))
      .map((c) => ({ courseId: c.courseId, offeringId: c.offeringId, code: c.code, title: c.title, credits: c.credits, ects: c.ects }));
    return json(res, 200, { items, hasMore: false });
  }
  let m = /^\/courses\/([^/]+)\/sections$/.exec(path);
  if (m) {
    const list = courses.filter((x) => x.courseId === m[1]);
    if (!list.length) return json(res, 404, { code: 'RESOURCE_NOT_FOUND', message: 'Not found' });
    return json(res, 200, {
      observedAt: new Date().toISOString(), cache: false, timezone: 'Asia/Almaty',
      sections: list.map((c) => ({ sectionId: c.sectionId, capacity: c.capacity, availableSeats: c.capacity - c.taken, meetings: c.meetings })),
      sectionDetails: list.map((c) => ({ sectionId: c.sectionId, sectionCode: c.sectionCode, instructorName: c.instructor })),
    });
  }
  if (path === '/me/enrollments') return json(res, 200, enrollments);
  if (path === '/me/schedule') {
    const act = active();
    return json(res, 200, {
      termId: TERM, timezone: 'Asia/Almaty', observedAt: new Date().toISOString(), credits: String(credits()),
      enrollments: act,
      meetings: act.flatMap((e) => { const c = courses.find((x) => x.sectionId === e.sectionId); return c.meetings.map((mt) => ({ sectionId: c.sectionId, ...mt })); }),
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
    if (!c) return json(res, 404, { code: 'RESOURCE_NOT_FOUND', message: 'Not found' });
    const overlaps = (a, b) => Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt);
    if (active().some((e) => e.offeringId === c.offeringId)) return done(409, { code: 'ALREADY_ENROLLED', message: 'Already enrolled', retryable: false });
    if (active().some((e) => courses.find((x) => x.sectionId === e.sectionId).meetings.some((a) => c.meetings.some((b) => overlaps(a, b))))) return done(409, { code: 'SCHEDULE_CONFLICT', message: 'Schedule conflict', retryable: false });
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
