// A single shared-iterations k6 process drives one authenticated journey per synthetic actor.
// The operator provisions the loopback fixture and supplies its manifest before measurement.
import http from 'k6/http';
import exec from 'k6/execution';
import {sleep} from 'k6';
import {SharedArray} from 'k6/data';
import {Counter} from 'k6/metrics';
import {uuid} from './lib/api.js';

const origin = __ENV.SDU_ORIGIN;
const password = __ENV.SDU_STUDENT_PASSWORD;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !password || !__ENV.LIVE_PLAN) {
  throw new Error('Live campus requires a private synthetic fixture and its loopback application URL');
}
const fixture = new SharedArray('isolated live campus plan', () => {
  const {actors, ...config} = JSON.parse(open(__ENV.LIVE_PLAN));
  if (!Number.isInteger(config.students) || config.students < 1 || config.students > 8000 ||
      !Number.isInteger(config.durationSeconds) || config.durationSeconds < 5 ||
      config.durationSeconds > 3600 || !uuidPattern.test(config.termId) ||
      !Array.isArray(actors) || actors.length !== config.students ||
      config.subjectsPerStudent !== 5) throw new Error('Invalid live campus plan');
  const logins = new Set(), students = new Set(), principals = new Set();
  for (const actor of actors) {
    if (!/^live-student-\d{5}$/.test(actor.login) || !uuidPattern.test(actor.student) ||
        !uuidPattern.test(actor.principal) || !Array.isArray(actor.choices) ||
        actor.choices.length !== config.subjectsPerStudent ||
        !actor.choices.every(c => uuidPattern.test(c.course) && uuidPattern.test(c.section) && typeof c.hot === 'boolean') ||
        new Set(actor.choices.map(c => c.course)).size !== config.subjectsPerStudent ||
        new Set(actor.choices.map(c => c.section)).size !== config.subjectsPerStudent ||
        logins.has(actor.login) || students.has(actor.student) || principals.has(actor.principal)) {
      throw new Error('Invalid or duplicate synthetic identity or subject in live campus fixture');
    }
    logins.add(actor.login); students.add(actor.student); principals.add(actor.principal);
  }
  return [config, ...actors];
});
const plan = fixture[0];
const workers = Math.min(plan.students, 512, Math.max(8, Math.ceil(20 * plan.students / plan.durationSeconds)));
const counter = name => new Counter('campus_live_' + name);
const started = counter('http_started'), completed = counter('http_completed');
const logins = counter('login'), entered = counter('entered'), enrolled = counter('enrolled');
const full = counter('full'), errors = counter('errors'), finished = counter('finished');
const decisions = counter('decision');
export const options = {
  scenarios:{campus:{executor:'shared-iterations', vus:workers, iterations:plan.students,
    maxDuration:plan.durationSeconds + 's', gracefulStop:'0s'}},
  systemTags:['method','name','status','error_code','expected_response'],
  summaryTrendStats:['p(50)','p(95)','p(99)'],
  thresholds:{
    campus_live_errors:['count==0'], campus_live_login:['count==' + plan.students],
    campus_live_entered:['count==' + plan.students], campus_live_finished:['count==' + plan.students],
    campus_live_decision:['count==' + plan.students * plan.subjectsPerStudent],
    dropped_iterations:['count==0'],
  },
};

function gcd(a, b) {
  while (b !== 0) { const remainder = a % b; a = b; b = remainder; }
  return a;
}
let stride = Math.max(1, Math.floor(plan.students * 0.618));
while (gcd(stride, plan.students) !== 1) stride++;

// Arrivals come in three waves. Each actor's subsequent delays depend only on that actor.
function arrivalFraction(index) {
  const portion = index / Math.max(1, plan.students - 1);
  if (portion < .30) return portion * .40;
  if (portion < .72) return .12 + (portion - .30) * 1.07;
  return .5694 + (portion - .72) * .78;
}
function variation(actor, stage) {
  let v = Math.imul(actor, 0x45d9f3b) + Math.imul(stage, 0x1b873593);
  v = Math.imul(v ^ (v >>> 16), 0x85ebca6b);
  return ((v ^ (v >>> 13)) >>> 0) / 4294967296;
}
function think(actor, stage) {
  const pace = [0.2, 0.55, 1, 2.3, 0.8][actor % 5];
  sleep(Math.min(0.95, plan.durationSeconds * .004) * pace * (.15 + .85 * variation(actor, stage)));
}
function selectionOrder(choices, number) {
  const hot = choices.filter(choice => choice.hot);
  const regular = choices.filter(choice => !choice.hot);
  const start = number % regular.length;
  const ordered = regular.slice(start).concat(regular.slice(0, start));
  return hot.concat(number % 2 === 0 ? ordered : ordered.reverse());
}

