import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { CompletedUseReceipt } from "../api/growth";
import AppIcon from "./AppIcon";
import TripSaveStatus from "./TripSaveStatus";
import { Button, IconBtn, LoadingStatus } from "./ui";
import { isNativeApp } from "../lib/native";
import { LatestRequest } from "../lib/latestRequest";
import {
  notificationPrefix,
  readNotificationPreferences,
  writeNotificationPreference,
  type NotificationPreferences,
  type NotificationKind as Kind,
} from "../lib/notificationPreferences";
import {
  readGuidanceMuted,
  writeGuidanceMuted,
} from "../lib/guidancePreferences";
import { useSearchHistory } from "../lib/searchHistory";
import "./notification-settings.css";

const options = [
  {
    key: "saved",
    label: "주행 기록 저장",
    description: "주행 기록이 저장되면 알려줘요.",
  },
  {
    key: "level",
    label: "아바타 레벨업",
    description: "주행 후 아바타의 레벨이 오르면 알려줘요.",
  },
] as const;

export default function NotificationSettingsScreen({
  onBack,
  hideLicenseTab,
  onHideLicenseTabChange,
  licenseHintEnabled,
  onLicenseHintChange,
}: {
  onBack: () => void;
  hideLicenseTab: boolean;
  onHideLicenseTabChange: (value: boolean) => void;
  licenseHintEnabled: boolean;
  onLicenseHintChange: (value: boolean) => void;
}) {
  const [tabSaveFailed, setTabSaveFailed] = useState(false);
  const [muted, setMuted] = useState(readGuidanceMuted);
  const [muteSaveFailed, setMuteSaveFailed] = useState(false);
  const recent = useSearchHistory();
  const [recentSaveFailed, setRecentSaveFailed] = useState(false);
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [writeFailed, setWriteFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const requests = useRef(new LatestRequest());
  const refresh = useCallback(async () => {
    const req = requests.current.start();
    setSaving(false);
    setWriteFailed(false);
    setReadFailed(false);
    try {
      const next = await readNotificationPreferences(req.signal);
      if (req.isCurrent()) setPrefs(next);
    } catch {
      if (req.isCurrent()) {
        setPrefs(null);
        setReadFailed(true);
      }
    } finally {
      req.finish();
    }
  }, []);
  useEffect(() => {
    const latest = requests.current;
    void refresh();
    const onStorage = (event: StorageEvent) => {
      if (
        !isNativeApp() &&
        (event.key === null || event.key.startsWith(notificationPrefix))
      )
        void refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      latest.cancel();
      window.removeEventListener("storage", onStorage);
    };
  }, [refresh]);

  async function toggle(kind: Kind) {
    if (!prefs || requests.current.pending) return;
    const req = requests.current.start();
    setSaving(true);
    setWriteFailed(false);
    try {
      const next = await writeNotificationPreference(
        kind,
        !prefs[kind],
        req.signal,
      );
      if (req.isCurrent()) setPrefs(next);
    } catch {
      if (req.isCurrent()) setWriteFailed(true);
    } finally {
      if (req.isCurrent()) setSaving(false);
      req.finish();
    }
  }
  return (
    <section
      className="notification-settings"
      aria-labelledby="notifications-title"
    >
      <header>
        <IconBtn label="내 정보로 돌아가기" onClick={onBack}>
          ←
        </IconBtn>
        <h1 id="notifications-title">환경 설정</h1>
      </header>
      <section className="settings-group" aria-labelledby="settings-guide">
        <h2 id="settings-guide">길안내</h2>
        <div className="notification-options">
          <button
            type="button"
            role="switch"
            data-action="card"
            aria-checked={muted}
            aria-labelledby="guidance-mute-label"
            aria-describedby="guidance-mute-description"
            onClick={() => {
              try {
                writeGuidanceMuted(!muted);
                setMuted(!muted);
                setMuteSaveFailed(false);
              } catch {
                setMuteSaveFailed(true);
              }
            }}
          >
            <span className="notification-copy">
              <strong id="guidance-mute-label">음성 안내 음소거</strong>
              <span id="guidance-mute-description">
                음소거 중에도 지도 안내는 계속돼요.
              </span>
            </span>
            <span className="notification-switch" aria-hidden="true">
              <span />
            </span>
          </button>
        </div>
        {muteSaveFailed && (
          <p role="alert">
            음소거 설정을 저장하지 못했어요. 다시 시도해 주세요.
          </p>
        )}
      </section>
      {recent.available && (
        <section className="settings-group" aria-labelledby="settings-search">
          <h2 id="settings-search">검색</h2>
          <div className="notification-options">
            <button
              type="button"
              role="switch"
              data-action="card"
              aria-checked={recent.enabled}
              aria-labelledby="search-history-label"
              aria-describedby="search-history-description"
              onClick={() => {
                try {
                  recent.setEnabled(!recent.enabled);
                  setRecentSaveFailed(false);
                } catch {
                  setRecentSaveFailed(true);
                }
              }}
            >
              <span className="notification-copy">
                <strong id="search-history-label">검색 기록 저장</strong>
                <span id="search-history-description">
                  최근 검색어 6개까지 저장해요. 끄면 기록이 삭제돼요.
                </span>
              </span>
              <span className="notification-switch" aria-hidden="true">
                <span />
              </span>
            </button>
          </div>
          {recentSaveFailed && (
            <p role="alert">검색 기록 설정을 저장하지 못했어요.</p>
          )}
        </section>
      )}
      <section className="settings-group" aria-labelledby="settings-menu">
        <h2 id="settings-menu">하단 메뉴</h2>
        <div className="notification-options">
          <button type="button" role="switch" data-action="card"
            aria-checked={hideLicenseTab}
            aria-labelledby="settings-license-label"
            aria-describedby="settings-license-description"
            onClick={() => {
              try {
                onHideLicenseTabChange(!hideLicenseTab);
                setTabSaveFailed(false);
              } catch {
                setTabSaveFailed(true);
              }
            }}>
            <span className="notification-copy">
              <strong id="settings-license-label">운전면허 탭 숨기기</strong>
              <span id="settings-license-description">탭과 홈 안내 말풍선을 숨겨요.</span>
            </span>
            <span className="notification-switch" aria-hidden="true"><span /></span>
          </button>
          {!hideLicenseTab && (
            <button
              type="button" role="switch" data-action="card"
              aria-checked={licenseHintEnabled}
              aria-labelledby="settings-license-hint-label"
              aria-describedby="settings-license-hint-description"
              onClick={() => {
                try {
                  onLicenseHintChange(!licenseHintEnabled);
                  setTabSaveFailed(false);
                } catch {
                  setTabSaveFailed(true);
                }
              }}
            >
              <span className="notification-copy">
                <strong id="settings-license-hint-label">운전면허 안내 말풍선</strong>
                <span id="settings-license-hint-description">홈에서 운전면허 탭의 위치를 알려줘요.</span>
              </span>
              <span className="notification-switch" aria-hidden="true"><span /></span>
            </button>
          )}
        </div>
        {tabSaveFailed && <p role="alert">하단 메뉴 설정을 저장하지 못했어요.</p>}
      </section>
      <section className="settings-group" aria-labelledby="settings-notices">
        <h2 id="settings-notices">앱 내 알림</h2>
        {readFailed ? (
          <div className="notifications-error" role="alert">
            <p>알림 설정을 읽지 못했어요. 기기 저장 공간을 확인해 주세요.</p>
            <Button variant="light" onClick={refresh}>
              다시 읽기
            </Button>
          </div>
        ) : !prefs ? (
          <LoadingStatus>알림 설정을 불러오는 중…</LoadingStatus>
        ) : (
          <div className="notification-options">
            {options.map(({ key, label, description }) => (
              <button
                type="button"
                role="switch"
                key={key}
                data-action="card"
                disabled={saving}
                aria-checked={prefs[key]}
                aria-labelledby={`notification-${key}-label`}
                aria-describedby={`notification-${key}-description`}
                onClick={() => toggle(key)}
              >
                <span className="notification-copy">
                  <strong id={`notification-${key}-label`}>{label}</strong>
                  <span id={`notification-${key}-description`}>
                    {description}
                  </span>
                </span>
                <span className="notification-switch" aria-hidden="true">
                  <span />
                </span>
              </button>
            ))}
          </div>
        )}
        {saving && <LoadingStatus>알림 설정을 저장하는 중…</LoadingStatus>}
        {writeFailed && (
          <p className="notifications-error" role="alert">
            변경을 저장하지 못했어요. 기기 저장 공간을 확인한 뒤 다시 시도해
            주세요.
          </p>
        )}
      </section>
      <p className="settings-device-note">설정은 이 기기에 저장돼요.</p>
    </section>
  );
}

type TripNotice = { tripId: string; kind: Kind; text: string };

/** Called from confirmed, new events. Opening an old result never invokes these callbacks. */
export function useTripNotifications(
  activeResultId: string | null | undefined,
) {
  const [candidate, setCandidate] = useState<TripNotice | null>(null);
  const [current, setCurrent] = useState<TripNotice | null>(null);
  const consumed = useRef<Partial<Record<Kind, string>>>({});
  const visible = useRef(activeResultId);
  useLayoutEffect(() => {
    visible.current = activeResultId;
    if (!activeResultId) setCandidate(null);
  }, [activeResultId]);
  useLayoutEffect(() => {
    setCurrent(null);
    if (!candidate || candidate.tripId !== activeResultId) return;
    const controller = new AbortController();
    void readNotificationPreferences(controller.signal)
      .then((prefs) => {
        if (!controller.signal.aborted && prefs[candidate.kind])
          setCurrent(candidate);
      })
      .catch(() => {
        /* A failed read must not re-enable an alert that may be muted. */
      });
    return () => controller.abort();
  }, [activeResultId, candidate]);

  const publish = useCallback((tripId: string, kind: Kind, text: string) => {
    if (!tripId || consumed.current[kind] === tripId) return;
    consumed.current[kind] = tripId;
    if (kind === "saved" || visible.current === tripId)
      setCandidate({ tripId, kind, text });
  }, []);
  const tripSaved = useCallback(
    (id: string) => publish(id, "saved", "지난 주행 기록에 저장했어요."),
    [publish],
  );
  return {
    notice: current?.tripId === activeResultId ? current : null,
    dismiss: () => {
      setCandidate(null);
      setCurrent(null);
    },
    tripSaved,
    levelUp: (id: string, receipt: CompletedUseReceipt) => {
      if (
        !receipt.already_completed &&
        receipt.awarded_xp > 0 &&
        receipt.previousLevel != null &&
        receipt.level > receipt.previousLevel
      )
        publish(id, "level", `아바타가 Lv. ${receipt.level}에 도달했어요.`);
    },
  };
}

export function TripNotificationBanner({
  notice,
  onDismiss,
}: {
  notice: TripNotice | null;
  onDismiss: () => void;
}) {
  if (!notice) return null;
  if (notice.kind === "saved")
    return <TripSaveStatus saved onDismiss={onDismiss} />;
  return (
    <div className="trip-notification">
      <span className="notification-icon">
        <AppIcon name="star" />
      </span>
      <span role="status">{notice.text}</span>
      <IconBtn label="알림 닫기" onClick={onDismiss}>
        ×
      </IconBtn>
    </div>
  );
}
