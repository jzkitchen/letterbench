import { describe, expect, it } from "vitest";
import { buildSyncBackup } from "./backup";
import { DEFAULT_PREFS } from "./prefs";
import { fetchRemoteSnapshot, putRemote } from "./remote";

describe("remote sync transport", () => {
  it("uploads the store with If-Match and without a password header", async () => {
    const backup = buildSyncBackup([], [], DEFAULT_PREFS, new Date("2026-11-25T09:00:00.000Z"));
    let passwordHeader: string | null = null;
    let ifMatchHeader: string | null = null;
    let body = "";
    const status = await putRemote(
      "https://letterbench-api.eyeshadow-lee.workers.dev/store",
      backup,
      async (_url, init) => {
        const headers = new Headers(init?.headers);
        passwordHeader = headers.get("x-family-password");
        ifMatchHeader = headers.get("if-match");
        body = String(init?.body ?? "");
        return new Response("{}", { status: 200 });
      },
      '"rev-123"',
    );
    expect(status).toBe(200);
    expect(passwordHeader).toBeNull();
    expect(ifMatchHeader).toBe('"rev-123"');
    expect(JSON.parse(body)).toMatchObject({ version: 1, app: "letterbench", results: [] });
  });

  it("reads ETag revision when fetching remote snapshot", async () => {
    const backup = buildSyncBackup([], [], DEFAULT_PREFS, new Date("2026-11-25T09:00:00.000Z"));
    const fetched = await fetchRemoteSnapshot(
      "https://letterbench-api.eyeshadow-lee.workers.dev/store",
      async () =>
        new Response(JSON.stringify(backup), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"abc123"' },
        }),
    );
    expect(fetched?.revision).toBe('"abc123"');
    expect(fetched?.backup.app).toBe("letterbench");
  });

  it("returns status 0 on network errors during upload", async () => {
    const backup = buildSyncBackup([], [], DEFAULT_PREFS, new Date("2026-11-25T09:00:00.000Z"));
    const status = await putRemote(
      "https://letterbench-api.eyeshadow-lee.workers.dev/store",
      backup,
      async () => {
        throw new Error("offline");
      },
    );
    expect(status).toBe(0);
  });
});