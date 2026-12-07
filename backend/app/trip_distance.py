"""Observed GPS travel per navigation attempt, across route versions."""
import math

MAX_GAP_MS = 30_000
MAX_SPEED_MPS = 65


def metres(a, b):
    y1, y2 = math.radians(a[1]), math.radians(b[1])
    h = math.sin((y2-y1)/2)**2 + math.cos(y1)*math.cos(y2)*math.sin(math.radians(b[0]-a[0])/2)**2
    return 6371000 * 2 * math.asin(min(1, math.sqrt(h)))


def observe(connection, attempt_id, fixes, now, anchors):
    """Watermark deduplicates overlapping batches and retried match/finish requests."""
    row = connection.execute("""
        SELECT r.started_at, d.meters, d.pairs, d.partial, d.last_stamp FROM member_navigation_records r
        LEFT JOIN member_navigation_distance d ON d.attempt_id=r.attempt_id WHERE r.attempt_id=?
    """, (attempt_id,)).fetchone()
    started = int(row["started_at"] * 1000)
    meters, pairs, partial = row["meters"] or 0., row["pairs"] or 0, bool(row["partial"])
    # Only a timestamp and totals are durable. A lost in-memory anchor starts a
    # new segment, including after a worker restart or transaction rollback.
    watermark = row["last_stamp"]
    cached_stamp, cached = anchors.get(attempt_id, (None, None))
    cursor = cached if cached_stamp == watermark else None
    changed = False
    for fix in fixes:
        stamp = fix.observed_at_ms
        if (stamp < started - 5000 or stamp > now * 1000 + 1000 or now * 1000 - stamp > 90_000
                or fix.accuracy_m > 30 or (watermark is not None and stamp <= watermark)):
            continue
        changed = True
        point = [fix.longitude, fix.latitude]
        if not cursor or stamp - watermark > MAX_GAP_MS:
            partial |= watermark is not None or stamp - started > MAX_GAP_MS
        else:
            step = metres(cursor["anchor"], point)
            # Keep an anchor through small movements so slow travel can accumulate.
            uncertainty = max(3., cursor["accuracy"], fix.accuracy_m)
            if step > MAX_SPEED_MPS * (stamp - watermark) / 1000 + 2 * uncertainty:
                partial = True
            else:
                pairs += 1
                if step <= uncertainty:
                    # The last received stamp and movement anchor are separate.
                    watermark = stamp
                    continue
                meters += step
        watermark = stamp
        cursor = {"anchor": point, "accuracy": fix.accuracy_m}
    if changed:
        connection.execute("""
            INSERT INTO member_navigation_distance(attempt_id,meters,pairs,partial,last_stamp) VALUES(?,?,?,?,?)
            ON CONFLICT(attempt_id) DO UPDATE SET meters=excluded.meters,pairs=excluded.pairs,
                partial=excluded.partial,last_stamp=excluded.last_stamp
        """, (attempt_id, meters, pairs, partial, watermark))
        anchors[attempt_id] = watermark, cursor
        anchors.move_to_end(attempt_id)
        while len(anchors) > 256:
            anchors.popitem(last=False)


def close(connection, attempt_id, now, anchors):
    connection.execute("""UPDATE member_navigation_distance SET partial=1
                          WHERE attempt_id=? AND ?-last_stamp>?""", (attempt_id, now*1000, MAX_GAP_MS))
    anchors.pop(attempt_id, None)
