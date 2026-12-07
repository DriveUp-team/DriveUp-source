export default function SavedCompletionCount({
  completed,
}: {
  completed?: number;
}) {
  if (completed === undefined) return null;
  return (
    <dl className="saved-completion-count">
      <dt>저장된 이용 완료</dt>
      <dd>{completed.toLocaleString("ko-KR")}회</dd>
    </dl>
  );
}
