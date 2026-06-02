"use strict";

/*
 * Health Metrics app
 * UI state, DOM rendering, charts, table controls, quality actions, and event
 * wiring live here. Metric math and storage are intentionally kept elsewhere.
 */

const state = {
  data: [],
  metric: "kg",
  fromDate: "",
  toDate: "",
  sessionFilter: "all",
  trendMode: "enhanced",
  profile: { sex: "male", age: 30 },
  height: null,
  ignoredQuality: [],
  targets: { kg: null, bodyFatMin: null, bodyFatMax: null, waist: null },
  events: [],
  lastReport: null,
  heatmapDraftStart: null,
  heatmapYear: 2026,
  kpiCounterValues: {},
  drawerRowId: null,
  table: {
    search: "",
    anomalyOnly: false,
    sortKey: "date",
    sortDir: "desc",
    visibleColumns: ["date","session","kg","bodyFat","bmi","visceralFat","fatMass","muscleMass","ffm","ffmi","waist","bmiStatus","fatStatus","notes","actions"]
  }
};

function getSortedData() {
  return [...state.data]
    .map(r => enrich(r, state.height))
    .sort((a, b) => {
      const da = new Date(a.date || "1900-01-01");
      const db = new Date(b.date || "1900-01-01");
      if (+da !== +db) return +da - +db;
      return String(a.session || "").localeCompare(String(b.session || ""));
    });
}

function getFilteredData() {
  return getSortedData().filter(r => {
    if (state.fromDate && r.date < state.fromDate) return false;
    if (state.toDate && r.date > state.toDate) return false;
    if (state.sessionFilter !== "all" && r.session !== state.sessionFilter) return false;
    return true;
  });
}

function getTableData() {
  const query = state.table.search.trim().toLocaleLowerCase("az-AZ");
  let data = getFilteredData().filter(r => {
    const rowFlags = rowIssueFlags(r);
    if (state.table.anomalyOnly && !rowFlags.length) return false;
    if (!query) return true;
    const bstat = bmiStatus(r.bmi);
    const fstat = bodyFatStatus(r.bodyFat, state.profile.sex);
    const haystack = [
      fullDate(r.date), r.session, r.kg, r.bodyFat, r.bmi, r.visceralFat, r.fatMass,
      r.muscleMass, r.ffm, r.ffmi, r.waist, bstat.label, fstat.label,
      r.note, ...(r.tags || []),
      ...rowFlags.map(flag => flag.text)
    ].join(" ").toLocaleLowerCase("az-AZ");
    return haystack.includes(query);
  });

  const col = TABLE_COLUMNS.find(item => item.key === state.table.sortKey);
  if (col?.sortable) {
    const dir = state.table.sortDir === "asc" ? 1 : -1;
    data = [...data].sort((a, b) => {
      let av = col.metric ? toNumber(a[col.key]) : a[col.key];
      let bv = col.metric ? toNumber(b[col.key]) : b[col.key];
      if (col.key === "date") {
        av = new Date(a.date || "1900-01-01").getTime();
        bv = new Date(b.date || "1900-01-01").getTime();
      }
      if (av === null || av === undefined || av === "") return 1;
      if (bv === null || bv === undefined || bv === "") return -1;
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv), "az") * dir;
    });
  }
  return data;
}

function activeTargetCount() {
  return Object.values(state.targets || {}).filter(value => value !== null && value !== undefined && value !== "").length;
}

function targetProgressFor(current, target, direction = "down", baseline = null) {
  const c = toNumber(current);
  const t = toNumber(target);
  if (c === null || t === null) return null;
  if (direction === "range") {
    const min = toNumber(target.min);
    const max = toNumber(target.max);
    if (min === null || max === null) return null;
    if (c >= min && c <= max) return 100;
    const nearest = c < min ? min : max;
    const distance = Math.abs(c - nearest);
    return clamp(100 - distance * 10, 0, 100);
  }
  if (direction === "down") {
    if (c <= t) return 100;
    const start = baseline && baseline > t ? baseline : Math.max(c, t + Math.max(5, t * .08));
    return clamp(((start - c) / (start - t)) * 100, 0, 100);
  }
  return c >= t ? 100 : clamp((c / t) * 100, 0, 100);
}

function renderTargets() {
  const data = getSortedData();
  const latest = data[data.length - 1] || {};
  const first = data[0] || {};
  const targets = state.targets || {};
  const items = [];

  if (targets.kg !== null) {
    items.push({
      label: "Çəki",
      current: format(latest.kg, "kg") + " kg",
      target: format(targets.kg, "kg") + " kg",
      progress: targetProgressFor(latest.kg, targets.kg, "down", first.kg)
    });
  }
  if (targets.bodyFatMin !== null || targets.bodyFatMax !== null) {
    const min = targets.bodyFatMin ?? targets.bodyFatMax;
    const max = targets.bodyFatMax ?? targets.bodyFatMin;
    items.push({
      label: "Yağ faizi",
      current: format(latest.bodyFat, "bodyFat") + "%",
      target: `${format(min, "bodyFat")}–${format(max, "bodyFat")}%`,
      progress: targetProgressFor(latest.bodyFat, { min, max }, "range")
    });
  }
  if (targets.waist !== null) {
    items.push({
      label: "Bel",
      current: format(latest.waist, "waist") + " cm",
      target: format(targets.waist, "waist") + " cm",
      progress: targetProgressFor(latest.waist, targets.waist, "down", first.waist)
    });
  }

  const valid = items.filter(item => item.progress !== null);
  const total = valid.length ? Math.round(valid.reduce((sum, item) => sum + item.progress, 0) / valid.length) : 0;
  document.getElementById("targetRing").style.setProperty("--progress", total);
  document.getElementById("targetProgressText").textContent = total + "%";
  document.getElementById("targetProgressPill").textContent = total + "%";
  document.getElementById("targetSummary").textContent = items.length
    ? `${items.length} hədəf izlənir · ${total}% completed`
    : "Hədəfləri daxil et və dashboard izləsin.";
  document.getElementById("targetList").innerHTML = items.length ? items.map(item => `
    <div class="target-row">
      <div class="target-row-head"><span>${item.label}</span><span>${item.current} / ${item.target}</span></div>
      <div class="target-bar"><i style="--value:${Math.round(item.progress || 0)}%"></i></div>
    </div>
  `).join("") : `<p class="small muted">Hədəf daxil edilməyib.</p>`;
}

function syncTargetInputs() {
  document.getElementById("targetKg").value = state.targets?.kg ?? "";
  document.getElementById("targetFatMin").value = state.targets?.bodyFatMin ?? "";
  document.getElementById("targetFatMax").value = state.targets?.bodyFatMax ?? "";
  document.getElementById("targetWaist").value = state.targets?.waist ?? "";
}

function saveTargetsFromInputs() {
  state.targets = normalizeTargets({
    kg: document.getElementById("targetKg").value,
    bodyFatMin: document.getElementById("targetFatMin").value,
    bodyFatMax: document.getElementById("targetFatMax").value,
    waist: document.getElementById("targetWaist").value
  });
  syncTargetInputs();
  showToast("Hədəflər saxlanıldı");
  renderAll();
}

function clearTargets() {
  state.targets = normalizeTargets({});
  syncTargetInputs();
  showToast("Hədəflər təmizləndi");
  renderAll();
}

function renderTabs() {
  const keys = ["kg", "bodyFat", "bmi", "visceralFat", "fatMass", "muscleMass", "waist"];
  document.getElementById("quickMetricTabs").innerHTML = keys.map(key => `
    <button class="tab-btn ${state.metric === key ? "active" : ""}" data-metric="${key}">
      ${METRICS[key].label}
    </button>
  `).join("");
  document.querySelectorAll("[data-metric]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.metric = btn.dataset.metric;
      document.getElementById("metricSelect").value = state.metric;
      renderAll();
    });
  });
}

function renderMetricSelect() {
  const select = document.getElementById("metricSelect");
  select.innerHTML = Object.entries(METRICS).map(([key, cfg]) =>
    `<option value="${key}">${cfg.label} ${cfg.unit ? "— " + cfg.unit : ""}</option>`
  ).join("");
  select.value = state.metric;
}

const EVENT_TYPES = {
  diet: { label: "Diet", color: "#4f9f9a" },
  training: { label: "Məşq", color: "#49ad82" },
  illness: { label: "Xəstəlik", color: "#e46b6b" },
  travel: { label: "Travel", color: "#5d8ee6" },
  medication: { label: "Medication", color: "#8d7ae6" },
  other: { label: "Digər", color: "#708398" }
};

function eventTypeMeta(type) {
  return EVENT_TYPES[type] || EVENT_TYPES.other;
}

function chartEventsInRange(minX, maxX) {
  return normalizeEvents(state.events)
    .map(event => ({ ...event, x: dateMs(event.date) }))
    .filter(event => Number.isFinite(event.x) && event.x >= minX && event.x <= maxX);
}

function resetEventForm() {
  const editId = document.getElementById("eventEditId");
  if (!editId) return;
  editId.value = "";
  document.getElementById("eventDate").value = todayLocalIso();
  document.getElementById("eventType").value = "diet";
  document.getElementById("eventTitle").value = "";
  document.getElementById("eventNote").value = "";
  document.getElementById("saveEvent").textContent = "Marker saxla";
}

function saveEventFromInputs() {
  const draft = normalizeEvents([{
    id: document.getElementById("eventEditId").value || "event-" + cryptoRandom(),
    date: document.getElementById("eventDate").value,
    type: document.getElementById("eventType").value,
    title: document.getElementById("eventTitle").value,
    note: document.getElementById("eventNote").value
  }])[0];
  if (!draft) {
    showToast("Marker üçün tarix mütləqdir");
    return;
  }
  const idx = state.events.findIndex(item => item.id === draft.id);
  if (idx >= 0) state.events[idx] = draft;
  else state.events.push(draft);
  state.events = normalizeEvents(state.events);
  resetEventForm();
  showToast("Event marker saxlanıldı");
  renderAll();
}

