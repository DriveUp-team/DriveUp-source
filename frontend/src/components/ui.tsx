import type { ReactNode, ButtonHTMLAttributes } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import Mascot from "./Mascot";

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "light" | "ghost";
  loading?: boolean;
};
export function Button({
  variant = "primary",
  loading,
  disabled,
  children,
  className = "",
  ...rest
}: BtnProps) {
  const base =
    "action-label inline-flex min-h-[52px] items-center justify-center gap-2 rounded-pill px-6 text-[16px] font-semibold transition-colors disabled:cursor-not-allowed";
  const surfaces = {
    primary:
      "primary-action bg-route text-white hover:bg-[#1d5cff] disabled:bg-line disabled:text-muted",
    light: "bg-mist text-ink hover:bg-white disabled:opacity-50",
    ghost: "border border-line text-ink hover:bg-panel disabled:opacity-50",
  };
  const role = { primary: "primary", light: "secondary", ghost: "quiet" }[
    variant
  ];
  return (
    <button
      data-action={role}
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading}
      className={`${base} ${surfaces[variant]} ${className}`}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

export function Spinner({ dark }: { dark?: boolean }) {
  return (
    <span
      aria-hidden
      className={`size-4 shrink-0 motion-safe:animate-spin rounded-full border-2 ${dark ? "border-ink/30 border-t-ink" : "border-route/20 border-t-route"}`}
    />
  );
}

export function LoadingStatus({
  children, className = "",
}: { children: ReactNode; className?: string }) {
  return (
    <p role="status" aria-atomic="true" className={`loading-status flex min-h-11 items-center justify-center gap-2 py-3 text-sm text-sub ${className}`}>
      <span className="flex min-w-0 items-center gap-2">
        <Spinner />
        <span>{children}</span>
      </span>
      <Mascot pose="waiting" className="size-10 shrink-0 [image-rendering:pixelated]" />
    </p>
  );
}

export function Badge({
  tone,
  children,
}: {
  tone: "fast" | "rec" | "sample" | "scope" | "none";
  children: ReactNode;
}) {
  const t = {
    fast: "bg-ink text-mist",
    rec: "bg-route text-white",
    sample: "border border-line text-muted",
    scope: "bg-warn text-ink",
    none: "bg-white text-sub border border-[#c9c8ca]",
  }[tone];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-pill px-3 py-1 text-[13px] font-semibold ${t}`}
    >
      {children}
    </span>
  );
}

export function Notice({
  tone,
  title,
  children,
  action,
}: {
  tone: "info" | "error" | "warn";
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const icon = { info: "i", error: "!", warn: "!" }[tone];
  const ring = {
    info: "border-line",
    error: "border-error",
    warn: "border-warn",
  }[tone];
  const ic = {
    info: "bg-mist text-ink",
    error: "bg-error text-ink",
    warn: "bg-warn text-ink",
  }[tone];
  return (
    <div
      role={tone === "info" ? "status" : "alert"}
      className={`flex gap-3 rounded-[20px] border ${ring} bg-panel p-4`}
    >
      <span
        aria-hidden
        className={`grid size-7 shrink-0 place-items-center rounded-full text-[14px] font-bold ${ic}`}
      >
        {icon}
      </span>
      <div className="flex-1">
        <p className="font-semibold">{title}</p>
        {children && (
          <div className="mt-1 text-[15px] leading-6 text-muted">
            {children}
          </div>
        )}
        {action && <div className="mt-3">{action}</div>}
      </div>
    </div>
  );
}

export function IconBtn({
  label,
  children,
  onClick,
  disabled,
  className = "",
}: {
  label: string;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      data-action="icon"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`grid size-11 shrink-0 place-items-center rounded-full disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

/**
 * 현재 데이터 출처 표시. 서버 모드여도 연동 검증 전이므로 '연동 완료'라고 표시하지 않는다.
 */
export function SampleTag() {
  const { source } = useDriveUpApi();
  if (!import.meta.env.DEV) return null;
  if (source.kind === "mock") return <Badge tone="sample">예시 데이터</Badge>;
  if (source.kind === "native" && source.accountScoped) return null;
  if (source.kind === "native")
    return (
      <Badge tone="sample">
        {import.meta.env.VITE_DRIVEUP_REPLAY === "true"
          ? "REPLAY · 저장 응답"
          : "팀 서버 연결 모드"}
      </Badge>
    );
  if (source.kind === "http" && import.meta.env.VITE_DRIVEUP_REPLAY === "true")
    return <Badge tone="sample">저장된 도로 정보</Badge>;
  if (source.kind === "http")
    return <Badge tone="sample">서버 모드 · 연동 검증 전</Badge>;
  return <Badge tone="scope">서버 미설정</Badge>;
}
