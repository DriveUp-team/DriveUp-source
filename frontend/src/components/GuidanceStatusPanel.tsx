import { guidanceCopy, type GuidanceStatus } from "../navigation/presentation";

export default function GuidanceStatusPanel({
  status,
  onRetry,
}: {
  status: GuidanceStatus;
  onRetry: () => void;
}) {
  const copy = guidanceCopy[status];
  return (
    <section
      className={`guidance-state guidance-state--${status}`}
      role="status"
      aria-live="polite"
      data-guidance-state={status}
    >
      <span aria-hidden="true" className="guidance-state-icon">
        {copy.icon}
      </span>
      <div>
        <h2>{copy.title}</h2>
        <p>{copy.detail}</p>
      </div>
      {status === "offline" && (
        <button data-action="secondary" onClick={onRetry}>
          다시 시도
        </button>
      )}
    </section>
  );
}
