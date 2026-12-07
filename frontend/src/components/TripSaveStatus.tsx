import { IconBtn, LoadingStatus } from "./ui";
import "./trip-save-status.css";

export default function TripSaveStatus({
  saved = false,
  onDismiss,
}: {
  saved?: boolean;
  onDismiss?: () => void;
}) {
  if (!saved) return <LoadingStatus>주행 기록 저장 중</LoadingStatus>;
  return (
    <div className="trip-save-status" role="status" aria-atomic="true">
      <span
        className="trip-save-status-icon"
        aria-hidden="true"
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path
            d="m5 12 4 4L19 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <div className="trip-save-status-copy">
        <strong>주행 기록을 저장했어요</strong>
        <p>기록 탭에서 이 주행 결과를 다시 볼 수 있어요.</p>
      </div>
      {onDismiss && (
        <IconBtn label="알림 닫기" onClick={onDismiss}>
          ×
        </IconBtn>
      )}
    </div>
  );
}
