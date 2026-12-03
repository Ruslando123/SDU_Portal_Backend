(() => {
  "use strict";

  const el = id => document.getElementById(id);
  const data = JSON.parse(el("data").textContent);
  const bins = data.trace?.bins ?? [];
  const binSeconds = 5;
  const recordedEnd = bins.length * binSeconds;
  const registrationStart = 600;
  const svgNS = "http://www.w3.org/2000/svg";
  const number = (value, digits = 0) => Number.isFinite(value)
    ? value.toLocaleString("ru-RU", {maximumFractionDigits: digits}) : "—";
  const time = seconds => {
    const safe = Math.max(0, Math.floor(seconds));
    return [Math.floor(safe / 60), safe % 60].map(n => String(n).padStart(2, "0")).join(":");
  };
  const check = value => value === true ? "Пройдена" : value === false ? "Не пройдена" : "Нет данных";
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  function text(id, value) {
    const target = el(id);
    if (target.textContent !== value) target.textContent = value;
  }
  const node = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value != null) element.textContent = value;
    if (className) element.className = className;
    return element;
  };
  const cell = (row, tag, value) => {
    const item = node(tag, value);
    if (tag === "th") item.scope = "row";
    row.append(item);
    return item;
  };
  const fullCount = (parts, size) => {
    const sums = [Array(size).fill(0)];
    for (const part of parts) sums.push(sums.at(-1).map((previous, i) => previous + part[i]));
    return sums;
  };

  text("totalStudents", number(data.complete));
  text("totalEnrollments", number(data.counts.active));
  text("totalLatency", number(data.phases.registration.p95_ms, 2));
  text("totalErrors", number(data.measured.errors));
  text("runState", data.result === "passed" ? "Проверка пройдена" : "Проверка не пройдена");
  el("runState").dataset.result = data.result;
  const stamp = new Date(data.measuredAtMs ?? data.startedAt ?? NaN);
  text("runDate", Number.isNaN(stamp.valueOf()) ? "Дата не указана" :
    new Intl.DateTimeFormat("ru-RU", {day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Almaty"}).format(stamp));
  text("runId", data.run);

  const student = data.student ?? {events: []};
  const rounds = data.waves ?? [];
  const subjectTitles = ["Первый предмет", "Второй предмет", "Третий предмет", "Четвёртый предмет", "Пятый предмет"];
  const events = student.events ?? [];
  const eventTime = event => Number.isFinite(event?.endMs) ? time(event.endMs / 1000) : "—";
  function outcomeEvents(row, list) {
    const item = cell(row, "td", list.length ? "" : "—");
    list.forEach(event => {
      const status = event.status > 0 ? 'HTTP ' + event.status : event.outcome === "timeout" ? "Таймаут" : "Нет ответа";
      const line = node("span", status + " · " + number(event.endMs - event.startMs) + " мс",
        event.outcome === "success" ? "event-ok" : "event-fail");
      if (item.childNodes.length) item.append(document.createElement("br"));
      item.append(line);
    });
  }
  for (let i = 1; i <= 5; i++) {
    const row = el("studentEvents").insertRow();
    const read = events.filter(event => event.round === i && event.kind === "sections");
    const write = events.filter(event => event.round === i && event.kind === "enroll");
    cell(row, "th", "Предмет " + i);
    outcomeEvents(row, read);
    outcomeEvents(row, write);
    cell(row, "td", eventTime(write.at(-1) ?? read.at(-1)));
  }
  const schedule = events.find(event => event.kind === "schedule");
  const scheduleStatus = schedule ? (schedule.outcome === "success" ? "проверено" : "проверка не пройдена") : "нет данных";
  text("studentProof", "Итоговое расписание · " + scheduleStatus + ". Разных предметов в PostgreSQL · " + number(student.dbCourses) + ".");
  for (let faculty = 0; faculty < 6; faculty++) {
    const row = el("cohortRows").insertRow();
    cell(row, "th", "Факультет " + (faculty + 1));
    for (let year = 0; year < 4; year++) {
      const group = data.cohorts?.[faculty * 4 + year];
      cell(row, "td", group ? number(group.completed_students) + " / " + number(group.planned_students) : "—");
    }
  }
  const sqlLines = [
    ["Итоговая SQL-сверка", check(data.sql)],
    ["Студенты с пятью назначенными предметами", number(data.complete) + " / " + number(data.plan.registration_students)],
    ["Активные зачисления", number(data.counts.active)],
    ["Сохранённые решения об операциях", number(data.counts.durable)],
    ["Записи в журнале аудита", number(data.counts.audit)],
    ["Расхождения HTTP и PostgreSQL по операциям", number(data.reconciliation.inconsistent)],
    ["Нарушения принадлежности записей", number(data.counts.ownership_violations)],
    ["Превышения вместимости лекционных потоков", number(data.counts.shared_lecture_over_capacity)]
  ];
  for (const [name, value] of sqlLines) {
    const row = el("sqlRows").insertRow();
    cell(row, "th", name);
    cell(row, "td", value);
  }
  text("runFooter", "Modal Cloud · k6 и PostgreSQL. " +
    (data.cleanup === true ? "Временные ресурсы удалены." : data.cleanup === false ? "Очистка ресурсов не подтверждена." : "Нет данных об очистке ресурсов.") +
    (Number.isFinite(data.cost) ? " Расход до кредитов — $" + number(data.cost, 4) + "." : ""));

  const tabs = [...document.querySelectorAll("button[data-tab]")];
  function showTab(next) {
    for (const button of tabs) {
      const active = button === next;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      el("tab-" + button.dataset.tab).hidden = !active;
    }
  }
  tabs.forEach((button, index) => {
    button.addEventListener("click", () => showTab(button));
    button.addEventListener("keydown", event => {
      const next = {ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index - 1 + tabs.length) % tabs.length,
        Home: 0, End: tabs.length - 1}[event.key];
      if (next == null) return;
      event.preventDefault();
      showTab(tabs[next]);
      tabs[next].focus();
    });
  });
  if (tabs.length) showTab(tabs.find(button => button.getAttribute("aria-selected") === "true") ?? tabs[0]);

  const sums = fullCount(bins, 5);
  const waveBins = data.trace?.waves ?? [];
  const waveSums = fullCount(waveBins, 5);
  const scope = el("scope");
  const speed = el("speed");
  const scrub = el("scrub");
  const play = el("play");
  const chart = el("chart");
  const tip = el("chartTip");
  const scopeNames = {opening: "Вход в портал", registration: "Регистрация", full: "Весь прогон"};
  const waves = subjectTitles.map((title, i) => {
    const button = node("button", null, "wave");
    button.type = "button";
    button.dataset.round = i + 1;
    const body = node("span", null, "wave-body");
    const info = node("span", null, "wave-info");
    body.append(node("span", title, "wave-title"), info);
    const start = registrationStart + 60 * i;
    button.append(node("span", String(i + 1).padStart(2, "0"), "wave-num"), body, node("span", time(start), "wave-time"));
    button.disabled = recordedEnd <= start;
    button.addEventListener("click", () => changeScope("registration", start));
    el("waves").append(button);
    return {button, info, start, target: rounds.find(w => w.round === i + 1)?.target};
  });

  let lo = 0, hi = recordedEnd, position = 0;
  let playing = false, frame = 0, lastFrame = 0, drawnBin = -1;
  let geometry, cursor, hoverCursor;
  function svg(tag, attributes, label, parent = chart) {
    const item = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value);
    if (label != null) item.textContent = label;
    parent.append(item);
    return item;
  }
  function buildChart() {
    tip.hidden = true;
    chart.replaceChildren();
    const width = Math.max(220, Math.round(chart.getBoundingClientRect().width) || 700);
    const height = Math.max(112, Math.round(chart.getBoundingClientRect().height) || 168);
    chart.setAttribute("viewBox", "0 0 " + width + " " + height);
    const left = width < 380 ? 30 : 38, right = width - 12, top = 12, bottom = height - 25;
    const x = sec => left + (sec - lo) / (hi - lo || 1) * (right - left);
    geometry = {left, right, top, bottom, x};
    cursor = hoverCursor = null;
    if (hi <= lo) {
      svg("text", {x: width / 2, y: height / 2, fill: "#e3deee", "text-anchor": "middle"}, "Нет временного журнала");
      return;
    }
    const values = bins.slice(lo / binSeconds, hi / binSeconds);
    const largest = Math.max(1, ...values.map(bin => Math.max(bin[0], bin[3]) / binSeconds));
    const magnitude = 10 ** Math.floor(Math.log10(largest / 3));
    const step = [1, 2, 2.5, 5, 10].map(v => v * magnitude).find(v => v >= largest / 3) ?? 10 * magnitude;
    const high = Math.ceil(largest / step) * step;
    const y = n => bottom - n / high * (bottom - top);
    const labelStyle = {"font-family": "inherit", "font-size": 10.5, fill: "#bab5cf"};
    for (let v = 0; v <= high + step / 10; v += step) {
      svg("line", {x1: left, x2: right, y1: y(v), y2: y(v), stroke: "#484259", "stroke-dasharray": v ? "3 5" : "none"});
      svg("text", {x: left - 7, y: y(v) + 3, "text-anchor": "end", ...labelStyle}, number(v, 1));
    }
    const stride = hi - lo >= 600 ? (width < 500 ? 300 : 120) : (width < 410 ? 120 : 60);
    const ticks = [lo];
    for (let s = lo + stride; s < hi - (hi - lo) * 38 / (right - left); s += stride) ticks.push(s);
    ticks.push(hi);
    ticks.forEach(s => svg("text", {x: x(s), y: bottom + 18, "text-anchor": s === lo ? "start" : s === hi ? "end" : "middle", ...labelStyle}, time(s)));
    const defs = svg("defs", {});
    const series = [[0, "#baadff", 0.32], [3, "#77e2bb", 0.17]];
    for (const [index, color, opacity] of series) {
      const id = "rate-gradient-" + index;
      const gradient = svg("linearGradient", {id, x1: "0%", y1: "0%", x2: "0%", y2: "100%"}, null, defs);
      svg("stop", {offset: "0%", "stop-color": color, "stop-opacity": opacity}, null, gradient);
      svg("stop", {offset: "100%", "stop-color": color, "stop-opacity": .025}, null, gradient);
      // Rates are means in fixed five-second buckets. Draw each value across the observed interval.
      const path = values.map((bin, i) => {
        const py = y(bin[index] / binSeconds);
        return (i ? "V" + py : "M" + x(lo) + " " + py) + "H" + x(lo + (i + 1) * binSeconds);
      }).join("");
      svg("path", {d: path + "V" + bottom + "H" + left + "Z", fill: "url(#" + id + ")"});
      svg("path", {d: path, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round"});
    }
    hoverCursor = svg("line", {x1: left, x2: left, y1: top, y2: bottom, stroke: "#c0bacf", "stroke-dasharray": "3 4", visibility: "hidden"});
    cursor = svg("g", {"aria-hidden": "true"});
    svg("line", {x1: 0, x2: 0, y1: top, y2: bottom, stroke: "#f6f2ff", "stroke-width": 1.5}, null, cursor);
    svg("circle", {cx: 0, cy: top, r: 3.3, fill: "#f6f2ff"}, null, cursor);
    cursor.setAttribute("transform", "translate(" + x(position) + " 0)");
  }
  function pointerSeconds(event) {
    const x = event.clientX - chart.getBoundingClientRect().left;
    return lo + clamp((x - geometry.left) / (geometry.right - geometry.left), 0, 1) * (hi - lo);
  }
  chart.addEventListener("pointermove", event => {
    if (hi <= lo || !geometry || event.pointerType === "touch") return;
    const s = pointerSeconds(event);
    const bin = clamp(Math.floor(s / binSeconds), lo / binSeconds, hi / binSeconds - 1);
    const [requests,,, enrollments] = bins[bin];
    tip.textContent = time(bin * binSeconds) + "–" + time((bin + 1) * binSeconds) + " · HTTP " +
      number(requests / binSeconds, 1) + "/с · Зачисления " + number(enrollments / binSeconds, 1) + "/с";
    tip.hidden = false;
    const box = tip.offsetParent.getBoundingClientRect();
    tip.style.left = clamp(event.clientX - box.left + 8, 0, Math.max(0, box.width - tip.offsetWidth)) + "px";
    tip.style.top = "4px";
    const lineX = geometry.x((bin + .5) * binSeconds);
    hoverCursor.setAttribute("x1", lineX);
    hoverCursor.setAttribute("x2", lineX);
    hoverCursor.setAttribute("visibility", "visible");
  });
  chart.addEventListener("pointerleave", () => { tip.hidden = true; hoverCursor?.setAttribute("visibility", "hidden"); });
  chart.addEventListener("click", event => {
    if (hi <= lo || !geometry) return;
    stop();
    position = pointerSeconds(event);
    draw();
  });

  function draw(force = false) {
    const boundary = Math.min(bins.length, Math.floor(position / binSeconds));
    if (boundary !== drawnBin || force) {
      drawnBin = boundary;
      text("nowArrivals", bins.length ? number(sums[boundary][1]) : "—");
      text("nowEnrollments", bins.length ? number(sums[boundary][3]) : "—");
      waves.forEach(({button,info,start,target}, i) => {
        const active = position >= start && position < start + 60 && hi > start;
        if (active) button.setAttribute("aria-current", "step"); else button.removeAttribute("aria-current");
        button.classList.toggle("is-current", active);
        button.classList.toggle("is-done", position >= start + 60);
        const actual = waveBins.length ? waveSums[boundary]?.[i] : null;
        const hasProgress = Number.isFinite(actual) && Number.isFinite(target) && target > 0;
        info.textContent = number(actual) + " / " + number(target);
        if (hasProgress) button.style.setProperty("--completion", 100 * clamp(actual / target, 0, 1) + "%");
        else button.style.removeProperty("--completion");
        button.classList.toggle("is-filled", hasProgress && actual === target);
      });
    }
    text("clock", bins.length ? time(position) : "—");
    scrub.value = position;
    scrub.setAttribute("aria-valuetext", time(position));
    scrub.style.setProperty("--progress", (100 * (position - lo) / (hi - lo || 1)) + "%");
    if (cursor) cursor.setAttribute("transform", "translate(" + geometry.x(position) + " 0)");
    play.dataset.playing = String(playing);
    play.setAttribute("aria-pressed", String(playing));
    text("playLabel", playing ? "Пауза" : position >= hi && hi > lo ? "Повторить" : position <= lo ? "Смотреть повтор" : "Продолжить");
  }
  function stop() {
    playing = false;
    cancelAnimationFrame(frame);
  }
  function advance(now) {
    position = Math.min(hi, position + (now - lastFrame) * Number(speed.value) / 1000);
    lastFrame = now;
    if (position >= hi) stop();
    draw();
    if (playing) frame = requestAnimationFrame(advance);
  }
  function changeScope(next, seek) {
    stop();
    scope.value = next;
    lo = next === "registration" ? Math.min(registrationStart, recordedEnd) : 0;
    hi = next === "opening" ? Math.min(registrationStart, recordedEnd) : recordedEnd;
    position = clamp(seek ?? lo, lo, hi);
    text("phaseTitle", scopeNames[next]);
    text("endTime", bins.length ? time(hi) : "—");
    if (el("phaseRange")) text("phaseRange", bins.length ? time(lo) + " – " + time(hi) : "Нет временного журнала");
    scrub.min = lo;
    scrub.max = hi || 1;
    scrub.step = 1;
    play.disabled = scrub.disabled = el("rewind").disabled = hi <= lo;
    buildChart();
    draw(true);
  }
  play.addEventListener("click", () => {
    if (playing) stop(); else if (hi > lo) {
      if (position >= hi) position = lo;
      playing = true;
      lastFrame = performance.now();
      frame = requestAnimationFrame(advance);
    }
    draw();
  });
  el("rewind").addEventListener("click", () => { stop(); position = lo; draw(true); });
  scrub.addEventListener("input", () => { stop(); position = Number(scrub.value); draw(true); });
  scope.addEventListener("change", () => changeScope(scope.value));
  scope.querySelector('option[value="registration"]').disabled = recordedEnd <= registrationStart;
  scope.disabled = speed.disabled = !recordedEnd;
  speed.value = "12";
  changeScope(recordedEnd > registrationStart ? "registration" : "full");
  new ResizeObserver(() => { buildChart(); }).observe(chart);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && playing) { stop(); draw(); }
  });
})();
