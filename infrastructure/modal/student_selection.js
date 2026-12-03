import http from 'k6/http';
import exec from 'k6/execution';
import {sleep} from 'k6';
import {SharedArray} from 'k6/data';
import {Counter, Gauge, Rate, Trend} from 'k6/metrics';

const profile = __ENV.SDU_SELECTION_PROFILE;
const active = Number(__ENV.SDU_ACTIVE);
const population = profile === 'population-5s';
const hot = population || ['popular-60s', 'popular-5s'].includes(profile);
const opening = ['login-opening','refresh-opening'].includes(profile);
const duration = opening ? 5 : 300;
const term = 'termId=10000000-0000-4000-8000-000000000002';
const hotSection = '93000000-0000-4000-8000-000000000001';
const actors = new SharedArray('prepared synthetic identities', () => JSON.parse(open(__ENV.SDU_SESSIONS)));
const total = active + (hot && !population ? 500 : 0);
const startLeadMs = population ? 8000 : 0;
if (!['selection','switch','popular-60s','popular-5s','population-5s','login-opening','refresh-opening'].includes(profile)
    || ![1000,2000,4000,8000].includes(active) || total > 8000 || actors.length !== total
    || (population && active !== 8000)
    || !__ENV.SDU_GATE_KEY || !/^https:\/\/[a-z0-9.-]+\.(modal\.host|modal\.run)$/.test(__ENV.SDU_ORIGIN)) {
  throw new Error('Invalid student selection benchmark configuration');
}

const counts = Object.fromEntries(['actors','requests','unexpected','skipped','overdue','finished','enrolled','withdrawn',
  'hot_requests','hot_enrolled','hot_full','read','login','refresh'].map(name => [name,new Counter('selection_' + name)]));
const started = new Gauge('selection_epoch');
const latency = new Trend('selection_latency', true);
const failures = new Rate('selection_abort');
const buckets = new Counter('selection_regular_actions');
const slotStarts = population ? new Counter('selection_population_starts') : null;
export const options = {
  scenarios: {students: {executor:'per-vu-iterations', vus:total, iterations:1, maxDuration:(duration + startLeadMs/1000 + 12) + 's', gracefulStop:'0s'}},
  systemTags:['status','method','name','scenario','expected_response','error_code'],
  summaryTrendStats:['p(50)','p(95)','p(99)','count'],
  thresholds:{dropped_iterations:['count>=0'],selection_abort:[{threshold:'rate<0.05',abortOnFail:true,delayAbortEval:'5s'}],
    ...Object.fromEntries(Array.from({length:opening ? 1 : 10},(_,bucket) =>
      ['selection_regular_actions{bucket:' + bucket + '}',['count>=0']])),
    ...(population ? Object.fromEntries(Array.from({length:60},(_,slot) =>
      ['selection_population_starts{slot:' + slot + '}',['count>=0']])) : {}),
    'selection_latency{cohort:regular}':['p(95)>=0'], ...(hot ? {'selection_latency{cohort:popular}':['p(95)>=0']} : {})},
};

function identifier(prefix,index) {
  return prefix + '-0000-4000-8000-' + String(index).padStart(12,'0');
}
function slot(actorIndex, choice) { return 1 + choice * 64 + (actorIndex - 1) % 64; }
function validUuid(value) { return typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value); }

