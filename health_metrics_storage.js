"use strict";

/*
 * Health Metrics storage
 * Owns localStorage IO plus migration and schema validation. The UI layer calls
 * loadData/saveData, while this layer keeps legacy exports compatible.
 */

const STORAGE_KEY = "medical-health-dashboard-v2";
const STORAGE_BACKUP_KEY = `${STORAGE_KEY}:backup`;
const STORAGE_SIGNATURE_KEY = `${STORAGE_KEY}:signature`;
const STORAGE_VERSION = 7;
let suppressCloudSync = false;

function safeStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function normalizeIgnoredQuality(value) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map(item => sanitizeText(item, 120)).filter(Boolean)));
}

function normalizeTargets(value) {
  const source = value && typeof value === "object" ? value : {};
  const kg = toNumber(source.kg);
  const bodyFatMin = toNumber(source.bodyFatMin);
  const bodyFatMax = toNumber(source.bodyFatMax);
  const waist = toNumber(source.waist);
  return {
    kg: kg && kg > 25 && kg < 350 ? kg : null,
    bodyFatMin: bodyFatMin !== null && bodyFatMin >= 2 && bodyFatMin <= 70 ? bodyFatMin : null,
    bodyFatMax: bodyFatMax !== null && bodyFatMax >= 2 && bodyFatMax <= 70 ? bodyFatMax : null,
    waist: waist && waist > 35 && waist < 220 ? waist : null
  };
}

function normalizeEvents(value) {
  if (!Array.isArray(value)) return [];
  const allowedTypes = new Set(["diet", "training", "illness", "travel", "medication", "other"]);
  return value
    .map(item => {
      const source = item && typeof item === "object" ? item : {};
      const date = sanitizeDate(source.date);
      if (!date) return null;
      const type = allowedTypes.has(source.type) ? source.type : "other";
      return {
        id: sanitizeText(source.id, 90) || "event-" + cryptoRandom(),
        date,
        type,
        title: sanitizeText(source.title, 80) || "Qeyd",
        note: sanitizeText(source.note, 360)
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "az"))
    .slice(0, 300);
}

function migrateStoredState(parsed) {
  const legacyArray = Array.isArray(parsed);
  const payload = legacyArray ? { version: 1, data: parsed } : { ...(parsed || {}) };
  const version = Number.isFinite(Number(payload.version)) ? Number(payload.version) : 1;

  if (version < 2) {
    payload.profile = normalizeProfile(payload.profile);
  }
  if (version < 3) {
    payload.trendMode = payload.trendMode === "raw" ? "raw" : "enhanced";
  }
  if (version < 4) {
    payload.ignoredQuality = normalizeIgnoredQuality(payload.ignoredQuality);
  }
  if (version < 6) {
    payload.targets = normalizeTargets(payload.targets);
  }
  if (version < 7) {
    payload.events = normalizeEvents(payload.events);
    payload.data = Array.isArray(payload.data)
      ? payload.data.map(row => ({ ...row, tags: normalizeTags(row?.tags), note: sanitizeText(row?.note, 420) }))
      : [];
  }

  payload.version = STORAGE_VERSION;
  return payload;
}

const BUNDLED_SEED_IDS = new Set([
  "xl-4","xl-5","xl-6","xl-7","xl-8","xl-9","xl-10","xl-11","xl-12","xl-13","xl-14",
  "xl-15","xl-16","xl-17","xl-18","xl-19","xl-20","xl-21","xl-22","xl-23","xl-25"
]);

function isBundledSeedRows(rows) {
  if (!Array.isArray(rows) || rows.length < BUNDLED_SEED_IDS.size) return false;
  const ids = rows.map(row => String(row?.id || ""));
  return ids.every(id => BUNDLED_SEED_IDS.has(id)) && BUNDLED_SEED_IDS.size === new Set(ids).size;
}

function validateStoredStateShape(payload) {
  if (!payload || typeof payload !== "object") return null;
  const rows = Array.isArray(payload.data) ? payload.data : [];

  if (isBundledSeedRows(rows)) {
    return null;
  }

  const cleanRows = rows
    .map(sanitizeRow)
    .filter(row => row.date && toNumber(row.kg) !== null);

  const height = normalizeHeight(payload.height, estimateHeightFromData(cleanRows));
  return {
    version: STORAGE_VERSION,
    data: cleanRows.map(row => enrich(row, height)),
    height,
    profile: normalizeProfile(payload.profile),
    trendMode: payload.trendMode === "raw" ? "raw" : "enhanced",
    ignoredQuality: normalizeIgnoredQuality(payload.ignoredQuality),
    targets: normalizeTargets(payload.targets),
    events: normalizeEvents(payload.events)
  };
}

function stateSnapshot() {
  return {
    version: STORAGE_VERSION,
    savedAt: new Date().toISOString(),
    data: state.data.map(sanitizeRow).map(row => enrich(row, state.height)),
    height: state.height,
    profile: normalizeProfile(state.profile),
    trendMode: state.trendMode === "raw" ? "raw" : "enhanced",
    ignoredQuality: normalizeIgnoredQuality(state.ignoredQuality),
    targets: normalizeTargets(state.targets),
    events: normalizeEvents(state.events)
  };
}

function stateSignature(snapshot) {
  return JSON.stringify({
    data: snapshot.data,
    height: snapshot.height,
    profile: snapshot.profile,
    trendMode: snapshot.trendMode,
    ignoredQuality: snapshot.ignoredQuality,
    targets: snapshot.targets,
    events: snapshot.events
  });
}

function withSuppressedCloudSync(callback) {
  const previous = suppressCloudSync;
  suppressCloudSync = true;
  try {
    return callback();
  } finally {
    suppressCloudSync = previous;
  }
}

function parseStoredState(saved) {
  if (!saved) return null;
  try {
    const parsed = JSON.parse(saved);
    return validateStoredStateShape(migrateStoredState(parsed));
  } catch {
    return null;
  }
}

function backupCurrentState(reason = "auto") {
  const current = safeStorageGet(STORAGE_KEY);
  if (parseStoredState(current)) {
    safeStorageSet(STORAGE_BACKUP_KEY, current);
    return;
  }
  safeStorageSet(STORAGE_BACKUP_KEY, JSON.stringify({ ...stateSnapshot(), backupReason: reason }));
}

function clearLocalDashboardCache() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_BACKUP_KEY);
    localStorage.removeItem(STORAGE_SIGNATURE_KEY);
    return true;
  } catch {
    return false;
  }
}

