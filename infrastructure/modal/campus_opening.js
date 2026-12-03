import http from 'k6/http';
import exec from 'k6/execution';
import {sleep} from 'k6';
import {SharedArray} from 'k6/data';
import {Counter, Gauge, Rate} from 'k6/metrics';

const origin = __ENV.SDU_ORIGIN;
const password = __ENV.SDU_STUDENT_PASSWORD;
const gate = __ENV.SDU_GATE_KEY;
const prior = new SharedArray('returning synthetic sessions', () => JSON.parse(open(__ENV.SDU_SESSIONS)));
if (!/^https:\/\/[a-z0-9.-]+\.(modal\.host|modal\.run)$/.test(origin) || !password || !gate || prior.length !== 8000) {
  throw new Error('Invalid private campus benchmark configuration');
}
const term = '10000000-0000-4000-8000-000000000002';
const query = '?termId=' + term;
const epoch = new Gauge('campus_epoch_ms');
const failures = new Rate('campus_failure');
const completed = new Counter('campus_completed_actors');
export const options = {
  scenarios: {campus: {executor:'per-vu-iterations', vus:8000, iterations:1, maxDuration:'934s', gracefulStop:'0s'}},
  systemTags:['method','name','status','error_code','expected_response'],
  thresholds:{dropped_iterations:['count>=0'],campus_failure:[{threshold:'rate<0.05',abortOnFail:true,delayAbortEval:'10s'}]},
  summaryTrendStats:['p(50)','p(95)','p(99)'],
};
const uuid = (prefix, serial) => prefix+'-0000-4000-8000-'+String(serial).padStart(12,'0');
const validId = v => typeof v === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(v);
function waitUntil(at) { const ms=at-Date.now(); if(ms>0)sleep(ms/1000); }
function plan(actor, round) {
  const cohort=Math.floor((actor-1)*24/8000), rank=actor-1-Math.ceil(cohort*8000/24);
  const course=cohort*5+round+1, section=(course-1)*12+(rank+round*5)%12+1;
  return {course:uuid('94000000',course),section:uuid('92000000',section)};
}
function classify(response, checked) {
  if(checked)return 'success';
  if(!response.status)return response.error_code===1050 || /timeout/i.test(response.error||'') ? 'timeout':'transport';
  if(response.status===429)return 'rate_limited';
  if(response.status===503)return 'unavailable';
  if(response.status===409 || response.status===422)return 'business_denial';
  return response.status>=400?'http_error':'contract';
}
function request(actor,slot,route,method,path,payload,headers,verify,target=null,attempt=1) {
  const serial=actor*1000+slot+1+(attempt-1)*100, trace=uuid('20000000',serial), key=uuid('72000000',serial);
  const requestHeaders={...headers,'X-SDU-Benchmark-Key':gate,'X-Correlation-Id':trace};
  const mutate=route==='enroll';
  if(mutate)requestHeaders['Idempotency-Key']=key;
  const at=Date.now();
  if(mutate)console.log('SDU_START '+[trace,route,key,1,uuid('81000000',actor),target,at].join(' '));
  const response=http.request(method,origin+path,payload,{headers:requestHeaders,timeout:'4s',redirects:0,
    tags:{name:route},responseCallback:http.expectedStatuses(mutate?201:200)});
  const end=Date.now();
  let body;
  try {body=response.json();} catch(_) {body=null;}
  const ok=response.status===(mutate?201:200) && !!body && verify(body,trace,response);
  const kind=classify(response,ok);
  failures.add(!ok);
  const duration=Number.isFinite(response.timings.duration)?response.timings.duration.toFixed(3):'-';
  console.log('CAMPUS_REQ '+[actor,slot,at,end,duration,response.status,kind,attempt].join(' '));
  if(route==='sections' && !ok){
    const timings=['blocked','connecting','tls_handshaking','sending','waiting','receiving','duration']
      .map(name=>Number.isFinite(response.timings[name]) && response.timings[name]>=0?response.timings[name].toFixed(3):'-');
    console.log('CAMPUS_READ_DIAG '+[actor,slot,attempt,trace,response.status,response.error_code||0,...timings].join(' '));
  }
  if(mutate || !ok){
    const hop=response.headers['X-Sdu-Benchmark-Hop'];
    const code=/^[A-Z][A-Z_]{1,63}$/.test(body?.code||'')?body.code:'-';
    console.log('SDU_RESULT '+[trace,route,response.status,kind,['backend','gateway-error'].includes(hop)?hop:'unattributed',
      at,end,code,validId(body?.correlationId)?body.correlationId:'-',Number(!ok),validId(body?.enrollmentId)?body.enrollmentId:'-'].join(' '));
  }
  return {body:ok?body:null,kind};
}
function call(...args) { return request(...args).body; }
function readSections(actor,round,pick) {
  const slot=10+2*round;
  const path='/api/v1/courses/'+pick.course+'/sections'+query;
  const verify=body=>Array.isArray(body.sections) && body.sections.length===12 && body.sections.some(s=>s.id===pick.section);
  const first=request(actor,slot,'sections','GET',path,null,{},verify);
  if(first.kind!=='timeout')return first.body;
  sleep((100+(actor+round)%100)/1000);
  return request(actor,slot,'sections','GET',path,null,{},verify,null,2).body;
}
function verifiedSchedule(body, intended){
  if(body.termId!==term || !Array.isArray(body.enrollments) || !Array.isArray(body.meetings)
     || Number(body.credits)!==3*intended.length || body.enrollments.length!==intended.length || body.meetings.length!==2*intended.length)return false;
  return intended.every(section=>body.enrollments.filter(e=>e.sectionId===section).length===1 &&
    ['LECTURE','PRACTICE'].every(kind=>body.meetings.filter(m=>m.section===section&&m.required===true&&m.kind===kind).length===1));
}
export default function(){
  const actor=exec.vu.idInTest, student=uuid('80000000',actor), jar=http.cookieJar();
  const start=exec.scenario.startTime+15000;
  epoch.add(start);
  const returning=Math.floor((actor-1)/20)%4===0;
  const order=(actor-1)*9973%8000;
  // Exactly 800 arrivals are offered per minute. The last 2s leave time to complete the sign-in flow.
  const opening=start+Math.floor(order/800)*60000+100+Math.floor((order%800)*57800/800);
  const csrfOk=body=>body.headerName==='X-CSRF-TOKEN' && typeof body.token==='string' && body.token.length>0;
  const meOk=body=>body.studentId===student && body.principalId===uuid('81000000',actor) && body.role==='STUDENT';
  const cookie=()=>jar.cookiesForURL(origin+'/').SESSION?.[0];
  let token;
  if(returning){
    const session=prior[actor-1];
    if(!session || session.student!==student)throw new Error('Synthetic prepared identity mismatch');
    jar.set(origin+'/', 'SESSION',session.cookie,{path:'/',secure:true});
    token=session.csrf;
  }
  waitUntil(opening);
  if(!returning){
    const first=call(actor,0,'initial_csrf','GET','/api/v1/auth/csrf',null,{},csrfOk);
    const before=cookie();
    if(!first || !before)return;
    waitUntil(opening+350+(actor%7)*90);
    const login=call(actor,1,'login','POST','/api/v1/auth/login',
      {username:'cloud-bench-'+String(actor).padStart(3,'0'),password},
      {[first.headerName]:first.token},body=>meOk(body) && !!cookie() && cookie()!==before);
    if(!login)return;
    const refreshed=call(actor,2,'authenticated_csrf','GET','/api/v1/auth/csrf',null,{},csrfOk);
    if(!refreshed)return;
    token=refreshed.token;
  }
  if(!call(actor,3,'profile','GET','/api/v1/me',null,{},meOk))return;
  call(actor,4,'catalog','GET','/api/v1/courses'+query,null,{},
       body=>Array.isArray(body.items)&&body.items.length>0);
  const intended=[];
  if(actor%20!==0){
    for(let round=0;round<5;round++){
      const pick=plan(actor,round);
      intended.push(pick.section);
      const offset=((order+round*1699)%8000)*25000/8000;
      const browse=start+600000+round*60000+500+Math.floor(offset);
      waitUntil(browse);
      const alternatives=readSections(actor,round,pick);
      if(!alternatives)continue;
      waitUntil(browse+1000+(actor*17+round*37)%2000);
      call(actor,11+2*round,'enroll','POST','/api/v1/sections/'+pick.section+'/enrollments',null,
        {'X-CSRF-TOKEN':token},(body,trace)=>body.code==='ENROLLED' && body.sectionId===pick.section &&
          body.correlationId===trace && validId(body.enrollmentId),pick.section);
    }
  }
  waitUntil(start+882000+Math.floor(order*14000/8000));
  call(actor,20,'final_schedule','GET','/api/v1/me/schedule'+query,null,{},body=>verifiedSchedule(body,intended));
  waitUntil(start+900000);
  completed.add(1);
}
export function handleSummary(data) {return {[__ENV.SDU_SUMMARY]:JSON.stringify(data)};}
