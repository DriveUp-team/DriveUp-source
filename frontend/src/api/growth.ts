import { ApiError } from "./errors";
import { isAvatarKind, type AvatarKind } from "./avatar";

export type AchievementGoal = {
  title: string;
  completed: number;
  target: number;
};

/** Existing GET /api/v1/growth response; thresholds and rewards remain server-owned. */
export type GrowthSnapshot = {
  xp: number;
  level: number;
  avatar_stage: string;
  avatar_kind?: AvatarKind | null;
  completed_sessions: number;
  achievements: string[];
  next_achievement?: AchievementGoal;
  next_achievements?: AchievementGoal[];
  notice: string;
};

export type CompletedUseReceipt = GrowthSnapshot & {
  awarded_xp: number;
  already_completed: boolean;
  previousLevel?: number | null;
};

/** Only the session's finish response can confirm what this use earned. */
export function parseCompletedUse(value: unknown): CompletedUseReceipt {
  const data = value as {
    before?: unknown;
    receipt?: Record<string, unknown>;
  } | null;
  const before = parseGrowth(data?.before);
  const after = parseGrowth(data?.receipt);
  const awarded = data?.receipt?.awarded_xp;
  const duplicate = data?.receipt?.already_completed;
  if (
    typeof awarded !== "number" ||
    !Number.isSafeInteger(awarded) ||
    awarded < 0 ||
    awarded > after.xp ||
    typeof duplicate !== "boolean" ||
    (duplicate && awarded !== 0)
  )
    throw new ApiError(
      "contract",
      "이번 이용의 보상 정보를 확인하지 못했어요.",
    );
  return {
    ...after,
    awarded_xp: awarded,
    already_completed: duplicate,
    previousLevel:
      !duplicate &&
      before.xp + awarded === after.xp &&
      before.completed_sessions + 1 === after.completed_sessions
        ? before.level
        : null,
  };
}

export function parseGrowth(value: unknown): GrowthSnapshot {
  const v = value as Record<string, unknown> | null;
  const count = (n: unknown, minimum = 0): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= minimum;
  const text = (s: unknown): s is string =>
    typeof s === "string" && s.trim().length > 0 && s.length <= 1000;
  if (
    !v ||
    !count(v.xp) ||
    !count(v.level, 1) ||
    !count(v.completed_sessions) ||
    !text(v.avatar_stage) ||
    (v.avatar_kind != null && !isAvatarKind(v.avatar_kind)) ||
    !text(v.notice) ||
    !Array.isArray(v.achievements) ||
    !v.achievements.every(text) ||
    new Set(v.achievements).size !== v.achievements.length
  ) {
    throw new ApiError(
      "contract",
      "성장 기록을 확인하지 못했어요. 잠시 후 다시 불러와 주세요.",
    );
  }
  const parseGoal = (value: unknown): AchievementGoal | undefined => {
    if (!value || typeof value !== "object") return;
    const { title, completed, target } = value as Record<string, unknown>;
    if (
      text(title) &&
      count(completed) &&
      count(target, 1) &&
      completed < target
    )
      return { title, completed, target };
  };
  const nextAchievement = parseGoal(v.next_achievement);
  const nextAchievements = Array.isArray(v.next_achievements)
    ? v.next_achievements
        .slice(0, 3)
        .map(parseGoal)
        .filter((goal) => goal !== undefined)
    : [];
  return {
    xp: v.xp,
    level: v.level,
    avatar_stage: v.avatar_stage,
    ...(v.avatar_kind === null || isAvatarKind(v.avatar_kind)
      ? { avatar_kind: v.avatar_kind }
      : {}),
    completed_sessions: v.completed_sessions,
    achievements: [...v.achievements],
    ...(nextAchievement && { next_achievement: nextAchievement }),
    ...(nextAchievements.length > 0 && { next_achievements: nextAchievements }),
    notice: v.notice,
  };
}
