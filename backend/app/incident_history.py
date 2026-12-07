"""Display explicitly dated public incident records on the direction actually travelled."""
from datetime import datetime, timezone
from functools import lru_cache
import json
from pathlib import Path

from .its_incidents import parse_events, route_report

MAX_SNAPSHOT_BYTES = 1024 * 1024


def configured_incident_history(path: Path):
    @lru_cache(maxsize=1)
    def read_snapshot(mtime_ns, size):
        if not 0 < size <= MAX_SNAPSHOT_BYTES:
            raise ValueError("Invalid incident snapshot size")
        with path.open("rb") as handle:
            raw = handle.read(MAX_SNAPSHOT_BYTES + 1)
        if len(raw) != size:
            raise ValueError("Incident snapshot size changed during load")
        snapshot = json.loads(raw)
        checked_at = datetime.fromisoformat(snapshot["checked_at"])
        show_until = datetime.fromisoformat(snapshot["show_until"])
        if checked_at.utcoffset() is None or show_until.utcoffset() is None or show_until <= checked_at:
            raise ValueError("Invalid incident snapshot timestamps")
        events, _ = parse_events(snapshot["event_info_xml"].encode("utf-8"), checked_at)
        return checked_at, show_until, events

    def match(project, paths, matches, now):
        stat = path.stat()
        checked_at, show_until, events = read_snapshot(stat.st_mtime_ns, stat.st_size)
        if not checked_at <= now < show_until:
            return [None] * len(paths)
        results = []
        for line, matched in zip(paths, matches, strict=True):
            report = route_report(line, matched, events, False, project, checked_at)
            items = report["items"]
            results.append({
                "source": "its",
                "checked_at": checked_at.astimezone(timezone.utc).isoformat(),
                "items": items,
            } if items else None)
        return results

    return match
