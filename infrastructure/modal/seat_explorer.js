(() => {
  "use strict";

  const root = document.getElementById("seat-explorer");
  const byId = id => document.getElementById("seat-" + id);
  const ru = new Intl.NumberFormat("ru-RU");
  const count = value => Number.isFinite(value) ? ru.format(value) : "Нет данных";
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const pad = value => String(value).padStart(2, "0");
  function clock(ms) {
    const value = Math.floor(Math.max(0, ms));
    return pad(Math.floor(value / 60000)) + ":" + pad(Math.floor(value / 1000) % 60) +
      "," + String(value % 1000).padStart(3, "0");
  }
  function setText(id, value) {
    const element = byId(id);
    const next = String(value);
    if (element.textContent !== next) element.textContent = next;
  }
  function element(tag, className, content) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (content != null) item.textContent = String(content);
    return item;
  }
  // Include all observations sharing the cursor's timestamp. Equal response times
  // have no measured order within their millisecond.
  function observed(sortedTimes, ms) {
    let left = 0, right = sortedTimes.length;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (sortedTimes[middle] <= ms) left = middle + 1;
      else right = middle;
    }
    return left;
  }

  const data = JSON.parse(document.getElementById("seat-data").textContent);
  const hot = data.hot, campus = data.campus;
  const dimensions = [campus.facultyCount, campus.years, campus.subjectsPerCohort, campus.groupsPerSubject];
  function sectionIndex(faculty, year, subject, group) {
    return (((faculty - 1) * campus.years + year - 1) * campus.subjectsPerCohort + subject - 1)
      * campus.groupsPerSubject + group - 1;
  }
  function coordinates(index) {
    const result = [];
    for (let column = dimensions.length - 1; column >= 0; column--) {
      result[column] = index % dimensions[column] + 1;
      index = Math.floor(index / dimensions[column]);
    }
    return result;
  }

  function makeEvent(row, section) {
    return {actor: row[0], start: row[1], end: row[2], status: row[3] ?? 201,
      durable: row[4] ?? "ENROLLED", section};
  }
  const byResponse = (a, b) => a.end - b.end || a.actor - b.actor;
  const hotEvents = hot.events.map(row => makeEvent(row, null)).sort(byResponse);
  const campusSections = campus.sections.map((rows, index) => rows.map(row => makeEvent(row, index)).sort(byResponse));
  const allCampusEnds = campusSections.flat().filter(event => event.status === 201).map(event => event.end).sort((a, b) => a - b);
  const students = {hot: new Map(), campus: new Map()};
  function indexActor(index, event) {
    if (!index.has(event.actor)) index.set(event.actor, []);
    index.get(event.actor).push(event);
  }
  for (const event of hotEvents) indexActor(students.hot, event);
  for (const events of campusSections) for (const event of events) indexActor(students.campus, event);

  let mode = "hot", selectedSection = 0, position = 0, left = 0, right = hot.durationMs;
  let frame = 0, playing = false, lastTick = 0;
  let events = [], starts = [], ends = [], confirmations = [], holds = [], declines = [];
  let capacity = 0, baseOther = 0, activeSeat = -1, seatFocus = 0, selectedEvent = null;
  let gridButtons = [], lastOccupied = -1, lastInspectorKey = "";
  function setupWindow() {
    const isHot = mode === "hot";
    events = isHot ? hotEvents : campusSections[selectedSection];
    left = isHot ? 0 : campus.registrationStartMs + (coordinates(selectedSection)[2] - 1) * 60000;
    right = isHot ? hot.durationMs : left + 60000;
    capacity = isHot ? hot.capacity : campus.capacity;
    starts = events.map(event => event.start).sort((a, b) => a - b);
    ends = events.map(event => event.end);
    confirmations = events.filter(event => event.status === 201);
    holds = confirmations.map(event => event.end);
    declines = events.filter(event => event.durable === "SECTION_FULL").map(event => event.end);
    baseOther = isHot ? 0 : observed(allCampusEnds, left - 1);
    activeSeat = -1; seatFocus = 0; selectedEvent = null;
    position = left;
    lastOccupied = -1; lastInspectorKey = "";
  }

  const timeLabel = ms => mode === "hot"
    ? (ms / 1000).toLocaleString("ru-RU", {minimumFractionDigits: 3, maximumFractionDigits: 3}) + " с"
    : clock(ms);
  const sectionLabel = () => {
    if (mode === "hot") return "Популярная секция";
    const [faculty, year, subject, group] = coordinates(selectedSection);
    return `Факультет ${faculty} · ${year} курс · предмет ${subject} · группа ${group}`;
  };
  function optionList(select, options, selected) {
    select.replaceChildren(...options.map(([value, label]) => new Option(label, String(value))));
    select.value = String(selected);
  }

  const filters = ["faculty", "year", "subject", "group"].map(byId);
  filters.forEach((select, i) => {
    const names = ["Факультет", "Курс", "Предмет", "Группа"];
    const options = Array.from({length: dimensions[i]}, (_, j) => [j + 1, names[i] + " " + (j + 1)]);
    optionList(select, options, 1);
    select.addEventListener("change", () => {
      selectedSection = sectionIndex(...filters.map(input => +input.value));
      enterWindow();
    });
  });

  function setMode(value) {
    mode = value;
    const isHot = mode === "hot";
    root.dataset.mode = mode;
    for (const name of ["hot", "campus"]) byId("mode-" + name).setAttribute("aria-pressed", String(name === mode));
    byId("filters").hidden = isHot;
    setText("intro", isHot ? "500 студентов претендуют на 100 мест за пять секунд."
      : "7 600 студентов выбирают по пять предметов. Выберите практическую группу, чтобы проследить её заполнение.");
    const rates = isHot ? [.25, .5, 1, 2] : [1, 4, 12, 30];
    optionList(byId("speed"), rates.map(rate => [rate, String(rate).replace(".", ",") + "×"]), isHot ? .25 : 4);
    byId("student-id").value = "";
    byId("student-id").placeholder = isHot ? "Например, 7501" : "Например, 189";
    byId("log-filter").value = "all";
    enterWindow(isHot);
    lookupExamples();
  }

  function enterWindow(preview = false) {
    stop();
    setupWindow();
    const isHot = mode === "hot";
    if (!isHot) coordinates(selectedSection).forEach((value, i) => { filters[i].value = String(value); });
    if (preview && holds.length) position = holds[Math.min(Math.ceil(capacity / 2), holds.length) - 1];
    byId("seat-grid").dataset.mode = mode;
    setText("section-name", sectionLabel());
    setText("scope-tag", isHot ? "5 секунд" : clock(left).slice(0, 5) + " – " + clock(right).slice(0, 5));
    setText("capacity", count(capacity));
    setText("clock-end", timeLabel(right));
    byId("timeline").min = String(left);
    byId("timeline").max = String(right);
    byId("timeline").step = "1";
    setText("run-id", isHot ? hot.runId : campus.runId);
    setText("sql-summary", isHot
      ? `В конце теста PostgreSQL подтвердил ${count(hot.finalOccupied)} из ${count(capacity)} мест. ${count(declines.length)} заявок получили «Мест нет». Сверка SQL ${hot.sqlPassed ? "пройдена" : "не пройдена"}. Весь прогон ${hot.status === "passed" ? "прошёл проверку" : "не прошёл проверку"} расписания нагрузки: начато ${count(hot.observedActions)} из ${count(hot.expectedActions)} действий.`
      : `В PostgreSQL подтверждено ${count(holds.length)} зачислений в выбранной группе. По всем группам — ${count(campus.active)} зачислений у ${count(campus.registrants)} студентов. Сверка прогона ${campus.passed ? "пройдена" : "не пройдена"}.`);
    makeSeats();
    makeMilestones();
    makeChart();
    resetList();
    render();
  }

  const grid = byId("seat-grid");
  function makeSeats() {
    gridButtons = Array.from({length: capacity}, (_, index) => {
      const button = element("button", "seat");
      button.type = "button";
      button.tabIndex = index === 0 ? 0 : -1;
      button.addEventListener("focus", () => focusSeat(index));
      button.addEventListener("click", () => {
        stop();
        activeSeat = index;
        selectedEvent = null;
        focusSeat(index);
        render();
      });
      return button;
    });
    grid.replaceChildren(...gridButtons);
  }
  function focusSeat(index) {
    gridButtons[seatFocus].tabIndex = -1;
    seatFocus = index;
    gridButtons[seatFocus].tabIndex = 0;
  }
  grid.addEventListener("keydown", event => {
    const columns = mode === "hot" ? 10 : 6;
    const next = {ArrowRight: seatFocus + 1, ArrowLeft: seatFocus - 1, ArrowDown: seatFocus + columns,
      ArrowUp: seatFocus - columns, Home: 0, End: capacity - 1}[event.key];
    if (next == null) return;
    event.preventDefault();
    gridButtons[clamp(next, 0, capacity - 1)].focus();
  });

  function renderSeats(occupied) {
    if (lastOccupied === occupied && !gridChanged) return;
    gridButtons.forEach((button, index) => {
      const taken = index < occupied;
      button.dataset.state = taken ? "taken" : "free";
      button.setAttribute("aria-pressed", String(activeSeat === index));
      const label = taken
        ? `Подтверждение № ${index + 1}, студент № ${confirmations[index].actor}`
        : `Ячейка № ${index + 1}, свободно на этой отметке`;
      button.setAttribute("aria-label", label);
      button.title = label;
    });
    lastOccupied = occupied;
    gridChanged = false;
  }

  function jumpButton(label, onClick) {
    const button = element("button", "jump", label);
    button.type = "button";
    button.addEventListener("click", onClick);
    return button;
  }
  function inspectEvent(event) {
    const filled = event.status === 201;
    const timed = event.end <= position;
    if (timed && filled) return `Студент № ${event.actor} · заявка в ${timeLabel(event.start)}, ответ HTTP ${event.status} в ${timeLabel(event.end)} (${count(event.end - event.start)} мс). PostgreSQL подтвердил зачисление.`;
    if (timed && event.durable === "SECTION_FULL") return `Студент № ${event.actor} · заявка в ${timeLabel(event.start)}, ответ HTTP ${event.status} в ${timeLabel(event.end)} (${count(event.end - event.start)} мс). «Мест нет» подтверждено сохранённым решением PostgreSQL.`;
    if (timed) return `Студент № ${event.actor} · ответ HTTP ${event.status} в ${timeLabel(event.end)}. Решение PostgreSQL: ${event.durable}.`;
    return event.start <= position
      ? `Студент № ${event.actor} · запрос отправлен в ${timeLabel(event.start)}. На этой отметке ответ ещё не получен.`
      : `Студент № ${event.actor} отправит заявку в ${timeLabel(event.start)}.`;
  }
  function renderInspection(occupied) {
    const event = activeSeat >= 0 && activeSeat < occupied ? confirmations[activeSeat] : selectedEvent;
    const prefix = activeSeat >= 0 ? "Ячейка " + (activeSeat + 1) + ". " : "";
    const message = event ? prefix + inspectEvent(event)
      : activeSeat >= 0 ? prefix + "Свободна на этой отметке."
      : "Нажмите на ячейку, чтобы посмотреть подтверждение и время ответа.";
    if (lastInspectorKey === message) return;
    lastInspectorKey = message;
    const panel = byId("inspection");
    panel.replaceChildren(document.createTextNode(message));
    if (event && event.end > position) panel.append(jumpButton("К ответу", () => jumpToEvent(event)));
  }

  function revealInspection() {
    const panel = byId("inspection");
    panel.tabIndex = -1;
    panel.focus({preventScroll: true});
    panel.scrollIntoView({block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
  }

  function jumpToEvent(event) {
    if (mode === "campus" && event.section !== selectedSection) {
      selectedSection = event.section;
      enterWindow();
    }
    selectedEvent = event;
    activeSeat = event.status === 201 ? confirmations.indexOf(event) : -1;
    if (activeSeat >= 0) focusSeat(activeSeat);
    seek(event.end);
    revealInspection();
  }

  function makeMilestones() {
    const bar = byId("milestones");
    bar.replaceChildren();
    const points = [
      ["Первое место", holds[0]],
      ["Половина мест", holds[Math.ceil(capacity / 2) - 1]],
      [holds.length === capacity ? "Все места заняты" : "Последнее зачисление", holds.at(-1)],
    ];
    if (declines.length) points.push(["Первый отказ", declines[0]]);
    const unique = new Set();
    for (const [label, instant] of points) {
      if (!Number.isFinite(instant) || unique.has(instant)) continue;
      unique.add(instant);
      const button = element("button", "moment", label);
      button.type = "button";
      button.title = timeLabel(instant);
      button.addEventListener("click", () => seek(instant));
      bar.append(button);
    }
  }

  function lookupExamples() {
    const panel = byId("student-result");
    panel.replaceChildren();
    const examples = mode === "hot"
      ? [confirmations[0], events.find(event => event.durable === "SECTION_FULL")].filter(Boolean)
      : [(students.campus.get(189) ?? [])[0]].filter(Boolean);
    panel.append(element("span", "", "Примеры: "));
    for (const example of examples) panel.append(jumpButton("№ " + example.actor, () => {
      byId("student-id").value = example.actor;
      lookupActor();
    }));
  }
  function lookupActor() {
    const input = byId("student-id");
    const actor = Number(input.value);
    const panel = byId("student-result");
    panel.replaceChildren();
    if (!input.value.trim() || !Number.isSafeInteger(actor) || actor < 1 || actor > campus.students) {
      panel.textContent = `Введите номер синтетического студента от 1 до ${count(campus.students)}.`;
      return;
    }
    const row = students[mode].get(actor);
    if (!row) {
      panel.textContent = mode === "hot" ? `В журнале популярной секции нет заявки студента № ${actor}.`
        : `В этом прогоне у студента № ${actor} нет заявок на зачисление.`;
      return;
    }
    const ordered = [...row].sort((a, b) => a.start - b.start);
    panel.append(element("p", "", `Студент № ${actor} · заявок в записи: ${count(row.length)}. Выберите ответ на шкале.`));
    for (const event of ordered) {
      const label = mode === "hot" ? (event.status === 201 ? "Зачислен" : "Мест нет")
        : "Предмет " + coordinates(event.section)[2];
      panel.append(jumpButton(label + " · " + timeLabel(event.end), () => jumpToEvent(event)));
    }
  }
  byId("lookup").addEventListener("submit", event => { event.preventDefault(); lookupActor(); });

  const PAGE_SIZE = 6;
  let page = 0, gridChanged = true, lastActiveSeat = -2, lastListSignature = "";
  function resetList() {
    page = 0;
    lastListSignature = "";
  }
  function selectVisibleEvent(event) {
    stop();
    activeSeat = event.status === 201 && event.end <= position ? confirmations.indexOf(event) : -1;
    selectedEvent = event;
    if (activeSeat >= 0) focusSeat(activeSeat);
    gridChanged = true;
    render();
    revealInspection();
  }
  function renderList(sent, received) {
    const filter = byId("log-filter").value;
    const signature = [sent, received, filter, page].join(":");
    if (signature === lastListSignature) return;
    const matches = events.filter(event => {
      if (event.start > position) return false;
      if (filter === "pending") return event.end > position;
      if (filter === "success") return event.end <= position && event.status === 201;
      if (filter === "full") return event.end <= position && event.durable === "SECTION_FULL";
      return true;
    });
    const stamp = event => event.end <= position ? event.end : event.start;
    matches.sort((a, b) => stamp(b) - stamp(a) || a.actor - b.actor);
    page = clamp(page, 0, Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1));
    lastListSignature = [sent, received, filter, page].join(":");
    const start = page * PAGE_SIZE, chunk = matches.slice(start, start + PAGE_SIZE);
    setText("log-summary", matches.length ? `${count(start + 1)}–${count(start + chunk.length)} из ${count(matches.length)} заявок` : "0 заявок");
    byId("newer").disabled = page === 0;
    byId("older").disabled = start + PAGE_SIZE >= matches.length;
    const body = byId("events");
    const fragment = document.createDocumentFragment();
    if (!chunk.length) {
      const row = element("tr"), col = element("td", "no-events", "На этой отметке подходящих заявок нет.");
      col.colSpan = 4;
      row.append(col);
      fragment.append(row);
    }
    for (const event of chunk) {
      const pending = event.end > position;
      const outcome = pending ? "В работе" : event.status === 201 ? "Зачислен" :
        event.durable === "SECTION_FULL" ? "Мест нет" : "Ошибка";
      const row = element("tr"); row.dataset.outcome = pending ? "pending" : event.status === 201 ? "success" : "full";
      const student = element("td");
      const inspect = element("button", "student-link", "№ " + event.actor);
      inspect.type = "button";
      inspect.setAttribute("aria-label", "Показать заявку студента № " + event.actor);
      student.append(inspect);
      row.addEventListener("click", () => selectVisibleEvent(event));
      const result = element("td");
      const status = element("span", "event-status", outcome);
      status.dataset.outcome = row.dataset.outcome;
      result.append(status);
      row.append(student, element("td", "", timeLabel(event.start)), element("td", "", pending ? "—" : timeLabel(event.end)), result);
      fragment.append(row);
    }
    body.replaceChildren(fragment);
  }
  byId("older").addEventListener("click", () => { stop(); page++; render(); });
  byId("newer").addEventListener("click", () => { stop(); page--; render(); });
  byId("log-filter").addEventListener("change", () => { resetList(); render(); });

  const chart = byId("activity"), svgNS = "http://www.w3.org/2000/svg";
  let geometry, chartMarker, chartHintCell;
  const chartPrompt = "Нажмите на график для перехода к моменту.";
  function shape(tag, attrs, label) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (label != null) node.textContent = String(label);
    chart.append(node);
    return node;
  }
  function shortTime(ms) {
    if (mode === "hot") return (ms / 1000).toLocaleString("ru-RU", {maximumFractionDigits: 2}) + " с";
    const totalSeconds = Math.floor(ms / 1000);
    return pad(Math.floor(totalSeconds / 60)) + ":" + pad(totalSeconds % 60);
  }
  function makeChart() {
    const width = Math.max(220, Math.round(chart.clientWidth) || 600);
    const height = Math.max(77, Math.round(chart.clientHeight) || 102);
    const plotLeft = 29, plotRight = width - 7, top = 7, bottom = height - 20;
    const n = width < 530 ? 25 : 40;
    const buckets = Array.from({length: n}, () => [0, 0]);
    const widthMs = (right - left) / n;
    for (const event of events) {
      if (event.start >= left && event.start <= right) buckets[clamp(Math.floor((event.start - left) / widthMs), 0, n - 1)][0]++;
      if (event.end >= left && event.end <= right) buckets[clamp(Math.floor((event.end - left) / widthMs), 0, n - 1)][1]++;
    }
    const highest = Math.max(1, ...buckets.flat());
    const x = ms => plotLeft + (ms - left) / (right - left) * (plotRight - plotLeft);
    const y = v => bottom - v / highest * (bottom - top);
    const spacing = (plotRight - plotLeft) / n, bar = Math.max(1, .40 * spacing);
    geometry = {plotLeft, plotRight, widthMs, buckets, x};
    chart.replaceChildren();
    chart.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const label = {fill: "#58685d", "font-size": 10, "font-family": "inherit"};
    const values = new Set([0, Math.round(highest / 2), highest]);
    for (const v of values) {
      shape("line", {x1: plotLeft, x2: plotRight, y1: y(v), y2: y(v), stroke: "#d8e3d9", "stroke-dasharray": v === 0 ? "none" : "2 4"});
      shape("text", {...label, x: plotLeft - 5, y: y(v) + 3, "text-anchor": "end"}, v);
    }
    for (let i = 0; i < n; i++) {
      const offset = plotLeft + spacing * i + spacing * .07;
      for (let j = 0; j < 2; j++) {
        const amount = buckets[i][j];
        if (amount) shape("rect", {x: offset + j * bar, y: y(amount), width: bar,
          height: Math.max(1, bottom - y(amount)), fill: j ? "var(--bars-replies,#b37937)" : "var(--bars-starts,#406451)", rx: 1.2});
      }
    }
    for (let i = 0; i <= 4; i++) {
      const ms = left + (right - left) * i / 4;
      shape("text", {...label, x: x(ms), y: height - 4, "text-anchor": i === 0 ? "start" : i === 4 ? "end" : "middle"}, shortTime(ms));
    }
    chartHintCell = shape("rect", {x: plotLeft, y: top, width: spacing, height: bottom - top,
      fill: "#725f9c", opacity: .12, visibility: "hidden"});
    chartMarker = shape("line", {x1: x(position), x2: x(position), y1: top, y2: bottom, stroke: "#21372b", "stroke-width": 1.8});
    chart.setAttribute("aria-label", `Заявки и ответы по времени. Высота столбца показывает число событий за ${count(widthMs)} мс.`);
    setText("activity-hint", chartPrompt);
  }
  function atPointer(event) {
    const rect = chart.getBoundingClientRect();
    return left + clamp((event.clientX - rect.left - geometry.plotLeft) / (geometry.plotRight - geometry.plotLeft), 0, 1) * (right - left);
  }
  function showChartBin(ms) {
    const i = clamp(Math.floor((ms - left) / geometry.widthMs), 0, geometry.buckets.length - 1);
    const start = left + i * geometry.widthMs;
    const [sent, received] = geometry.buckets[i];
    chartHintCell.setAttribute("visibility", "visible");
    chartHintCell.setAttribute("x", geometry.x(start));
    setText("activity-hint", `${timeLabel(start)} – ${timeLabel(start + geometry.widthMs)} · заявки: ${sent} · ответы: ${received}`);
  }
  chart.addEventListener("pointermove", event => { if (event.pointerType !== "touch") showChartBin(atPointer(event)); });
  chart.addEventListener("pointerleave", () => {
    chartHintCell.setAttribute("visibility", "hidden");
    setText("activity-hint", chartPrompt);
  });
  chart.addEventListener("click", event => { const ms = atPointer(event); seek(ms); showChartBin(ms); });
  chart.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    seek(position + geometry.widthMs * (event.key === "ArrowRight" ? 1 : -1));
    showChartBin(position);
  });
  if (!chart.hasAttribute("tabindex")) chart.setAttribute("tabindex", "0");

  const progress = byId("seat-progress");
  function render() {
    const sent = observed(starts, position), received = observed(ends, position);
    const occupied = observed(holds, position);
    const other = mode === "hot" ? observed(hot.otherEndsMs, position)
      : observed(allCampusEnds, position) - baseOther - occupied;
    setText("sent", count(sent)); setText("denials", count(observed(declines, position)));
    setText("other", count(other)); setText("pending", count(sent - received));
    setText("occupied", count(occupied));
    progress.max = capacity; progress.value = occupied;
    setText("clock", timeLabel(position));
    byId("timeline").value = String(Math.floor(position));
    byId("timeline").setAttribute("aria-valuetext", timeLabel(position));
    byId("timeline").style.setProperty("--progress", (100 * (position - left) / (right - left)) + "%");
    const label = playing ? "Пауза" : position >= right ? "Повторить" : position <= left ? "Смотреть" : "Продолжить";
    const play = byId("play");
    const playLabel = byId("play-text") ?? play;
    if (playLabel.textContent !== label) playLabel.textContent = label;
    play.dataset.playing = String(playing); play.setAttribute("aria-pressed", String(playing));
    setText("demo-state", playing ? "Воспроизведение" : position >= right ? "Завершено" : "Пауза");
    if (lastActiveSeat !== activeSeat) { gridChanged = true; lastActiveSeat = activeSeat; }
    renderSeats(occupied); renderInspection(occupied); renderList(sent, received);
    if (chartMarker) {
      const x = geometry.x(position);
      chartMarker.setAttribute("x1", x); chartMarker.setAttribute("x2", x);
    }
  }
  function stop() {
    playing = false;
    cancelAnimationFrame(frame);
  }
  function seek(ms) {
    stop();
    position = clamp(Math.round(ms), left, right);
    resetList();
    render();
  }
  function tick(now) {
    position = Math.min(right, position + (now - lastTick) * Number(byId("speed").value));
    lastTick = now;
    if (position >= right) stop();
    render();
    if (playing) frame = requestAnimationFrame(tick);
  }
  byId("play").addEventListener("click", () => {
    if (playing) stop();
    else {
      if (position >= right) { position = left; resetList(); }
      playing = true;
      lastTick = performance.now();
      frame = requestAnimationFrame(tick);
    }
    render();
  });
  byId("reset").addEventListener("click", () => {
    activeSeat = -1; selectedEvent = null;
    seek(left);
  });
  byId("timeline").addEventListener("input", event => seek(Number(event.target.value)));
  document.addEventListener("visibilitychange", () => { if (document.hidden && playing) { stop(); render(); } });
  for (const name of ["hot", "campus"]) byId("mode-" + name).addEventListener("click", () => {
    if (mode === name) return;
    setMode(name);
  });
  window.addEventListener("hashchange", () => {
    if (location.hash === "#campus" && mode !== "campus") setMode("campus");
  });
  document.addEventListener("sdu:seat-view-hidden", () => { stop(); render(); });
  document.addEventListener("sdu:seat-view-shown", () => { makeChart(); render(); });
  setMode(location.hash === "#campus" ? "campus" : "hot");
  new ResizeObserver(() => { makeChart(); }).observe(chart);
})();
