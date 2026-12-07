from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, model_validator

class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

class Point(Model):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)

class Preferences(Model):
    left_turn: int = Field(default=2, ge=0, le=4, strict=True)
    # Existing request fields remain valid.  The added v2 settings are optional
    # for older clients and make the documented base weights explicit.
    right_turn: int | None = Field(default=None, ge=0, le=4, strict=True)
    # This is the long-standing persisted/API default.  It is deliberately
    # independent from the v2 *per-event* U-turn factor (4) in routing.py.
    uturn: int = Field(default=3, ge=0, le=4, strict=True)
    congestion: int = Field(default=2, ge=0, le=4, strict=True)
    complex_maneuver: int | None = Field(default=None, ge=0, le=4, strict=True)
    max_extra_minutes: int = Field(default=10, ge=0, le=30, strict=True)
    max_extra_minutes_per_100km: int | None = Field(default=None, ge=0, le=30, strict=True)


class OnboardingPreferences(Preferences):
    max_extra_minutes_per_100km: int = Field(ge=0, le=30, strict=True)


class OnboardingComplete(Model):
    action: Literal["complete"]
    preferences: OnboardingPreferences


class OnboardingSkip(Model):
    action: Literal["skip"]


OnboardingRequest = Annotated[OnboardingComplete | OnboardingSkip, Field(discriminator="action")]


AvatarKind = Literal["chick", "parrot", "penguin"]


class AvatarSelection(Model):
    avatar_kind: AvatarKind


class AnalyzeRequest(Model):
    origin: Point
    destination: Point
    preferences: Preferences = Field(default_factory=Preferences)
    scenario: Literal["normal", "single", "missing_traffic", "failure"] = "normal"

    @model_validator(mode="after")
    def distinct_points(self):
        if self.origin == self.destination:
            raise ValueError("출발지와 목적지는 달라야 합니다.")
        return self

class TrafficSegment(Model):
    # Both vertex indices are inclusive; adjacent spans can share an endpoint.
    start_index: int = Field(ge=0, strict=True)
    end_index: int = Field(gt=0, strict=True)
    level: Literal["clear", "slow", "heavy"]


class Route(Model):
    # Private attrs survive dedup model_copy but never enter API JSON/schema.
    _guidance_snapshot: dict | None = PrivateAttr(default=None)
    _guidance_traffic_segments: list[dict] = PrivateAttr(default_factory=list)
    _guidance_received_at: str | None = PrivateAttr(default=None)
    _guidance_source_priority: str | None = PrivateAttr(default=None)
    _guidance_failure: str = PrivateAttr(default="NOT_CAPTURED")
    id: str
    duration_sec: int = Field(gt=0, strict=True)
    distance_m: int = Field(gt=0, strict=True)
    left_turns: int | None = Field(default=None, ge=0)
    right_turns: int | None = Field(default=None, ge=0)
    uturns: int | None = Field(default=None, ge=0)
    # Official guide types can signal access/interchange complexity.  This is
    # not a lane-change count or a safety measurement.
    complex_maneuvers: int | None = Field(default=None, ge=0)
    congestion: float | None = Field(default=None, ge=0, le=1)
    traffic_coverage: float = Field(default=0, ge=0, le=1)
    # Provider-supplied observables. They are preserved for comparison and
    # future UI/navigation work, but are not silently added to the burden
    # score because no corresponding user preference is in the current API.
    traffic_speed_kph: float | None = Field(default=None, ge=0)
    traffic_speed_coverage: float = Field(default=0, ge=0, le=1)
    guide_count: int | None = Field(default=None, ge=0)
    toll_krw: int | None = Field(default=None, ge=0)
    taxi_fare_krw: int | None = Field(default=None, ge=0)
    geometry: list[Point] = Field(default_factory=list)
    traffic_segments: list[TrafficSegment] = Field(default_factory=list)
    # A hash of provider road-detail fields, when all of them are available.
    # It is an internal de-duplication hint, not a road/segment identifier and
    # must never be presented as one to API consumers.
    road_detail_fingerprint: str | None = Field(default=None, exclude=True)
    source_priorities: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)

class SessionRequest(Model):
    search_id: str = Field(min_length=1, max_length=80)
    route_id: str = Field(min_length=1, max_length=80)
