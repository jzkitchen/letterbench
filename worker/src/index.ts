export const KV_KEY = "store";
export const PREV_BACKUP_KEY = "backup:prev";
export const DAILY_BACKUP_PREFIX = "backup:";
export const DAILY_BACKUP_TTL_SECONDS = 30 * 24 * 60 * 60;
export const EMPTY_REVISION = '"empty"';

const MAX_BYTES = 2_000_000;
const PAGES_ORIGIN = "https://jzkitchen.github.io";

export interface KvPutOptions {
  expirationTtl?: number;
}

export interface KvStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: KvPutOptions): Promise<void>;
}

export interface Env {
  STORE: KvStore;
}

type StorePayload = Record<string, unknown> & {
  version: 1;
  app: "letterbench";
  sets?: unknown[];
  sessions?: unknown[];
  results?: unknown[];
};

const EMPTY_STORE = {
  version: 1,
  app: "letterbench",
  exportedAt: "",
  settings: { gender: "female", accent: "us", rate: 0.85 },
  sets: [],
  sessions: [],
  results: [],
};

function allowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  if (origin === PAGES_ORIGIN) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return null;
}

function corsHeaders(origin: string | null): Headers {
  const headers = new Headers();
  headers.set("vary", "Origin");
  const allow = allowedOrigin(origin);
  if (allow) {
    headers.set("access-control-allow-origin", allow);
    headers.set("access-control-allow-methods", "GET, PUT, OPTIONS");
    headers.set("access-control-allow-headers", "Content-Type, If-Match");
    headers.set("access-control-expose-headers", "ETag");
    headers.set("access-control-max-age", "86400");
  }
  return headers;
}

function json(body: unknown, status: number, origin: string | null, etag?: string): Response {
  const headers = corsHeaders(origin);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  if (etag) headers.set("etag", etag);
  return new Response(JSON.stringify(body), { status, headers });
}

function isStorePayload(value: unknown): value is StorePayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || record.app !== "letterbench") return false;
  if ("sets" in record && !Array.isArray(record.sets)) return false;
  if ("sessions" in record && !Array.isArray(record.sessions)) return false;
  if ("results" in record && !Array.isArray(record.results)) return false;
  return true;
}

function normalizeEtag(value: string): string {
  return value.trim().replace(/^W\//i, "").replace(/^"+|"+$/g, "");
}

export async function revisionOf(raw: string): Promise<string> {
  const bytes = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
  return `"${hex}"`;
}

function countSets(payload: StorePayload): number {
  return Array.isArray(payload.sets) ? payload.sets.length : 0;
}

function countFinishedSessions(payload: StorePayload): number {
  const seen = new Set<string>();
  let anonymous = 0;
  const add = (entry: unknown, requireFinishedFlag: boolean) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
    const record = entry as Record<string, unknown>;
    const finished =
      typeof record.finishedAt === "string" ||
      record.finished === true ||
      record.status === "finished" ||
      !requireFinishedFlag;
    if (!finished) return;
    if (typeof record.id === "string" && record.id) seen.add(record.id);
    else anonymous += 1;
  };
  if (Array.isArray(payload.sessions)) {
    for (const entry of payload.sessions) add(entry, true);
  }
  if (Array.isArray(payload.results)) {
    for (const entry of payload.results) add(entry, false);
  }
  return seen.size + anonymous;
}

function checkSafetyGuard(existing: StorePayload, incoming: StorePayload): { code: string; error: string } | null {
  const prevSets = countSets(existing);
  const nextSets = countSets(incoming);
  if (prevSets >= 2 && nextSets === 0) {
    return { code: "wipe_blocked", error: "Blocked an unexpected wipe of all sets." };
  }
  if (prevSets >= 4 && nextSets <= Math.floor(prevSets / 2)) {
    return { code: "shrink_blocked", error: "Blocked an unexpected drop in sets." };
  }
  const prevFinished = countFinishedSessions(existing);
  const nextFinished = countFinishedSessions(incoming);
  if (prevFinished >= 5 && nextFinished <= Math.floor(prevFinished / 2)) {
    return { code: "shrink_blocked", error: "Blocked an unexpected drop in practice records." };
  }
  return null;
}

function parseStoredPayload(raw: string | null): StorePayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isStorePayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function saveSnapshots(store: KvStore, previousRaw: string, now: Date): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  const dailyKey = `${DAILY_BACKUP_PREFIX}${day}`;
  try {
    const existingDaily = await store.get(dailyKey);
    const writes: Promise<void>[] = [store.put(PREV_BACKUP_KEY, previousRaw)];
    if (!existingDaily) {
      writes.push(store.put(dailyKey, previousRaw, { expirationTtl: DAILY_BACKUP_TTL_SECONDS }));
    }
    await Promise.all(writes);
  } catch (error) {
    console.error("letterbench snapshot failed", error);
  }
}

export async function handleRequest(
  request: Request,
  env: Env,
  now: () => Date = () => new Date(),
): Promise<Response> {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  if (url.pathname !== "/" && url.pathname !== "/store") {
    return json({ error: "Not found." }, 404, origin);
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (request.method === "GET") {
    const stored = await env.STORE.get(KV_KEY);
    if (!stored) return json(EMPTY_STORE, 200, origin, EMPTY_REVISION);
    try {
      const parsed = JSON.parse(stored) as unknown;
      const revision = await revisionOf(stored);
      return json(parsed, 200, origin, revision);
    } catch {
      return json(EMPTY_STORE, 200, origin, EMPTY_REVISION);
    }
  }
  if (request.method !== "PUT") return json({ error: "Method not allowed." }, 405, origin);

  const raw = await request.text();
  if (raw.length > MAX_BYTES) return json({ error: "That backup is too large." }, 413, origin);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return json({ error: "This file is not valid JSON." }, 400, origin);
  }
  if (!isStorePayload(parsed)) return json({ error: "This file is not a Letterbench backup." }, 400, origin);

  const stored = await env.STORE.get(KV_KEY);
  const existingPayload = parseStoredPayload(stored);
  const currentRevision = stored && existingPayload ? await revisionOf(stored) : EMPTY_REVISION;

  const ifMatch = request.headers.get("if-match")?.trim();
  if (ifMatch && ifMatch !== "*" && normalizeEtag(ifMatch) !== normalizeEtag(currentRevision)) {
    return json(
      { error: "The online store changed on another device.", code: "conflict", revision: currentRevision },
      409,
      origin,
      currentRevision,
    );
  }

  if (existingPayload) {
    const blocked = checkSafetyGuard(existingPayload, parsed);
    if (blocked) {
      return json({ error: blocked.error, code: blocked.code, revision: currentRevision }, 409, origin, currentRevision);
    }
  }

  const serialized = JSON.stringify(parsed);
  if (stored && existingPayload && stored !== serialized && (countSets(existingPayload) > 0 || countFinishedSessions(existingPayload) > 0)) {
    await saveSnapshots(env.STORE, stored, now());
  }

  await env.STORE.put(KV_KEY, serialized);
  const nextRevision = await revisionOf(serialized);
  return json({ ok: true, revision: nextRevision }, 200, origin, nextRevision);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
