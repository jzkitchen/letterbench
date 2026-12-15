import { describe, expect, it } from "vitest";
import {
  DAILY_BACKUP_TTL_SECONDS,
  EMPTY_REVISION,
  PREV_BACKUP_KEY,
  handleRequest,
  type Env,
  type KvPutOptions,
  type KvStore,
} from "./index";

class MemoryKv implements KvStore {
  readonly values = new Map<string, string>();
  readonly options = new Map<string, KvPutOptions | undefined>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async put(key: string, value: string, opts?: KvPutOptions): Promise<void> {
    this.values.set(key, value);
    this.options.set(key, opts);
  }
}

const url = "https://letterbench-api.eyeshadow-lee.workers.dev/store";

function env(): { env: Env; kv: MemoryKv } {
  const kv = new MemoryKv();
  return { env: { STORE: kv }, kv };
}

function makeSets(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `set-${index + 1}`,
    title: `Chapter ${index + 1}`,
    createdAt: "2026-11-25T09:00:00.000Z",
    updatedAt: "2026-11-25T09:00:00.000Z",
    items: [{ id: `item-${index + 1}`, body: "apple" }],
  }));
}

function makeFinishedSessions(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `session-${index + 1}`,
    setId: "set-1",
    title: "Chapter 1",
    createdAt: "2026-11-25T09:00:00.000Z",
    updatedAt: "2026-11-25T09:05:00.000Z",
    finishedAt: "2026-11-25T09:05:00.000Z",
    items: [{ position: 0, itemId: "item-1", prompt: "apple" }],
    attempts: [],
  }));
}

const payload = {
  version: 1,
  app: "letterbench",
  exportedAt: "2026-11-25T09:29:00.000Z",
  settings: { gender: "female", accent: "us", rate: 0.85 },
  sets: [{ id: "set-1", title: "Week", createdAt: "2026-11-25T09:00:00.000Z", updatedAt: "2026-11-25T09:00:00.000Z", items: [] }],
  sessions: [],
  results: [],
};