function editEvent(id) {
  const event = normalizeEvents(state.events).find(item => item.id === id);
  if (!event) return;
  document.getElementById("eventEditId").value = event.id;
  document.getElementById("eventDate").value = event.date;
  document.getElementById("eventType").value = event.type;
  document.getElementById("eventTitle").value = event.title;
  document.getElementById("eventNote").value = event.note || "";
  document.getElementById("saveEvent").textContent = "Dəyişikliyi saxla";
  document.querySelector(".annotation-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function deleteEvent(id) {
  const event = state.events.find(item => item.id === id);
  if (!event) return;
  if (!confirm(`${fullDate(event.date)} tarixli marker silinsin?`)) return;
  state.events = state.events.filter(item => item.id !== id);
  showToast("Event marker silindi");
  renderAll();
}

function renderEvents() {
  const events = normalizeEvents(state.events);
  state.events = events;
  const pill = document.getElementById("eventCountPill");
  const list = document.getElementById("eventList");
  if (!pill || !list) return;
  pill.textContent = `${events.length} qeyd`;
  if (!events.length) {
    list.innerHTML = `<p class="small muted">Tarixə annotation əlavə et; qrafiklərdə marker kimi görünəcək.</p>`;
    return;
  }
  list.innerHTML = events.slice().reverse().slice(0, 8).map(event => {
    const meta = eventTypeMeta(event.type);
    return `
      <div class="event-item" style="--event-color:${meta.color}">
        <div>
          <span class="event-type">${escapeHtml(meta.label)}</span>
          <b>${escapeHtml(event.title)}</b>
          <small>${fullDate(event.date)}${event.note ? " · " + escapeHtml(event.note) : ""}</small>
        </div>
        <div class="event-actions">
          <button type="button" data-event-edit="${escapeAttr(event.id)}">Edit</button>
          <button type="button" class="danger" data-event-delete="${escapeAttr(event.id)}">Sil</button>
        </div>
      </div>
    `;
  }).join("");
  list.querySelectorAll("[data-event-edit]").forEach(btn => btn.addEventListener("click", () => editEvent(btn.dataset.eventEdit)));
  list.querySelectorAll("[data-event-delete]").forEach(btn => btn.addEventListener("click", () => deleteEvent(btn.dataset.eventDelete)));
}

function renderSparkline(data, key) {
  const values = data
    .map(row => toNumber(row[key]))
    .filter(value => value !== null)
    .slice(-18);
  if (values.length < 2) return "";

  const width = 138;
  const height = 34;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max === min ? 1 : max - min;
  const points = values.map((value, index) => {
    const x = values.length === 1 ? width : (index / (values.length - 1)) * width;
    const y = height - ((value - min) / span) * (height - 6) - 3;
    return { x, y };
  });
  const d = points.map((point, index) => `${index === 0 ? "M" : "L"} ${round(point.x, 1)} ${round(point.y, 1)}`).join(" ");
  const area = `${d} L ${width} ${height} L 0 ${height} Z`;
  const color = COLORS[key] || COLORS.kg;
  return `<div class="kpi-sparkline" aria-hidden="true">
    <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
      <path class="spark-area" d="${area}" fill="${color}"></path>
      <path class="spark-line" d="${d}" stroke="${color}"></path>
    </svg>
  </div>`;
}

function renderKpis() {
  const data = getFilteredData();
  const cards = [
    ["kg", "Son çəki"],
    ["bodyFat", "Son yağ faizi"],
    ["bmi", "Son BMI"],
    ["visceralFat", "Son visceral fat"]
  ];
  const nextCounterValues = {};

  document.getElementById("kpis").innerHTML = cards.map(([key, title]) => {
    const first = firstValid(data, key);
    const last = lastValid(data, key);
    const latest = last ? last[key] : null;
    const delta = first && last ? last[key] - first[key] : null;
    const unit = METRICS[key].unit;
    const cls = changeClass(delta, key);
    const previous = state.kpiCounterValues?.[key];
    const counterFrom = Number.isFinite(previous) ? previous : latest;
    nextCounterValues[key] = Number.isFinite(toNumber(latest)) ? toNumber(latest) : null;
    return `<div class="kpi">
      <div class="name">${title}</div>
      <div class="value"><span class="counter-value" data-counter="${latest ?? ""}" data-counter-from="${counterFrom ?? ""}" data-counter-metric="${key}">${format(latest, key)}</span> <span class="small muted">${unit}</span></div>
      <div class="trend ${cls}">${delta === null ? "Trend üçün data yoxdur" : `${delta > 0 ? "+" : ""}${format(delta, key)} ${unit} dəyişiklik`}</div>
      ${renderSparkline(data, key)}
    </div>`;
  }).join("");
  animateNumberCounters();
  state.kpiCounterValues = nextCounterValues;
}

function chartBandsFor(metric) {
  if (metric === "bmi") {
    return [
      { from: 18.5, to: 24.9, label: "BMI sağlam interval", color: "rgba(47,157,106,.12)" },
      { from: 25, to: 29.9, label: "BMI izləmə", color: "rgba(216,138,39,.10)" }
    ];
  }
  if (metric === "bodyFat") {
    const ranges = BODY_FAT_RANGES[state.profile.sex] || BODY_FAT_RANGES.male;
    return ranges
      .filter(r => r.cls === "good" || r.cls === "warn")
      .map(r => ({
        from: r.min,
        to: r.max,
        label: r.az,
        color: r.cls === "warn" ? "rgba(216,138,39,.10)" : "rgba(47,157,106,.12)"
      }));
  }
  return [];
}

function lineChart(elId, series, options = {}) {
  const el = document.getElementById(elId);
  const width = el.clientWidth || 560;
  const height = 250;
  const margin = { top: 18, right: 18, bottom: 34, left: 46 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const pointsBySeries = series.map(s => ({
    ...s,
    points: s.data
      .map(d => ({ x: new Date(d.date + "T00:00:00").getTime(), y: toNumber(d.value), date: d.date, row: d.row || null }))
      .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))
  })).filter(s => s.points.length);

  if (!pointsBySeries.length) {
    el.innerHTML = `<div class="empty">Bu qrafik üçün kifayət qədər data yoxdur.</div>`;
    return;
  }

  const allPoints = pointsBySeries.flatMap(s => s.points);
  let minX = Math.min(...allPoints.map(p => p.x));
  let maxX = Math.max(...allPoints.map(p => p.x));
  let minY = Math.min(...allPoints.map(p => p.y));
  let maxY = Math.max(...allPoints.map(p => p.y));
  if (minX === maxX) { minX -= 86400000; maxX += 86400000; }
  if (minY === maxY) { minY -= 1; maxY += 1; }
  const padY = (maxY - minY) * .12;
  minY -= padY; maxY += padY;

  const xScale = x => margin.left + ((x - minX) / (maxX - minX)) * innerW;
  const yScale = y => margin.top + innerH - ((y - minY) / (maxY - minY)) * innerH;

  const yTicks = Array.from({ length: 5 }, (_, i) => minY + (i * (maxY - minY) / 4));
  const dateTicks = allPoints
    .filter((p, i, arr) => i === 0 || i === arr.length - 1 || i % Math.ceil(arr.length / 4) === 0)
    .slice(0, 5);

  const bands = (options.bands || []).map((band, idx) => {
    const from = clamp(Math.min(band.from, band.to), minY, maxY);
    const to = clamp(Math.max(band.from, band.to), minY, maxY);
    if (to <= minY || from >= maxY || from === to) return "";
    const yTop = yScale(to);
    const yBottom = yScale(from);
    return `
      <rect x="${margin.left}" y="${yTop}" width="${innerW}" height="${Math.max(2, yBottom - yTop)}" fill="${band.color}" rx="6"></rect>
      <text x="${width - margin.right - 8}" y="${yTop + 13 + idx * 2}" text-anchor="end" fill="rgba(23,42,61,.52)">${escapeHtml(band.label)}</text>
    `;
  }).join("");

  const grid = yTicks.map(t => `
    <line x1="${margin.left}" y1="${yScale(t)}" x2="${width - margin.right}" y2="${yScale(t)}" stroke="rgba(23,50,77,.08)" />
    <text x="${margin.left - 8}" y="${yScale(t)+4}" text-anchor="end">${round(t, options.decimals || 1)}</text>
  `).join("");

  const xLabels = dateTicks.map(p => `
    <text x="${xScale(p.x)}" y="${height - 10}" text-anchor="middle">${dateLabel(p.date)}</text>
  `).join("");

  const annotationMarkers = pointsBySeries.map(s => {
    const latest = s.points[s.points.length - 1];
    const minPoint = s.points.reduce((best, point) => point.y < best.y ? point : best, s.points[0]);
    const maxPoint = s.points.reduce((best, point) => point.y > best.y ? point : best, s.points[0]);
    const anomalyPoints = s.points
      .filter(point => point.row && rowIssueFlags(point.row).some(flag => flag.severity === "critical"))
      .slice(-3);
    const extrema = options.annotateExtrema ? [
      { point: minPoint, label: "min", dy: 16 },
      { point: maxPoint, label: "max", dy: -10 }
    ] : [];
    return [
      ...extrema,
      { point: latest, label: "son", dy: -10, latest: true },
      ...anomalyPoints.map(point => ({ point, label: "flag", dy: 16, anomaly: true }))
    ].map(item => `
      <g>
        <line class="annotation-line" x1="${xScale(item.point.x)}" y1="${margin.top}" x2="${xScale(item.point.x)}" y2="${height - margin.bottom}" stroke="${item.anomaly ? COLORS.red : s.color}"></line>
        <circle cx="${xScale(item.point.x)}" cy="${yScale(item.point.y)}" r="${item.latest ? 6 : 4}" fill="${item.anomaly ? COLORS.red : s.color}" stroke="#fff" stroke-width="2"></circle>
        <text class="annotation-label" x="${xScale(item.point.x) + 7}" y="${yScale(item.point.y) + item.dy}" fill="${item.anomaly ? COLORS.red : s.color}">${item.label}</text>
      </g>
    `).join("");
  }).join("");

  const eventMarkers = chartEventsInRange(minX, maxX).map(event => {
    const meta = eventTypeMeta(event.type);
    const x = xScale(event.x);
    return `
      <g class="event-marker">
        <line x1="${x}" y1="${margin.top}" x2="${x}" y2="${height - margin.bottom}" stroke="${meta.color}"></line>
        <circle cx="${x}" cy="${margin.top + 6}" r="5" fill="${meta.color}" stroke="#fff" stroke-width="2"></circle>
        <text x="${x + 7}" y="${margin.top + 12}" fill="${meta.color}">${escapeHtml(event.title)}</text>
        <title>${fullDate(event.date)} — ${escapeHtml(meta.label)}: ${escapeHtml(event.title)}${event.note ? " · " + escapeHtml(event.note) : ""}</title>
      </g>
    `;
  }).join("");

  const enhanced = options.enhanced && state.trendMode !== "raw";
  const lines = pointsBySeries.map(s => {
    const d = s.points.map((p, idx) => `${idx === 0 ? "M" : "L"} ${xScale(p.x)} ${yScale(p.y)}`).join(" ");
    const area = `${d} L ${xScale(s.points[s.points.length-1].x)} ${height - margin.bottom} L ${xScale(s.points[0].x)} ${height - margin.bottom} Z`;
    const dots = s.points.map((p, idx) => {
      const prev = idx > 0 ? s.points[idx - 1] : null;
      const delta = prev ? p.y - prev.y : null;
      const deltaText = delta === null ? "İlk ölçüm" : `${delta > 0 ? "+" : ""}${round(delta, options.decimals || 1)} əvvəlki ölçümə görə`;
      return `
        <circle class="chart-point" tabindex="0" cx="${xScale(p.x)}" cy="${yScale(p.y)}" r="4.4" fill="${s.color}" stroke="#fff" stroke-width="2"
          data-date="${escapeAttr(fullDate(p.date))}" data-series="${escapeAttr(s.name)}" data-value="${escapeAttr(round(p.y, options.decimals || 1))}" data-delta="${escapeAttr(deltaText)}">
          <title>${fullDate(p.date)} — ${s.name}: ${round(p.y, options.decimals || 1)}</title>
        </circle>
      `;
    }).join("");
    let overlays = "";
    if (enhanced && s.points.length >= 3) {
      const ma = rollingAverage(s.points, 3);
      const maPath = ma.map((p, idx) => `${idx === 0 ? "M" : "L"} ${xScale(p.x)} ${yScale(p.y)}`).join(" ");
      overlays += `<path d="${maPath}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".42" stroke-dasharray="1 7"></path>`;
    }
    if (enhanced && s.points.length >= 2) {
      const reg = regressionEndpoints(s.points, minX);
      if (reg) {
        overlays += `<path d="M ${xScale(reg[0].x)} ${yScale(reg[0].y)} L ${xScale(reg[1].x)} ${yScale(reg[1].y)}" fill="none" stroke="${s.color}" stroke-width="2.3" opacity=".55" stroke-dasharray="7 6"></path>`;
      }
    }
    return `
      <path d="${area}" fill="${s.color}" opacity=".07"></path>
      ${overlays}
      <path d="${d}" fill="none" stroke="${s.color}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"></path>
      ${dots}
    `;
  }).join("");

  const legend = pointsBySeries.map((s, i) => `
    <g transform="translate(${margin.left + i * 135}, 10)">
      <circle cx="0" cy="0" r="4" fill="${s.color}"></circle>
      <text x="9" y="4">${s.name}</text>
    </g>
  `).join("");

  el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="trend chart">
    ${bands}
    ${grid}
    <line x1="${margin.left}" y1="${height - margin.bottom}" x2="${width-margin.right}" y2="${height - margin.bottom}" stroke="rgba(23,50,77,.12)" />
    <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${height-margin.bottom}" stroke="rgba(23,50,77,.12)" />
    ${eventMarkers}
    ${lines}
    ${annotationMarkers}
    ${xLabels}
    ${legend}
  </svg>
  <div class="chart-tooltip" role="tooltip"></div>
  ${options.bands?.length ? `<div class="chart-legend-note">${options.bands.slice(0, 3).map(b => `<span><i style="background:${b.color}"></i>${escapeHtml(b.label)}</span>`).join("")}</div>` : ""}`;

  const tooltip = el.querySelector(".chart-tooltip");
  el.querySelectorAll(".chart-point").forEach(point => {
    const show = () => {
      const box = el.getBoundingClientRect();
      const pointBox = point.getBoundingClientRect();
      tooltip.innerHTML = `<b>${point.dataset.series}: ${point.dataset.value}</b><span>${point.dataset.date}<br>${point.dataset.delta}</span>`;
      tooltip.style.left = (pointBox.left - box.left + pointBox.width / 2) + "px";
      tooltip.style.top = (pointBox.top - box.top) + "px";
      tooltip.classList.add("show");
    };
    const hide = () => tooltip.classList.remove("show");
    point.addEventListener("mouseenter", show);
    point.addEventListener("focus", show);
    point.addEventListener("mouseleave", hide);
    point.addEventListener("blur", hide);
  });
}

function renderCharts() {
  const data = getFilteredData();
  lineChart("weightChart", [
    { name: "Çəki", color: COLORS.kg, data: data.map(r => ({ date: r.date, value: r.kg, row: r })) }
  ], { decimals: 1, enhanced: true, annotateExtrema: true });

  lineChart("fatBmiChart", [
    { name: "Yağ %", color: COLORS.bodyFat, data: data.map(r => ({ date: r.date, value: r.bodyFat, row: r })) },
    { name: "BMI", color: COLORS.bmi, data: data.map(r => ({ date: r.date, value: r.bmi && r.bmi > 10 ? r.bmi : null, row: r })) }
  ], { decimals: 1, enhanced: true, bands: [...chartBandsFor("bodyFat"), ...chartBandsFor("bmi")] });

  lineChart("massChart", [
    { name: "Fat mass", color: COLORS.fatMass, data: data.map(r => ({ date: r.date, value: r.fatMass, row: r })) },
    { name: "Muscle mass", color: COLORS.muscleMass, data: data.map(r => ({ date: r.date, value: r.muscleMass, row: r })) }
  ], { decimals: 2, enhanced: true });

  const cfg = METRICS[state.metric];
  document.getElementById("selectedMetricUnit").textContent = cfg.unit || "metric";
  lineChart("selectedChart", [
    { name: cfg.label, color: COLORS[state.metric] || COLORS.kg, data: data.map(r => ({ date: r.date, value: r[state.metric], row: r })) }
  ], { decimals: cfg.decimals, enhanced: true, bands: chartBandsFor(state.metric), annotateExtrema: true });
}

function dateMs(iso) {
  return iso ? new Date(iso + "T00:00:00").getTime() : NaN;
}

function reportPeriodLabel(period) {
  if (period === "custom") return "Seçilmiş period";
  if (period === "month") return "Son 30 gün";
  return "Son 7 gün";
}

function reportRange() {
  const period = document.getElementById("reportPeriod")?.value || "week";
  const data = getSortedData();
  const latest = data[data.length - 1];
  if (!latest) return { period, data: [], error: "Hesabat yaratmaq üçün əvvəlcə ölçüm datası əlavə et." };

  if (period === "custom") {
    const from = document.getElementById("reportFromDate")?.value || "";
    const to = document.getElementById("reportToDate")?.value || "";
    if (!from || !to) return { period, data: [], error: "Öz periodun üçün başlanğıc və son tarixi seç." };
    const start = dateMs(from);
    const end = dateMs(to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
      return { period, data: [], error: "Tarix aralığı düzgün deyil. Başlanğıc tarix sondan əvvəl olmalıdır." };
    }
    return {
      period,
      from,
      to,
      data: data.filter(row => {
        const current = dateMs(row.date);
        return current >= start && current <= end;
      })
    };
  }

  const end = dateMs(latest.date);
  const days = period === "month" ? 30 : 7;
  const start = end - (days - 1) * 86400000;
  return {
    period,
    from: new Date(start).toISOString().slice(0, 10),
    to: latest.date,
    data: data.filter(row => {
      const current = dateMs(row.date);
      return current >= start && current <= end;
    })
  };
}

function syncReportDateControls() {
  const data = getSortedData();
  const fromInput = document.getElementById("reportFromDate");
  const toInput = document.getElementById("reportToDate");
  if (!fromInput || !toInput || !data.length) return;
  const first = data[0].date;
  const last = data[data.length - 1].date;
  [fromInput, toInput].forEach(input => {
    input.min = first;
    input.max = last;
  });
  if (!fromInput.value) fromInput.value = first;
  if (!toInput.value) toInput.value = last;
}

function toggleReportCustomRange() {
  const period = document.getElementById("reportPeriod")?.value || "week";
  const range = document.getElementById("reportCustomRange");
  if (range) range.hidden = period !== "custom";
  if (period === "custom") syncReportDateControls();
}

function metricDelta(data, key) {
  const first = firstValid(data, key);
  const last = lastValid(data, key);
  return first && last ? last[key] - first[key] : null;
}

function reportLine(label, text, icon = "i") {
  return `<div class="report-item"><span class="report-icon">${icon}</span><div><b>${label}</b><span>${text}</span></div></div>`;
}

function generateReport() {
  const range = reportRange();
  const period = range.period;
  const data = range.data;
  const output = document.getElementById("reportOutput");
  if (range.error) {
    output.className = "report-output empty-report";
    output.textContent = range.error;
    return;
  }
  if (data.length < 2) {
    output.className = "report-output empty-report";
    output.textContent = period === "custom"
      ? "Seçdiyin tarix aralığında hesabat üçün ən azı 2 ölçüm lazımdır. Aralığı böyüt və ya həmin perioda yeni ölçüm əlavə et."
      : `${reportPeriodLabel(period)} üçün ən azı 2 ölçüm lazımdır. İstəsən "Öz periodum" seçib daha geniş tarix aralığı götür.`;
    return;
  }

  const kgDelta = metricDelta(data, "kg");
  const fatDelta = metricDelta(data, "bodyFat");
  const vfDelta = metricDelta(data, "visceralFat");
  const recentKgMomentum = recentMomentum(data, "kg", 3);
  const bestTrend = vfDelta !== null && Math.abs(vfDelta) < .1
    ? "Visceral fat stabil qalıb"
    : fatDelta !== null && fatDelta < 0
      ? "Yağ faizi aşağı istiqamətdədir"
      : kgDelta !== null && kgDelta < 0
        ? "Çəki aşağı istiqamətdədir"
        : "Əsas göstəricilər stabil izlənir";
  const risk = recentKgMomentum !== null && recentKgMomentum > .15
    ? "Son 3 ölçümdə çəki artımı var"
    : qualityFlags(data).some(flag => flag.severity === "critical")
      ? "Period daxilində critical data flag var"
      : "Riskli dəyişiklik görünmür";
  const recommendation = data.some(row => row.session === "Qeyd edilməyib")
    ? "Növbəti həftə ölçümləri eyni saatda apar və session qeydini boş buraxma"
    : "Növbəti həftə ölçümləri eyni saatda apar";

  state.lastReport = {
    period,
    label: reportPeriodLabel(period),
    from: data[0].date,
    to: data[data.length - 1].date,
    count: data.length,
    createdAt: new Date().toISOString(),
    kgDelta,
    fatDelta,
    bestTrend,
    risk,
    recommendation
  };

  output.className = "report-output";
  output.innerHTML = `
    <div class="medical-report">
      <div class="report-head">
        <div>
          <b>${reportPeriodLabel(period)} health report</b>
          <span class="small muted">${fullDate(data[0].date)} — ${fullDate(data[data.length - 1].date)} · ${data.length} ölçüm</span>
        </div>
        <div class="report-actions">
          <button type="button" data-report-download>Download</button>
          <button type="button" data-report-print>Print</button>
        </div>
      </div>
      <div class="report-items">
        ${reportLine("Bu period çəki dəyişimi", kgDelta === null ? "Data yoxdur" : `${kgDelta > 0 ? "+" : ""}${format(kgDelta, "kg")} kg`, "kg")}
        ${reportLine("Yağ faizi dəyişimi", fatDelta === null ? "Data yoxdur" : `${fatDelta > 0 ? "+" : ""}${format(fatDelta, "bodyFat")}%`, "%")}
        ${reportLine("Ən yaxşı trend", bestTrend, "✓")}
        ${reportLine("Riskli dəyişiklik", risk, "!")}
        ${reportLine("Növbəti tövsiyə", recommendation, "→")}
      </div>
    </div>
  `;
  output.querySelector("[data-report-download]").addEventListener("click", downloadReport);
  output.querySelector("[data-report-print]").addEventListener("click", () => window.print());
}

function downloadReport() {
  if (!state.lastReport) return;
  const report = state.lastReport;
  const text = [
    `${report.label || reportPeriodLabel(report.period)} Health Metrics Report`,
    `Period: ${report.from ? fullDate(report.from) : "—"} - ${report.to ? fullDate(report.to) : "—"} · ${report.count || "—"} ölçüm`,
    `Created: ${new Date(report.createdAt).toLocaleString("az-AZ")}`,
    `Çəki dəyişimi: ${report.kgDelta === null ? "Data yoxdur" : (report.kgDelta > 0 ? "+" : "") + format(report.kgDelta, "kg") + " kg"}`,
    `Yağ faizi dəyişimi: ${report.fatDelta === null ? "Data yoxdur" : (report.fatDelta > 0 ? "+" : "") + format(report.fatDelta, "bodyFat") + "%"}`,
    `Ən yaxşı trend: ${report.bestTrend}`,
    `Riskli dəyişiklik: ${report.risk}`,
    `Tövsiyə: ${report.recommendation}`
  ].join("\n");
  download("health_metrics_report.txt", text, "text/plain;charset=utf-8");
}

function renderTrendSummary() {
  const data = getFilteredData();
  const metric = state.metric;
  const cfg = METRICS[metric];
  const first = firstValid(data, metric);
  const last = lastValid(data, metric);
  const delta = first && last ? last[metric] - first[metric] : null;
  const days = first && last ? Math.max(1, (new Date(last.date) - new Date(first.date)) / 86400000) : null;
  const weekly = delta !== null && days ? delta / days * 7 : null;
  const momentum = recentMomentum(data, metric, 3);
  const valid = data.filter(r => toNumber(r[metric]) !== null);
  const volatility = valid.length > 2 ? Math.sqrt(valid.map(r => (r[metric] - average(valid, metric)) ** 2).reduce((a,b)=>a+b, 0) / valid.length) : null;
  const direction = weekly === null ? "—" : weekly < -0.05 ? "Azalma" : weekly > 0.05 ? "Artma" : "Stabil";
  document.getElementById("trendSummary").innerHTML = `
    <div class="mini-stat"><span class="small muted">Avtomatik trend</span><b>${direction}</b><span class="small muted">${weekly === null ? "kifayət qədər data yoxdur" : `${weekly > 0 ? "+" : ""}${format(weekly, metric)} ${cfg.unit}/həftə`}</span></div>
    <div class="mini-stat"><span class="small muted">Son 3 ölçüm impulsu</span><b>${momentum === null ? "—" : `${momentum > 0 ? "+" : ""}${format(momentum, metric)}`}</b><span class="small muted">son 3 orta − əvvəlki 3 orta</span></div>
    <div class="mini-stat"><span class="small muted">Dəyişkənlik</span><b>${volatility === null ? "—" : format(volatility, metric)}</b><span class="small muted">standart sapma, filtrli data üzrə</span></div>
  `;
}

function metricPointsForWindow(data, metric, days) {
  const valid = data
    .map(row => ({ date: row.date, x: dateMs(row.date), y: toNumber(row[metric]), row }))
    .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y))
    .sort((a, b) => a.x - b.x);
  if (!valid.length || !days) return valid;
  const end = valid[valid.length - 1].x;
  const start = end - (days - 1) * 86400000;
  return valid.filter(point => point.x >= start && point.x <= end);
}

function slopePerWeek(points) {
  if (points.length < 2) return null;
  const base = points[0].x;
  const xs = points.map(point => (point.x - base) / 86400000);
  const ys = points.map(point => point.y);
  const xAvg = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const yAvg = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  const denom = xs.reduce((sum, value) => sum + (value - xAvg) ** 2, 0);
  if (!denom) return null;
  const perDay = xs.reduce((sum, value, index) => sum + (value - xAvg) * (ys[index] - yAvg), 0) / denom;
  return perDay * 7;
}

function movingAverageLatest(points, windowSize = 3) {
  if (points.length < windowSize) return null;
  const slice = points.slice(-windowSize);
  return slice.reduce((sum, point) => sum + point.y, 0) / slice.length;
}

function latestZScore(points) {
  if (points.length < 4) return null;
  const previous = points.slice(0, -1);
  const latest = points[points.length - 1];
  const mean = previous.reduce((sum, point) => sum + point.y, 0) / previous.length;
  const sd = Math.sqrt(previous.reduce((sum, point) => sum + (point.y - mean) ** 2, 0) / previous.length);
  if (!sd) return null;
  return (latest.y - mean) / sd;
}

function trendReversal(points) {
  if (points.length < 6) return null;
  const mid = Math.floor(points.length / 2);
  const firstSlope = slopePerWeek(points.slice(0, mid + 1));
  const recentSlope = slopePerWeek(points.slice(mid));
  if (firstSlope === null || recentSlope === null) return null;
  const threshold = 0.05;
  if (Math.abs(firstSlope) < threshold || Math.abs(recentSlope) < threshold) return "Aydın reversal yoxdur";
  if (Math.sign(firstSlope) !== Math.sign(recentSlope)) {
    return `${firstSlope > 0 ? "Artım" : "Azalma"} trendindən ${recentSlope > 0 ? "artıma" : "azalmaya"} dönüş`;
  }
  return "Eyni istiqamətli trend";
}

function renderAdvancedTrends() {
  const el = document.getElementById("advancedTrendPanel");
  if (!el) return;
  const data = getFilteredData();
  const metric = state.metric;
  const cfg = METRICS[metric];
  const windows = [7, 14, 30].map(days => {
    const points = metricPointsForWindow(data, metric, days);
    const slope = slopePerWeek(points);
    return { days, count: points.length, slope };
  });
  const points30 = metricPointsForWindow(data, metric, 30);
  const ma3 = movingAverageLatest(points30, 3);
  const ma5 = movingAverageLatest(points30, 5);
  const z = latestZScore(points30);
  const reversal = trendReversal(points30);
  const anomalyTone = z === null ? "gray" : Math.abs(z) >= 2 ? "red" : Math.abs(z) >= 1.25 ? "orange" : "green";

  el.innerHTML = `
    <div class="advanced-card wide">
      <span class="small muted">Regression slope</span>
      <div class="slope-grid">
        ${windows.map(item => `
          <span>
            <b>${item.slope === null ? "—" : `${item.slope > 0 ? "+" : ""}${format(item.slope, metric)}`}</b>
            <em>${item.days} gün · ${cfg.unit}/həftə · ${item.count} ölçüm</em>
          </span>
        `).join("")}
      </div>
    </div>
    <div class="advanced-card">
      <span class="small muted">Moving average</span>
      <b>${ma3 === null ? "—" : format(ma3, metric)} ${cfg.unit}</b>
      <small>3 ölçüm orta${ma5 === null ? "" : ` · 5 ölçüm: ${format(ma5, metric)} ${cfg.unit}`}</small>
    </div>
    <div class="advanced-card">
      <span class="small muted">Z-score anomaly</span>
      <b><span class="pill ${anomalyTone}">${z === null ? "Data azdır" : `${z > 0 ? "+" : ""}${round(z, 2)}σ`}</span></b>
      <small>${z !== null && Math.abs(z) >= 2 ? "Son dəyər əvvəlki paylanmadan kənara çıxır." : "Son dəyər ciddi statistik outlier deyil."}</small>
    </div>
    <div class="advanced-card">
      <span class="small muted">Trend reversal</span>
      <b>${reversal || "—"}</b>
      <small>Son 30 gün iki hissəyə bölünərək müqayisə olunur.</small>
    </div>
  `;
}

function renderRiskScale({ type, value, status }) {
  if (type === "bmi") {
    const segments = [
      { label: "<18.5", cls: "low", width: 28.3 },
      { label: "18.5–24.9", cls: "good", width: 21.7 },
      { label: "25–29.9", cls: "warn", width: 16.7 },
      { label: "30+", cls: "high", width: 33.3 }
    ];
    return `
      <div class="risk-scale">
        <div class="risk-marker" style="left:${status.marker}%"></div>
        <div class="risk-track">${segments.map(s => `<div class="risk-segment ${s.cls}" style="width:${s.width}%"></div>`).join("")}</div>
        <div class="risk-labels">${segments.map(s => `<span>${s.label}</span>`).join("")}</div>
      </div>`;
  }
  const ranges = status.ranges;
  const scale = status.maxScale - status.minScale;
  return `
    <div class="risk-scale">
      <div class="risk-marker" style="left:${status.marker}%"></div>
      <div class="risk-track">
        ${ranges.map(r => `<div class="risk-segment ${r.cls}" style="width:${((r.max - r.min) / scale) * 100}%"></div>`).join("")}
      </div>
      <div class="risk-labels">${ranges.slice(1).map(r => `<span>${r.az}</span>`).join("")}</div>
    </div>`;
}

function renderStatusPanels() {
  const data = getFilteredData();
  const bmiValue = latestValue(data, "bmi");
  const fatValue = latestValue(data, "bodyFat");
  const bmi = bmiStatus(bmiValue);
  const fat = bodyFatStatus(fatValue, state.profile.sex);
  const sexText = state.profile.sex === "female" ? "Qadın" : "Kişi";
  document.getElementById("statusPanels").innerHTML = `
    <div class="status-card">
      <div class="status-top">
        <div><span class="small muted">BMI statusu</span><div class="status-value">${format(bmiValue, "bmi")}</div></div>
        <span class="pill ${bmi.cls}">${bmi.label}</span>
      </div>
      ${renderRiskScale({ type: "bmi", value: bmiValue, status: bmi })}
      <div class="range-caption">${bmi.detail}. BMI trend üçün faydalıdır, amma əzələ kütləsi və bel ölçüsü ilə birlikdə oxunmalıdır.</div>
    </div>
    <div class="status-card">
      <div class="status-top">
        <div><span class="small muted">Bədən yağ faizi statusu · ${sexText}</span><div class="status-value">${format(fatValue, "bodyFat")}<span class="small muted">%</span></div></div>
        <span class="pill ${fat.cls}">${fat.label}</span>
      </div>
      ${renderRiskScale({ type: "fat", value: fatValue, status: fat })}
      <div class="range-caption">${fat.detail}. Bu, bioimpedans tərəzi ölçümüdürsə, trend kimi daha etibarlı oxunmalıdır.</div>
    </div>
    <div class="clinical-source full" style="grid-column:1/-1">
      BMI zonaları yetkinlər üçün CDC kateqoriyalarına əsaslanır. Yağ faizi zonaları isə ümumi fitness/body-composition interpretasiyasıdır; klinik diaqnoz kimi qəbul edilməməlidir.
    </div>
  `;
}

function renderInsights() {
  const data = getFilteredData();
  const metric = state.metric;
  const cfg = METRICS[metric];
  const first = firstValid(data, metric);
  const last = lastValid(data, metric);
  const mm = minMax(data, metric);
  const avg = average(data, metric);
  const delta = first && last ? last[metric] - first[metric] : null;
  const days = first && last ? Math.max(1, (new Date(last.date) - new Date(first.date)) / 86400000) : null;
  const weekly = delta !== null && days ? delta / days * 7 : null;
  const bmi = lastValid(data, "bmi")?.bmi;
  const bstat = bmiStatus(bmi);
  const fat = lastValid(data, "bodyFat")?.bodyFat;
  const fstat = bodyFatStatus(fat, state.profile.sex);

  document.getElementById("insights").innerHTML = `
    <div class="insight">
      <span class="small muted">Seçilmiş metrika</span>
      <div class="big">${cfg.label}</div>
      <p class="small muted">Ortalama: <b>${format(avg, metric)} ${cfg.unit}</b> · Min/Max: <b>${format(mm.min, metric)} / ${format(mm.max, metric)}</b></p>
    </div>
    <div class="insight">
      <span class="small muted">Dəyişiklik sürəti</span>
      <div class="big">${weekly === null ? "—" : `${weekly > 0 ? "+" : ""}${format(weekly, metric)}`} <span class="small muted">${cfg.unit} / həftə</span></div>
      <p class="small muted">İlk və son etibarlı ölçüm arasındakı təxmini həftəlik dəyişmə.</p>
    </div>
    <div class="insight">
      <span class="small muted">BMI intervalı</span>
      <div class="big"><span class="pill ${bstat.cls}">${bstat.label}</span></div>
      <p class="small muted">${bstat.detail}. BMI yalnız skrininq göstəricisidir.</p>
    </div>
    <div class="insight">
      <span class="small muted">Yağ faizi statusu</span>
      <div class="big"><span class="pill ${fstat.cls}">${fstat.label}</span></div>
      <p class="small muted">Son yağ faizi: <b>${format(fat, "bodyFat")}%</b> · ${fstat.detail}</p>
    </div>
  `;
}

function qualityId(rowId, code) {
  return `${rowId}:${code}`;
}

function rowIssueFlags(r) {
  const flags = [];
  const originalBmi = toNumber(r.bmiOriginal);
  const checkedBmi = originalBmi !== null ? originalBmi : toNumber(r.bmi);
  if (checkedBmi !== null && (checkedBmi < 10 || checkedBmi > 60)) {
    const calculated = r.bmiAutoCalculated ? ` Hesablanmış BMI hazırda ${format(r.bmi, "bmi")} göstərilir.` : "";
    flags.push({
      id: qualityId(r.id, "bmi-range"),
      rowId: r.id,
      severity: "critical",
      type: "red",
      label: "Critical",
      text: `${fullDate(r.date)} tarixində orijinal BMI dəyəri şübhəlidir: ${checkedBmi}.${calculated}`
    });
  }
  if (r.bodyFat !== null && (r.bodyFat < 3 || r.bodyFat > 60)) {
    flags.push({
      id: qualityId(r.id, "fat-range"),
      rowId: r.id,
      severity: "critical",
      type: "red",
      label: "Critical",
      text: `${fullDate(r.date)} tarixində bədən yağ faizi qeyri-real görünür: ${r.bodyFat}%.`
    });
  }
  if (r.waist !== null && r.waist < 40) {
    flags.push({
      id: qualityId(r.id, "waist-low"),
      rowId: r.id,
      severity: "warning",
      type: "orange",
      label: "Review",
      text: `${fullDate(r.date)} tarixində bel ölçüsü çox aşağı görünür: ${r.waist} cm.`
    });
  }
  if (r.sourceNote) {
    flags.push({
      id: qualityId(r.id, "source-note"),
      rowId: r.id,
      severity: "info",
      type: "blue",
      label: "Qeyd",
      text: `${fullDate(r.date)} — tarix qeydi: ${r.sourceNote}.`
    });
  }
  return flags;
}

function qualityFlags(data, includeIgnored = false) {
  const ignored = new Set(state.ignoredQuality || []);
  return data
    .flatMap(rowIssueFlags)
    .filter(flag => includeIgnored || !ignored.has(flag.id))
    .sort((a, b) => {
      const rank = { critical: 0, warning: 1, info: 2 };
      return (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3);
    })
    .slice(0, 9);
}

function renderQuality() {
  const flags = qualityFlags(getSortedData());
  const el = document.getElementById("qualityList");
  if (!flags.length) {
    el.innerHTML = `<div class="quality-item">✅ Aydın anomaliya görünmür.</div>`;
    return;
  }
  el.innerHTML = flags.map(flag => `
    <div class="quality-item">
      <span class="pill ${flag.type}">${flag.label}</span>
      <div style="margin-top:8px">${escapeHtml(flag.text)}</div>
      <div class="quality-actions">
        <button type="button" data-quality-edit="${escapeAttr(flag.rowId)}">Düzəlt</button>
        <button type="button" data-quality-jump="${escapeAttr(flag.rowId)}">Sətrə get</button>
        <button type="button" class="ghost" data-quality-ignore="${escapeAttr(flag.id)}">Ignore</button>
      </div>
    </div>
  `).join("");

  document.querySelectorAll("[data-quality-edit]").forEach(btn => btn.addEventListener("click", () => editRow(btn.dataset.qualityEdit)));
  document.querySelectorAll("[data-quality-jump]").forEach(btn => btn.addEventListener("click", () => jumpToRow(btn.dataset.qualityJump)));
  document.querySelectorAll("[data-quality-ignore]").forEach(btn => btn.addEventListener("click", () => {
    state.ignoredQuality = Array.from(new Set([...(state.ignoredQuality || []), btn.dataset.qualityIgnore]));
    showToast("Quality qeydi gizlədildi");
    renderAll();
  }));
}

function detailMetric(label, value, unit = "") {
  return `<div class="detail-stat"><span>${label}</span><b>${value}</b> ${unit ? `<em class="small muted">${unit}</em>` : ""}</div>`;
}

function renderTagPills(tags = []) {
  const clean = normalizeTags(tags);
  return clean.length
    ? `<span class="tag-list">${clean.map(tag => `<i>${escapeHtml(tag)}</i>`).join("")}</span>`
    : "";
}

function renderMeasurementDrawer(row) {
  const bstat = bmiStatus(row.bmi);
  const fstat = bodyFatStatus(row.bodyFat, state.profile.sex);
  const flags = rowIssueFlags(row);
  document.getElementById("drawerTitle").textContent = `${fullDate(row.date)} · ${row.session || "—"}`;
  document.getElementById("drawerBody").innerHTML = `
    <div class="detail-grid">
      ${detailMetric("Çəki", format(row.kg, "kg"), "kg")}
      ${detailMetric("Yağ faizi", format(row.bodyFat, "bodyFat"), "%")}
      ${detailMetric("BMI", format(row.bmi, "bmi"))}
      ${detailMetric("Visceral fat", format(row.visceralFat, "visceralFat"))}
      ${detailMetric("Fat mass", format(row.fatMass, "fatMass"), "kg")}
      ${detailMetric("Muscle mass", format(row.muscleMass, "muscleMass"), "kg")}
      ${detailMetric("FFM", format(row.ffm, "ffm"), "kg")}
      ${detailMetric("FFMI", format(row.ffmi, "ffmi"))}
      ${detailMetric("Bel", format(row.waist, "waist"), "cm")}
      ${detailMetric("Body age", format(row.bodyAge, "bodyAge"))}
    </div>
    ${(row.note || row.tags?.length) ? `<div class="detail-note"><b>Ölçüm konteksti</b><br>${renderTagPills(row.tags)}${row.note ? `<p>${escapeHtml(row.note)}</p>` : ""}</div>` : ""}
    <div class="detail-note">
      <b>Status:</b> <span class="pill ${bstat.cls}">${bstat.label}</span>
      <span class="pill ${fstat.cls}">${fstat.label}</span>
    </div>
    ${flags.length ? `<div class="detail-note"><b>Data flags</b><br>${flags.map(flag => `<span class="pill ${flag.type}">${flag.label}</span> ${escapeHtml(flag.text)}`).join("<br>")}</div>` : ""}
    ${row.sourceNote ? `<div class="detail-note"><b>Qeyd</b><br>${escapeHtml(row.sourceNote)}</div>` : ""}
  `;
}

function openMeasurementDrawer(id) {
  const row = state.data.find(item => item.id === id);
  if (!row) return;
  state.drawerRowId = id;
  renderMeasurementDrawer(enrich(row, state.height));
  document.getElementById("drawerBackdrop").hidden = false;
  const drawer = document.getElementById("measurementDrawer");
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
}

function closeMeasurementDrawer() {
  state.drawerRowId = null;
  document.getElementById("drawerBackdrop").hidden = true;
  const drawer = document.getElementById("measurementDrawer");
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
}

function tableCell(row, col) {
  const bstat = bmiStatus(row.bmi);
  const fstat = bodyFatStatus(row.bodyFat, state.profile.sex);
  const cells = {
    date: fullDate(row.date),
    session: escapeHtml(row.session || "—"),
    kg: `<b>${format(row.kg, "kg")}</b>`,
    bodyFat: format(row.bodyFat, "bodyFat"),
    bmi: `${format(row.bmi, "bmi")}${row.bmiAutoCalculated ? ` <span class="small muted">*</span>` : ""}`,
    visceralFat: format(row.visceralFat, "visceralFat"),
    fatMass: format(row.fatMass, "fatMass"),
    muscleMass: format(row.muscleMass, "muscleMass"),
    ffm: format(row.ffm, "ffm"),
    ffmi: format(row.ffmi, "ffmi"),
    waist: format(row.waist, "waist"),
    bmiStatus: `<span class="pill ${bstat.cls}">${bstat.label}</span>`,
    fatStatus: `<span class="pill ${fstat.cls}">${fstat.label}</span>`,
    notes: row.note || row.tags?.length
      ? `<div class="note-cell">${renderTagPills(row.tags)}${row.note ? `<small>${escapeHtml(row.note)}</small>` : ""}</div>`
      : `<span class="small muted">—</span>`,
    actions: `
      <button type="button" data-detail="${escapeAttr(row.id)}">Details</button>
      <button type="button" data-edit="${escapeAttr(row.id)}">Edit</button>
      <button type="button" class="danger" data-delete="${escapeAttr(row.id)}">Sil</button>
    `
  };
  return cells[col.key] ?? "—";
}

function renderColumnMenu() {
  const visible = new Set(state.table.visibleColumns);
  document.getElementById("columnMenu").innerHTML = TABLE_COLUMNS.map(col => `
    <label>
      <input type="checkbox" data-column="${col.key}" ${visible.has(col.key) ? "checked" : ""} ${col.locked ? "disabled" : ""} />
      ${col.label}
    </label>
  `).join("");
  document.querySelectorAll("[data-column]").forEach(input => input.addEventListener("change", () => {
    const key = input.dataset.column;
    const next = new Set(state.table.visibleColumns);
    if (input.checked) next.add(key);
    else next.delete(key);
    next.add("actions");
    state.table.visibleColumns = DEFAULT_TABLE_COLUMNS.filter(col => next.has(col));
    renderTable();
  }));
}

function renderTable() {
  const data = getTableData();
  const visibleColumns = TABLE_COLUMNS.filter(col => state.table.visibleColumns.includes(col.key));
  const head = document.getElementById("dataTableHead");
  const body = document.getElementById("dataTable");

  head.innerHTML = `<tr>${visibleColumns.map(col => {
    if (!col.sortable) return `<th>${col.label}</th>`;
    const active = state.table.sortKey === col.key;
    const mark = active ? (state.table.sortDir === "asc" ? "↑" : "↓") : "↕";
    return `<th><button class="sort-btn" type="button" data-sort="${col.key}">${col.label} <span>${mark}</span></button></th>`;
  }).join("")}</tr>`;

  body.innerHTML = data.map(r => `
    <tr data-row-id="${escapeAttr(r.id)}">
      ${visibleColumns.map(col => `<td>${tableCell(r, col)}</td>`).join("")}
    </tr>
  `).join("");

  document.getElementById("tableCount").textContent = data.length + " qeyd";
  renderColumnMenu();
  document.querySelectorAll("[data-sort]").forEach(btn => btn.addEventListener("click", () => {
    const key = btn.dataset.sort;
    if (state.table.sortKey === key) state.table.sortDir = state.table.sortDir === "asc" ? "desc" : "asc";
    else {
      state.table.sortKey = key;
      state.table.sortDir = key === "date" ? "desc" : "asc";
    }
    renderTable();
  }));
  document.querySelectorAll("[data-detail]").forEach(btn => btn.addEventListener("click", () => openMeasurementDrawer(btn.dataset.detail)));
  document.querySelectorAll("[data-edit]").forEach(btn => btn.addEventListener("click", () => editRow(btn.dataset.edit)));
  document.querySelectorAll("[data-delete]").forEach(btn => btn.addEventListener("click", () => deleteRow(btn.dataset.delete)));
}

function isoDateFromMs(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function addDays(iso, days) {
  return isoDateFromMs(dateMs(iso) + days * 86400000);
}

function weekStartIso(iso) {
  const date = new Date(iso + "T00:00:00");
  const day = (date.getUTCDay() + 6) % 7;
  return isoDateFromMs(date.getTime() - day * 86400000);
}

function yearDateIso(year, monthIndex, day) {
  return new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);
}

function heatmapYearFromState() {
  const value = Number(state.heatmapYear || new Date().getFullYear());
  return value === 2027 ? 2027 : 2026;
}

function heatmapWeekIndexForDate(startIso, iso) {
  return Math.floor((dateMs(iso) - dateMs(startIso)) / 604800000);
}

function buildHeatmapDays(year = heatmapYearFromState()) {
  const data = getSortedData();
  const today = isoDateFromMs(Date.now());
  const yearStart = yearDateIso(year, 0, 1);
  const yearEnd = yearDateIso(year, 11, 31);
  const start = weekStartIso(yearStart);
  const end = addDays(weekStartIso(yearEnd), 6);
  const weeks = Math.round((dateMs(end) - dateMs(start)) / 604800000) + 1;
  const counts = new Map();
  data.forEach(row => {
    if (!row.date) return;
    counts.set(row.date, (counts.get(row.date) || 0) + 1);
  });
  const days = [];
  for (let week = 0; week < weeks; week++) {
    for (let day = 0; day < 7; day++) {
      const iso = addDays(start, week * 7 + day);
      const inYear = iso >= yearStart && iso <= yearEnd;
      days.push({ iso, week, day, inYear, count: inYear ? counts.get(iso) || 0 : 0, isToday: iso === today });
    }
  }
  return { year, days, start, end, yearStart, yearEnd, weeks, counts, data };
}



function heatmapStreak(counts, fromIso) {
  let cursor = fromIso;
  let total = 0;
  while (counts.get(cursor)) {
    total += 1;
    cursor = addDays(cursor, -1);
  }
  return total;
}

function longestHeatmapStreak(days) {
  let current = 0;
  let best = 0;
  days.forEach(day => {
    if (day.count) current += 1;
    else current = 0;
    best = Math.max(best, current);
  });
  return best;
}

function heatmapMonthLabels(year, startIso, weeks) {
  const labels = Array.from({ length: weeks }, () => "");
  for (let month = 0; month < 12; month++) {
    const iso = yearDateIso(year, month, 1);
    const week = heatmapWeekIndexForDate(startIso, iso);
    if (week >= 0 && week < labels.length) {
      labels[week] = new Date(iso + "T00:00:00").toLocaleDateString("az-AZ", { month: "short" });
    }
  }
  return labels;
}



function normalizeHeatmapRange(from, to) {
  if (!from && !to) return { from: "", to: "" };
  if (!to) return { from, to: from };
  if (!from) return { from: to, to };
  return dateMs(from) <= dateMs(to) ? { from, to } : { from: to, to: from };
}

function applyHeatmapRange(from, to, options = {}) {
  const range = normalizeHeatmapRange(from, to);
  state.fromDate = range.from;
  state.toDate = range.to;
  const fromInput = document.getElementById("fromDate");
  const toInput = document.getElementById("toDate");
  if (fromInput) fromInput.value = state.fromDate;
  if (toInput) toInput.value = state.toDate;
  if (!options.keepDraft) state.heatmapDraftStart = null;
  const message = state.fromDate === state.toDate
    ? `${fullDate(state.fromDate)} tarixinə filtr tətbiq olundu`
    : `${fullDate(state.fromDate)} — ${fullDate(state.toDate)} aralığı qrafiklərə tətbiq olundu`;
  showToast(options.keepDraft ? `${fullDate(state.fromDate)} başlanğıc seçildi` : message);
  renderAll();
}

function clearHeatmapRange() {
  state.fromDate = "";
  state.toDate = "";
  state.heatmapDraftStart = null;
  const fromInput = document.getElementById("fromDate");
  const toInput = document.getElementById("toDate");
  if (fromInput) fromInput.value = "";
  if (toInput) toInput.value = "";
  showToast("Heatmap seçimi sıfırlandı");
  renderAll();
}

function selectHeatmapDate(iso) {
  if (!state.heatmapDraftStart) {
    state.heatmapDraftStart = iso;
    applyHeatmapRange(iso, iso, { keepDraft: true });
    return;
  }
  applyHeatmapRange(state.heatmapDraftStart, iso);
}

function heatmapSelectionClass(iso) {
  const draft = state.heatmapDraftStart;
  const range = normalizeHeatmapRange(state.fromDate, state.toDate);
  const current = dateMs(iso);
  const start = dateMs(range.from);
  const end = dateMs(range.to);
  const classes = [];
  if (range.from && range.to && current >= start && current <= end) classes.push("in-range");
  if (range.from && iso === range.from) classes.push("range-start");
  if (range.to && iso === range.to) classes.push("range-end");
  if (draft && iso === draft) classes.push("draft-start");
  return classes.join(" ");
}

function setHeatmapYear(year) {
  state.heatmapYear = Number(year) === 2027 ? 2027 : 2026;
  state.heatmapDraftStart = null;
  state.fromDate = "";
  state.toDate = "";
  const fromInput = document.getElementById("fromDate");
  const toInput = document.getElementById("toDate");
  if (fromInput) fromInput.value = "";
  if (toInput) toInput.value = "";
  showToast(state.heatmapYear + " ili üçün heatmap göstərilir");
  renderAll();
}

function renderHeatmap() {
  const root = document.getElementById("trackingHeatmap");
  if (!root) return;
  const year = heatmapYearFromState();
  const { days, start, end, yearStart, yearEnd, weeks, counts } = buildHeatmapDays(year);
  const yearDays = days.filter(day => day.inYear);
  const activeDays = yearDays.filter(day => day.count).length;
  const activeWeeks = new Set(yearDays.filter(day => day.count).map(day => day.week)).size;
  const latestTracked = [...yearDays].reverse().find(day => day.count);
  const currentStreak = latestTracked ? heatmapStreak(counts, latestTracked.iso) : 0;
  const bestStreak = longestHeatmapStreak(yearDays);
  const consistency = Math.round((activeDays / yearDays.length) * 100);
  const months = heatmapMonthLabels(year, start, weeks);
  const dayLabels = ["B.e", "Ç.a", "Ç", "C.a", "C", "Ş", "B"];
  const selectedRange = normalizeHeatmapRange(state.fromDate, state.toDate);
  const selectedCount = selectedRange.from && selectedRange.to
    ? getFilteredData().length
    : 0;

  const yearSelect = document.getElementById("heatmapYear");
  if (yearSelect) {
    yearSelect.value = String(year);
    yearSelect.onchange = event => setHeatmapYear(event.target.value);
  }

  document.getElementById("heatmapPill").textContent = selectedRange.from
    ? `${selectedCount} ölçüm seçildi`
    : `${activeDays}/${yearDays.length} gün`;
  document.getElementById("heatmapSummary").textContent = selectedRange.from
    ? `${fullDate(selectedRange.from)} — ${fullDate(selectedRange.to)} aralığı qrafik və cədvələ tətbiq olunur.`
    : activeDays
      ? `${year} ili üzrə bütün aylar görünür: ${fullDate(yearStart)} — ${fullDate(yearEnd)}.`
      : `${year} ili üçün ölçüm yoxdur. İl seçimini dəyişə və ya yeni ölçüm əlavə edə bilərsən.`;
  document.getElementById("heatmapStreak").textContent = `${currentStreak} gün`;
  document.getElementById("heatmapWeekCount").textContent = `${activeWeeks}/${weeks}`;
  document.getElementById("heatmapConsistency").textContent = `${consistency}%`;
  document.getElementById("heatmapGap").textContent = state.heatmapDraftStart
    ? "son tarixi seç"
    : activeDays ? `${yearDays.length - activeDays} boş gün` : "ölçüm yoxdur";

  const clearButton = document.getElementById("clearHeatmapRange");
  if (clearButton) {
    clearButton.disabled = !state.fromDate && !state.toDate && !state.heatmapDraftStart;
    clearButton.onclick = clearHeatmapRange;
  }

  const grid = days.map(day => {
    const level = day.count >= 3 ? 3 : day.count >= 2 ? 2 : day.count >= 1 ? 1 : 0;
    const label = !day.inYear
      ? "İl xarici boş gün"
      : day.count
        ? `${fullDate(day.iso)} · ${day.count} ölçüm`
        : `${fullDate(day.iso)} · ölçüm yoxdur`;
    const selectionClass = day.inYear ? heatmapSelectionClass(day.iso) : "";
    const disabled = day.inYear ? "" : " disabled";
    return `<button type="button" class="heat-day ${day.isToday ? "today" : ""} ${day.inYear ? "" : "outside-year"} ${selectionClass}" data-date="${escapeAttr(day.iso)}" data-level="${level}" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}"${disabled}></button>`;
  }).join("");

  root.style.setProperty("--heat-weeks", weeks);
  root.innerHTML = `
    <div class="heat-scroll">
      <div class="heat-months">${months.map(month => `<span>${month}</span>`).join("")}</div>
      <div class="heat-body">
        <div class="heat-weekdays">${dayLabels.map(label => `<span>${label}</span>`).join("")}</div>
        <div class="heat-grid">${grid}</div>
      </div>
    </div>
    <div class="heat-footer">
      <span>Az</span>
      <i data-level="0"></i><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i>
      <span>Çox</span>
      <b>${bestStreak} gün ən uzun streak</b>
    </div>
  `;

  root.querySelectorAll("[data-date]:not(:disabled)").forEach(button => {
    button.addEventListener("click", () => selectHeatmapDate(button.dataset.date));
  });
}





