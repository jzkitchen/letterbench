import { describe, expect, it } from "vitest";
import { applyAttempt, createSession, summarize } from "./sessions";
import type { DictationSet, Prefs } from "./types";

const prefs: Prefs = { gender: "female", accent: "us", rate: 0.85 };

const set: DictationSet = {
  id: "set-1",
  title: "Week",
  createdAt: "2026-11-25T09:00:00.000Z",
  updatedAt: "2026-11-25T09:00:00.000Z",
  items: [
    { id: "a", body: "apple" },
    { id: "b", body: "because" },
  ],
};

describe("sessions", () => {
  it("shuffles selected lines by default and scores them", () => {
    const session = createSession(set, ["b", "a"], prefs, new Date("2026-11-25T09:01:00.000Z"), () => 0);
    expect(session.items.map((item) => item.prompt)).toEqual(["because", "apple"]);
    expect(session.items.map((item) => item.position)).toEqual([0, 1]);
    const first = applyAttempt(
      session,
      { position: 0, letters: "because", durationMs: 1200 },
      new Date("2026-11-25T09:02:00.000Z"),
    );
    expect(first.result).toMatchObject({ ok: true, correct: true, finished: false, attempts: null });
    const second = applyAttempt(
      first.session,
      { position: 1, letters: "aple", durationMs: 3400 },
      new Date("2026-11-25T09:03:00.000Z"),
    );
    expect(second.result).toMatchObject({ ok: true, correct: false, finished: true });
    expect(second.session.finishedAt).toBe("2026-11-25T09:03:00.000Z");
    if (second.result.ok) expect(second.result.attempts).toHaveLength(2);
  });

  it("summarizes in-progress work, last scores, and all finished results", () => {
    const session = createSession(set, ["a", "b"], prefs, new Date("2026-11-25T09:01:00.000Z"), () => 0.99);
    const done = applyAttempt(
      applyAttempt(session, { position: 0, letters: "apple", durationMs: 1000 }).session,
      { position: 1, letters: "because", durationMs: 2000 },
    ).session;
    const open = createSession(set, ["a"], prefs, new Date("2026-11-25T10:00:00.000Z"));
    const home = summarize([set], [done, open]);
    expect(home.inProgress.map((item) => item.id)).toEqual([open.id]);
    expect(home.collections[0]).toMatchObject({ lastCorrect: 2, lastTotal: 2, itemCount: 2 });
    expect(home.recent[0]).toMatchObject({ correctCount: 2, itemCount: 2, totalMs: 3000 });
  });

  it("returns more than 20 finished results sorted newest first", () => {
    const finished = Array.from({ length: 25 }, (_, index) => {
      const minute = String(index).padStart(2, "0");
      const created = new Date(`2026-11-25T09:${minute}:00.000Z`);
      const session = createSession(set, ["a"], prefs, created);
      return applyAttempt(
        session,
        { position: 0, letters: "apple", durationMs: 1000 },
        new Date(`2026-11-25T09:${minute}:30.000Z`),
      ).session;
    });
    const home = summarize([set], finished);
    expect(home.recent).toHaveLength(25);
    expect(home.recent[0]?.finishedAt).toBe("2026-11-25T09:24:30.000Z");
    expect(home.recent[24]?.finishedAt).toBe("2026-11-25T09:00:30.000Z");
  });

  it("lists sets newest first, using createdAt when updatedAt matches", () => {
    const editedLater = {
      ...set,
      id: "edited",
      title: "Edited",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-25T12:00:00.000Z",
    };
    const createdSameDay = {
      ...set,
      id: "same-day",
      title: "Same day",
      createdAt: "2026-11-20T08:00:00.000Z",
      updatedAt: "2026-11-20T08:00:00.000Z",
    };
    const createdEarlierSameUpdate = {
      ...set,
      id: "earlier",
      title: "Earlier",
      createdAt: "2026-11-10T08:00:00.000Z",
      updatedAt: "2026-11-20T08:00:00.000Z",
    };
    const home = summarize([createdEarlierSameUpdate, createdSameDay, editedLater], []);
    expect(home.collections.map((item) => item.id)).toEqual(["edited", "same-day", "earlier"]);
  });
});
