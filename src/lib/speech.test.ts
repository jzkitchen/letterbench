import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelSpeech, chooseVoice, speakWordByWord, splitSpeechWords, voiceNote, wordPauseMs } from "./speech";
import type { Prefs } from "./types";

function voice(name: string, lang: string, isDefault = false, localService = true): SpeechSynthesisVoice {
  return {
    name,
    lang,
    voiceURI: name,
    default: isDefault,
    localService,
  } as SpeechSynthesisVoice;
}

afterEach(() => {
  cancelSpeech();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const femaleUs: Prefs = { gender: "female", accent: "us", rate: 0.85 };
const maleUs: Prefs = { gender: "male", accent: "us", rate: 0.85 };

describe("voice choice", () => {
  it("prefers a matching accent and gender", () => {
    const choice = chooseVoice([voice("Daniel", "en-GB"), voice("Samantha", "en-US")], femaleUs);
    expect(choice.voice?.name).toBe("Samantha");
    expect(choice.pitched).toBe(false);
    expect(choice.accentFallback).toBe(false);
    expect(voiceNote(choice, true)).toBeNull();
  });

  it("pitches when only the other gender is available", () => {
    const choice = chooseVoice([voice("Samantha", "en-US")], maleUs);
    expect(choice.voice?.name).toBe("Samantha");
    expect(choice.pitched).toBe(true);
    expect(choice.pitch).toBe(0.9);
    expect(voiceNote(choice, true)).toMatch(/pitch is adjusted/);
  });

  it("prefers a named male voice over an older default", () => {
    const choice = chooseVoice([voice("Alex", "en-US"), voice("Aaron", "en-US")], maleUs);
    expect(choice.voice?.name).toBe("Aaron");
    expect(choice.pitched).toBe(false);
  });

  it("raises the pitch of an older male voice that is still the best match", () => {
    const choice = chooseVoice([voice("Alex", "en-US")], maleUs);
    expect(choice.voice?.name).toBe("Alex");
    expect(choice.pitch).toBe(1.16);
    expect(choice.pitched).toBe(false);
  });

  it("says when the browser has no voices", () => {
    const choice = chooseVoice([], femaleUs);
    expect(choice.voice).toBeNull();
    expect(voiceNote(choice, false)).toMatch(/no speech voice/);
  });

  it("prefers a local voice over a remote voice when accent and gender match", () => {
    const choice = chooseVoice(
      [voice("Google US English", "en-US", true, false), voice("Samantha", "en-US", false, true)],
      femaleUs,
    );
    expect(choice.voice?.name).toBe("Samantha");
  });
});

describe("word-by-word speech", () => {
  it("splits sentences cleanly while preserving contractions and hyphens", () => {
    expect(splitSpeechWords("I don't like ice-cream, really!")).toEqual([
      "I",
      "don't",
      "like",
      "ice-cream",
      "really",
    ]);
    expect(splitSpeechWords("apple")).toEqual(["apple"]);
  });

  it("scales pause duration inversely with speech rate", () => {
    expect(wordPauseMs(0.4)).toBeGreaterThan(wordPauseMs(0.85));
    expect(wordPauseMs(0.85)).toBeGreaterThan(wordPauseMs(1.3));
  });

  it("speaks words sequentially with pauses and stops on cancelSpeech", () => {
    vi.useFakeTimers();
    const spoken: Array<{ text: string; rate: number; onend: (() => void) | null; onerror: (() => void) | null }> = [];
    const cancel = vi.fn();

    class FakeUtterance {
      text: string;
      lang = "";
      rate = 1;
      pitch = 1;
      volume = 1;
      voice: SpeechSynthesisVoice | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      speechSynthesis: {
        cancel,
        speak: (utterance: FakeUtterance) => {
          spoken.push(utterance);
        },
      },
    });

    speakWordByWord("I like books.", { gender: "female", accent: "us", rate: 0.4 }, [voice("Samantha", "en-US")]);
    vi.advanceTimersByTime(60);
    expect(spoken.map((u) => u.text)).toEqual(["I"]);
    expect(spoken[0]?.rate).toBe(0.4);

    // Trigger end of first word; second word waits for pauseMs.
    spoken[0]?.onend?.();
    vi.advanceTimersByTime(wordPauseMs(0.4) - 10);
    expect(spoken).toHaveLength(1);
    vi.advanceTimersByTime(10);
    expect(spoken.map((u) => u.text)).toEqual(["I", "like"]);

    // Cancelling prevents the third word from playing.
    spoken[1]?.onend?.();
    cancelSpeech();
    vi.advanceTimersByTime(2000);
    expect(spoken.map((u) => u.text)).toEqual(["I", "like"]);
    expect(cancel).toHaveBeenCalled();
  });
});