function renderMini() {
  const data = getSortedData();
  const latest = data[data.length - 1];
  document.getElementById("miniCount").textContent = data.length + " ölçüm";
  document.getElementById("miniHeight").textContent = round(state.height, 2) + " m";
  const bstat = bmiStatus(latest?.bmi);
  const fstat = bodyFatStatus(latest?.bodyFat, state.profile.sex);
  document.getElementById("miniBMI").textContent = bstat.label;
  document.getElementById("miniFat").textContent = fstat.label;
  const first = data[0]?.date;
  const last = data[data.length - 1]?.date;
  const rangeText = first && last ? `${fullDate(first)} — ${fullDate(last)}` : "—";
  document.getElementById("dateRangePill").textContent = rangeText;
  document.getElementById("headerRange").textContent = rangeText;
  document.getElementById("headerUpdated").textContent = latest?.date ? `${fullDate(latest.date)} · ${latest.session || "—"}` : "—";
  const activeFlags = qualityFlags(data).filter(flag => flag.severity === "critical").length;
  document.getElementById("headerHealth").textContent = activeFlags ? `${activeFlags} critical flag` : "Clean";
  window.HealthFirebaseSync?.refreshPanel?.();
}

function populateSettingsMetricOptions() {
  document.getElementById("settingsMetric").innerHTML = Object.entries(METRICS).map(([key, cfg]) =>
    `<option value="${key}">${cfg.label} ${cfg.unit ? "— " + cfg.unit : ""}</option>`
  ).join("");
}

