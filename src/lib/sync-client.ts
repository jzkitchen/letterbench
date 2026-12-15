import { workerUrl, workerUrlIsPlaceholder } from "./api-config";
import { buildSyncBackup } from "./backup";
import { repo } from "./db";
import { readPrefs, writePrefs } from "./prefs";
import { fetchRemoteSnapshot, putRemote } from "./remote";
import { decideSync, fingerprint, type LocalSnapshot } from "./sync";

export const SYNC_BASE_KEY = "letterbench-sync";
const OLD_PASSWORD_KEY = "letterbench-family-password";
export const NOTICE_KEY = "letterbench-sync-notice";

export type SyncPhase = "unconfigured" | "offline" | "idle" | "updated";

const OFFLINE_NOTICE = "Offline. This device will sync when you are back online.";
const CONFLICT_NOTICE = "Could not upload right now. Your data is safe on this device and will retry.";
const UNCONFIGURED_NOTICE = "Online sync is not configured yet. Everything stays on this device.";
const MAX_SYNC_ATTEMPTS = 3;

function publishNotice(text: string | null): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    if (text) sessionStorage.setItem(NOTICE_KEY, text);
    else sessionStorage.removeItem(NOTICE_KEY);
  } catch {
    // Ignore storage quota issues for transient notices.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event("letterbench-sync"));
}

function readBase(): LocalSnapshot | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(SYNC_BASE_KEY) ?? "") as Partial<LocalSnapshot>;
    if (!parsed || !Array.isArray(parsed.sets) || !Array.isArray(parsed.sessions) || !parsed.settings) return null;
    return { sets: parsed.sets, sessions: parsed.sessions, settings: parsed.settings };
  } catch {
    return null;
  }
}

function writeBase(snapshot: LocalSnapshot): void {
  try {
    localStorage.setItem(SYNC_BASE_KEY, JSON.stringify(snapshot));
  } catch {
    // Never fail sync if localStorage quota is full; future syncs fall back to safe additive merge.
  }
}

export function clearSyncBase(): void {
  try {
    localStorage.removeItem(SYNC_BASE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

function forgetPassword(): void {
  try {
    localStorage.removeItem(OLD_PASSWORD_KEY);
  } catch {
    // The password is no longer used.
  }
}

async function loadLocal(): Promise<LocalSnapshot> {
  const store = await repo();
  const [sets, sessions] = await Promise.all([store.loadSets(), store.loadSessions()]);
  return { sets, sessions, settings: readPrefs() };
}

async function writeLocal(snapshot: LocalSnapshot): Promise<void> {
  const store = await repo();
  await store.replaceAll(snapshot.sets, snapshot.sessions);
  writePrefs(snapshot.settings);
}

function snapshotFingerprint(snapshot: LocalSnapshot): string {
  return fingerprint(snapshot.sets, snapshot.sessions, snapshot.settings);
}

async function syncBody(): Promise<SyncPhase> {
  forgetPassword();
  if (workerUrlIsPlaceholder()) {
    publishNotice(UNCONFIGURED_NOTICE);
    return "unconfigured";
  }

  let wroteLocal = false;

  for (let attempt = 0; attempt < MAX_SYNC_ATTEMPTS; attempt += 1) {
    const fetched = await fetchRemoteSnapshot(workerUrl());
    if (!fetched) {
      publishNotice(OFFLINE_NOTICE);
      return wroteLocal ? "updated" : "offline";
    }
    const { backup: remote, revision } = fetched;
    const base = readBase();
    let local = await loadLocal();
    let decision = decideSync(local, remote, base);

    if (decision.kind === "offline") {
      publishNotice(OFFLINE_NOTICE);
      return wroteLocal ? "updated" : "offline";
    }
    if (decision.kind === "idle") {
      writeBase(local);
      publishNotice(null);
      return wroteLocal ? "updated" : "idle";
    }

    if (decision.writeLocal) {
      // Re-check local store right before writing so an in-flight attempt or edit is never overwritten.
      const latestLocal = await loadLocal();
      if (snapshotFingerprint(latestLocal) !== snapshotFingerprint(local)) {
        local = latestLocal;
        decision = decideSync(local, remote, base);
        if (decision.kind !== "apply") {
          if (decision.kind === "idle") {
            writeBase(local);
            publishNotice(null);
            return wroteLocal ? "updated" : "idle";
          }
          publishNotice(OFFLINE_NOTICE);
          return wroteLocal ? "updated" : "offline";
        }
      }
      if (decision.writeLocal) {
        await writeLocal(decision.merged);
        wroteLocal = true;
      }
    }

    if (decision.upload) {
      const payload = buildSyncBackup(decision.merged.sets, decision.merged.sessions, decision.merged.settings);
      const status = await putRemote(workerUrl(), payload, fetch, revision);
      if (status === 409) {
        continue;
      }
      if (status !== 200) {
        publishNotice(OFFLINE_NOTICE);
        return wroteLocal ? "updated" : "offline";
      }
    }

    writeBase(decision.merged);
    publishNotice(null);
    return wroteLocal ? "updated" : "idle";
  }

  publishNotice(CONFLICT_NOTICE);
  return wroteLocal ? "updated" : "offline";
}

let chain: Promise<SyncPhase> = Promise.resolve("idle");

export function syncNow(): Promise<SyncPhase> {
  const run = chain.then(syncBody, syncBody);
  chain = run.then(
    (phase) => phase,
    () => "offline" as SyncPhase,
  );
  return run;
}

let syncTimer = 0;

export function scheduleSync(): void {
  if (typeof window === "undefined") return;
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    void syncNow();
  }, 400);
}
