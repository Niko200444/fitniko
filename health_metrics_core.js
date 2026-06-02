"use strict";

/*
 * Health Metrics core
 * Pure data definitions, sanitizers, derived metric calculations, status
 * classifiers, and statistical helpers. This file intentionally has no DOM or
 * localStorage access so it can be tested independently.
 */

const INITIAL_DATA = [];

const METRICS = {
  kg: { label: "Çəki", unit: "kg", goodDown: true, decimals: 1 },
  bodyFat: { label: "Bədən yağ faizi", unit: "%", goodDown: true, decimals: 1 },
  bmi: { label: "BMI", unit: "kg/m²", goodDown: true, decimals: 1 },
  visceralFat: { label: "Visceral fat", unit: "", goodDown: true, decimals: 0 },
  waist: { label: "Bel ölçüsü", unit: "cm", goodDown: true, decimals: 1 },
  fatMass: { label: "Fat mass", unit: "kg", goodDown: true, decimals: 2 },
  muscleMass: { label: "Muscle mass", unit: "kg", goodDown: false, decimals: 2 },
  ffm: { label: "FFM", unit: "kg", goodDown: false, decimals: 2 },
  ffmi: { label: "FFMI", unit: "kg/m²", goodDown: false, decimals: 2 },
  bodyWater: { label: "Bədən suyu", unit: "%", goodDown: false, decimals: 1 },
  bm: { label: "BM göstəricisi", unit: "%", goodDown: false, decimals: 1 },
  bodyAge: { label: "Body age", unit: "", goodDown: true, decimals: 0 }
};

const COLORS = {
  kg: "#4f9f9a",
  bodyFat: "#e8a24c",
  bmi: "#5d8ee6",
  visceralFat: "#8d7ae6",
  waist: "#e46b6b",
  fatMass: "#e8a24c",
  muscleMass: "#49ad82",
  ffm: "#4f9f9a",
  ffmi: "#5d8ee6",
  bodyWater: "#45aac6",
  bm: "#8d7ae6",
  bodyAge: "#e46b6b"
};

function cloneInitial() {
  return INITIAL_DATA.map(row => ({ ...row }));
}

function toNumber(value) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const HTML_ESCAPE = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "\"": "&quot;",
  "'": "&#39;"
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => HTML_ESCAPE[char]);
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function round(value, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  const factor = 10 ** decimals;
  return Math.round(Number(value) * factor) / factor;
}

function format(value, metric = null) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const decimals = metric && METRICS[metric] ? METRICS[metric].decimals : 1;
  return Number(value).toLocaleString("az-AZ", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function dateLabel(iso) {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00");
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleDateString("az-AZ", { day: "2-digit", month: "short" });
}

function fullDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00");
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleDateString("az-AZ", { year: "numeric", month: "2-digit", day: "2-digit" });
}

function todayLocalIso() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 10);
}

const VALID_SESSIONS = ["Səhər", "Axşam", "Qeyd edilməyib"];
const DEFAULT_TABLE_COLUMNS = ["date","session","kg","bodyFat","bmi","visceralFat","fatMass","muscleMass","ffm","ffmi","waist","bmiStatus","fatStatus","notes","actions"];
const TABLE_COLUMNS = [
  { key: "date", label: "Tarix", sortable: true },
  { key: "session", label: "Vaxt", sortable: true },
  { key: "kg", label: "KG", metric: "kg", sortable: true },
  { key: "bodyFat", label: "Yağ %", metric: "bodyFat", sortable: true },
  { key: "bmi", label: "BMI", metric: "bmi", sortable: true },
  { key: "visceralFat", label: "V-fat", metric: "visceralFat", sortable: true },
  { key: "fatMass", label: "F-Mass", metric: "fatMass", sortable: true },
  { key: "muscleMass", label: "M-Mass", metric: "muscleMass", sortable: true },
  { key: "ffm", label: "FFM", metric: "ffm", sortable: true },
  { key: "ffmi", label: "FFMI", metric: "ffmi", sortable: true },
  { key: "waist", label: "Bel", metric: "waist", sortable: true },
  { key: "bmiStatus", label: "BMI statusu", sortable: false },
  { key: "fatStatus", label: "Yağ statusu", sortable: false },
  { key: "notes", label: "Qeyd / tag", sortable: false },
  { key: "actions", label: "Əməliyyat", sortable: false, locked: true }
];
const NUMERIC_FIELDS = [
  "kg", "bodyFat", "bodyWater", "bm", "bmi", "visceralFat", "bodyAge",
  "fatMass", "muscleMass", "ffm", "ffmi", "waist", "average", "bmiOriginal"
];

