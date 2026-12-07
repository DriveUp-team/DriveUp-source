import { useId, useLayoutEffect, useRef, useState } from "react";
import type { AvatarKind } from "../api/avatar";
import { isAbortError } from "../api/errors";
import { useBackLayer, useScreenBack } from "../navigation/useScreenBack";
import AvatarCarousel, { kindAt, PickerArtwork } from "./AvatarCarousel";
import { avatarNames } from "./AvatarArt";
import { Spinner } from "./ui";
import "./member-onboarding.css";

const stay = () => {};
const joins = { chick: "와", parrot: "와", penguin: "과" };

type Props = {
  onChoose: (kind: AvatarKind) => Promise<void>;
  onSaved?: () => void;
  onBack?: () => void;
  onSignOut?: () => void;
};

/** At first login no ordinary app screen owns the Back action yet. */
export function FirstAvatarPicker(props: Props) {
  useScreenBack(stay);
  return <AvatarPicker {...props} />;
}

export default function AvatarPicker({
  onChoose,
  onSaved,
  onBack,
  onSignOut,
}: Props) {
  const [slot, setSlot] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const choice = kindAt(slot);
  useLayoutEffect(() => heading.current?.focus({ preventScroll: true }), []);

  function cancel() {
    if (pending.current) return;
    setConfirming(false);
    setError(false);
  }
  useBackLayer(confirming ? cancel : null);

  async function save() {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError(false);
    try {
      await onChoose(choice);
      setConfirming(false);
      onSaved?.();
    } catch (reason) {
      if (!isAbortError(reason)) setError(true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <main
      className="du-onboarding member-avatar-picker"
      aria-labelledby={titleId}
    >
      <div className="shell avatar-picker-inner">
        <header className="avatar-picker-header">
          <div className="avatar-picker-brand">
            {onBack && (
              <button
                className="back"
                type="button"
                aria-label="이전 화면으로"
                onClick={onBack}
              >
                ←
              </button>
            )}
            <strong className="brand">DriveUp</strong>
          </div>
          <h1 id={titleId} ref={heading} tabIndex={-1}>
            함께 달릴 친구를 골라주세요
          </h1>
        </header>
        <AvatarCarousel slot={slot} onChange={setSlot} disabled={confirming} />
        <footer className="actions avatar-picker-actions">
          <p>한 번 고르면 바꿀 수 없어요.</p>
          <button
            className="primary"
            type="button"
            onClick={() => setConfirming(true)}
          >
            이 친구와 시작하기
          </button>
          {onSignOut && (
            <button className="secondary" type="button" onClick={onSignOut}>
              로그아웃
            </button>
          )}
        </footer>
      </div>
      {confirming && (
        <AvatarConfirmation
          choice={choice}
          saving={saving}
          error={error}
          onCancel={cancel}
          onSave={() => void save()}
        />
      )}
    </main>
  );
}

function AvatarConfirmation({
  choice,
  saving,
  error,
  onCancel,
  onSave,
}: {
  choice: AvatarKind;
  saving: boolean;
  error: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const descriptionId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    title.current?.focus();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="avatar-confirm-dialog"
      aria-labelledby={headingId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="avatar-confirm-content actions">
        <h2 id={headingId} ref={title} tabIndex={-1}>
          {avatarNames[choice]}
          {joins[choice]} 함께 달릴까요?
        </h2>
        <PickerArtwork kind={choice} />
        <p id={descriptionId}>한 번 선택하면 바꿀 수 없어요.</p>
        {error && (
          <p className="form-error" role="alert">
            아바타를 저장하지 못했어요. 다시 시도해 주세요.
          </p>
        )}
        <button
          className="primary"
          type="button"
          disabled={saving}
          aria-busy={saving}
          onClick={onSave}
        >
          {saving && <Spinner />}
          {saving ? "저장 중" : error ? "다시 시도" : "선택 확정"}
        </button>
        <button
          className="secondary"
          type="button"
          disabled={saving}
          onClick={onCancel}
        >
          다시 고르기
        </button>
      </div>
    </dialog>
  );
}