const ok = http.expectedStatuses(200);
const created = http.expectedStatuses(201);
const hotResponse = http.expectedStatuses(201, 409);
function request(route, method, path, payload, headers, check, expected = ok) {
  const trace = uuid();
  started.add(1, {route});
  const res = http.request(method, origin + path, payload, {
    headers:{...headers, 'X-Correlation-Id':trace}, tags:{name:route},
    timeout:'4s', redirects:0, responseCallback:expected,
  });
  completed.add(1, {route, status:String(res.status)});
  let body;
  try { body = res.json(); } catch (_) { body = null; }
  if (body && check(res, body, trace)) return body;
  const transport = res.error_code === 1050 || /timed?\s*out|timeout/i.test(res.error || '') ? 'timeout':'transport';
  const reason = !res.status ? transport : res.status >= 400 ? 'http' : 'contract';
  errors.add(1, {route, status:String(res.status), reason});
  return null;
}

export default function () {
  const index = exec.scenario.iterationInTest;
  const number = (index * stride) % plan.students + 1;
  const actor = fixture[number];
  const arrival = exec.scenario.startTime + arrivalFraction(index) * plan.durationSeconds * 1000;
  const delay = arrival - Date.now();
  if (delay > 0) sleep(delay / 1000);

  const query = '?termId=' + plan.termId;
  const cookie = () => http.cookieJar().cookiesForURL(origin + '/').SESSION?.[0];
  const validIdentity = body => body.studentId === actor.student && body.principalId === actor.principal && body.role === 'STUDENT';
  const csrf = route => request(route, 'GET', '/api/v1/auth/csrf', null, {},
    (res, body) => res.status === 200 && body.headerName === 'X-CSRF-TOKEN' && typeof body.token === 'string' && body.token.length > 0);
  const first = csrf('initial_csrf');
  if (!first) return;
  const before = cookie();
  think(number, 0);
  if (!request('login', 'POST', '/api/v1/auth/login', {username:actor.login, password},
      {[first.headerName]:first.token}, (res, body) => res.status === 200 && validIdentity(body) && !!before && !!cookie() && cookie() !== before)) return;
  logins.add(1);
  const token = csrf('authenticated_csrf');
  if (!token) return;
  if (!request('profile', 'GET', '/api/v1/me', null, {}, (res, body) => res.status === 200 && validIdentity(body))) return;
  entered.add(1);
  think(number, 1);
  const catalog = () => request('catalog', 'GET', '/api/v1/courses' + query, null, {},
    (res, body) => res.status === 200 && Array.isArray(body.items) && body.items.length > 0);
  if (!catalog()) return;

  const accepted = new Set();
  const schedule = () => request('schedule', 'GET', '/api/v1/me/schedule' + query, null, {},
    (res, body) => res.status === 200 && body.termId === plan.termId && Array.isArray(body.enrollments) &&
      Number(body.credits) === 3 * accepted.size && body.enrollments.length === accepted.size &&
      new Set(body.enrollments.map(e => e.sectionId)).size === accepted.size && body.enrollments.every(e => accepted.has(e.sectionId)));
  const choices = selectionOrder(actor.choices, number);
  const behavior = number % 4;
  if (behavior === 2 && !schedule()) return;
  let resolved = 0;
  for (let i = 0; i < choices.length; i++) {
    const choice = choices[i];
    if (i === 2 && behavior === 0) schedule();
    if (i === 2 && behavior === 3) catalog();
    think(number, 2 + i * 2);
    const sections = request('sections', 'GET', '/api/v1/courses/' + choice.course + '/sections' + query,
      null, {}, (res, body) => res.status === 200 && Array.isArray(body.sections) && body.sections.some(s => s.id === choice.section));
    if (!sections) continue;
    think(number, 3 + i * 2);
    const key = uuid();
    const outcome = request('enroll', 'POST', '/api/v1/sections/' + choice.section + '/enrollments',
      null, {[token.headerName]:token.token, 'Idempotency-Key':key}, (res, body, trace) =>
        body.correlationId === trace && (
          (res.status === 201 && body.code === 'ENROLLED' && body.sectionId === choice.section &&
            body.termId === plan.termId && body.status === 'ACTIVE' && uuidPattern.test(body.enrollmentId)) ||
          (choice.hot && res.status === 409 && body.code === 'SECTION_FULL')
        ), choice.hot ? hotResponse : created);
    if (!outcome) continue;
    resolved++;
    // Only this private evidence stream includes per-operation tags for post-run SQL reconciliation.
    const evidence = {actor:String(number), section:choice.section, key, outcome:outcome.code === 'ENROLLED' ? 'enrolled':'full'};
    if (outcome.code === 'ENROLLED') {
      accepted.add(choice.section);
      evidence.enrollment = outcome.enrollmentId;
      enrolled.add(1, {section_type:choice.hot ? 'hot':'regular'});
    } else full.add(1);
    decisions.add(1, evidence);
  }
  if (schedule() && resolved === plan.subjectsPerStudent) finished.add(1);
}
