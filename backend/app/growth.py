"""Growth rules. Verified navigation facts must come from the main backend."""

from collections import Counter
from typing import Literal

from pydantic import Field, StrictBool, StrictStr

from .models import Model

AVATAR_STAGES = ((0, "새싹"), (100, "입문"), (250, "탐험"), (450, "경험"))
PASSAGE_XP = {"left": 2, "right": 2, "merge": 2, "unprotected_left": 4, "unsignalized": 4,
              "speed_compliant": 5, "school_speed_compliant": 5}


class VerifiedPassage(Model):
    # Stable physical passage occurrence, preserved across reroutes and retries.
    passage_id: StrictStr = Field(min_length=1, max_length=160)
    kind: Literal[
        "left", "right", "merge", "unprotected_left", "unsignalized",
        "speed_compliant", "school_speed_compliant",
    ]


class VerifiedCompletion(Model):
    """Internal input only; never deserialize browser claims into this object."""

    location_source: Literal["LIVE", "REPLAY", "MOCK"]
    completion_kind: Literal["arrival_estimate", "self_report", "stopped", "cancelled"]
    navigation_started: StrictBool
    valid_location_received: StrictBool
    passages: list[VerifiedPassage] = Field(default_factory=list)


def passage_breakdown(passages):
    unique = {}
    for passage in passages:
        group = "speed" if passage.kind in ("speed_compliant", "school_speed_compliant") else "maneuver"
        key = (passage.passage_id, group)
        old = unique.get(key)
        if old is None or PASSAGE_XP[old] < PASSAGE_XP[passage.kind] or passage.kind == "school_speed_compliant":
            unique[key] = passage.kind
    counts = Counter(unique.values())
    return [{"kind": kind, "count": counts[kind], "xp": counts[kind] * points}
            for kind, points in PASSAGE_XP.items() if counts[kind]]


def completion_reward(completion: VerifiedCompletion, real_route: bool) -> tuple[int, bool]:
    if (not real_route or completion.location_source != "LIVE"
            or not completion.navigation_started or not completion.valid_location_received
            or completion.completion_kind != "arrival_estimate"):
        return 0, False
    return 20 + sum(row["xp"] for row in passage_breakdown(completion.passages)), True

def next_member_achievements(first_search: bool, completions: int) -> list[dict]:
    goals = []
    if not first_search:
        goals.append({"title": "첫 경로 검색", "completed": 0, "target": 1})
    if not completions:
        goals.append({"title": "첫 이용 완료", "completed": 0, "target": 1})
    first_target = (completions // 5 + 1) * 5
    for index in range(3 - len(goals)):
        target = first_target + index * 5
        goals.append({"title": f"이용 완료 {target}회", "completed": completions, "target": target})
    return goals


def member_avatar_achievements(xp: int) -> list[str]:
    return [f"{stage} 아바타" for threshold, stage in AVATAR_STAGES[1:] if xp >= threshold]


def growth_summary(xp: int, completions: int, *, first_search: bool | None = None) -> dict:
    if xp < 0 or completions < 0:
        raise ValueError("negative growth values")
    level = sum(xp >= threshold for threshold, _ in AVATAR_STAGES)
    return {"xp":xp, "level":level, "avatar_stage":AVATAR_STAGES[level - 1][1],
            "completed_sessions":completions,
            "achievements":(["첫 경로 검색"] if (xp > 0 if first_search is None else first_search) else [])
                + (["첫 이용 완료"] if completions else [])
                + [f"이용 완료 {count}회" for count in range(5, completions + 1, 5)],
            "notice":"이용 경험 표시입니다. 실제 주행 확인이나 안전운전 인증이 아닙니다."}