function rawContainsBundledSeed(raw) {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    const rows = Array.isArray(parsed) ? parsed : parsed?.data;
    return isBundledSeedRows(rows);
  } catch {
    return false;
  }
}

function clearBundledSeedCache(primaryRaw, backupRaw) {
  if (!rawContainsBundledSeed(primaryRaw) && !rawContainsBundledSeed(backupRaw)) return;
  try {
    if (rawContainsBundledSeed(primaryRaw)) localStorage.removeItem(STORAGE_KEY);
    if (rawContainsBundledSeed(backupRaw)) localStorage.removeItem(STORAGE_BACKUP_KEY);
    localStorage.removeItem(STORAGE_SIGNATURE_KEY);
  } catch {
    // localStorage can be unavailable in private contexts; empty runtime state still works.
  }
}

function applyLoadedState(loaded) {
  state.data = loaded.data;
  state.height = loaded.height;
  state.profile = loaded.profile;
  state.trendMode = loaded.trendMode;
  state.ignoredQuality = normalizeIgnoredQuality(loaded.ignoredQuality);
  state.targets = normalizeTargets(loaded.targets);
  state.events = normalizeEvents(loaded.events);
}

function loadData() {
  const rawPrimary = safeStorageGet(STORAGE_KEY);
  const rawBackup = safeStorageGet(STORAGE_BACKUP_KEY);
  const primary = parseStoredState(rawPrimary);
  const backup = parseStoredState(rawBackup);
  if (primary || backup) {
    applyLoadedState(primary || backup);
  } else {
    clearBundledSeedCache(rawPrimary, rawBackup);
    state.data = [];
    state.height = estimateHeightFromData(state.data);
    state.profile = normalizeProfile(state.profile);
    state.ignoredQuality = [];
    state.targets = normalizeTargets(state.targets);
    state.events = [];
  }
  state.data = state.data.map(r => enrich(r, state.height));
  document.getElementById("height").value = round(state.height, 2);
  document.getElementById("profileSex").value = state.profile.sex || "male";
  document.getElementById("profileAge").value = state.profile.age || "";
  document.getElementById("trendMode").value = state.trendMode || "enhanced";
}

function saveData() {
  const snapshot = stateSnapshot();
  const signature = stateSignature(snapshot);
  if (safeStorageGet(STORAGE_SIGNATURE_KEY) === signature) return true;

  const previous = safeStorageGet(STORAGE_KEY);
  if (parseStoredState(previous)) safeStorageSet(STORAGE_BACKUP_KEY, previous);

  window.HealthMicroInteractions?.markSave?.("saving");
  const saved = safeStorageSet(STORAGE_KEY, JSON.stringify(snapshot));
  if (saved) {
    safeStorageSet(STORAGE_SIGNATURE_KEY, signature);
    if (!suppressCloudSync && window.HealthFirebaseSync?.scheduleSave) {
      window.HealthFirebaseSync.scheduleSave(snapshot);
    }
    window.HealthMicroInteractions?.markSave?.("saved");
  } else {
    window.HealthMicroInteractions?.markSave?.("error");
  }
  return saved;
}
