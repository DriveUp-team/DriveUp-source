import AppIcon from "./AppIcon";
import "./bottom-nav.css";

const tabs = [
  ["home", "홈", "home"],
  ["growth", "기록", "history"],
  ["community", "운전면허", "school"],
  ["account", "내 정보", "user"],
] as const;

export type BottomTab = (typeof tabs)[number][0];
export const licenseTabHiddenKey = "driveup.licenseTab.hidden";
export const licenseHintEnabledKey = "driveup.licenseHint.enabled";

export function bottomTabDirection(from: BottomTab, to: BottomTab) {
  return tabs.findIndex(([tab]) => tab === to) <
    tabs.findIndex(([tab]) => tab === from)
    ? "left"
    : "right";
}

export default function BottomNav({
  current,
  direction,
  onNav,
  hideLicenseTab,
  onDismissLicenseHint,
}: {
  current: BottomTab;
  direction: "left" | "right" | null;
  onNav: (tab: BottomTab) => void;
  hideLicenseTab: boolean;
  onDismissLicenseHint?: () => void;
}) {
  return (
    <nav
      data-native-map-overlay
      aria-label="주요 메뉴"
      className="app-nav flowing-nav"
      data-hide-license={hideLicenseTab || undefined}
      data-flow-direction={direction ?? undefined}
    >
      {current === "home" && !hideLicenseTab && onDismissLicenseHint && (
        <div className="license-nav-hint" data-native-map-overlay>
          <span>면허 준비는 여기로!</span>
          <button
            type="button"
            aria-label="이번 실행 동안 운전면허 안내 닫기"
            onClick={onDismissLicenseHint}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}
      {tabs.filter(([tab]) => !hideLicenseTab || tab !== "community").map(([tab, label, icon]) => (
        <button
          type="button"
          data-action="quiet"
          key={tab}
          onClick={() => onNav(tab)}
          aria-label={label}
          aria-current={current === tab ? "page" : undefined}
        >
          {current === tab && (
            <span aria-hidden="true" className="flowing-nav-motion">
              <span className="flowing-nav-pill" />
              <span className="flowing-nav-droplet" />
            </span>
          )}
          <span aria-hidden="true" className="flowing-nav-content">
            <AppIcon name={icon} size={20} />
            {current === tab && (
              <span className="flowing-nav-label">{label}</span>
            )}
          </span>
        </button>
      ))}
    </nav>
  );
}
