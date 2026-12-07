import { ApiError } from "./errors";

export type AvatarKind = "chick" | "parrot" | "penguin";
export type AvatarChoice = { avatar_kind: AvatarKind | null };

export function isAvatarKind(value: unknown): value is AvatarKind {
  return value === "chick" || value === "parrot" || value === "penguin";
}

export function parseAvatarChoice(value: unknown): AvatarChoice {
  const kind = (value as { avatar_kind?: unknown } | null)?.avatar_kind;
  if (kind !== null && !isAvatarKind(kind)) {
    throw new ApiError("contract", "아바타 선택을 확인하지 못했어요.");
  }
  return { avatar_kind: kind };
}