describe("letterbench worker", () => {
  it("serves a public empty store with ETag and allows the Pages origin", async () => {
    const response = await handleRequest(
      new Request(url, { headers: { origin: "https://jzkitchen.github.io" } }),
      env().env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://jzkitchen.github.io");
    expect(response.headers.get("access-control-expose-headers")).toContain("ETag");
    expect(response.headers.get("etag")).toBe(EMPTY_REVISION);
    const body = (await response.json()) as { sets: unknown[]; exportedAt: string };
    expect(body.sets).toEqual([]);
    expect(body.exportedAt).toBe("");
  });

  it("accepts a public write with no password and serves it back with an ETag", async () => {
    const { env: store } = env();
    const accepted = await handleRequest(
      new Request(url, {
        method: "PUT",
        body: JSON.stringify(payload),
        headers: { "content-type": "application/json", origin: "https://jzkitchen.github.io" },
      }),
      store,
    );
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("access-control-allow-origin")).toBe("https://jzkitchen.github.io");
    const putEtag = accepted.headers.get("etag");
    expect(putEtag).toBeTruthy();

    const read = await handleRequest(new Request(url), store);
    expect(read.headers.get("etag")).toBe(putEtag);
    const body = (await read.json()) as { sets: { title: string }[] };
    expect(body.sets[0]?.title).toBe("Week");
  });

  it("answers the Pages preflight including If-Match", async () => {
    const response = await handleRequest(
      new Request(url, {
        method: "OPTIONS",
        headers: { origin: "https://jzkitchen.github.io", "access-control-request-headers": "content-type, if-match" },
      }),
      env().env,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://jzkitchen.github.io");
    const allowed = response.headers.get("access-control-allow-headers")?.toLowerCase() ?? "";
    expect(allowed).toContain("content-type");
    expect(allowed).toContain("if-match");
  });

  it("saves backup:prev and a 30-day daily snapshot before overwriting existing data", async () => {
    const { env: store, kv } = env();
    const day1 = () => new Date("2026-12-15T10:00:00.000Z");
    const initial = { ...payload, sets: makeSets(2) };
    await handleRequest(new Request(url, { method: "PUT", body: JSON.stringify(initial) }), store, day1);
    expect(kv.values.has(PREV_BACKUP_KEY)).toBe(false);

    const updated = { ...payload, exportedAt: "2026-12-15T10:05:00.000Z", sets: makeSets(3) };
    const second = await handleRequest(new Request(url, { method: "PUT", body: JSON.stringify(updated) }), store, day1);
    expect(second.status).toBe(200);
    expect(kv.values.get(PREV_BACKUP_KEY)).toBe(JSON.stringify(initial));
    expect(kv.values.get("backup:2026-12-15")).toBe(JSON.stringify(initial));
    expect(kv.options.get("backup:2026-12-15")).toEqual({ expirationTtl: DAILY_BACKUP_TTL_SECONDS });

    // A second write on the same day updates backup:prev but keeps the first daily snapshot intact.
    const thirdPayload = { ...payload, exportedAt: "2026-12-15T10:10:00.000Z", sets: makeSets(4) };
    await handleRequest(new Request(url, { method: "PUT", body: JSON.stringify(thirdPayload) }), store, day1);
    expect(kv.values.get(PREV_BACKUP_KEY)).toBe(JSON.stringify(updated));
    expect(kv.values.get("backup:2026-12-15")).toBe(JSON.stringify(initial));
  });

  it("rejects stale If-Match writes with 409 Conflict", async () => {
    const { env: store } = env();
    const first = await handleRequest(
      new Request(url, { method: "PUT", body: JSON.stringify({ ...payload, sets: makeSets(2) }) }),
      store,
    );
    const rev1 = first.headers.get("etag") ?? "";
    const second = await handleRequest(
      new Request(url, {
        method: "PUT",
        headers: { "if-match": rev1 },
        body: JSON.stringify({ ...payload, sets: makeSets(3) }),
      }),
      store,
    );
    expect(second.status).toBe(200);

    const stale = await handleRequest(
      new Request(url, {
        method: "PUT",
        headers: { "if-match": rev1 },
        body: JSON.stringify({ ...payload, sets: makeSets(4) }),
      }),
      store,
    );
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { code: string };
    expect(body.code).toBe("conflict");
  });

  it("blocks unexpected full wipes or large drops in sets and finished records", async () => {
    const { env: store } = env();
    const rich = {
      ...payload,
      sets: makeSets(6),
      sessions: makeFinishedSessions(10),
      results: makeFinishedSessions(10),
    };
    const seed = await handleRequest(new Request(url, { method: "PUT", body: JSON.stringify(rich) }), store);
    const etag = seed.headers.get("etag") ?? "";

    // Full wipe of sets is blocked.
    const wiped = await handleRequest(
      new Request(url, {
        method: "PUT",
        headers: { "if-match": etag },
        body: JSON.stringify({ ...rich, sets: [] }),
      }),
      store,
    );
    expect(wiped.status).toBe(409);

    // Dropping >50% of finished sessions is blocked.
    const droppedSessions = await handleRequest(
      new Request(url, {
        method: "PUT",
        headers: { "if-match": etag },
        body: JSON.stringify({ ...rich, sessions: makeFinishedSessions(3), results: [] }),
      }),
      store,
    );
    expect(droppedSessions.status).toBe(409);

    // Compacting results: [] while keeping all 10 finished sessions in sessions is allowed.
    const compacted = await handleRequest(
      new Request(url, {
        method: "PUT",
        headers: { "if-match": etag },
        body: JSON.stringify({ ...rich, results: [] }),
      }),
      store,
    );
    expect(compacted.status).toBe(200);

    // Deleting a single set (6 -> 5) is allowed.
    const nextEtag = compacted.headers.get("etag") ?? "";
    const normalDelete = await handleRequest(
      new Request(url, {
        method: "PUT",
        headers: { "if-match": nextEtag },
        body: JSON.stringify({ ...rich, sets: makeSets(5), results: [] }),
      }),
      store,
    );
    expect(normalDelete.status).toBe(200);
  });
});
