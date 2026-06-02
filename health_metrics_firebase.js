"use strict";

/*
 * Firebase Google Auth + Firestore smart two-way sync.
 * Uses Firebase compat SDK so the app can stay as classic scripts under file://.
 *
 * Sync strategy:
 * 1) Do NOT push local data before the first Firestore check is finished.
 * 2) If cloud document exists on first login/load, cloud data is loaded first.
 * 3) If cloud document does not exist, local data is pushed as the initial cloud copy.
 * 4) After the initial decision, normal two-way realtime sync continues.
 */

(function () {
  const config = window.HEALTH_FIREBASE_CONFIG || {};
  const state = {
    initialized: false,
    bootedAt: Date.now(),
    available: false,
    user: null,
    db: null,
    auth: null,
    unsubscribe: null,
    saveTimer: null,
    pendingSnapshot: null,
    persistenceReady: Promise.resolve(false),
    persistenceStatus: "pending",
    isOnline: navigator.onLine !== false,
    lastRemoteSavedAt: "",
    lastLocalPushSavedAt: "",
    lastAppliedRemoteSavedAt: "",
    applyingRemote: false,
    emptyCloudPromptOpen: false,

    // Critical fix:
    // The app renders and saves local data before Firebase finishes its first read.
    // Without this flag, that fresh local/default snapshot can overwrite real cloud data.
    initialCloudCheckDone: false,
    initialCloudWriteStarted: false
  };

  function hasFirebaseConfig() {
    const cfg = config.firebaseConfig || {};
    return Boolean(config.enabled && cfg.apiKey && cfg.authDomain && cfg.projectId && cfg.appId);
  }

  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function setHidden(id, hidden) {
    const el = document.getElementById(id);
    if (el) el.hidden = hidden;
  }

  function setDisabled(id, disabled) {
    const el = document.getElementById(id);
    if (el) el.disabled = disabled;
  }

  function shortDateTime(iso) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return "—";
    return date.toLocaleString("az-AZ", {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function pendingCount() {
    return state.pendingSnapshot ? 1 : 0;
  }

  function updateSyncPanel() {
    const user = state.user;
    setText("syncAccountName", user ? (user.displayName || "Google user") : "Google sync");
    setText("syncAccountEmail", user ? (user.email || "Google hesabı aktivdir") : "Daxil ol və data cihazlar arasında sync edilsin.");
    setText("syncPanelStatus", user ? (state.initialCloudCheckDone ? "Aktiv" : "Yoxlanır") : state.available ? "Login lazımdır" : "Local");
    setText("syncLastSaved", shortDateTime(state.lastRemoteSavedAt || state.lastLocalPushSavedAt || state.lastAppliedRemoteSavedAt));
    setText("syncNetwork", state.isOnline ? "Online" : "Offline");
    setText("syncCache", persistenceText().replace("offline cache ", ""));
    setText("syncPending", String(pendingCount()));
    setDisabled("syncPanelPush", !user);
    setDisabled("clearLocalCache", !user && !safeStorageGet(STORAGE_KEY));

    const avatar = document.getElementById("syncAvatar");
    if (!avatar) return;
    if (user?.photoURL) {
      avatar.innerHTML = `<img src="${escapeAttr(user.photoURL)}" alt="">`;
    } else {
      const label = user?.displayName || user?.email || "G";
      avatar.textContent = label.trim().charAt(0).toUpperCase() || "G";
    }
  }

  function syncVisualState(text = "") {
    const lower = String(text || statusText()).toLocaleLowerCase("az-AZ");
    let value = "idle";
    if (lower.includes("yazılır") || lower.includes("göndərilir")) value = "writing";
    else if (lower.includes("retry") || lower.includes("növbədə") || lower.includes("gözləyir")) value = "pending";
    else if (lower.includes("cache")) value = "cache";
    else if (lower.includes("xəta")) value = "error";
    document.body.dataset.syncState = value;
  }

  function updateUi(text = "") {
    syncVisualState(text);
    const status = document.getElementById("cloudSyncStatus");
    if (status) {
      status.textContent = text || statusText();
      status.className = "pill sync-status " + (state.user ? "green" : state.available ? "blue" : "gray");
    }
    setText("dataModePill", state.user ? "Local + Google sync" : "Local");
    setHidden("googleSignIn", Boolean(state.user));
    setHidden("googleSignOut", !state.user);
    setHidden("cloudPushNow", !state.user);
    setDisabled("cloudPushNow", !state.user);
    updateSyncPanel();
  }

  function persistenceText() {
    if (state.persistenceStatus === "enabled") return "offline cache aktiv";
    if (state.persistenceStatus === "multi-tab") return "offline cache başqa tabda";
    if (state.persistenceStatus === "unsupported") return "offline cache dəstəklənmir";
    if (state.persistenceStatus === "error") return "offline cache xətası";
    return "offline cache yoxlanır";
  }

  function statusText() {
    const network = state.isOnline ? "online" : "offline";
    if (!hasFirebaseConfig()) return "Cloud: config yoxdur";
    if (typeof firebase === "undefined") return "Cloud: SDK yüklənmədi";
    if (!state.user) return `Cloud: Google login lazımdır · ${persistenceText()}`;
    if (!state.initialCloudCheckDone) return `Cloud: data yoxlanır · ${network} · ${persistenceText()}`;
    if (state.pendingSnapshot) return `Cloud: növbədə · ${network} · ${persistenceText()}`;
    return `Cloud: ${state.user.displayName || state.user.email || "aktiv"} · ${network} · ${persistenceText()}`;
  }

  function docRef() {
    if (!state.user || !state.db) return null;
    const dashboardId = sanitizeText(config.dashboardId || "default", 80) || "default";
    return state.db
      .collection("users")
      .doc(state.user.uid)
      .collection("healthDashboards")
      .doc(dashboardId);
  }

  function parseDateMs(iso) {
    const ms = Date.parse(iso || "");
    return Number.isFinite(ms) ? ms : null;
  }

  function readLocalRawPayload() {
    try {
      return JSON.parse(safeStorageGet(STORAGE_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function localSavedAtMs() {
    return parseDateMs(readLocalRawPayload().savedAt);
  }

  function normalizeCloudPayload(payload) {
    return validateStoredStateShape(migrateStoredState(payload));
  }

  function sameSnapshotContent(a, b) {
    const na = normalizeCloudPayload(a);
    const nb = normalizeCloudPayload(b);
    if (!na || !nb) return false;
    return stateSignature(na) === stateSignature(nb);
  }

  function activeTargetCountInSnapshot(snapshot) {
    const targets = snapshot?.targets || {};
    return Object.values(targets).filter(value => value !== null && value !== undefined && value !== "").length;
  }

  function userDataCount(payload) {
    const normalized = normalizeCloudPayload(payload);
    if (!normalized) return 0;
    return (normalized.data?.length || 0)
      + (normalized.events?.length || 0)
      + activeTargetCountInSnapshot(normalized)
      + (normalized.ignoredQuality?.length || 0);
  }

  function isEmptyLocalSnapshot(payload = readLocalRawPayload()) {
    return userDataCount(payload) === 0;
  }

  function shouldProtectCloudFromEmptyLocal(remotePayload) {
    const cloudUserDataCount = userDataCount(remotePayload);
    if (cloudUserDataCount <= 0) return false;
    const localUserDataCount = userDataCount(readLocalRawPayload());
    const pendingUserDataCount = state.pendingSnapshot ? userDataCount(state.pendingSnapshot) : null;
    return localUserDataCount === 0 || pendingUserDataCount === 0;
  }

  function shouldProtectLocalFromEmptyCloud(remotePayload) {
    if (userDataCount(remotePayload) !== 0) return false;
    const localUserDataCount = userDataCount(readLocalRawPayload());
    const pendingUserDataCount = state.pendingSnapshot ? userDataCount(state.pendingSnapshot) : 0;
    return localUserDataCount > 0 || pendingUserDataCount > 0;
  }

  async function resolveEmptyCloudAgainstLocal(remotePayload) {
    if (!shouldProtectLocalFromEmptyCloud(remotePayload)) return false;
    if (state.emptyCloudPromptOpen) return true;

    state.emptyCloudPromptOpen = true;
    try {
      const localLabel = shortDateTime(readLocalRawPayload().savedAt);
      const cloudLabel = shortDateTime(remotePayload?.savedAt);
      const keepLocal = confirm(
        "Cloud datası boş görünür, amma bu cihazda lokal ölçüm datası var.\n\n" +
        `Local: ${localLabel}\n` +
        `Cloud: ${cloudLabel}\n\n` +
        "OK = lokal datanı cloud-a göndər\n" +
        "Cancel = cloud-un boş datasını yüklə"
      );

      if (keepLocal) {
        await pushSnapshot(state.pendingSnapshot || stateSnapshot(), { force: true });
      } else {
        state.pendingSnapshot = null;
        applyRemote(remotePayload, "Cloud boş datası yükləndi");
      }
      return true;
    } finally {
      state.emptyCloudPromptOpen = false;
    }
  }

  function remoteIsNewer(remote) {
    const local = parseStoredState(safeStorageGet(STORAGE_KEY));
    const remoteTime = parseDateMs(remote?.savedAt);
    const localTime = localSavedAtMs();
    if (remoteTime === null) return false;
    if (!local || localTime === null) return true;
    return remoteTime > localTime + 500;
  }

  function applyRemote(payload, message = "Google sync yeniləndi") {
    const migrated = normalizeCloudPayload(payload);
    if (!migrated) return false;

    state.applyingRemote = true;
    try {
      withSuppressedCloudSync(() => {
        backupCurrentState("before-cloud-sync");
        applyLoadedState(migrated);

        // This is important: an old local/default pending snapshot must not be pushed
        // after real cloud data has just been loaded.
        state.pendingSnapshot = null;
        state.lastAppliedRemoteSavedAt = payload?.savedAt || "";
        state.lastRemoteSavedAt = payload?.savedAt || state.lastRemoteSavedAt;

        refreshAppAfterExternalState(message);
      });
      return true;
    } finally {
      state.applyingRemote = false;
      updateUi(message);
    }
  }

  async function pushSnapshot(snapshot, { force = false } = {}) {
    const ref = docRef();
    if (!ref || state.applyingRemote) return false;
    if (!force && snapshot.savedAt === state.lastLocalPushSavedAt) return true;

    state.pendingSnapshot = snapshot;
    updateUi(`Cloud: yazılır... · ${persistenceText()}`);
    await state.persistenceReady.catch(() => false);

    await ref.set({
      ...snapshot,
      clientUpdatedAt: new Date().toISOString(),
      cloudUpdatedAt: firebase.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    state.lastLocalPushSavedAt = snapshot.savedAt;
    state.lastRemoteSavedAt = snapshot.savedAt;
    if (state.pendingSnapshot?.savedAt === snapshot.savedAt) state.pendingSnapshot = null;
    updateUi(`Cloud: sync edildi · ${persistenceText()}`);
    return true;
  }

  function scheduleSave(snapshot) {
    if (!state.user || !state.available) return;

    // Critical fix:
    // During the first cloud check, local saves are queued, not pushed.
    // This prevents GitHub/new-device default local data from overwriting Firestore.
    if (!state.initialCloudCheckDone) {
      state.pendingSnapshot = snapshot;
      updateUi(`Cloud: əvvəl data yoxlanır · ${persistenceText()}`);
      return;
    }

    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      pushSnapshot(snapshot).catch(error => {
        state.pendingSnapshot = snapshot;
        console.error("Cloud sync failed", error);
        updateUi(`Cloud: retry gözləyir · ${persistenceText()}`);
      });
    }, 900);
  }

  async function pushNow() {
    if (!state.user) {
      await signIn();
      return;
    }

    const snapshot = stateSnapshot();
    if (isEmptyLocalSnapshot(snapshot)) {
      const allowEmptyPush = confirm(
        "Bu cihazdakı lokal data boş görünür.\n\n" +
        "Boş datanı cloud-a göndərmək cloud tərəfdəki ölçümləri silə bilər.\n\n" +
        "OK = yenə də boş datanı cloud-a göndər\n" +
        "Cancel = göndərmə"
      );
      if (!allowEmptyPush) {
        updateUi("Cloud: boş local push ləğv edildi");
        return;
      }
    }

    // Manual button means: user explicitly wants the current local state in cloud.
    state.initialCloudCheckDone = true;
    await pushSnapshot(snapshot, { force: true });
  }

  async function flushPendingSnapshot() {
    if (!state.pendingSnapshot || !state.user) return;

    // Do not flush before the first cloud decision is made.
    if (!state.initialCloudCheckDone) {
      updateUi(`Cloud: pending saxlanıldı · əvvəl data yoxlanır`);
      return;
    }

    const snapshot = state.pendingSnapshot;
    try {
      await pushSnapshot(snapshot, { force: true });
    } catch (error) {
      console.error("Pending cloud retry failed", error);
      updateUi(`Cloud: retry gözləyir · ${persistenceText()}`);
    }
  }

  async function handleInitialCloudSnapshot(snapshot) {
    const fromCache = Boolean(snapshot.metadata?.fromCache);

    // If browser is online, do not make the first cloud/local decision from
    // Firestore's offline cache. A stale cached empty document can otherwise
    // make a fresh empty local snapshot look newer than real server data.
    if (fromCache && state.isOnline && !snapshot.metadata?.hasPendingWrites) {
      updateUi(`Cloud: server təsdiqi gözlənir · ${persistenceText()}`);
      return;
    }

    state.initialCloudCheckDone = true;

    if (!snapshot.exists) {
      if (state.initialCloudWriteStarted) return;
      const initialSnapshot = state.pendingSnapshot || stateSnapshot();
      if (isEmptyLocalSnapshot(initialSnapshot)) {
        state.pendingSnapshot = null;
        updateUi(`Cloud: serverdə data yoxdur · lokal da boşdur`);
        return;
      }
      state.initialCloudWriteStarted = true;

      updateUi(`Cloud: boşdur · local data göndərilir`);
      pushSnapshot(initialSnapshot, { force: true }).catch(error => {
        console.error("Initial cloud save failed", error);
        updateUi("Cloud: ilk save xətası");
      });
      return;
    }

    const payload = snapshot.data();
    const remoteTime = parseDateMs(payload?.savedAt);
    const localTime = localSavedAtMs();
    const localLooksCreatedDuringBoot = localTime !== null && localTime >= state.bootedAt - 5000;

    state.lastRemoteSavedAt = payload?.savedAt || "";

    // Ignore our own just-written echo.
    if (payload?.savedAt && payload.savedAt === state.lastLocalPushSavedAt) {
      updateUi(`Cloud: sync edildi · ${fromCache ? "cache" : "server"}`);
      return;
    }

    // If local and remote have same content, no need to re-render or push.
    if (sameSnapshotContent(payload, stateSnapshot())) {
      state.pendingSnapshot = null;
      updateUi(`Cloud: data eynidir · ${fromCache ? "cache" : "server"}`);
      return;
    }

    // Empty-local guard:
    // A fresh page render can create a newer empty local snapshot. It must never
    // overwrite a cloud document that already has real measurements/events/targets.
    if (shouldProtectCloudFromEmptyLocal(payload)) {
      state.pendingSnapshot = null;
      applyRemote(payload, fromCache ? "Cloud cache qorundu" : "Cloud data qorundu və yükləndi");
      return;
    }

    if (await resolveEmptyCloudAgainstLocal(payload)) return;

    // Cloud-first rule:
    // On first login/load, if Firestore has a valid document, prefer Firestore.
    // This fixes the GitHub Pages case where localStorage creates a fresh default snapshot.
    if (remoteTime !== null && (localTime === null || remoteTime >= localTime - 500 || localLooksCreatedDuringBoot || state.pendingSnapshot)) {
      applyRemote(payload, fromCache ? "Cloud cache yükləndi" : "Cloud data yükləndi");
      return;
    }

    // Local is really newer and this is not just the initial default save.
    // Ask once; this prevents silent overwrite in both directions.
    const localLabel = shortDateTime(readLocalRawPayload().savedAt);
    const cloudLabel = shortDateTime(payload?.savedAt);
    const keepLocal = confirm(
      "Cloud datası tapıldı, amma bu cihazdakı lokal data daha yeni görünür.\n\n" +
      `Local: ${localLabel}\n` +
      `Cloud: ${cloudLabel}\n\n` +
      "OK = bu cihazdakı lokal datanı cloud-a göndər\n" +
      "Cancel = cloud datasını yüklə"
    );

    if (keepLocal) {
      await pushSnapshot(state.pendingSnapshot || stateSnapshot(), { force: true });
    } else {
      applyRemote(payload, "Cloud data yükləndi");
    }
  }

  async function subscribeToCloud() {
    await state.persistenceReady.catch(() => false);
    const ref = docRef();
    if (!ref) return;
    if (state.unsubscribe) state.unsubscribe();

    state.initialCloudCheckDone = false;
    state.initialCloudWriteStarted = false;
    updateUi(`Cloud: data yoxlanır · ${persistenceText()}`);

    state.unsubscribe = ref.onSnapshot({ includeMetadataChanges: true }, snapshot => {
      if (!state.initialCloudCheckDone) {
        handleInitialCloudSnapshot(snapshot).catch(error => {
          console.error("Initial cloud resolution failed", error);
          updateUi("Cloud: ilk oxuma xətası");
        });
        return;
      }

      if (!snapshot.exists) {
        updateUi(`Cloud: sənəd yoxdur · ${persistenceText()}`);
        return;
      }

      const payload = snapshot.data();
      const fromCache = Boolean(snapshot.metadata?.fromCache);
      if (fromCache) updateUi(`Cloud: cache-dən oxunur · ${persistenceText()}`);

      state.lastRemoteSavedAt = payload?.savedAt || "";

      // Ignore metadata-only events and our own writes.
      if (!snapshot.metadata?.hasPendingWrites && payload?.savedAt === state.lastLocalPushSavedAt) {
        updateUi("Cloud: sync edildi");
        return;
      }

      if (payload?.savedAt === state.lastAppliedRemoteSavedAt) {
        updateUi("Cloud: data aktualdır");
        return;
      }

      if (shouldProtectCloudFromEmptyLocal(payload)) {
        state.pendingSnapshot = null;
        applyRemote(payload, fromCache ? "Cloud cache qorundu" : "Cloud data qorundu və yükləndi");
        return;
      }

      if (shouldProtectLocalFromEmptyCloud(payload)) {
        resolveEmptyCloudAgainstLocal(payload).catch(error => {
          console.error("Empty cloud resolution failed", error);
          updateUi("Cloud: boş cloud qərarı xətası");
        });
        return;
      }

      if (remoteIsNewer(payload)) {
        applyRemote(payload, fromCache ? "Cloud cache yeniləndi" : "Cloud data yeniləndi");
        return;
      }

      // After the initial cloud decision, local really can be newer.
      // Push only if there is a queued local change; otherwise do not create a write loop.
      if (state.pendingSnapshot && !snapshot.metadata?.hasPendingWrites) {
        flushPendingSnapshot();
      } else {
        updateUi("Cloud: sync edildi");
      }
    }, error => {
      console.error("Cloud listener failed", error);
      updateUi("Cloud: dinləmə xətası");
    });
  }

  function enableOfflinePersistence() {
    if (!state.db?.enablePersistence) {
      state.persistenceStatus = "unsupported";
      updateUi();
      return Promise.resolve(false);
    }

    state.persistenceStatus = "pending";
    updateUi();
    return state.db.enablePersistence({ synchronizeTabs: true })
      .then(() => {
        state.persistenceStatus = "enabled";
        updateUi();
        return true;
      })
      .catch(error => {
        if (error?.code === "failed-precondition") {
          state.persistenceStatus = "multi-tab";
        } else if (error?.code === "unimplemented") {
          state.persistenceStatus = "unsupported";
        } else {
          state.persistenceStatus = "error";
        }
        console.warn("Firestore offline persistence was not enabled", error);
        updateUi();
        return false;
      });
  }

  async function signIn() {
    if (!state.available) {
      updateUi(statusText());
      return;
    }
    const provider = new firebase.auth.GoogleAuthProvider();
    await state.auth.signInWithPopup(provider);
  }

  async function signOut() {
    if (state.unsubscribe) {
      state.unsubscribe();
      state.unsubscribe = null;
    }
    state.initialCloudCheckDone = false;
    state.initialCloudWriteStarted = false;
    state.pendingSnapshot = null;
    if (state.auth) await state.auth.signOut();
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;

    if (!hasFirebaseConfig() || typeof firebase === "undefined") {
      state.available = false;
      updateUi(statusText());
      return;
    }

    firebase.initializeApp(config.firebaseConfig);
    state.auth = firebase.auth();
    state.db = firebase.firestore();
    state.available = true;
    state.persistenceReady = enableOfflinePersistence();

    window.addEventListener("online", () => {
      state.isOnline = true;
      updateUi();
      flushPendingSnapshot();
    });
    window.addEventListener("offline", () => {
      state.isOnline = false;
      updateUi();
    });

    state.auth.onAuthStateChanged(async user => {
      state.user = user || null;

      if (state.unsubscribe) {
        state.unsubscribe();
        state.unsubscribe = null;
      }

      state.initialCloudCheckDone = false;
      state.initialCloudWriteStarted = false;
      state.lastRemoteSavedAt = "";
      state.lastAppliedRemoteSavedAt = "";

      updateUi();

      if (state.user) {
        await state.persistenceReady.catch(() => false);
        subscribeToCloud();
      } else {
        state.pendingSnapshot = null;
        updateUi();
      }
    });
  }

  window.HealthFirebaseSync = {
    init,
    signIn,
    signOut,
    pushNow,
    scheduleSave,
    refreshPanel: updateSyncPanel,
    clearLocalDeviceData: async () => {
      const shouldClear = confirm("Bu cihazdakı lokal cache silinsin? Cloud datası silinməyəcək.");
      if (!shouldClear) return false;
      clearLocalDashboardCache();
      await signOut();
      location.reload();
      return true;
    },
    getStatus: () => ({
      ...state,
      user: state.user ? { uid: state.user.uid, email: state.user.email, displayName: state.user.displayName } : null,
      pendingCount: pendingCount(),
      persistenceReady: undefined,
      unsubscribe: undefined,
      saveTimer: undefined
    })
  };
})();
