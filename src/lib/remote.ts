import { parseBackup, type BackupFile } from "./backup";
import { DEFAULT_PREFS } from "./prefs";

export type RemoteSnapshot = {
  backup: BackupFile;
  revision: string | null;
};

export async function fetchRemoteSnapshot(url: string, fetcher: typeof fetch = fetch): Promise<RemoteSnapshot | null> {
  try {
    const response = await fetcher(url, { method: "GET", cache: "no-store" });
    if (!response.ok) return null;
    const backup = readRemoteBackup(await response.json());
    if (!backup) return null;
    const revision = response.headers.get("etag");
    return { backup, revision };
  } catch {
    return null;
  }
}

export async function fetchRemote(url: string, fetcher: typeof fetch = fetch): Promise<BackupFile | null> {
  const snapshot = await fetchRemoteSnapshot(url, fetcher);
  return snapshot?.backup ?? null;
}

export function readRemoteBackup(input: unknown): BackupFile | null {
  if (!input || typeof input !== "object") return null;
  try {
    const plan = parseBackup(input);
    const exportedAt = typeof (input as { exportedAt?: unknown }).exportedAt === "string" ? (input as { exportedAt: string }).exportedAt : "";
    return {
      version: 1,
      app: "letterbench",
      exportedAt,
      settings: plan.settings ?? DEFAULT_PREFS,
      sets: plan.replaceSets ? plan.sets : [],
      sessions: plan.replaceSessions ? plan.sessions : [],
      results: plan.sessions.filter((session) => session.finishedAt),
    };
  } catch {
    return null;
  }
}

export async function putRemote(
  url: string,
  backup: BackupFile,
  fetcher: typeof fetch = fetch,
  expectedRevision?: string | null,
): Promise<number> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (expectedRevision) headers["if-match"] = expectedRevision;
  try {
    const response = await fetcher(url, {
      method: "PUT",
      headers,
      body: JSON.stringify(backup),
    });
    return response.status;
  } catch {
    return 0;
  }
}