export function perform(actor,index,tick,route,target,popular) {
  const mutation = route === 'enroll' || route === 'withdraw';
  const serial = index * 1000 + tick + 1;
  const trace = identifier('20000000',serial);
  const key = identifier('72000000',serial);
  const headers = {'X-SDU-Benchmark-Key':__ENV.SDU_GATE_KEY,Cookie:'SESSION='+actor.cookie,
    [actor.header]:actor.csrf,'X-Correlation-Id':trace};
  if (mutation) headers['Idempotency-Key'] = key;
  const paths = {enroll:'/api/v1/sections/'+target+'/enrollments',withdraw:'/api/v1/enrollments/'+target,
    login:'/api/v1/auth/login',catalog:'/api/v1/courses?'+term,sections:'/api/v1/courses/'+target+'/sections?'+term,
    schedule:'/api/v1/me/schedule?'+term,own_enrollments:'/api/v1/me/enrollments?'+term,me:'/api/v1/me'};
  const method = route === 'withdraw' ? 'DELETE' : route === 'enroll' || route === 'login' ? 'POST' : 'GET';
  const at = Date.now();
  const elapsed = at - (exec.scenario.startTime + startLeadMs);
  if (mutation) console.log('SDU_START '+[trace,route,key,1,actor.student.replace(/^80/,'81'),target,at].join(' '));
  counts.requests.add(1);
  if (popular) counts.hot_requests.add(1);
  else buckets.add(1,{bucket:String(Math.floor(elapsed/30000))});
  if (population) slotStarts.add(1,{slot:String(Math.floor(elapsed/5000))});
  const response = http.request(method,__ENV.SDU_ORIGIN+paths[route],
    route === 'login' ? {username:actor.login,password:__ENV.SDU_STUDENT_PASSWORD} : null,
    {headers,redirects:0,timeout:'4s',tags:{name:route},responseCallback:
      popular ? http.expectedStatuses(201,409) : http.expectedStatuses(route === 'enroll' ? 201 : 200)});
  const ended = Date.now();
  let body;
  try { body = response.json(); } catch (_) { body = null; }
  let verified = false;
  if (route === 'enroll') verified = response.status === 201 && body?.code === 'ENROLLED' && validUuid(body.enrollmentId) && body.sectionId === target && body.correlationId === trace;
  else if (route === 'withdraw') verified = response.status === 200 && body?.code === 'WITHDRAWN' && body.enrollmentId === target && body.correlationId === trace;
  else if (response.status === 200) {
    if (route === 'login' || route === 'me') verified = body?.studentId === actor.student;
    if (route === 'catalog') verified = Array.isArray(body?.items) && body.items.length > 0;
    if (route === 'sections') verified = Array.isArray(body?.sections) && body.sections.some(section => section.id === target.replace(/^94/,'92'));
    if (route === 'schedule') verified = Array.isArray(body?.enrollments);
    if (route === 'own_enrollments') verified = Array.isArray(body);
  }
  const full = popular && response.status === 409 && body?.code === 'SECTION_FULL' && body.correlationId === trace;
  const ok = verified || full;
  if (response.status) latency.add(response.timings.duration,{cohort:popular?'popular':'regular'});
  failures.add(!ok); counts.unexpected.add(Number(!ok));
  if (verified && method === 'GET') counts.read.add(1);
  if (verified && opening) (route === 'login' ? counts.login : counts.refresh).add(1);
  if (verified && mutation) (popular ? counts.hot_enrolled : route === 'enroll' ? counts.enrolled : counts.withdrawn).add(1);
  if (full) counts.hot_full.add(1);
  if (mutation || !ok) {
    const category = verified ? 'success' : full ? 'business_denial' : response.status === 0
      ? (response.error_code === 1050 || /timeout/i.test(response.error || '') ? 'timeout' : 'transport')
      : response.status === 429 ? 'rate_limited' : response.status === 503 ? 'unavailable' : 'http_error';
    const code = /^[A-Z][A-Z_]{1,63}$/.test(body?.code || '') ? body.code : '-';
    const hop = response.headers['X-Sdu-Benchmark-Hop'];
    console.log('SDU_RESULT '+[trace,route,response.status,category,['backend','gateway-error'].includes(hop)?hop:'unattributed',
      at,ended,code,validUuid(body?.correlationId)?body.correlationId:'-',Number(!ok),validUuid(body?.enrollmentId)?body.enrollmentId:'-'].join(' '));
  }
  return verified ? body : null;
}

function waitUntil(time) { const delay = time - Date.now(); if (delay > 0) sleep(delay/1000); }
export default function() {
  const ordinal = exec.vu.idInTest;
  const actor = actors[ordinal-1];
  const index = Number(actor.student.slice(-12));
  const start = exec.scenario.startTime + startLeadMs;
  started.add(start); counts.actors.add(1);
  if (ordinal === 1) for (const counter of Object.values(counts)) counter.add(0);
  if (ordinal > active) {
    const spread = profile === 'popular-60s' ? 60000 : 5000;
    const base = start + 120000;
    waitUntil(base + Math.floor((ordinal-active-1)*spread/500));
    if (Date.now() >= base + spread) counts.overdue.add(1);
    perform(actor,index,0,'enroll',hotSection,true);
  } else {
    const offset = Math.floor(((ordinal*9973) % active) / active * 4800);
    const shift = (index*29) % 14;
    const contender = population && index >= 7501;
    // Keep all three regular enrollments when the hot request replaces a scheduled write.
    const secondEnrollment = contender && 21+shift === 24 ? 35 : 21+shift;
    let replacement;
    for (let tick=0; tick<(opening?1:60); tick++) {
      const jitter = ((index*37+tick*61)%181);
      const deadline = start + (tick+1)*5000;
      waitUntil(start + tick*5000 + offset + jitter);
      if (Date.now() >= deadline) { counts.skipped.add(1); continue; }
      if (opening) perform(actor,index,tick,profile==='login-opening'?'login':'catalog',null,false);
      else if (contender && tick===24) perform(actor,index,tick,'enroll',hotSection,true);
      else if (tick===2+shift || tick===secondEnrollment || tick===41+shift) {
        const choice = tick===2+shift ? 0 : tick===secondEnrollment ? 1 : 2;
        const result = perform(actor,index,tick,'enroll',identifier('92000000',slot(index,choice)),false);
        if (choice===1) replacement=result?.enrollmentId;
      } else if (profile==='switch' && tick===38+shift) {
        if (replacement) perform(actor,index,tick,'withdraw',replacement,false); else counts.skipped.add(1);
      } else {
        const reads=['catalog','sections','schedule','own_enrollments','me'];
        const choice=(tick+index)%3;
        perform(actor,index,tick,reads[(tick+index)%5],identifier('94000000',slot(index,choice)),false);
      }
    }
  }
  waitUntil(start + duration*1000);
  counts.finished.add(1);
}
export function handleSummary(data) { return {[__ENV.SDU_SUMMARY]:JSON.stringify(data)}; }
