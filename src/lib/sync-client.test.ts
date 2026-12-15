import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSyncBackup } from "./backup";
import { repo, resetRepoForTests } from "./db";
import { DEFAULT_PREFS } from "./prefs";
import { SYNC_BASE_KEY, syncNow } from "./sync-client";
import type { DictationSet } from "./types";

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  throwOnSet = false;

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error("QuotaExceededError");
    this.map.set(key, value);
  }
}

function makeSet(id: string, body: string, updatedAt: string): DictationSet {
  return {
    id,
    title: id,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt,
    items: [{ id: `${id}-item`, body }],
  };
}

let localStore: MemoryStorage;
let sessionStore: MemoryStorage;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetRepoForTests();
  localStore = new MemoryStorage();
  sessionStore = new MemoryStorage();
  vi.stubGlobal("localStorage", localStore);
  vi.stubGlobal("sessionStorage", sessionStore);
  vi.stubGlobal("window", { dispatchEvent: () => true, clearTimeout, setTimeout });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("syncNow client safety", () => {
  it("retries automatically on 409 conflict and merges both devices' sets", async () => {
    const store = await repo();
    const localSet = makeSet("local-set", "apple", "2026-12-15T10:00:00.000Z");
    const remoteSet1 = makeSet("remote-1", "banana", "2026-12-15T09:00:00.000Z");
    const remoteSet2 = makeSet("remote-2", "cherry", "2026-12-15T10:01:00.000Z");
    await store.saveSet(localSet);

    let remoteSets = [remoteSet1];
    let remoteRev = '"rev-1"';
    let putCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "PUT") {
          putCalls += 1;
          const ifMatch = new Headers(init.headers).get("if-match");
          if (putCalls === 1) {
            expect(ifMatch).toBe('"rev-1"');
            remoteSets = [remoteSet1, remoteSet2];
            remoteRev = '"rev-2"';
            return new Response(JSON.stringify({ code: "conflict" }), {
              status: 409,
              headers: { "content-type": "application/json", etag: remoteRev },
            });
          }
          expect(ifMatch).toBe('"rev-2"');
          const parsed = JSON.parse(String(init.body)) as { sets: DictationSet[]; results: unknown[] };
          expect(parsed.results).toEqual([]);
          remoteSets = parsed.sets;
          remoteRev = '"rev-3"';
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json", etag: remoteRev },
          });
        }
        const payload = buildSyncBackup(remoteSets, [], DEFAULT_PREFS, new Date("2026-12-15T10:01:00.000Z"));
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json", etag: remoteRev },
        });
      }),
    );

    const phase = await syncNow();
    expect(phase).toBe("updated");
    expect(putCalls).toBe(2);
    expect(remoteSets.map((item) => item.id).sort()).toEqual(["local-set", "remote-1", "remote-2"]);
    expect((await store.loadSets()).map((item) => item.id).sort()).toEqual(["local-set", "remote-1", "remote-2"]);
  });

  it("still completes sync when localStorage quota is full", async () => {
    const store = await repo();
    const remoteSet = makeSet("remote-1", "banana", "2026-12-15T09:00:00.000Z");
    localStore.throwOnSet = true;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const payload = buildSyncBackup([remoteSet], [], DEFAULT_PREFS, new Date("2026-12-15T09:00:00.000Z"));
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"rev-1"' },
        });
      }),
    );

    const phase = await syncNow();
    expect(phase).toBe("updated");
    expect((await store.loadSets()).map((item) => item.id)).toEqual(["remote-1"]);
    expect(localStore.getItem(SYNC_BASE_KEY)).toBeNull();
  });
});
