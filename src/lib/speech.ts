import type { Accent, Gender, Prefs } from "./types";

const FEMALE_NAMES = [
  "samantha",
  "karen",
  "victoria",
  "allison",
  "ava",
  "susan",
  "zira",
  "aria",
  "jenny",
  "michelle",
  "kate",
  "serena",
  "martha",
  "fiona",
  "hazel",
  "moira",
  "tessa",
  "veena",
  "nicky",
  "lisa",
  "zoe",
  "sara",
  "libby",
  "sonia",
  "emma",
  "amy",
  "joanna",
  "salli",
  "kimberly",
  "kendra",
  "ivy",
  "ruth",
  "nicole",
  "linda",
  "heather",
  "alice",
  "clara",
  "emily",
  "lily",
  "nora",
  "eva",
  "mia",
  "sophie",
  "olivia",
  "allison",
];

const MALE_NAMES = [
  "alex",
  "daniel",
  "oliver",
  "arthur",
  "george",
  "ryan",
  "fred",
  "tom",
  "david",
  "mark",
  "aaron",
  "guy",
  "rishi",
  "brian",
  "matthew",
  "justin",
  "joey",
  "stephen",
  "russell",
  "geraint",
  "james",
  "thomas",
  "william",
  "nathan",
  "christopher",
  "eric",
  "bruce",
  "ralph",
  "albert",
];

const PREFERRED_MALE = [
  "aaron",
  "tom",
  "evan",
  "reed",
  "nathan",
  "noah",
  "guy",
  "mark",
  "ryan",
  "justin",
  "joey",
  "andrew",
  "christopher",
  "eric",
  "brian",
  "william",
  "oliver",
  "james",
];

const OLD_MALE = ["alex", "david", "fred", "ralph", "albert"];

export type VoiceChoice = {
  voice: SpeechSynthesisVoice | null;
  pitched: boolean;
  accentFallback: boolean;
  pitch: number;
  skippedOld: boolean;
};

function hasWord(haystack: string, word: string): boolean {
  return new RegExp(`\\b${word}\\b`, "i").test(haystack);
}

function voiceLabel(voice: SpeechSynthesisVoice): string {
  return `${voice.name} ${voice.voiceURI ?? ""}`.toLowerCase();
}

function matchesAny(voice: SpeechSynthesisVoice, names: string[]): boolean {
  const label = voiceLabel(voice);
  return names.some((name) => hasWord(label, name));
}

export function inferGender(label: string): Gender | null {
  const lower = label.toLowerCase();
  if (lower.includes("female")) return "female";
  if (/\bmale\b/.test(lower)) return "male";
  if (FEMALE_NAMES.some((name) => hasWord(lower, name))) return "female";
  if (MALE_NAMES.some((name) => hasWord(lower, name))) return "male";
  if (/google us english/.test(lower)) return "female";
  return null;
}

function normalizeLang(lang: string): string {
  return lang.toLowerCase().replaceAll("_", "-");
}

function accentLang(accent: Accent): string {
  return accent === "uk" ? "en-gb" : "en-us";
}

function langMatchesAccent(lang: string, accent: Accent): boolean {
  const normalized = normalizeLang(lang);
  if (accent === "uk") return normalized.startsWith("en-gb") || normalized.includes("-gb");
  return normalized.startsWith("en-us") || normalized.includes("-us");
}

function scoreVoice(voice: SpeechSynthesisVoice, gender: Gender, accent: Accent): number {
  const lang = normalizeLang(voice.lang);
  let score = 0;
  if (langMatchesAccent(lang, accent) || lang.startsWith(accentLang(accent))) score += 60;
  else if (lang.startsWith("en")) score += 12;
  else score -= 50;
  const heard = inferGender(`${voice.name} ${voice.voiceURI ?? ""}`);
  if (heard === gender) score += 40;
  else if (heard && heard !== gender) score -= 35;
  if (gender === "male" && matchesAny(voice, PREFERRED_MALE)) score += 24;
  if (gender === "male" && matchesAny(voice, OLD_MALE)) score -= 80;
  if (voice.localService) score += 8;
  if (voice.default) score += 1;
  return score;
}

