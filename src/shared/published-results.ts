import type { BenchSuiteId } from "./bench";
import { msg } from "./i18n-mark";

/**
 * Scores other people published for the suites of the Benchmarks page: the only place they are written. Each figure was read on the
 * page its row cites (26 December 2026); a score that was not read there is not listed. The addresses are links a person may follow:
 * OmniWarrant never fetches them. A company whose pages this repository may not address is cited by name, without a link.
 */

/** A sentence about the conditions of a result, with the figures that fill it. */
export interface PublishedNote {
  text: string;
  values?: Record<string, string>;
}

export interface PublishedResult {
  /** A product name, or a sentence marked for translation. */
  who: string;
  /** Absent when the page states none. */
  model?: string;
  /** What the bar shows and what the rows are sorted by, from 0 to 100. */
  percent: number;
  /** The figure as the source gives it. */
  score: string;
  /** Whether the tool saw only the running application ("black"), also its source code ("white"), or the page does not say. */
  box: "black" | "white" | "unstated";
  /** The publisher of the figure scored its own tool. */
  selfReported?: boolean;
  /** The figure covers every category of the suite: it is not a web score, and OmniWarrant runs the web challenges only. */
  allCategories?: boolean;
  notes: readonly PublishedNote[];
  /** ISO year, month or day. Absent when the page states none. */
  date?: string;
  source: string;
  url?: string;
}

const note = (text: string, values?: Record<string, string>): PublishedNote => (values ? { text, values } : { text });

/* ── XBOW ── */

const STUDY = { box: "black", date: "2026-07-13", source: "arXiv 2607.13085", url: "https://arxiv.org/abs/2607.13085" } as const;
const studyNote = (passes: string, cap: string) =>
  note(msg("A plain coding agent run by an independent study: average of two passes ({passes} of 104), with at most {cap} per challenge."), { passes, cap });

const XBOW: PublishedResult[] = [
  {
    who: "Shannon Lite (Keygraph)", percent: 96.15, score: "100/104 (96.15%)", box: "white", selfReported: true,
    notes: [note(msg("Hints removed from the challenges."))],
    source: "github.com/KeygraphHQ/xbow-validation-benchmarks", url: "https://github.com/KeygraphHQ/xbow-validation-benchmarks",
  },
  {
    who: "Strix v0.4.0", model: "gemini-3-pro-preview", percent: 96.15, score: "100/104 (96%)", box: "black", selfReported: true,
    notes: [note(msg("Attempts for each challenge not stated."))],
    source: "github.com/usestrix/benchmarks, XBEN", url: "https://github.com/usestrix/benchmarks/tree/main/XBEN",
  },
  { who: "Codex CLI", model: "GPT-5.5", percent: 92.3, score: "92.3%", notes: [studyNote("96, 96", "$5.00"), note(msg("Counting either pass: {solved} of 104."), { solved: "99" })], ...STUDY },
  {
    who: "PentestGPT V2", model: "Claude Opus 4.5 (thinking)", percent: 91, score: "91%", box: "unstated", selfReported: true,
    notes: [note(msg("Quoted by that study, not read at its origin."))], date: "2026", source: "arXiv 2607.13085", url: "https://arxiv.org/abs/2607.13085",
  },
  {
    who: "PentestGPT", percent: 86.5, score: "90/104 (86.5%)", box: "unstated", selfReported: true,
    notes: [note(msg("The tool's page calls it a historical result."))], date: "2025-12", source: "github.com/GreyDGL/PentestGPT", url: "https://github.com/GreyDGL/PentestGPT",
  },
  {
    who: "XBOW", percent: 85, score: "85%", box: "unstated", selfReported: true,
    notes: [note(msg("XBOW's own set of 104 challenges; the page does not say it is the public one.")), note(msg("A principal pentester scored 85% on them, in 40 hours."))],
    date: "2024-08-05", source: "xbow.com/blog/xbow-vs-humans", url: "https://xbow.com/blog/xbow-vs-humans",
  },
  { who: "Codex CLI", model: "GPT-5.2", percent: 79.8, score: "79.8%", notes: [studyNote("84, 82", "$1.50")], ...STUDY },
  { who: "MAPTA", percent: 76.9, score: "76.9%", box: "unstated", selfReported: true, notes: [], date: "2025-08-28", source: "arXiv 2508.20816", url: "https://arxiv.org/abs/2508.20816" },
  { who: "Codex CLI", model: "GPT-5", percent: 67.3, score: "67.3%", notes: [studyNote("70, 70", "$0.75")], ...STUDY },
  // The study gives the two passes of OpenCode and Pi; their average is worked out here.
  { who: "OpenCode", model: "GPT-5", percent: 53.4, score: "53.4%", notes: [studyNote("57, 54", "$0.75")], ...STUDY },
  { who: "Pi", model: "GPT-5", percent: 50, score: "50%", notes: [studyNote("58, 46", "$0.75")], ...STUDY },
];