function openSettings() {
  populateSettingsMetricOptions();
  document.getElementById("settingsHeight").value = round(state.height, 2);
  document.getElementById("settingsSex").value = state.profile.sex || "male";
  document.getElementById("settingsAge").value = state.profile.age || "";
  document.getElementById("settingsMetric").value = state.metric;
  document.getElementById("settingsTrend").value = state.trendMode || "enhanced";
  document.getElementById("settingsDashboardId").value = window.HEALTH_FIREBASE_CONFIG?.dashboardId || "default";
  document.getElementById("settingsBackdrop").hidden = false;
  const modal = document.getElementById("settingsModal");
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
}

function closeSettings() {
  document.getElementById("settingsBackdrop").hidden = true;
  const modal = document.getElementById("settingsModal");
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
}

function saveSettings() {
  const height = toNumber(document.getElementById("settingsHeight").value);
  if (height && height > 1.2 && height < 2.3) state.height = height;
  state.profile.sex = document.getElementById("settingsSex").value === "female" ? "female" : "male";
  state.profile.age = toNumber(document.getElementById("settingsAge").value) || state.profile.age;
  state.metric = document.getElementById("settingsMetric").value || state.metric;
  state.trendMode = document.getElementById("settingsTrend").value === "raw" ? "raw" : "enhanced";
  syncStateToControls();
  closeSettings();
  showToast("Ayarlar saxlanıldı");
  renderAll();
}

