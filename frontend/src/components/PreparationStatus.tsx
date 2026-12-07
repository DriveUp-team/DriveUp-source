import Mascot from "./Mascot";
import { Spinner } from "./ui";
import "./preparation-status.css";

export default function PreparationStatus({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <div className="preparation-status" role="status">
      <div className="preparation-status-copy">
        <strong>{title}</strong>
        <p>{message}</p>
      </div>
      <span className="preparation-status-indicator" aria-hidden="true">
        <Spinner />
        <Mascot pose="waiting" />
      </span>
    </div>
  );
}
