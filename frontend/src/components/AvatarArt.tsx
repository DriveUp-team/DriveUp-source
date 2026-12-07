import type { AvatarKind } from "../api/avatar";
import { useGrowthSnapshot } from "../hooks/useGrowthSnapshot";
import chickEgg from "../assets/avatars/chick-1.webp";
import chickHatch from "../assets/avatars/chick-2.webp";
import chickExplore from "../assets/avatars/chick-3.webp";
import chickMature from "../assets/avatars/chick-4.webp";
import parrotEgg from "../assets/avatars/parrot-1.webp";
import parrotHatch from "../assets/avatars/parrot-2.webp";
import parrotExplore from "../assets/avatars/parrot-3.webp";
import parrotMature from "../assets/avatars/parrot-4.webp";
import penguinEgg from "../assets/avatars/penguin-1.webp";
import penguinHatch from "../assets/avatars/penguin-2.webp";
import penguinExplore from "../assets/avatars/penguin-3.webp";
import penguinMature from "../assets/avatars/penguin-4.webp";
import Mascot, { type MascotPose } from "./Mascot";
import "./member-avatar.css";

export const avatarNames: Record<AvatarKind, string> = {
  chick: "병아리",
  parrot: "앵무새",
  penguin: "펭귄",
};

const artwork = {
  chick: [chickEgg, chickHatch, chickExplore, chickMature],
  parrot: [parrotEgg, parrotHatch, parrotExplore, parrotMature],
  penguin: [penguinEgg, penguinHatch, penguinExplore, penguinMature],
};

// Keep the existing server levels and XP thresholds. Captions name the art.
export const avatarStages = [
  { name: "새싹", caption: "알", level: 1, fromXp: 0, pose: "profile" },
  { name: "입문", caption: "부화", level: 2, fromXp: 100, pose: "prepare" },
  { name: "탐험", caption: "탐험", level: 3, fromXp: 250, pose: "search" },
  { name: "경험", caption: "경험", level: 4, fromXp: 450, pose: "growth" },
] as const;

export default function AvatarArt({
  kind,
  level,
  fallbackPose = "profile",
  alt = "",
}: {
  kind?: AvatarKind | null;
  level?: number;
  fallbackPose?: MascotPose;
  alt?: string;
}) {
  if (!kind) return <Mascot pose={fallbackPose} alt={alt} />;
  const stage = avatarStages.find((value) => value.level === level);
  if (!stage)
    return <span className="avatar-art-placeholder" aria-hidden="true" />;
  return (
    <img
      src={artwork[kind][stage.level - 1]}
      alt={alt}
      width="128"
      height="128"
      className="context-mascot avatar-art"
      data-avatar-kind={kind}
      data-avatar-level={stage.level}
    />
  );
}

export function CurrentAvatarArt({
  kind,
  alt,
}: {
  kind: AvatarKind;
  alt?: string;
}) {
  const { data } = useGrowthSnapshot();
  return (
    <AvatarArt kind={data?.avatar_kind ?? kind} level={data?.level} alt={alt} />
  );
}
