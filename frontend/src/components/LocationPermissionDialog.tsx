import { useEffect, useId, useLayoutEffect, useRef } from "react";
import AppIcon from "./AppIcon";
import { Button } from "./ui";

export default function LocationPermissionDialog({
  purpose,
  onCancel,
  onContinue,
}: {
  purpose: "origin" | "guidance";
  onCancel: () => void;
  onContinue: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    title.current?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const cancelWhenHidden = () => {
      if (document.hidden) onCancel();
    };
    document.addEventListener("visibilitychange", cancelWhenHidden);
    return () =>
      document.removeEventListener("visibilitychange", cancelWhenHidden);
  }, [onCancel]);

  return (
    <dialog
      ref={ref}
      data-native-map-overlay
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-auto bg-ink/45 p-4 text-ink backdrop:bg-transparent"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="grid min-h-full place-items-center">
        <div className="w-full max-w-sm rounded-card bg-panel p-5 shadow-xl">
          <span className="mb-3 grid size-12 place-items-center rounded-2xl bg-route-soft text-route">
            <AppIcon name="locate" size={24} />
          </span>
          <h2
            id={titleId}
            ref={title}
            tabIndex={-1}
            className="text-[22px] leading-tight font-bold focus:outline-none"
          >
            현재 위치를 사용해도 될까요?
          </h2>
          <p id={descriptionId} className="mt-2 text-[15px] leading-6 text-sub">
            {purpose === "origin"
              ? "기기의 정확한 위치를 한 번 받아 지도에 표시하고 출발지로 설정해요."
              : "정확한 위치를 받아 선택한 경로에서 내 위치와 다음 회전을 안내해요."}
          </p>
          <div className="mt-5 grid gap-2">
            <Button type="button" onClick={onContinue}>
              계속
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              나중에
            </Button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
