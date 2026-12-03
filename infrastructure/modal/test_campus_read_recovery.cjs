// Run with node --experimental-vm-modules --test infrastructure/modal/test_campus_read_recovery.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'campus_opening.js'), 'utf8');
const term = '10000000-0000-4000-8000-000000000002';
const id = (prefix, serial) => prefix + '-0000-4000-8000-' + String(serial).padStart(12, '0');
const actor = 189;

// Execute the actual k6 scenario with synthetic k6 imports, a deterministic clock and no network.
async function visit(fourthReadOutcomes) {
  const logs = [], calls = [], sections = [];
  let now = 0, session = 'anonymous', fourthReads = 0;
  const browser = { cookiesForURL: () => ({ SESSION: [session] }) };
  function request(method, url, payload, options) {
    const route = options.tags.name;
    const trace = options.headers['X-Correlation-Id'];
    assert.equal(options.timeout, '4s');
    const call = {route, method, url, start: now, headers: options.headers};
    calls.push(call);
    let body, status = 200;
    switch (route) {
      case 'initial_csrf':
      case 'authenticated_csrf':
        body = {headerName: 'X-CSRF-TOKEN', token: session};
        break;
      case 'login':
        session = 'authenticated';
        // fall through to the same identity representation returned by the profile endpoint
      case 'profile':
        body = {studentId: id('80000000', actor), principalId: id('81000000', actor), role: 'STUDENT'};
        break;
      case 'catalog':
        body = {items: [{id: 'course'}]};
        break;
      case 'sections': {
        const course = Number(new URL(url).pathname.split('/')[4].slice(-12));
        status = course === 4 ? (fourthReadOutcomes[fourthReads++] ?? 200) : 200;
        body = {sections: Array.from({length: 12}, (_, i) => ({id: id('92000000', (course - 1) * 12 + i + 1)}))};
        break;
      }
      case 'enroll': {
        const section = new URL(url).pathname.split('/')[4];
        assert.equal(method, 'POST');
        assert.equal(options.headers['X-CSRF-TOKEN'], 'authenticated');
        assert.ok(options.headers['Idempotency-Key']);
        assert.ok(!sections.includes(section), 'each assigned section must be posted at most once');
        sections.push(section);
        status = 201;
        body = {sectionId: section, enrollmentId: id('a0000000', sections.length), code: 'ENROLLED', correlationId: trace};
        break;
      }
      case 'final_schedule':
        body = {termId: term, credits: 3 * sections.length, enrollments: sections.map(sectionId => ({sectionId})),
          meetings: sections.flatMap(section => ['LECTURE', 'PRACTICE'].map(kind => ({section, kind, required: true})))};
        break;
      default:
        assert.fail('Unknown campus route ' + route);
    }
    now += status === 0 ? 4000 : 8;
    call.end = now;
    return {status, headers: {}, timings: {duration: status === 0 ? 0 : 8}, error_code: status === 0 ? 1050 : 0,
      json: () => status >= 200 && status < 300 ? body : null};
  }
  const context = vm.createContext({
    __ENV: {SDU_ORIGIN: 'https://campus.modal.host', SDU_STUDENT_PASSWORD: 'synthetic', SDU_GATE_KEY: 'synthetic'},
    open: () => JSON.stringify(Array(8000).fill(null)), console: {log: line => logs.push(line)}, Date: {now: () => now},
  });
  const Metric = class { add() {} };
  const modules = {
    'k6/http': {default: {request, expectedStatuses: status => status, cookieJar: () => browser}},
    'k6/execution': {default: {vu: {idInTest: actor}, scenario: {startTime: 0}}},
    'k6': {sleep: seconds => { now += Math.round(seconds * 1000); }},
    'k6/data': {SharedArray: class { constructor(name, init) { return init(); } }},
    'k6/metrics': {Rate: Metric, Counter: Metric, Gauge: Metric},
  };
  const scenario = new vm.SourceTextModule(source, {context});
  await scenario.link(name => {
    const values = modules[name];
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, {context});
  });
  await scenario.evaluate();
  scenario.namespace.default();
  const reads = calls.filter(call => call.route === 'sections' && call.url.includes(id('94000000', 4)));
  const writes = calls.filter(call => call.route === 'enroll');
  return {reads, writes, logs, now};
}

test('one failed sections GET is visible and actor 189 completes all five unique choices', async () => {
  const {reads, writes, logs, now} = await visit([0, 200]);
  assert.equal(reads.length, 2);
  assert.ok(reads.every(call => call.method === 'GET'));
  assert.equal(reads[1].url, reads[0].url);
  assert.notEqual(reads[0].headers['X-Correlation-Id'], reads[1].headers['X-Correlation-Id']);
  assert.equal(reads[0].end - reads[0].start, 4000);
  assert.equal(reads[1].start - reads[0].end, 192);
  assert.equal(writes.length, 5);
  assert.ok(writes[3].start >= reads[1].end);
  assert.equal(new Set(writes.map(c => c.headers['Idempotency-Key'])).size, 5);
  assert.ok(logs.some(l => /^CAMPUS_REQ 189 16 .* 0 timeout 1$/.test(l)));
  assert.ok(logs.some(l => /^CAMPUS_REQ 189 16 .* 200 success 2$/.test(l)));
  assert.ok(logs.some(l => /^CAMPUS_REQ 189 20 .* 200 success 1$/.test(l)));
  assert.equal(now, 915000);
});

for (const [label, outcomes] of [['persistent timeout', [0, 0]], ['expired session', [401]], ['gateway error', [503]]]) {
  test(label + ' leaves the failed choice visible and sends no dependent POST', async () => {
    const {reads, writes, logs, now} = await visit(outcomes);
    assert.equal(reads.length, outcomes.length);
    assert.equal(writes.length, 4);
    assert.ok(!logs.some(l => /^CAMPUS_REQ 189 17 /.test(l)));
    assert.ok(logs.some(l => /^CAMPUS_REQ 189 20 .* 200 contract 1$/.test(l)));
    assert.equal(now, 915000);
  });
}