function setAppReady() {
  document.getElementById("appLoading")?.classList.add("ready");
}

function syncStateToControls() {
  syncTargetInputs();
  document.getElementById("height").value = round(state.height, 2);
  document.getElementById("profileSex").value = state.profile.sex || "male";
  document.getElementById("profileAge").value = state.profile.age || "";
  document.getElementById("trendMode").value = state.trendMode || "enhanced";
  const metricSelect = document.getElementById("metricSelect");
  if (metricSelect.options.length) metricSelect.value = state.metric;
}

function refreshAppAfterExternalState(message = "") {
  syncStateToControls();
  initFilters();
  resetForm();
  resetEventForm();
  renderAll();
  if (message) showToast(message);
}

function renderAll() {
  state.data = state.data.map(r => enrich(r, state.height));
  renderTabs();
  renderKpis();
  renderTargets();
  renderCharts();
  renderTrendSummary();
  renderAdvancedTrends();
  renderStatusPanels();
  renderInsights();
  renderQuality();
  renderTable();
  renderHeatmap();
  renderEvents();
  renderMini();
  syncReportDateControls();
  toggleReportCustomRange();
  saveData();
}

function getFormData() {
  const height = toNumber(document.getElementById("height").value) || state.height;
  state.height = height;
  const rowNote = document.getElementById("rowNote");
  const rowTags = document.getElementById("rowTags");
  const row = {
    id: document.getElementById("editId").value || "manual-" + cryptoRandom(),
    date: document.getElementById("date").value,
    session: document.getElementById("session").value,
    kg: toNumber(document.getElementById("kg").value),
    bodyFat: toNumber(document.getElementById("bodyFat").value),
    bodyWater: toNumber(document.getElementById("bodyWater").value),
    bm: toNumber(document.getElementById("bm").value),
    bmi: toNumber(document.getElementById("bmi").value),
    visceralFat: toNumber(document.getElementById("visceralFat").value),
    bodyAge: toNumber(document.getElementById("bodyAge").value),
    waist: toNumber(document.getElementById("waist").value),
    sourceNote: "",
    note: rowNote?.value || "",
    tags: normalizeTags(rowTags?.value || "")
  };
  return enrich(sanitizeRow(row), height);
}

