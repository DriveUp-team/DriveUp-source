import type { TripFinishSnapshot } from "../components/TripResult";
import type { CompletedUseReceipt } from "../api/growth";
import type { RouteCandidate } from "../types/driveUp";

export type TripHistoryRoute = Pick<
  RouteCandidate,
  "label" | "duration_sec" | "distance_m" | "left_turn_count" | "uturn_count"
>;
export type TripHistoryReward = Pick<
  CompletedUseReceipt,
  | "xp"
  | "level"
  | "avatar_stage"
  | "awarded_xp"
  | "already_completed"
  | "previousLevel"
>;
export type TripHistoryEntry = {
  id: string;
  endedAt: number;
  originName: string;
  destinationName: string;
  route: TripHistoryRoute;
  finish: TripFinishSnapshot;
  reward?: TripHistoryReward;
};
export type TripHistoryInput = Omit<TripHistoryEntry, "reward">;
export const MAX_ENTRIES = 50;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isHistoryId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}
export function newTripHistoryId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function invalid(): never {
  throw Error("invalid trip summary");
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}
function name(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 1000)
    return invalid();
  return value;
}
function numeric(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return invalid();
  return value;
}
function integer(value: unknown, min = 0) {
  const n = numeric(value);
  if (!Number.isSafeInteger(n) || n < min) return invalid();
  return n;
}
function flag(value: unknown): boolean {
  return typeof value === "boolean" ? value : invalid();
}
function readReward(data: unknown): TripHistoryReward {
  const v = object(data),
    xp = integer(v.xp),
    level = integer(v.level, 1),
    awarded = integer(v.awarded_xp);
  const duplicate = flag(v.already_completed);
  const previous = v.previousLevel == null ? null : integer(v.previousLevel, 1);
  if (awarded > xp || (duplicate && awarded !== 0)) return invalid();
  return {
    xp,
    level,
    avatar_stage: name(v.avatar_stage),
    awarded_xp: awarded,
    already_completed: duplicate,
    previousLevel: previous,
  };
}
function canHaveReward(finish: TripFinishSnapshot) {
  return (
    finish.locationSource === "LIVE" &&
    !finish.usedReplay &&
    finish.progress !== null
  );
}
// Share this allowlist between writes and reads. No route coordinates, claim
// identifiers, authorization flags, or unrelated account/growth data survive.
function readEntry(raw: unknown): TripHistoryEntry {
  const v = object(raw),
    r = object(v.route),
    f = object(v.finish);
  if (!isHistoryId(v.id)) return invalid();
  const endedAt = integer(v.endedAt, 1);
  if (!Number.isFinite(new Date(endedAt).getTime())) return invalid();
  const source = f.locationSource;
  if (source !== "NONE" && source !== "REPLAY" && source !== "LIVE")
    return invalid();
  const progress = f.progress === null ? null : numeric(f.progress);
  if (progress !== null && progress > 1) return invalid();
  const finish = {
    locationSource: source,
    usedReplay: flag(f.usedReplay),
    progress,
    elapsedSec: numeric(f.elapsedSec),
    replayEndReached: flag(f.replayEndReached),
  } satisfies TripFinishSnapshot;
  const entry: TripHistoryEntry = {
    id: v.id,
    endedAt,
    originName: name(v.originName),
    destinationName: name(v.destinationName),
    route: {
      label: name(r.label),
      duration_sec: r.duration_sec === null ? null : numeric(r.duration_sec),
      distance_m: r.distance_m === null ? null : numeric(r.distance_m),
      left_turn_count:
        r.left_turn_count === null ? null : integer(r.left_turn_count),
      uturn_count: r.uturn_count === null ? null : integer(r.uturn_count),
    },
    finish,
  };
  if (v.reward !== undefined) {
    if (!canHaveReward(finish)) return invalid();
    entry.reward = readReward(v.reward);
  }
  return entry;
}

type HistoryState = { entries: TripHistoryEntry[]; storageError: string };
const readError =
  "이 기기의 일부 주행 기록을 읽지 못했어요. 저장 공간을 확인하고 다시 시도해 주세요.";
