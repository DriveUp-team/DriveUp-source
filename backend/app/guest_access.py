"""Install-scoped guests for the opt-in, loopback preview backend."""
from datetime import datetime, timezone
from contextlib import closing
from hashlib import sha256
from pathlib import Path
import re
import sqlite3


def guest_identity(token: str) -> str | None:
    if not re.fullmatch(r"[0-9a-f]{64}", token):
        return None
    return "guest:" + sha256(token.encode("ascii")).hexdigest()


class GuestBudget:
    def __init__(self, path: Path, daily_calls: int):
        self.path = path
        self.daily_calls = daily_calls
        with closing(sqlite3.connect(path)) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS guest_budget (
                day TEXT NOT NULL, identity TEXT NOT NULL, used INTEGER NOT NULL,
                PRIMARY KEY (day, identity))""")

    def consume(self, identity: str, cost: int) -> bool:
        day = datetime.now(timezone.utc).date().isoformat()
        with closing(sqlite3.connect(self.path, isolation_level="IMMEDIATE")) as db, db:
            db.execute("BEGIN IMMEDIATE")
            for key, amount, limit in (("all-requests", 1, 3000), ("all-provider", cost, self.daily_calls),
                                       (identity, cost, min(30, self.daily_calls))):
                if not amount:
                    continue
                used = db.execute("SELECT used FROM guest_budget WHERE day=? AND identity=?", (day, key)).fetchone()
                if (used[0] if used else 0) + amount > limit:
                    db.rollback()
                    return False
                db.execute("""INSERT INTO guest_budget VALUES (?, ?, ?)
                    ON CONFLICT(day, identity) DO UPDATE SET used=used+excluded.used""", (day, key, amount))
            db.execute("DELETE FROM guest_budget WHERE day < ?", (day,))
        return True