function pitchFor(voice: SpeechSynthesisVoice | null, gender: Gender, pitched: boolean): number {
  if (pitched) return gender === "male" ? 0.9 : 1.12;
  if (voice && gender === "male" && matchesAny(voice, OLD_MALE)) return 1.16;
  return 1;
}

export function chooseVoice(voices: SpeechSynthesisVoice[], prefs: Prefs): VoiceChoice {
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const voice of voices) {
    const score = scoreVoice(voice, prefs.gender, prefs.accent);
    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }
  if (!best || bestScore < 10) {
    return {
      voice: null,
      pitched: true,
      accentFallback: true,
      pitch: pitchFor(null, prefs.gender, true),
      skippedOld: false,
    };
  }
  const pitched = inferGender(`${best.name} ${best.voiceURI ?? ""}`) !== prefs.gender;
  const skippedOld =
    prefs.gender === "male" &&
    pitched &&
    voices.some((voice) => matchesAny(voice, OLD_MALE) && langMatchesAccent(voice.lang, prefs.accent));
  return {
    voice: best,
    pitched,
    accentFallback: !langMatchesAccent(best.lang, prefs.accent),
    pitch: pitchFor(best, prefs.gender, pitched),
    skippedOld,
  };
}

export function voiceNote(choice: VoiceChoice, hasVoices: boolean): string | null {
  if (!hasVoices) return "This browser has no speech voice. Try Chrome or Safari.";
  if (choice.accentFallback) {
    return "No voice for that accent is installed here, so the closest English voice is used.";
  }
  if (choice.pitched && !choice.skippedOld) {
    return "No separate male and female voice for that accent, so the pitch is adjusted.";
  }
  return null;
}

export function splitSpeechWords(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, ""))
    .filter((token) => token.length > 0);
}

export function wordPauseMs(rate: number): number {
  const clamped = Number.isFinite(rate) ? Math.min(1.3, Math.max(0.4, rate)) : 0.85;
  return Math.round(800 + (1.3 - clamped) * 700);
}

export type WordPlaybackStatus =
  | { kind: "idle" }
  | { kind: "playing"; index: number; total: number }
  | { kind: "paused"; nextIndex: number; total: number };

type WordPlaybackSession = {
  words: string[];
  prefs: Prefs;
  voices: SpeechSynthesisVoice[];
  currentIndex: number;
  nextIndex: number;
  isSpeaking: boolean;
  paused: boolean;
  onStatus?: (status: WordPlaybackStatus) => void;
};

let speakToken = 0;
let activeTimer: number | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;
let wordSession: WordPlaybackSession | null = null;

function clearActivePlayback(): void {
  if (activeTimer != null) {
    window.clearTimeout(activeTimer);
    activeTimer = null;
  }
  if (activeUtterance) {
    activeUtterance.onend = null;
    activeUtterance.onerror = null;
    activeUtterance = null;
  }
}

function clearWordSession(): void {
  const prev = wordSession;
  wordSession = null;
  prev?.onStatus?.({ kind: "idle" });
}

export function cancelSpeech(): void {
  speakToken += 1;
  if (typeof window === "undefined") {
    wordSession = null;
    return;
  }
  clearActivePlayback();
  clearWordSession();
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}

function buildUtterance(
  text: string,
  prefs: Prefs,
  voices: SpeechSynthesisVoice[],
  choice: VoiceChoice,
): SpeechSynthesisUtterance {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = prefs.accent === "uk" ? "en-GB" : "en-US";
  utterance.rate = prefs.rate;
  utterance.pitch = choice.pitch;
  utterance.volume = 1;
  if (choice.voice) {
    const live = voices.find(
      (voice) => voice.name === choice.voice?.name && voice.voiceURI === choice.voice?.voiceURI,
    );
    if (live) utterance.voice = live;
  }
  return utterance;
}