function sanitizeText(value, maxLength = 220) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function sanitizeDate(value) {
  const text = sanitizeText(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const d = new Date(text + "T00:00:00");
  return Number.isFinite(d.getTime()) ? text : "";
}

function sanitizeSession(value) {
  const text = sanitizeText(value, 32);
  return VALID_SESSIONS.includes(text) ? text : "Qeyd edilməyib";
}

function normalizeTags(value, maxItems = 8) {
  const raw = Array.isArray(value)
    ? value
    : String(value ?? "").split(/[,;#]/);
  return Array.from(new Set(raw
    .map(item => sanitizeText(item, 28).toLocaleLowerCase("az-AZ"))
    .filter(Boolean)))
    .slice(0, maxItems);
}

function sanitizeRow(row) {
  const source = row && typeof row === "object" ? row : {};
  const clean = {
    id: sanitizeText(source.id, 90) || "manual-" + cryptoRandom(),
    date: sanitizeDate(source.date),
    session: sanitizeSession(source.session),
    rawSession: sanitizeText(source.rawSession, 24),
    sourceNote: sanitizeText(source.sourceNote, 240),
    note: sanitizeText(source.note, 420),
    tags: normalizeTags(source.tags)
  };
  NUMERIC_FIELDS.forEach(key => {
    const value = toNumber(source[key]);
    if (value !== null) clean[key] = value;
  });
  const initialMatch = INITIAL_DATA.find(item => item.id === clean.id && item.date === clean.date);
  const initialBmi = toNumber(initialMatch?.bmi);
  if (initialBmi !== null && (initialBmi < 10 || initialBmi > 60) && clean.bmiOriginal === undefined) {
    clean.bmiOriginal = initialBmi;
  }
  return clean;
}

function normalizeProfile(profile) {
  const source = profile && typeof profile === "object" ? profile : {};
  const age = toNumber(source.age);
  return {
    sex: source.sex === "female" ? "female" : "male",
    age: age && age >= 18 && age <= 90 ? age : 30
  };
}

function normalizeHeight(value, fallback) {
  const h = toNumber(value);
  if (h && h > 1.2 && h < 2.3) return h;
  return fallback && fallback > 1.2 && fallback < 2.3 ? fallback : 1.79;
}

function estimateHeightFromData(data) {
  const heights = data
    .filter(r => r.kg && r.bmi && r.bmi > 10 && r.bmi < 60)
    .map(r => Math.sqrt(r.kg / r.bmi))
    .filter(v => Number.isFinite(v) && v > 1.2 && v < 2.3)
    .sort((a, b) => a - b);
  if (!heights.length) return 1.79;
  const mid = Math.floor(heights.length / 2);
  return heights.length % 2 ? heights[mid] : (heights[mid - 1] + heights[mid]) / 2;
}

function enrich(row, height = 1.79) {
  const r = { ...row };
  Object.keys(METRICS).forEach(key => {
    if (r[key] !== undefined) r[key] = toNumber(r[key]);
  });
  r.kg = toNumber(r.kg);
  r.bodyFat = toNumber(r.bodyFat);
  r.height = height;

  const existingOriginalBmi = toNumber(r.bmiOriginal);
  const incomingBmi = toNumber(r.bmi);
  const incomingBmiIsSuspicious = incomingBmi !== null && (incomingBmi < 10 || incomingBmi > 60);
  if (existingOriginalBmi !== null) {
    r.bmiOriginal = existingOriginalBmi;
    r.bmi = null;
  } else if (incomingBmiIsSuspicious) {
    r.bmiOriginal = incomingBmi;
    r.bmi = null;
  }

  r.bmiAutoCalculated = false;
  if ((r.bmi === null || r.bmi === undefined || r.bmi < 10 || r.bmi > 60) && r.kg && height) {
    r.bmi = round(r.kg / (height * height), 1);
    r.bmiAutoCalculated = true;
  }
  if ((r.fatMass === null || r.fatMass === undefined) && r.kg && r.bodyFat !== null) {
    r.fatMass = round(r.kg * r.bodyFat / 100, 4);
  }
  if ((r.muscleMass === null || r.muscleMass === undefined) && r.kg && r.bm !== null && r.bm >= 0 && r.bm <= 100) {
    r.muscleMass = round(r.kg * r.bm / 100, 4);
  }
  if ((r.ffm === null || r.ffm === undefined) && r.kg && r.fatMass !== null) {
    r.ffm = round(r.kg - r.fatMass, 4);
  }
  if ((r.ffmi === null || r.ffmi === undefined) && r.ffm && height) {
    r.ffmi = round(r.ffm / (height * height), 4);
  }
  if (!r.id) r.id = "manual-" + cryptoRandom();
  return r;
}

function cryptoRandom() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function firstValid(data, key) {
  return data.find(r => Number.isFinite(Number(r[key])));
}

function lastValid(data, key) {
  return [...data].reverse().find(r => Number.isFinite(Number(r[key])));
}

function average(data, key) {
  const nums = data.map(r => toNumber(r[key])).filter(v => v !== null);
  if (!nums.length) return null;
  return nums.reduce((a,b) => a+b, 0) / nums.length;
}

function minMax(data, key) {
  const nums = data.map(r => toNumber(r[key])).filter(v => v !== null);
  if (!nums.length) return { min: null, max: null };
  return { min: Math.min(...nums), max: Math.max(...nums) };
}

function changeClass(delta, metricKey) {
  if (delta === null || !Number.isFinite(delta) || Math.abs(delta) < 0.001) return "";
  const cfg = METRICS[metricKey] || {};
  const isGood = cfg.goodDown ? delta < 0 : delta > 0;
  return isGood ? "good" : "warn";
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function bmiStatus(bmi) {
  const value = toNumber(bmi);
  if (value === null) return { label: "—", cls: "gray", detail: "BMI dəyəri yoxdur", marker: 0 };
  const marker = clamp(((value - 10) / 30) * 100, 0, 100);
  if (value < 18.5) return { label: "Aşağı çəki", cls: "orange", detail: "<18.5 — underweight intervalı", marker };
  if (value < 25) return { label: "Sağlam interval", cls: "green", detail: "18.5–24.9 — healthy weight intervalı", marker };
  if (value < 30) return { label: "Artıq çəki", cls: "orange", detail: "25.0–29.9 — overweight intervalı", marker };
  if (value < 35) return { label: "Piylənmə I", cls: "red", detail: "30.0–34.9 — obesity class I", marker };
  if (value < 40) return { label: "Piylənmə II", cls: "red", detail: "35.0–39.9 — obesity class II", marker };
  return { label: "Piylənmə III", cls: "red", detail: "≥40 — severe obesity intervalı", marker };
}

const BODY_FAT_RANGES = {
  male: [
    { label: "Essential", az: "Minimum yağ", min: 2, max: 6, cls: "low" },
    { label: "Athletic", az: "Athletic", min: 6, max: 14, cls: "good" },
    { label: "Fitness", az: "Fitness", min: 14, max: 18, cls: "good" },
    { label: "Average", az: "Orta", min: 18, max: 25, cls: "warn" },
    { label: "High", az: "Yüksək", min: 25, max: 35, cls: "high" }
  ],
  female: [
    { label: "Essential", az: "Minimum yağ", min: 10, max: 14, cls: "low" },
    { label: "Athletic", az: "Athletic", min: 14, max: 21, cls: "good" },
    { label: "Fitness", az: "Fitness", min: 21, max: 25, cls: "good" },
    { label: "Average", az: "Orta", min: 25, max: 32, cls: "warn" },
    { label: "High", az: "Yüksək", min: 32, max: 45, cls: "high" }
  ]
};

function bodyFatStatus(value, sex = "male") {
  const bf = toNumber(value);
  const ranges = BODY_FAT_RANGES[sex] || BODY_FAT_RANGES.male;
  const minScale = ranges[0].min;
  const maxScale = ranges[ranges.length - 1].max;
  if (bf === null) return { label: "—", cls: "gray", detail: "Yağ faizi daxil edilməyib", marker: 0, ranges, minScale, maxScale };
  const marker = clamp(((bf - minScale) / (maxScale - minScale)) * 100, 0, 100);
  const found = ranges.find(r => bf >= r.min && bf <= r.max);
  if (bf < ranges[0].min) return { label: "Çox aşağı", cls: "orange", detail: `Bu dəyər ${ranges[0].min}% altındadır; klinik kontekst tələb edir.`, marker, ranges, minScale, maxScale };
  if (found) return { label: found.az, cls: found.cls === "high" ? "red" : found.cls === "warn" ? "orange" : "green", detail: `${found.label}: ${found.min}–${found.max}%`, marker, ranges, minScale, maxScale };
  return { label: "Yüksək", cls: "red", detail: `≥${ranges[ranges.length - 1].min}% yüksək yağ intervalı`, marker, ranges, minScale, maxScale };
}

function latestValue(data, key) {
  return lastValid(data, key)?.[key] ?? null;
}

function rollingAverage(points, windowSize = 3) {
  return points.map((p, idx) => {
    const start = Math.max(0, idx - windowSize + 1);
    const slice = points.slice(start, idx + 1);
    return { ...p, y: slice.reduce((sum, item) => sum + item.y, 0) / slice.length };
  });
}

function regressionEndpoints(points, minX) {
  if (points.length < 2) return null;
  const xs = points.map(p => (p.x - minX) / 86400000);
  const ys = points.map(p => p.y);
  const meanX = xs.reduce((a,b) => a+b, 0) / xs.length;
  const meanY = ys.reduce((a,b) => a+b, 0) / ys.length;
  const denom = xs.reduce((sum, x) => sum + (x - meanX) ** 2, 0);
  if (!denom) return null;
  const slope = xs.reduce((sum, x, i) => sum + (x - meanX) * (ys[i] - meanY), 0) / denom;
  const intercept = meanY - slope * meanX;
  const firstX = Math.min(...points.map(p => p.x));
  const lastX = Math.max(...points.map(p => p.x));
  return [
    { x: firstX, y: intercept + slope * ((firstX - minX) / 86400000) },
    { x: lastX, y: intercept + slope * ((lastX - minX) / 86400000) },
    slope
  ];
}

function recentMomentum(data, key, windowSize = 3) {
  const valid = data.filter(r => toNumber(r[key]) !== null);
  if (valid.length < windowSize * 2) return null;
  const recent = valid.slice(-windowSize).map(r => r[key]);
  const previous = valid.slice(-windowSize * 2, -windowSize).map(r => r[key]);
  const recentAvg = recent.reduce((a,b) => a+b, 0) / recent.length;
  const previousAvg = previous.reduce((a,b) => a+b, 0) / previous.length;
  return recentAvg - previousAvg;
}