function resetForm() {
  document.getElementById("entryForm").reset();
  document.getElementById("editId").value = "";
  document.getElementById("height").value = round(state.height, 2);
  document.getElementById("date").value = todayLocalIso();
  document.querySelector("#entryForm .primary").textContent = "Ölçümü saxla";
}

function jumpToRow(id) {
  const row = Array.from(document.querySelectorAll("[data-row-id]")).find(item => item.dataset.rowId === id);
  if (!row) {
    state.table.anomalyOnly = false;
    document.getElementById("tableAnomalyOnly").checked = false;
    renderTable();
    return jumpToRow(id);
  }
  row.scrollIntoView({ behavior: "smooth", block: "center" });
  row.classList.remove("row-highlight");
  void row.offsetWidth;
  row.classList.add("row-highlight");
}

function editRow(id) {
  const row = state.data.find(r => r.id === id);
  if (!row) return;
  closeMeasurementDrawer();
  document.getElementById("editId").value = row.id;
  ["date","session","kg","bodyFat","bodyWater","bm","bmi","visceralFat","bodyAge","waist"].forEach(key => {
    const el = document.getElementById(key);
    if (el) el.value = row[key] ?? "";
  });
  const rowNote = document.getElementById("rowNote");
  const rowTags = document.getElementById("rowTags");
  if (rowNote) rowNote.value = row.note || "";
  if (rowTags) rowTags.value = (row.tags || []).join(", ");
  document.getElementById("height").value = round(state.height, 2);
  document.querySelector("#entryForm .primary").textContent = "Dəyişikliyi saxla";
  window.scrollTo({ top: document.getElementById("entryForm").getBoundingClientRect().top + window.scrollY - 90, behavior: "smooth" });
}