export function speak(text: string, prefs: Prefs, voices: SpeechSynthesisVoice[] = []): void {
  if (typeof window === "undefined" || !window.speechSynthesis) return;
  const synth = window.speechSynthesis;
  cancelSpeech();
  const token = speakToken;
  const choice = chooseVoice(voices, prefs);
  activeTimer = window.setTimeout(() => {
    activeTimer = null;
    if (token !== speakToken) return;
    const utterance = buildUtterance(text, prefs, voices, choice);
    activeUtterance = utterance;
    utterance.onend = () => {
      if (token === speakToken) activeUtterance = null;
    };
    utterance.onerror = () => {
      if (token === speakToken) activeUtterance = null;
    };
    synth.speak(utterance);
  }, 60);
}

function playWordAt(index: number, token: number): void {
  activeTimer = null;
  const session = wordSession;
  if (
    !session ||
    session.paused ||
    token !== speakToken ||
    index >= session.words.length ||
    typeof window === "undefined" ||
    !window.speechSynthesis
  ) {
    activeUtterance = null;
    if (session && !session.paused && index >= session.words.length) clearWordSession();
    return;
  }

  const synth = window.speechSynthesis;
  const word = session.words[index] ?? "";
  const choice = chooseVoice(session.voices, session.prefs);
  const pauseMs = wordPauseMs(session.prefs.rate);

  session.currentIndex = index;
  session.nextIndex = index;
  session.isSpeaking = true;
  session.onStatus?.({ kind: "playing", index, total: session.words.length });

  const utterance = buildUtterance(word, session.prefs, session.voices, choice);
  // Keep a module-level reference so Safari does not garbage-collect the utterance before onend fires.
  activeUtterance = utterance;
  utterance.onend = () => {
    if (token !== speakToken || wordSession !== session || session.paused) return;
    activeUtterance = null;
    session.isSpeaking = false;
    if (index + 1 < session.words.length) {
      session.nextIndex = index + 1;
      activeTimer = window.setTimeout(() => playWordAt(index + 1, token), pauseMs);
    } else {
      clearWordSession();
    }
  };
  utterance.onerror = () => {
    if (token !== speakToken || wordSession !== session) return;
    activeUtterance = null;
    session.isSpeaking = false;
    clearWordSession();
  };
  synth.speak(utterance);
}

export function speakWordByWord(
  text: string,
  prefs: Prefs,
  voices: SpeechSynthesisVoice[] = [],
  onStatus?: (status: WordPlaybackStatus) => void,
): void {
  const words = splitSpeechWords(text);
  if (words.length <= 1) {
    speak(text, prefs, voices);
    return;
  }
  if (typeof window === "undefined" || !window.speechSynthesis) return;
  cancelSpeech();
  const token = speakToken;
  wordSession = {
    words,
    prefs,
    voices,
    currentIndex: 0,
    nextIndex: 0,
    isSpeaking: false,
    paused: false,
    onStatus,
  };
  activeTimer = window.setTimeout(() => playWordAt(0, token), 60);
}

export function pauseWordByWord(): void {
  const session = wordSession;
  if (!session || session.paused || typeof window === "undefined") return;
  const resumeIndex = session.isSpeaking ? session.currentIndex : session.currentIndex + 1;
  if (resumeIndex >= session.words.length) {
    cancelSpeech();
    return;
  }
  speakToken += 1;
  clearActivePlayback();
  session.isSpeaking = false;
  session.paused = true;
  session.nextIndex = resumeIndex;
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  session.onStatus?.({ kind: "paused", nextIndex: resumeIndex, total: session.words.length });
}

export function resumeWordByWord(prefs?: Prefs, voices?: SpeechSynthesisVoice[]): void {
  const session = wordSession;
  if (!session || !session.paused || typeof window === "undefined" || !window.speechSynthesis) return;
  if (prefs) session.prefs = prefs;
  if (voices) session.voices = voices;
  session.paused = false;
  const token = ++speakToken;
  const index = session.nextIndex;
  activeTimer = window.setTimeout(() => playWordAt(index, token), 60);
}
