"use strict";

/*
 * Firebase Google Auth + Firestore continuous sync.
 * Uses Firebase compat SDK so the app can stay as classic scripts under file://.
 */

(function () {
  const config = window.HEALTH_FIREBASE_CONFIG || {};
  const state = {
    initialized: false,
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
    applyingRemote: false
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
    setText("syncPanelStatus", user ? "Aktiv" : state.available ? "Login lazımdır" : "Local");
    setText("syncLastSaved", shortDateTime(state.lastRemoteSavedAt || state.lastLocalPushSavedAt));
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
    if (lower.includes("yazılır")) value = "writing";
    else if (lower.includes("retry") || lower.includes("növbədə")) value = "pending";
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

  function remoteIsNewer(remote) {
    const local = parseStoredState(safeStorageGet(STORAGE_KEY));
    const remoteTime = Date.parse(remote?.savedAt || "");
    const localRaw = safeStorageGet(STORAGE_KEY);
    let localSavedAt = "";
    try {
      localSavedAt = JSON.parse(localRaw || "{}").savedAt || "";
    } catch {
      localSavedAt = "";
    }
    const localTime = Date.parse(localSavedAt || "");
    if (!Number.isFinite(remoteTime)) return false;
    if (!local || !Number.isFinite(localTime)) return true;
    return remoteTime > localTime + 500;
  }

  function applyRemote(payload) {
    const migrated = validateStoredStateShape(migrateStoredState(payload));
    if (!migrated) return;

    state.applyingRemote = true;
    withSuppressedCloudSync(() => {
      backupCurrentState("before-cloud-sync");
      applyLoadedState(migrated);
      refreshAppAfterExternalState("Google sync yeniləndi");
    });
    state.applyingRemote = false;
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
    await pushSnapshot(stateSnapshot(), { force: true });
  }

  async function flushPendingSnapshot() {
    if (!state.pendingSnapshot || !state.user) return;
    const snapshot = state.pendingSnapshot;
    try {
      await pushSnapshot(snapshot, { force: true });
    } catch (error) {
      console.error("Pending cloud retry failed", error);
      updateUi(`Cloud: retry gözləyir · ${persistenceText()}`);
    }
  }

  async function subscribeToCloud() {
    await state.persistenceReady.catch(() => false);
    const ref = docRef();
    if (!ref) return;
    if (state.unsubscribe) state.unsubscribe();

    state.unsubscribe = ref.onSnapshot({ includeMetadataChanges: true }, snapshot => {
      if (!snapshot.exists) {
        pushSnapshot(stateSnapshot(), { force: true }).catch(error => {
          console.error("Initial cloud save failed", error);
          updateUi("Cloud: ilk save xətası");
        });
        return;
      }

      const payload = snapshot.data();
      if (snapshot.metadata?.fromCache) updateUi(`Cloud: cache-dən oxunur · ${persistenceText()}`);
      state.lastRemoteSavedAt = payload?.savedAt || "";
      if (payload?.savedAt === state.lastLocalPushSavedAt) {
        updateUi("Cloud: sync edildi");
        return;
      }
      if (remoteIsNewer(payload)) applyRemote(payload);
      else pushSnapshot(stateSnapshot()).catch(error => {
        console.error("Cloud catch-up failed", error);
        updateUi("Cloud: sync xətası");
      });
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
      updateUi();
      if (state.user) {
        await state.persistenceReady.catch(() => false);
        subscribeToCloud();
        flushPendingSnapshot();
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
