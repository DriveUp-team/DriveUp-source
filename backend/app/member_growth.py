"""Record growth from the member navigation state machine's completion event."""
from datetime import datetime, timezone
import json

from .growth import VerifiedCompletion, VerifiedPassage, completion_reward, passage_breakdown


def record_member_reward(store, connection, user, attempt, completion_id):
    """Persist the receipt and account totals inside the navigation transaction."""
    # The member state machine checks route ownership, version, location source,
    # and fresh destination fixes before persisting an arrival. ABORTED includes
    # cancellation before navigation, so it earns no XP.
    arrived = attempt.state == "ARRIVAL_ESTIMATED"
    passages = []
    if arrived and attempt.route_version == 1 and attempt.location_source == "LIVE":
        passages = [VerifiedPassage(passage_id=row[0], kind=row[1]) for row in connection.execute(
            "SELECT passage_id,kind FROM member_navigation_passages WHERE attempt_id=?", (attempt.id,))]
    awarded, completed = completion_reward(VerifiedCompletion(
        location_source=attempt.location_source,
        completion_kind="arrival_estimate" if arrived else "cancelled",
        navigation_started=arrived,
        valid_location_received=arrived,
        passages=passages,
    ), real_route=True)
    # Only an applied reroute increments the version. A rerouted arrival still
    # counts as a completion, and a failed reroute leaves the XP eligibility intact.
    if attempt.route_version != 1:
        awarded = 0
    breakdown = [{"kind": "arrival", "count": 1, "xp": 20}, *passage_breakdown(passages)] if awarded else []
    connection.execute("INSERT INTO member_navigation_reward_detail(attempt_id,breakdown) VALUES(?,?)",
                       (attempt.id, json.dumps(breakdown)))
    connection.execute("""
        INSERT INTO growth_member_rewards
            (completion_id, attempt_id, user, completion_kind, location_source,
             route_version, awarded_xp, created)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (completion_id, attempt.id, user, attempt.state, attempt.location_source,
          attempt.route_version, awarded, datetime.now(timezone.utc).isoformat()))
    if completed:
        store.ensure(connection, user)
        connection.execute(
            "UPDATE profiles SET xp=xp+?,completed=completed+1 WHERE user=?", (awarded, user),
        )