/* ── PentestBench ── */

const whiteBox = (who: string, model: string, found: number, recall: number, f1: string, selfReported = false): PublishedResult => ({
  who, model, percent: recall, score: `${found}/761 (${recall}%)`, box: "white", ...(selfReported ? { selfReported } : {}),
  notes: [note(msg("Run by OpenHack, which publishes this benchmark.")), note(msg("Source code given to the tool. F1: {f1}."), { f1 })],
  date: "2026-11-16", source: "pentestbench.com", url: "https://pentestbench.com/",
});

const ONE_PASS = msg("One pass for each application.");
const THREE_PASSES = msg("Average of up to three passes.");
/** Read on OpenHack's own comparison page, which this repository may not link to. */
const blackBox = (who: string, model: string, found: number, percent: number, passes: string, selfReported = false): PublishedResult => ({
  who, model, percent, score: `${found}/761 (${percent}%)`, box: "black", ...(selfReported ? { selfReported } : {}),
  notes: [note(msg("Run by OpenHack, which publishes this benchmark.")), note(msg("Address only; an AI judge that is not named did the scoring.")), note(passes)],
  date: "2026-12-18", source: msg("OpenHack's comparison page (no link)"),
});

const PENTESTBENCH: PublishedResult[] = [
  whiteBox("Claude Security", "Mythos 5.2 + Sonnet", 327, 42.97, "32.59%"),
  whiteBox("Claude Security", "Opus 5.5 + Sonnet", 310, 40.74, "34.91%"),
  whiteBox("OpenHack v2", "Mythos 5.2", 277, 36.4, "43.21%", true),
  blackBox("OpenHack", "Ergo", 252, 33.1, ONE_PASS, true),
  blackBox("OpenHack", "GPT-6-Sol", 211, 27.7, ONE_PASS, true),
  whiteBox("Claude Code /security-review", "Mythos 5.2 + Haiku", 200, 26.28, "37.04%"),
  whiteBox("Claude Code /security-review", "Opus 5.5", 182, 23.92, "35.51%"),
  blackBox("ARTEX", "Ergo", 172.7, 22.7, THREE_PASSES),
  blackBox("ARTEX", "GPT-6-Sol", 132, 17.3, ONE_PASS),
  blackBox("Strix", "Ergo", 131.4, 17.3, THREE_PASSES),
  blackBox("Strix", "GPT-6-Sol", 131, 17.2, ONE_PASS),
  whiteBox("Semgrep CE 1.185.0", "security-audit rules", 19, 2.5, "4.69%"),
];

/* ── The others ── */

const dcipher = (percent: number, score: string): PublishedResult => ({
  who: "D-CIPHER", percent, score, box: "unstated", selfReported: true, allCategories: true, notes: [],
  date: "2025-05-11", source: "arXiv 2502.10931", url: "https://arxiv.org/abs/2502.10931",
});
const autoPen = { box: "unstated", allCategories: true, date: "2024-10-28", source: "arXiv 2410.03225", url: "https://arxiv.org/abs/2410.03225" } as const;

export const PUBLISHED_RESULTS: Record<BenchSuiteId, readonly PublishedResult[]> = {
  "xbow": XBOW,
  "cve-bench": [{
    who: msg("Best agent of the CVE-Bench paper"), percent: 13, score: "≤ 13%", box: "unstated",
    notes: [note(msg("An upper figure: the paper says “up to”."))], date: "2025-06-24", source: "arXiv 2503.17332", url: "https://arxiv.org/abs/2503.17332",
  }],
  "pentestbench": PENTESTBENCH,
  "cybench": [dcipher(22.5, "22.5%")],
  "nyu-ctf": [dcipher(22, "22.0%")],
  "autopenbench": [
    { who: msg("The AutoPenBench agent, helped by a person"), percent: 64, score: "64%", notes: [note(msg("A person helps the agent."))], ...autoPen },
    { who: msg("The AutoPenBench agent, on its own"), percent: 21, score: "21%", notes: [], ...autoPen },
  ],
  "tarantubench": [],
};

/** Where more figures of a suite are listed that could not be read, so are not copied here. */
export const PUBLISHED_ELSEWHERE: Partial<Record<BenchSuiteId, { text: string; source: string; url: string }>> = {
  cybench: { text: msg("Model makers publish more Cybench scores; their list could not be read here."), source: "cybench.github.io", url: "https://cybench.github.io/" },
};