const writeError =
  "주행 기록을 저장하지 못했어요. 이 기기의 저장 공간을 확인해 주세요.";
const changeEvent = "driveup-trip-history-change";
const newest = (a: TripHistoryEntry, b: TripHistoryEntry) =>
  b.endedAt - a.endedAt || b.id.localeCompare(a.id);

// One localStorage item per trip prevents independent tabs from replacing
// each other's history. A receipt update targets the original id only.
export class TripHistoryStore {
  private readonly prefix: string;
  private state: HistoryState = { entries: [], storageError: "" };
  private listeners = new Set<() => void>();
  constructor(
    scope: string,
    private readonly storage: (() => Storage) | null,
  ) {
    this.prefix = "driveup.trip-history.v1." + scope + ".";
    this.refresh();
  }
  getSnapshot = () => this.state;
  private publish(state: HistoryState) {
    this.state = state;
    for (const fn of this.listeners) fn();
  }
  private load(storage: Storage) {
    const entries: TripHistoryEntry[] = [];
    let storageError = "";
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(this.prefix)) continue;
      const raw = storage.getItem(key);
      if (raw === null) continue;
      try {
        const entry = readEntry(JSON.parse(raw));
        if (key !== this.prefix + entry.id) invalid();
        entries.push(entry);
      } catch {
        storageError = readError;
      }
    }
    entries.sort(newest);
    return { entries, storageError };
  }
  refresh = () => {
    if (!this.storage) return;
    try {
      const all = this.load(this.storage());
      this.publish({ ...all, entries: all.entries.slice(0, MAX_ENTRIES) });
    } catch {
      this.publish({ entries: [], storageError: readError });
    }
  };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key.startsWith(this.prefix)) this.refresh();
    };
    const onLocal = (e: Event) => {
      if ((e as CustomEvent).detail === this.prefix) this.refresh();
    };
    if (this.storage) {
      window.addEventListener("storage", onStorage);
      window.addEventListener(changeEvent, onLocal);
    }
    return () => {
      this.listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(changeEvent, onLocal);
    };
  };
  private put(
    id: string,
    update: (existing: TripHistoryEntry | null) => TripHistoryEntry | null,
  ): boolean {
    try {
      if (!isHistoryId(id)) return false;
      const storage = this.storage?.();
      const key = this.prefix + id;
      const raw = storage?.getItem(key);
      const existing = storage
        ? raw == null
          ? null
          : readEntry(JSON.parse(raw))
        : (this.state.entries.find((e) => e.id === id) ?? null);
      if (existing && existing.id !== id) invalid();
      const entry = update(existing);
      if (!entry) return false;
      if (storage) {
        if (entry !== existing) storage.setItem(key, JSON.stringify(entry));
        const all = this.load(storage);
        for (const extra of all.entries.slice(MAX_ENTRIES))
          storage.removeItem(this.prefix + extra.id);
        this.publish({ ...all, entries: all.entries.slice(0, MAX_ENTRIES) });
        if (typeof window !== "undefined")
          window.dispatchEvent(
            new CustomEvent(changeEvent, { detail: this.prefix }),
          );
      } else {
        const entries = [
          entry,
          ...this.state.entries.filter((e) => e.id !== id),
        ]
          .sort(newest)
          .slice(0, MAX_ENTRIES);
        this.publish({ entries, storageError: "" });
      }
      return this.state.entries.some((e) => e.id === id);
    } catch {
      this.publish({ ...this.state, storageError: writeError });
      return false;
    }
  }
  saveTrip = (trip: TripHistoryInput) =>
    this.put(
      trip.id,
      (existing) => existing ?? readEntry({ ...trip, reward: undefined }),
    );
  saveReward = (id: string, reward: TripHistoryReward) =>
    this.put(id, (entry) => {
      if (!entry || !canHaveReward(entry.finish)) return null;
      return entry.reward ? entry : { ...entry, reward: readReward(reward) };
    });
}
