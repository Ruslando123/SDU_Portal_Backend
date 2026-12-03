(() => {
  'use strict';
  const id = name => document.getElementById('arch-' + name);
  const data = JSON.parse(id('data').textContent);
  const graph = id('graph');
  const routeIndex = Object.fromEntries(data.routes.map((name, i) => [name, i]));
  const fmt = value => Number.isFinite(value) ? value.toLocaleString('ru-RU') : 'Нет данных';
  function time(seconds, precise = false) {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const clock = [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map(n => String(n).padStart(2, '0')).join(':');
    return precise ? clock + ',' + String(ms % 1000).padStart(3, '0') : clock;
  }
  function set(name, text) {
    const target = id(name);
    if (target && target.textContent !== String(text)) target.textContent = text;
  }
  const reads = ['initial_csrf','authenticated_csrf','profile','catalog','sections','final_schedule'];
  const groups = {all: data.routes, reads, enroll: ['enroll'], auth: ['initial_csrf','login','authenticated_csrf']};
  function sum(row, names) { return names.reduce((count, name) => count + row[routeIndex[name]], 0); }
  const color = {read:'#baadff', write:'#77e2bb', auth:'#b2cdff', async:'#f2ba7d', edge:'#59637d', text:'#f5f4ff', caption:'#c2c7de'};
  const nodes = {
    client:['k6','Генератор HTTP','Отдельная функция Modal разыгрывала действия 8 000 студентов. Времена отправки запроса и получения ответа записаны на стороне k6.'],
    gate:['Шлюз','Modal TLS → Go','Зашифрованный вход Modal ведёт в Go-шлюз стенда. Шлюз проверяет ключ и разрешённые маршруты, затем направляет запрос в локальный HAProxy.'],
    proxy:['HAProxy','Балансировщик','HAProxy принимает запрос от Go-шлюза и проверяет сертификат при подключении к Tomcat по TLS. В этом прогоне работал один экземпляр Spring Boot.'],
    app:['Spring Boot','Tomcat · API','Tomcat принимает HTTP. Spring Security проверяет доступ, а обработчик выбирает путь для сессии, запроса данных или регистрации. Ответ возвращается клиенту через HAProxy и шлюз.'],
    redis:['Redis','HTTP-сессии','Spring Session использует Redis для HTTP-сессий. При авторизованном запросе приложение восстанавливает пользователя; актуальность аккаунта проверяется через PostgreSQL.'],
    memory:['Учёт мест','Память JVM','Один владелец состояния в JVM проверяет доступность мест, академические правила и повторный Idempotency-Key. На новой записи использует часы PostgreSQL. Решение применяется после подтверждения от RabbitMQ.'],
    broker:['RabbitMQ','Журнал решений','Приложение публикует решение в очереди с подтверждением публикации. Отдельный обработчик получает события из очереди и подтверждает обработку после успешной транзакции PostgreSQL.'],
    worker:['Обработчик','Пакеты до 8','Фоновый обработчик внутри приложения переносит решения из RabbitMQ в PostgreSQL, сохраняя аудит и идемпотентность. Он может объединять до восьми событий в транзакцию.'],
    pg:['PostgreSQL','База данных','Хранит учётные записи, каталог и секции, предоставляет часы для решения о записи. Зачисление, аудит и итог операции фиксируются транзакцией фонового обработчика.']
  };
  const incoming = ['client','gate','proxy','app'];
  const outgoing = [...incoming].reverse();
  const asyncRoute = ['broker','worker','pg','worker','broker'];
  const step = (node, title, paths, paint) => ({node, title, paths, paint});
  const front = [
    step('gate','k6 отправляет HTTPS-запрос через зашифрованный вход Modal в Go-шлюз.', [['client','gate']]),
    step('proxy','После проверки ключа и маршрута Go-шлюз передаёт запрос в HAProxy.', [['gate','proxy']]),
    step('app','HAProxy открывает или переиспользует TLS-соединение с Tomcat. Запрос обрабатывает Spring Boot.', [['proxy','app']]),
    step('redis','Spring Security получает авторизованную сессию через Spring Session и Redis.', [['app','redis','app']])
  ];
  const pathsByExample = {
    read:[...front,
      step('pg','Проверяется состояние аккаунта. Обработчик читает из PostgreSQL опубликованные секции и занятия.', [['app','pg','app']]),
      step('memory','Backend подставляет текущую занятость секций из памяти владельца регистрации.', [['app','memory','app']]),
      step('client','Список секций возвращается через балансировщик и шлюз. Студент получает HTTP 200.', [outgoing], ['reply'])],
    write:[...front,
      step('pg','Проверяется состояние аккаунта в PostgreSQL. Spring Security и обработчик проверяют права, CSRF и ключ операции.', [['app','pg','app']]),
      step('memory','Владелец регистрации получает время PostgreSQL и проверяет ключ, место и академические ограничения.', [['app','memory','pg','memory']]),
      step('broker','Владелец публикует решение в RabbitMQ и получает подтверждение публикации. После него состояние мест обновляется в памяти.', [['memory','broker','memory']]),
      step('worker','От подтверждения расходятся две ветви: ответ HTTP 201 клиенту и фоновая запись зачисления, аудита и исхода в SQL. Обработчик подтверждает событие после COMMIT.', [['memory',...outgoing],asyncRoute], ['reply','async'])]
  };
  const measureEnd = data.durationSeconds;
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  let view = 'traffic', active = false, playing = false, visited = false;
  let second = data.peak.second, selected = 'app', choice = 'read', stepIndex = 0;
  let stepElapsed = 0, frame = 0, lastFrame = 0, emission = 0, sequence = 0, displayed = -1;
  let nodeElements = {}, edgePaths = {}, geometry = {}, particles = [], particleLayer;
  const svgNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, parent, text) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }
  const edges = ['client gate','gate proxy','proxy app','app redis','app pg','app memory','memory pg','memory broker','broker worker','worker pg'];
  function definePath(name, input, layer) {
    const points = input.filter(([x,y],i) => i === 0 || x !== input[i-1][0] || y !== input[i-1][1]);
    const distances = [0];
    for (let i = 1; i < points.length; i++) distances.push(distances[i-1] + Math.hypot(points[i][0]-points[i-1][0], points[i][1]-points[i-1][1]));
    const path = svg('path',{d:'M' + points.map(p=>p.join(' ')).join(' L'),fill:'none',stroke:color.edge,'stroke-width':1.6,'stroke-linejoin':'round','marker-end':'url(#arch-arrow)'},layer);
    geometry[name] = {points, distances, total:distances.at(-1)};
    edgePaths[name] = path;
  }
  function connection(a,b) {
    if (geometry[a+' '+b]) return [geometry[a+' '+b],false,a+' '+b];
    return [geometry[b+' '+a],true,b+' '+a];
  }
  function locate(route, elapsed) {
    const segment = Math.min(Math.floor(elapsed), route.length - 2);
    const local = Math.max(0,Math.min(1,elapsed - segment));
    const [link, reverse] = connection(route[segment],route[segment+1]);
    const where = link.total * (reverse ? 1-local : local);
    let index = 1;
    while (index < link.distances.length - 1 && where > link.distances[index]) index++;
    const t = (where-link.distances[index-1]) / (link.distances[index]-link.distances[index-1] || 1);
    return link.points[index-1].map((v,j) => v + t * (link.points[index][j]-v));
  }
  function pickNode(key, keyboard = false) {
    selected = key;
    set('node-title',nodes[key][0]); set('node-detail',nodes[key][2]);
    for (const [id, entry] of Object.entries(nodeElements)) {
      const current = key === id;
      entry.button.setAttribute('aria-pressed',String(current));
      entry.rect.setAttribute('stroke',current ? '#b5a6ef' : '#535f7b');
      entry.rect.setAttribute('stroke-width',current ? 2 : 1);
    }
    if (keyboard) nodeElements[key]?.button.focus();
  }
  function buildGraph() {
    const width = Math.max(260,Math.round(graph.getBoundingClientRect().width) || 780);
    const narrow = width < 620;
    const height = narrow ? 430 : 290;
    const w = narrow ? Math.min(145, (width - 55)/2) : Math.min(155, (width - 108)/4);
    const h = 50, half = w / 2, xInset = narrow ? 9 : 12;
    const a = half + xInset, z = width-a, gap = (z-a)/3;
    const p = narrow ? {client:[a,31],gate:[z,31],proxy:[z,116],app:[a,116],redis:[z,205],memory:[a,205],pg:[z,303],broker:[a,303],worker:[a,398]} : {
      client:[a,40],gate:[a+gap,40],proxy:[a+2*gap,40],app:[z,40],
      pg:[a+gap*.60,156],redis:[a+gap*1.82,156],memory:[z,156],worker:[a+gap*.60,251],broker:[a+gap*2.22,251]
    };
    const pt = (id, side, offset=0) => {
      const [x,y] = p[id];
      return side==='l' ? [x-half, y+offset] : side==='r' ? [x+half, y+offset] : side==='t' ? [x+offset, y-h/2] : [x+offset, y+h/2];
    };
    const points = {};
    function across(name, a, b, side1, side2) {points[name]=[pt(a, side1),pt(b,side2)];}
    function bend(name, from, to, y) {points[name]=[from,[from[0],y],[to[0],y],to];}
    across('client gate','client','gate','r','l');
    if (narrow) {
      across('gate proxy','gate','proxy','b','t'); across('proxy app','proxy','app','l','r');
      bend('app redis',pt('app','b',12),pt('redis','t'),161);
      points['app pg']=[pt('app','r',12),[width/2,128],[width/2,298],pt('pg','l',-5)];
      across('app memory','app','memory','b','t');
      bend('memory pg',pt('memory','b',14),pt('pg','t',-9),254);
      across('memory broker','memory','broker','b','t');
      across('broker worker','broker','worker','b','t');
      points['worker pg']=[pt('worker','r'),[p.pg[0],p.worker[1]],pt('pg','b')];
    } else {
      across('gate proxy','gate','proxy','r','l'); across('proxy app','proxy','app','r','l');
      bend('app pg',pt('app','b',-26),pt('pg','t'),85);
      bend('app redis',pt('app','b',-11),pt('redis','t'),104);
      across('app memory','app','memory','b','t');
      bend('memory pg',pt('memory','b',-18),pt('pg','b',18),202);
      bend('memory broker',pt('memory','b',13),pt('broker','t'),214);
      across('broker worker','broker','worker','l','r');
      across('worker pg','worker','pg','t','b');
    }
    clearParticles(); graph.replaceChildren(); nodeElements={}; geometry={}; edgePaths={};
    graph.style.height = height + 'px';graph.setAttribute('viewBox',`0 0 ${width} ${height}`);
    graph.setAttribute('role','group');
    graph.setAttribute('aria-label','Схема обработки HTTP. Выберите компонент для подробностей.');
    const defs = svg('defs',{},graph);
    const marker = svg('marker',{id:'arch-arrow',viewBox:'0 0 8 8',refX:7,refY:4,markerWidth:5,markerHeight:5,orient:'auto',markerUnits:'userSpaceOnUse'},defs);
    svg('path',{d:'M1 1L7 4L1 7',stroke:'#a1abc5','stroke-width':1.8,fill:'none'},marker);
    const lines = svg('g',{'aria-hidden':'true'},graph);
    for(const key of edges) definePath(key,points[key],lines);
    const layer = svg('g',{},graph);
    for (const [key, [x,y]] of Object.entries(p)) {
      const button = svg('g',{role:'button',tabindex:0,'aria-label':nodes[key][0]+'. '+nodes[key][1],class:'arch-component','data-node':key,transform:`translate(${x-half} ${y-h/2})`,style:'cursor:pointer'},layer);
      const rect = svg('rect',{x:0,y:0,width:w,height:h,rx:9,fill:key==='app'?'#35334e':'#2c3347',stroke:'#535f7b'},button);
      svg('rect',{x:8,y:10,width:3,height:h-20,rx:1.5,fill: key==='memory' || key==='broker'||key==='worker' ? color.async : key==='redis'||key==='pg' ? color.write : color.read},button);
      svg('text',{x:17,y:21,fill:color.text,'font-size':w<118?12:14,'font-weight':620},button,nodes[key][0]);
      svg('text',{x:17,y:37,fill:color.caption,'font-size':w<118?9.5:11},button,nodes[key][1]);
      button.addEventListener('click',()=>pickNode(key));
      button.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pickNode(key,true);}});
      nodeElements[key]={button,rect};
    }
    particleLayer=svg('g',{'aria-hidden':'true','pointer-events':'none'},graph);
    pickNode(selected); highlight();
  }
  const nodeTone = route => route === 'enroll' ? 'write' : ['login','initial_csrf','authenticated_csrf'].includes(route) ? 'auth' : 'read';
  function clearParticles() {
    for(const p of particles) p.shape.remove();
    particles=[]; emission=0;
  }
  const legMs = 235;
  function addPacket(route, tone, age=0, handoff=-1, responseStart=-1) {
    if (age >= (route.length-1)*legMs || !particleLayer) return;
    const shape=svg('circle',{r:tone==='async'?3.5:4,fill:color[tone],stroke:'#1d2334','stroke-width':1.1},particleLayer);
    const p = {route,tone,age,shape,handoff,responseStart};
    particles.push(p); paintPacket(p);
  }
  function paintPacket(p) {
    const [x,y]=locate(p.route,p.age/legMs);
    p.shape.setAttribute('cx',x);p.shape.setAttribute('cy',y);
    if (p.responseStart >= 0 && p.age >= p.responseStart*legMs) {
      p.shape.setAttribute('fill','#232a3b');p.shape.setAttribute('stroke',color[p.tone]);p.shape.setAttribute('stroke-width',2);
    }
  }
  function trafficPacket(name, age=0) {
    let middle;
    if (name === 'enroll') middle=['redis','app','pg','app','memory','pg','memory','broker','memory','app'];
    else if (name === 'sections') middle=['redis','app','pg','app','memory','app'];
    else if (name === 'final_schedule') middle=['redis','app','pg','app','memory','app','pg','app'];
    else if (name === 'login') middle=['redis','app','pg','app','redis','app'];
    else if (name === 'initial_csrf') middle=['redis','app'];
    else middle=['redis','app','pg','app'];
    const route=[...incoming,...middle,...outgoing.slice(1)];
    const handoff = name==='enroll' ? route.indexOf('broker')+1 : -1;
    addPacket(route,nodeTone(name),age,handoff,route.length-outgoing.length);
    if (handoff>=0 && age>=handoff*legMs) {
      addPacket(asyncRoute,'async',age-handoff*legMs,-1,2);
    }
  }
  function tickTrafficParticles(dt) {
    // Each dot is a sample of traffic. It spends illustrative time on each hop.
    const transfers=[];
    particles=particles.filter(p=>{
      const previous=p.age;
      p.age+=dt;
      if (p.handoff>=0 && previous < p.handoff*legMs && p.age >= p.handoff*legMs) transfers.push(p.age - p.handoff*legMs);
      if (p.age >= (p.route.length-1)*legMs) {p.shape.remove();return false;}
      paintPacket(p);return true;
    });
    for(const age of transfers) addPacket(asyncRoute,'async',age,-1,2);
  }
  function binAt(s) {return Math.max(0,Math.min(measureEnd-1,Math.floor(s)));}
  function pickRoute(row, names, index) {
    const total=sum(row,names);
    if (!total) return null;
    let value= ((.38196601125*index)%1) * total;
    for (const name of names) {
      const n=row[routeIndex[name]];
      if(value<n) return name;
      value-=n;
    }
    return null;
  }
  function seedTraffic() {
    clearParticles();
    const names=groups[id('filter').value];
    for(let j=0;j<14;j++) {
      const age=j*205, source=second - age/1000;
      if(source<0) continue;
      const row=data.starts[binAt(source)];
      if (j && sum(row,names)<30 && j%3) continue;
      const name=pickRoute(row,names,++sequence);
      if(name) trafficPacket(name,age);
    }
  }
  function highestSecond() {
    const names=groups[id('filter').value];
    let best=0, peak=-1;
    data.starts.forEach((row,index)=>{
      const value=sum(row,names);
      if(value>peak){peak=value;best=index;}
    });
    return best;
  }
  function updateStats(force=false) {
    const s=binAt(second);
    if (!force && s===displayed) return;
    displayed=s;
    const row=data.starts[s];
    set('clock',time(s)); id('scrub').value=s;
    id('scrub').setAttribute('aria-valuetext',time(s));
    set('rps',fmt(sum(row,data.routes))); set('reads',fmt(sum(row,reads)));set('writes',fmt(row[routeIndex.enroll]));
    set('projected',fmt(data.pgCommits?.[s]));
    set('status',sum(row,groups[id('filter').value]) ? 'Запросы в выбранную секунду' : 'В выбранную секунду запросов по фильтру нет');
  }
  function jump(s) {
    second=Math.max(0,Math.min(measureEnd-1,s)); seedTraffic();updateStats(true);
  }
  function visibleSteps(){return pathsByExample[choice];}
  function stepColor(step, index) {
    const type=step.paint?.[index];
    return type==='async' ? color.async : choice==='read' ? color.read : color.write;
  }
  function highlight() {
    const focus=new Map();
    if(view==='single') {
      const step=visibleSteps()[stepIndex];
      for(const [j,route] of step.paths.entries()) {
        for(let i=1;i<route.length;i++) focus.set(connection(route[i-1],route[i])[2],stepColor(step,j));
      }
    }
    for (const [key,path] of Object.entries(edgePaths)) {
      path.setAttribute('stroke',focus.get(key) ?? color.edge);
      path.setAttribute('stroke-opacity',view==='single'&&!focus.has(key)?'.4':'1');
      path.setAttribute('stroke-width',focus.has(key)?2.5:1.6);
    }
  }
  const stepDuration=2150;
  function staticStep() {
    particleLayer.replaceChildren();particles=[];
    const step=visibleSteps()[stepIndex];
    for(const [j,route] of step.paths.entries()) {
      const shape=svg('circle',{r:5,fill:step.paint?.[j]==='reply'?'#232a3b':stepColor(step,j),stroke:stepColor(step,j),'stroke-width':2},particleLayer);
      const [x,y]=locate(route,Math.min(.999999,Math.max(0,stepElapsed/stepDuration))*(route.length-1));
      shape.setAttribute('cx',x);shape.setAttribute('cy',y);
    }
  }
  function moveStepDots() {
    const step=visibleSteps()[stepIndex];
    step.paths.forEach((route, j)=>{
      const [x,y]=locate(route,Math.min(.999999,stepElapsed/stepDuration)*(route.length-1));
      const dot=particleLayer.children[j];
      if(dot) {dot.setAttribute('cx',x);dot.setAttribute('cy',y);}
    });
  }
  function traceEvidence() {
    const sample=data.example[choice];
    const details=[];
    if(choice==='read') {
      details.push(`Студент № ${data.example.actor}. GET списка секций: ${time(sample.startMs/1000,true)} → ${time(sample.endMs/1000,true)} по часам k6. HTTP ${sample.status} за ${fmt(sample.wallMs)} мс.`);
      if(Number.isFinite(sample.gatewayAcceptedMs)&&Number.isFinite(sample.gatewayBodyMs)) details.push(`Шлюз: приём в ${time(sample.gatewayAcceptedMs/1000,true)}, тело ответа получено в ${time(sample.gatewayBodyMs/1000,true)} по часам шлюза.`);
      if(Number.isFinite(sample.haproxyHeadersMs)) details.push(`HAProxy: очередь ${fmt(sample.haproxyQueueMs)} мс, подключение ${fmt(sample.haproxyConnectMs)} мс, получение заголовков ${fmt(sample.haproxyHeadersMs)} мс.`);
    } else {
      details.push(`Студент № ${data.example.actor}. POST на выбранную секцию: ${time(sample.startMs/1000,true)} → ${time(sample.endMs/1000,true)} по часам k6. HTTP ${sample.status} за ${fmt(sample.wallMs)} мс.`);
      if(sample.durableOutcome && sample.finalState) details.push(`После обработки очереди в PostgreSQL: ${sample.durableOutcome}, состояние зачисления ${sample.finalState}.`);
      if(Number.isFinite(sample.postgresCommitMs)) details.push(`По отдельным часам PostgreSQL отметка COMMIT записи аудита — ${time(sample.postgresCommitMs/1000,true)}. Порядок получения ответа k6 и фиксации в базе может различаться.`);
    }
    const panel=id('trace');
    panel.replaceChildren(...details.map(line=>{const p=document.createElement('p');p.textContent=line;return p;}));
  }
  function selectStep(index, animate=false) {
    const steps=visibleSteps();
    stepIndex=Math.max(0,Math.min(steps.length-1,index));
    const step=steps[stepIndex];
    stepElapsed=animate ? 0 : stepDuration*.35;
    set('steps',`Шаг ${stepIndex+1} из ${steps.length}`);set('current',step.title);
    id('prev').disabled=stepIndex===0;id('next').disabled=stepIndex===steps.length-1;
    pickNode(step.node);highlight();staticStep();
  }
  function controls() {
    id('play').setAttribute('aria-pressed',String(playing));
    id('play').dataset.playing=String(playing);
    set('play-text',playing ? 'Пауза' : 'Воспроизвести');
  }
  function pause() {
    playing=false;cancelAnimationFrame(frame);controls();
  }
  function run() {
    if(!active || playing) return;
    if(view==='traffic' && second>=measureEnd) jump(0);
    if(view==='single' && stepIndex===visibleSteps().length-1 && stepElapsed>=stepDuration) selectStep(0,true);
    playing=true;lastFrame=performance.now();controls();frame=requestAnimationFrame(tick);
  }
  function tick(now) {
    if(!playing || !active) return;
    const dt=Math.max(0,now-lastFrame);
    if(dt<32){frame=requestAnimationFrame(tick);return;}
    lastFrame=now;
    if(view==='traffic') {
      second=Math.min(measureEnd,second+dt/1000*(Number(id('speed').value)||1));
      const names=groups[id('filter').value], row=data.starts[binAt(second)], total=sum(row,names);
      tickTrafficParticles(Math.min(dt,350));
      if(total) {
        emission+=Math.min(dt,350)/1000*Math.min(8,Math.sqrt(total)/3);
        while(emission>=1){ const name=pickRoute(row,names,++sequence); if(name) trafficPacket(name); emission--; }
      } else emission=0;
      updateStats();
      if(second>=measureEnd){pause();return;}
    } else {
      stepElapsed=Math.min(stepDuration,stepElapsed+dt);
      if(stepElapsed>=stepDuration) {
        if(stepIndex===visibleSteps().length-1) {moveStepDots();pause();return;}
        selectStep(stepIndex+1,true);
      } else moveStepDots();
    }
    frame=requestAnimationFrame(tick);
  }
  function modeControls() {
    const guided = view === 'single';
    id('window').hidden=guided; id('walk').hidden=!guided;
    id('prev').hidden=!guided; id('next').hidden=!guided; id('peak').hidden=guided;
    const stats=id('rps')?.closest('section');
    if(stats) stats.hidden=guided;
  }
  function switchView(next) {
    if(next===view)return;
    const resume=playing;
    pause();clearParticles();particleLayer.replaceChildren();
    view=next;
    id('traffic').setAttribute('aria-pressed',String(view==='traffic'));
    id('single').setAttribute('aria-pressed',String(view==='single'));
    modeControls();
    if(view==='single'){traceEvidence();selectStep(0);}else {highlight();seedTraffic();updateStats(true);}
    if(resume)run();
  }
  id('traffic').addEventListener('click',()=>switchView('traffic'));
  id('single').addEventListener('click',()=>switchView('single'));
  id('play').addEventListener('click',()=>playing?pause():run());
  id('scrub').min='0';id('scrub').max=String(measureEnd-1);id('scrub').step='1';
  id('scrub').addEventListener('input',()=>{pause();jump(Number(id('scrub').value));});
  id('filter').addEventListener('change',()=>{
    const matching=sum(data.starts[binAt(second)],groups[id('filter').value]);
    jump(matching?binAt(second):highestSecond());
  });
  id('peak').addEventListener('click',()=>{jump(highestSecond());if(!media.matches)run();else pause();});
  id('example').addEventListener('change',()=>{choice=id('example').value;pause();traceEvidence();selectStep(0);});
  id('next').addEventListener('click',()=>{pause();selectStep(stepIndex+1);});
  id('prev').addEventListener('click',()=>{pause();selectStep(stepIndex-1);});
  id('reset')?.addEventListener('click',()=>{pause();if(view==='traffic')jump(0);else selectStep(0);});
  function redraw() {
    if(!active && !graph.getBoundingClientRect().width) return;
    buildGraph();if(view==='traffic') seedTraffic();else staticStep();
  }
  document.addEventListener('sdu:arch-view-hidden',()=>{active=false;pause();});
  document.addEventListener('sdu:arch-view-shown',()=>{
    active=true;redraw();updateStats(true);
    if(!visited){visited=true;if(!media.matches && !document.hidden)run();}
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
  media.addEventListener('change',()=>{if(media.matches)pause();});
  let lastWidth=0;
  new ResizeObserver(records=>{
    const width=Math.round(records[0].contentRect.width);
    if(width>0&&width!==lastWidth){lastWidth=width;redraw();}
  }).observe(graph);
  set('run-id',data.runId);set('node-title',nodes.app[0]);set('node-detail',nodes.app[2]);
  modeControls();updateStats(true);controls();traceEvidence();
})();