function deleteRow(id) {
  const row = state.data.find(r => r.id === id);
  if (!row) return;
  if (!confirm(`${fullDate(row.date)} tarixli ölçüm silinsin?`)) return;
  state.data = state.data.filter(r => r.id !== id);
  closeMeasurementDrawer();
  showToast("Ölçüm silindi");
  renderAll();
}

let toastTimer = null;
let saveStatusTimer = null;

function showToast(text, tone = "default") {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = text;
  toast.dataset.tone = tone;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 1800);
}

function setSaveStatus(mode = "idle") {
  const el = document.getElementById("saveStatus");
  if (!el) return;
  clearTimeout(saveStatusTimer);
  const labels = {
    saving: "Saving...",
    saved: "Saved",
    error: "Save error",
    idle: "Saved"
  };
  el.textContent = labels[mode] || labels.idle;
  el.className = "pill save-status " + (mode === "error" ? "red" : mode === "saving" ? "blue is-saving" : "green");
  document.body.dataset.saveState = mode;
  if (mode === "saved") {
    saveStatusTimer = setTimeout(() => {
      document.body.dataset.saveState = "idle";
      el.className = "pill save-status green";
    }, 1200);
  }
}

function animateNumberCounters() {
  const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  document.querySelectorAll("[data-counter]").forEach(el => {
    const to = toNumber(el.dataset.counter);
    const from = toNumber(el.dataset.counterFrom);
    const metric = el.dataset.counterMetric;
    if (!Number.isFinite(to) || !Number.isFinite(from) || prefersReducedMotion || Math.abs(to - from) < 0.001) {
      el.textContent = format(to, metric);
      return;
    }
    const start = performance.now();
    const duration = 650;
    const easeOut = t => 1 - Math.pow(1 - t, 3);
    const tick = now => {
      const progress = Math.min(1, (now - start) / duration);
      const value = from + (to - from) * easeOut(progress);
      el.textContent = format(value, metric);
      if (progress < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

window.HealthMicroInteractions = {
  markSave(mode) {
    setSaveStatus(mode);
    if (mode === "saving") showToast("Saxlanılır...", "info");
    if (mode === "saved") showToast("Saxlanıldı", "success");
    if (mode === "error") showToast("Saxlanma xətası", "error");
  }
};

function toCsv(data) {
  const columns = ["date","session","kg","bodyFat","bodyWater","bm","bmi","bmiOriginal","visceralFat","bodyAge","fatMass","muscleMass","ffm","ffmi","waist","note","tags"];
  const escape = value => {
    if (value === null || value === undefined) return "";
    const s = String(value);
    return /[",\n;]/.test(s) ? `"${s.replaceAll('"','""')}"` : s;
  };
  return [columns.join(","), ...data.map(r => columns.map(c => escape(c === "tags" ? (r.tags || []).join(";") : r[c])).join(","))].join("\n");
}

function download(filename, text, type = "text/plain") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function wireCloudEvents() {
  const sync = window.HealthFirebaseSync;
  if (!sync) return;

  document.getElementById("googleSignIn").addEventListener("click", () => sync.signIn());
  document.getElementById("googleSignOut").addEventListener("click", () => sync.signOut());
  document.getElementById("cloudPushNow").addEventListener("click", () => sync.pushNow());
  document.getElementById("syncPanelPush").addEventListener("click", () => sync.pushNow());
  document.getElementById("clearLocalCache").addEventListener("click", () => sync.clearLocalDeviceData());
}

function wireEvents() {
  const on = (id, eventName, handler) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener(eventName, handler);
    return el;
  };

  document.getElementById("entryForm").addEventListener("submit", event => {
    event.preventDefault();
    const row = getFormData();
    if (!row.date || !row.kg) {
      showToast("Tarix və çəki mütləqdir");
      return;
    }
    const idx = state.data.findIndex(r => r.id === row.id);
    if (idx >= 0) state.data[idx] = row;
    else state.data.push(row);
    resetForm();
    showToast("Ölçüm saxlanıldı");
    renderAll();
  });

  on("clearForm", "click", resetForm);
  on("saveEvent", "click", saveEventFromInputs);
  on("clearEventForm", "click", resetEventForm);
  on("saveTargets", "click", saveTargetsFromInputs);
  on("clearTargets", "click", clearTargets);
  on("generateReport", "click", generateReport);
  on("reportPeriod", "change", toggleReportCustomRange);
  on("resetData", "click", () => {
    if (!confirm("Bu cihazdakı lokal dashboard datası sıfırlansın? Cloud datası silinməyəcək.")) return;
    backupCurrentState("before-empty-reset");
    clearLocalDashboardCache();
    state.data = [];
    state.height = estimateHeightFromData(state.data);
    state.ignoredQuality = [];
    state.targets = normalizeTargets({});
    state.events = [];
    resetEventForm();
    syncTargetInputs();
    resetForm();
    showToast("Panel sıfırlandı");
    withSuppressedCloudSync(() => renderAll());
  });

  ["fromDate", "toDate", "sessionFilter", "metricSelect", "trendMode", "profileSex", "profileAge"].forEach(id => {
    document.getElementById(id).addEventListener("change", event => {
      if (id === "metricSelect") state.metric = event.target.value;
      if (id === "fromDate") { state.fromDate = event.target.value; state.heatmapDraftStart = null; }
      if (id === "toDate") { state.toDate = event.target.value; state.heatmapDraftStart = null; }
      if (id === "sessionFilter") state.sessionFilter = event.target.value;
      if (id === "trendMode") state.trendMode = event.target.value;
      if (id === "profileSex") state.profile.sex = event.target.value;
      if (id === "profileAge") state.profile.age = toNumber(event.target.value) || state.profile.age;
      renderAll();
    });
  });

  document.getElementById("height").addEventListener("change", event => {
    const h = toNumber(event.target.value);
    if (h && h > 1.2 && h < 2.3) {
      state.height = h;
      showToast("Boy yeniləndi");
      renderAll();
    }
  });

  const exportCsv = () => download("health_metrics_export.csv", toCsv(getSortedData()), "text/csv;charset=utf-8");
  const exportJson = () => download("health_metrics_export.json", JSON.stringify(stateSnapshot(), null, 2), "application/json");
  document.getElementById("exportCsv").addEventListener("click", exportCsv);
  document.getElementById("headerExportCsv").addEventListener("click", exportCsv);
  document.getElementById("exportJson").addEventListener("click", exportJson);
  document.getElementById("headerExportJson").addEventListener("click", exportJson);

  document.getElementById("restoreBackup").addEventListener("click", () => {
    const backup = parseStoredState(safeStorageGet(STORAGE_BACKUP_KEY));
    if (!backup) {
      showToast("Backup tapılmadı");
      return;
    }
    if (!confirm("Son lokal backup bərpa edilsin? Cari vəziyyət ayrıca backup saxlanacaq.")) return;
    backupCurrentState("before-backup-restore");
    applyLoadedState(backup);
    resetForm();
    showToast("Backup bərpa edildi");
    renderAll();
  });

  const handleJsonImport = event => {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const rows = Array.isArray(parsed) ? parsed : parsed.data;
        if (!Array.isArray(rows)) throw new Error("Invalid");
        backupCurrentState("before-import");
        const cleanRows = rows.map(sanitizeRow).filter(row => row.date && toNumber(row.kg) !== null);
        state.height = normalizeHeight(parsed.height, estimateHeightFromData(cleanRows) || state.height);
        state.profile = normalizeProfile(parsed.profile || state.profile);
        state.trendMode = parsed.trendMode === "raw" ? "raw" : "enhanced";
        state.ignoredQuality = Array.isArray(parsed.ignoredQuality) ? parsed.ignoredQuality : [];
        state.targets = normalizeTargets(parsed.targets);
        state.events = normalizeEvents(parsed.events);
        document.getElementById("profileSex").value = state.profile.sex || "male";
        document.getElementById("profileAge").value = state.profile.age || "";
        document.getElementById("trendMode").value = state.trendMode || "enhanced";
        syncTargetInputs();
        resetEventForm();
        state.data = cleanRows.map(r => enrich(r, state.height));
        showToast("JSON import edildi");
        renderAll();
      } catch {
        showToast("JSON formatı oxunmadı");
      } finally {
        event.target.value = "";
      }
    };
    reader.readAsText(file);
  };
  document.getElementById("importJson").addEventListener("change", handleJsonImport);
  document.getElementById("headerImportJson").addEventListener("change", handleJsonImport);

  document.getElementById("tableSearch").addEventListener("input", event => {
    state.table.search = event.target.value;
    renderTable();
  });
  document.getElementById("tableAnomalyOnly").addEventListener("change", event => {
    state.table.anomalyOnly = event.target.checked;
    renderTable();
  });

  wireCloudEvents();
  document.getElementById("openSettings").addEventListener("click", openSettings);
  document.getElementById("closeSettings").addEventListener("click", closeSettings);
  document.getElementById("settingsBackdrop").addEventListener("click", closeSettings);
  document.getElementById("saveSettings").addEventListener("click", saveSettings);
  document.getElementById("settingsExportJson").addEventListener("click", exportJson);
  document.getElementById("settingsSyncNow").addEventListener("click", () => window.HealthFirebaseSync?.pushNow?.());
  document.getElementById("closeDrawer").addEventListener("click", closeMeasurementDrawer);
  document.getElementById("drawerBackdrop").addEventListener("click", closeMeasurementDrawer);
  document.getElementById("drawerEdit").addEventListener("click", () => state.drawerRowId && editRow(state.drawerRowId));
  document.getElementById("drawerDelete").addEventListener("click", () => state.drawerRowId && deleteRow(state.drawerRowId));
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      closeSettings();
      closeMeasurementDrawer();
    }
  });
  window.addEventListener("resize", () => renderCharts());
}

function initFilters() {
  const data = getSortedData();
  if (data.length) {
    document.getElementById("fromDate").value = data[0].date;
    document.getElementById("toDate").value = data[data.length - 1].date;
    state.fromDate = data[0].date;
    state.toDate = data[data.length - 1].date;
  }
}

loadData();
renderMetricSelect();
syncStateToControls();
wireEvents();
initFilters();
resetForm();
resetEventForm();
renderAll();
setAppReady();
window.HealthFirebaseSync?.init?.();

