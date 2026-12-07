import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { AvatarKind } from "../api/avatar";
import chick from "../assets/avatars/picker/chick.png";
import parrot from "../assets/avatars/picker/parrot.png";
import penguin from "../assets/avatars/picker/penguin.png";
import { avatarNames } from "./AvatarArt";

const kinds: readonly AvatarKind[] = ["chick", "parrot", "penguin"];
export const avatarDescriptions: Record<AvatarKind, string> = {
  chick: "차근차근 길을 익히는 병아리예요.",
  parrot: "새로운 길을 즐기는 앵무새예요.",
  penguin: "침착하게 한 걸음씩 나아가는 펭귄이에요.",
};

// Each PNG keeps its original canvas. Position the visible figure within the slot.
const sprite = {
  chick: { url: chick, size: "136%", x: "48.405%", y: "55.143%" },
  parrot: { url: parrot, size: "115%", x: "48.086%", y: "53.628%" },
  penguin: { url: penguin, size: "136%", x: "49.043%", y: "59.171%" },
};

const slotCount = kinds.length * 2;
const wrap = (slot: number) => (slot + slotCount) % slotCount;
export const kindAt = (slot: number) => kinds[slot % kinds.length];

export function PickerArtwork({ kind }: { kind: AvatarKind }) {
  return (
    <span className="avatar-picker-artwork" aria-hidden="true">
      <img
        src={sprite[kind].url}
        alt=""
        width={1254}
        height={1254}
        draggable={false}
        style={{
          width: sprite[kind].size,
          transform:
            "translate(-" + sprite[kind].x + ", -" + sprite[kind].y + ")",
        }}
      />
    </span>
  );
}

type Gesture = {
  id: number;
  x: number;
  y: number;
  started: number;
  spacing: number;
  axis: "pending" | "horizontal" | "vertical";
};

export default function AvatarCarousel({
  slot,
  onChange,
  disabled,
}: {
  slot: number;
  onChange: (slot: number) => void;
  disabled: boolean;
}) {
  const gesture = useRef<Gesture | null>(null);
  const muteClickUntil = useRef(0);
  const [offset, setOffset] = useState<number | null>(null);
  const center = kindAt(slot);

  function step(direction: number) {
    if (!disabled) onChange(wrap(slot + direction));
  }

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (disabled || !event.isPrimary || event.button !== 0) return;
    gesture.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      started: event.timeStamp,
      spacing: event.currentTarget.clientWidth * 0.385,
      axis: "pending",
    };
  }

  function track(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (
      current.axis === "pending" &&
      Math.max(Math.abs(dx), Math.abs(dy)) >= 8
    ) {
      current.axis = Math.abs(dx) > Math.abs(dy) ? "horizontal" : "vertical";
      if (current.axis === "horizontal")
        event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (current.axis === "horizontal")
      setOffset(Math.max(-0.95, Math.min(0.95, dx / current.spacing)));
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null;
    setOffset(null);
    if (current.axis !== "horizontal") return;
    muteClickUntil.current = performance.now() + 300;
    if (cancelled) return;
    const distance = event.clientX - current.x;
    const traveled = Math.abs(distance);
    const quick =
      traveled >= 22 &&
      traveled / Math.max(1, event.timeStamp - current.started) >= 0.45;
    if (traveled >= current.spacing * 0.3 || quick) step(distance < 0 ? 1 : -1);
  }

  return (
    <div
      className="avatar-carousel"
      role="group"
      aria-label="함께 달릴 친구 선택"
      data-avatar-kind={center}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        step(event.key === "ArrowLeft" ? -1 : 1);
      }}
    >
      <div
        className="avatar-carousel-stage"
        data-dragging={offset !== null}
        onPointerDown={begin}
        onPointerMove={track}
        onPointerUp={(event) => finish(event)}
        onPointerCancel={(event) => finish(event, true)}
        onLostPointerCapture={(event) => finish(event, true)}
      >
        <div className="avatar-carousel-glow" aria-hidden="true" />
        <div className="avatar-carousel-shadow" aria-hidden="true" />
        {Array.from({ length: slotCount }, (_, index) => {
          const distance = ((index - slot + 9) % slotCount) - 3;
          const position = distance + (offset ?? 0);
          const prominence = 1 - Math.min(1, Math.abs(position));
          const opacity =
            Math.abs(position) <= 1
              ? 0.74 + prominence * 0.26
              : 0.74 * Math.max(0, 2 - Math.abs(position));
          const style = {
            "--position": position,
            "--scale": 0.75 + prominence * 0.25,
            "--lift": (1 - prominence) * -11 + "px",
            opacity,
            zIndex: distance === 0 ? 2 : 1,
          } as CSSProperties;
          return (
            <div
              className="avatar-carousel-sprite"
              data-slot={index}
              data-distance={distance}
              key={index}
              style={style}
              aria-hidden="true"
            >
              <PickerArtwork kind={kindAt(index)} />
            </div>
          );
        })}
        {([-1, 1] as const).map((direction) => (
          <button
            type="button"
            className="avatar-carousel-side"
            data-direction={direction}
            key={direction}
            aria-label={avatarNames[kindAt(wrap(slot + direction))] + " 보기"}
            disabled={disabled}
            onClick={(event) => {
              if (
                event.detail === 0 ||
                performance.now() >= muteClickUntil.current
              )
                step(direction);
            }}
          />
        ))}
      </div>
      <div
        className="avatar-carousel-copy"
        aria-live="polite"
        aria-atomic="true"
      >
        <strong>{avatarNames[center]}</strong>
        <p>{avatarDescriptions[center]}</p>
      </div>
      <div className="avatar-carousel-indicators" aria-label="캐릭터 위치">
        {kinds.map((kind, index) => (
          <button
            type="button"
            key={kind}
            aria-label={avatarNames[kind]}
            aria-current={kind === center ? "true" : undefined}
            disabled={disabled}
            onClick={() => {
              const current = slot % kinds.length;
              if (index !== current)
                step(index === (current + 1) % kinds.length ? 1 : -1);
            }}
          />
        ))}
      </div>
    </div>
  );
}
