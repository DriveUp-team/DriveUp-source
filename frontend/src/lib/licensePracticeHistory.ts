import type { DriveUpApi } from "../api/types";

export type LicenseQuestion = {
  id: number;
  question: string;
  options: string[];
  answer: number[];
  explanation: string;
};

export type LicenseMistake = {
  question: LicenseQuestion;
  selected: number[];
};

type LicensePractice = {
  bookTitle: string;
  correct: number;
  total: number;
  finishedAt: number;
  mistakes?: LicenseMistake[];
  retry?: boolean;
};
export type LicensePracticeEntry = LicensePractice & { id: string };

function recordPrefix(api: DriveUpApi) {
  const { source } = api;
  const account =
    (source.kind === "native" || source.kind === "http") &&
    source.accountScoped;
  const scope = account ? api.getLocalHistoryScope?.() : "guest";
  return scope
    ? `driveup.license-practice.v1:${source.kind}:${account ? "account" : "guest"}:${encodeURIComponent(scope)}:`
    : null;
}

function isMistake(value: unknown): value is LicenseMistake {
  if (!value || typeof value !== "object") return false;
  const { question, selected } = value as Partial<LicenseMistake>;
  if (
    !question ||
    !Number.isInteger(question.id) ||
    typeof question.question !== "string" ||
    !Array.isArray(question.options) ||
    !question.options.every((option) => typeof option === "string") ||
    typeof question.explanation !== "string" ||
    !Array.isArray(question.answer) ||
    !question.answer.length ||
    !Array.isArray(selected) ||
    selected.length !== question.answer.length
  )
    return false;
  return (
    new Set(selected).size === selected.length &&
    new Set(question.answer).size === question.answer.length &&
    [...question.answer, ...selected].every(
      (index) =>
        Number.isInteger(index) &&
        index > 0 &&
        index <= question.options.length,
    ) &&
    selected.some((index) => !question.answer.includes(index))
  );
}

function isPractice(value: unknown): value is LicensePractice {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<LicensePractice>;
  const { bookTitle, correct, total, finishedAt, mistakes, retry } = entry;
  return (
    typeof bookTitle === "string" &&
    bookTitle.length > 0 &&
    typeof correct === "number" &&
    Number.isInteger(correct) &&
    typeof total === "number" &&
    Number.isInteger(total) &&
    total > 0 &&
    correct >= 0 &&
    correct <= total &&
    typeof finishedAt === "number" &&
    Number.isFinite(new Date(finishedAt).getTime()) &&
    (retry === undefined || typeof retry === "boolean") &&
    (mistakes === undefined ||
      (Array.isArray(mistakes) &&
        mistakes.length === total - correct &&
        mistakes.every(isMistake) &&
        new Set(mistakes.map(({ question }) => question.id)).size ===
          mistakes.length))
  );
}

export function saveLicensePractice(
  api: DriveUpApi,
  practice: Omit<LicensePractice, "finishedAt">,
) {
  const prefix = recordPrefix(api);
  if (!prefix) return false;
  try {
    // Each completed round has its own key so two browser tabs can save independently.
    localStorage.setItem(
      prefix + crypto.randomUUID(),
      JSON.stringify({ ...practice, finishedAt: Date.now() }),
    );
    return true;
  } catch {
    return false;
  }
}

export function readLicensePractices(api: DriveUpApi) {
  const prefix = recordPrefix(api);
  const entries: LicensePracticeEntry[] = [];
  if (!prefix) return { entries, unavailable: true };
  let unavailable = false;
  try {
    const keys = Object.keys(localStorage).filter((key) =>
      key.startsWith(prefix),
    );
    for (const key of keys) {
      const value = localStorage.getItem(key);
      if (!value) continue;
      try {
        const practice: unknown = JSON.parse(value);
        if (isPractice(practice)) {
          entries.push({ ...practice, id: key.slice(prefix.length) });
        } else {
          unavailable = true;
        }
      } catch {
        unavailable = true;
      }
    }
  } catch {
    unavailable = true;
  }
  return {
    entries: entries.sort((a, b) => b.finishedAt - a.finishedAt),
    unavailable,
  };
}
