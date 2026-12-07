import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { abortError, ApiError, isAbortError } from "../api/errors";
import type { OnboardingAction, OnboardingState } from "../api/types";
import { LatestRequest } from "../lib/latestRequest";
import { FirstAvatarPicker } from "./AvatarPicker";
import { useMemberAvatar } from "./MemberAvatarProvider";
import MemberOnboardingSurvey from "./MemberOnboardingSurvey";
import { Button, LoadingStatus, Notice } from "./ui";

type Entry =
  | { status: "checking" | "home" | "skipped" | "error" }
  | { status: "survey"; preferences: OnboardingState["preferences"] };

/** Run before the normal member app loads preferences or starts fetching Home. */
export default function MemberOnboardingGate({
  children,
  onSignOut,
}: {
  children: (skipped: boolean) => ReactNode;
  onSignOut?: () => void;
}) {
  const api = useDriveUpApi();
  const avatar = useMemberAvatar();
  const [entry, setEntry] = useState<Entry>({ status: "checking" });
  const latest = useRef(new LatestRequest());
  const supported = !!api.getOnboarding && !!api.finishOnboarding;

  const load = useCallback(async () => {
    if (!supported || !api.getOnboarding) return;
    const request = latest.current.start();
    setEntry({ status: "checking" });
    try {
      const state = await api.getOnboarding({ signal: request.signal });
      if (!request.isCurrent()) return;
      setEntry(
        state.status === "required"
          ? { status: "survey", preferences: state.preferences }
          : { status: "home" },
      );
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) return;
      // Older member deployments have no onboarding endpoint.
      setEntry({
        status:
          error instanceof ApiError && error.status === 404 ? "home" : "error",
      });
    } finally {
      request.finish();
    }
  }, [api, supported]);

  useEffect(() => {
    const requests = latest.current;
    void load();
    return () => requests.cancel();
  }, [load]);

  const finish = useCallback(
    async (action: OnboardingAction) => {
      if (!api.finishOnboarding) {
        throw new ApiError(
          "not_configured",
          "운전 성향 설문 저장이 연결되지 않았어요.",
        );
      }
      const request = latest.current.start();
      try {
        const saved = await api.finishOnboarding(action, {
          signal: request.signal,
        });
        if (!request.isCurrent()) throw abortError();
        if (saved.status !== "finished") {
          throw new ApiError("contract", "운전 성향 저장을 확인하지 못했어요.");
        }
      } finally {
        request.finish();
      }
    },
    [api],
  );

  const enterHome = useCallback(
    (skipped: boolean) => setEntry({ status: skipped ? "skipped" : "home" }),
    [],
  );

  if (!supported || entry.status === "home" || entry.status === "skipped")
    return <>{children(entry.status === "skipped")}</>;
  const avatarPending =
    entry.status === "survey" && avatar.status === "loading";
  const avatarError = entry.status === "survey" && avatar.status === "error";
  if (entry.status === "survey" && !avatarPending && !avatarError) {
    if (avatar.status === "ready" && !avatar.kind && avatar.choose) {
      return (
        <FirstAvatarPicker onChoose={avatar.choose} onSignOut={onSignOut} />
      );
    }
    return (
      <MemberOnboardingSurvey
        initialPreferences={entry.preferences}
        onFinish={finish}
        onHome={enterHome}
      />
    );
  }
  if (entry.status !== "error" && !avatarError) {
    return (
      <main className="app-shell grid min-h-[100svh] place-items-center px-5 py-8 text-ink">
        <LoadingStatus className="justify-center">
          {avatarPending
            ? "아바타 선택을 확인하고 있어요."
            : "운전 성향 설정을 확인하고 있어요."}
        </LoadingStatus>
      </main>
    );
  }
  return (
    <main className="app-shell grid min-h-[100svh] place-items-center px-5 py-8 text-ink">
      <div className="w-full max-w-sm space-y-3">
        <Notice
          tone="error"
          title={
            avatarError
              ? "아바타 선택을 확인하지 못했어요."
              : "운전 성향 설정을 확인하지 못했어요."
          }
        >
          연결 상태를 확인하고 다시 시도해 주세요.
        </Notice>
        <Button
          className="w-full"
          onClick={avatarError ? avatar.reload : () => void load()}
        >
          다시 시도
        </Button>
        {onSignOut && (
          <Button className="w-full" variant="ghost" onClick={onSignOut}>
            로그아웃
          </Button>
        )}
      </div>
    </main>
  );
}
