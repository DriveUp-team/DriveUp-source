"""Development-only replay of an explicit private catalogue. No HTTP or key use."""
import json
from pathlib import Path

from .kakao import ProviderError, parse_candidates, parse_route, require_usable_collection
from .models import Point


class ReplayProvider:
    def __init__(self, private_dir: Path):
        self.private_dir = private_dir.resolve()
        catalogue = self.private_dir / "browser_replay_catalogue.json"
        data = json.loads(catalogue.read_text(encoding="utf-8"))
        self.samples = data["samples"]
        self.places = data["places"]
        self._maneuvers = {}
        for sample in self.samples:
            for capture in sample["captures"]:
                self.capture_path(capture["path"])

    def capture_path(self, relative: str) -> Path:
        path = (self.private_dir / relative).resolve()
        if not path.is_relative_to(self.private_dir) or not path.is_file():
            raise ValueError("replay capture must be an existing file below data/private")
        return path

    def public_samples(self) -> list[dict]:
        return [{key: sample[key] for key in ("id", "origin", "destination", "observed_date")}
                for sample in self.samples]

    async def places_for(self, query: str) -> list[dict]:
        query = query.strip().replace(" ", "")
        return [place for place in self.places if query in (place["name"] + place["address"]).replace(" ", "")]

    def sample_for(self, origin: Point, destination: Point) -> dict:
        for sample in self.samples:
            if (Point(**{k: sample["origin"][k] for k in ("latitude", "longitude")}) == origin and
                    Point(**{k: sample["destination"][k] for k in ("latitude", "longitude")}) == destination):
                return sample
        raise ProviderError("저장된 표본에 없는 출발지·목적지 조합입니다. REPLAY 표본을 선택하세요. 새 API는 호출하지 않았습니다.")

    async def collect(self, origin: Point, destination: Point) -> tuple[list, dict]:
        sample = self.sample_for(origin, destination)
        routes, failures, raw_count = [], {}, 0
        for capture in sample["captures"]:
            payload = json.loads(self.capture_path(capture["path"]).read_text(encoding="utf-8"))
            parsed, rejected = parse_candidates(payload, capture["priority"])
            for raw in payload["routes"]:
                if raw.get("result_code") != 0:
                    continue
                try:
                    route = parse_route(raw, capture["priority"])
                except ProviderError:
                    continue
                if route is None:
                    continue
                points = []
                count = 0
                for section in raw.get("sections", []):
                    guides=section.get("guides")
                    if not isinstance(guides,list):
                        continue
                    for guide in guides:
                        if guide.get("type") != 1:
                            continue
                        count += 1
                        if any(type(guide.get(k)) not in (int,float) for k in ("x","y")):
                            continue
                        try:
                            point = Point(longitude=guide["x"], latitude=guide["y"])
                        except (KeyError, TypeError, ValueError):
                            continue
                        points.append({"number": count, **point.model_dump()})
                self._maneuvers.setdefault(route.id, {"mode": "REPLAY", "route_id": route.id,
                    "basis": "provider_guide_type_1", "count": route.left_turns,
                    "points": points, "missing_positions": count-len(points)})
            raw_count += len(payload["routes"])
            routes.extend(parsed)
            for reason, count in rejected.items():
                failures[reason] = failures.get(reason, 0) + count
        try:
            require_usable_collection(routes, failures)
        except ProviderError as error:
            raise ProviderError(f"REPLAY {sample['id']} ({sample['observed_date']} 저장 응답): {error}") from None
        return routes, {
            "request_count": 0, "request_success_count": 0, "request_success_rate": None, "requests": [],
            "raw_candidate_count": raw_count, "parsed_candidate_count": len(routes),
            "parse_failure_count": raw_count - len(routes), "parse_failures": failures,
            "candidate_strategy": {"kind": "saved_provider_replay", "priorities": [c["priority"] for c in sample["captures"]]},
            "replay_sample_id": sample["id"], "observed_date": sample["observed_date"],
            "saved_request_count": len(sample["captures"]), "live_api_calls": 0,
        }

    def maneuvers_for(self, route_id):
        return self._maneuvers.get(route_id)

    def guidance_for(self, sample_id, candidate):
        """Resolve the exact retained observation, never a near/alternative geometry."""
        sample = next(s for s in self.samples if s["id"] == sample_id)
        matches = []
        for capture in sample["captures"]:
            payload = json.loads(self.capture_path(capture["path"]).read_text(encoding="utf-8"))
            for raw in payload["routes"]:
                try:
                    parsed = parse_route(raw, capture["priority"])
                except ProviderError:
                    continue
                if parsed is None:
                    continue
                value = parsed.model_dump()
                fields = ("geometry", "duration_sec", "distance_m", "left_turns", "right_turns", "uturns", "guide_count", "road_detail_fingerprint")
                if all(value.get(k) == candidate.get(k) for k in fields):
                    matches.append(raw)
        if not matches:
            raise ValueError("Saved guidance unavailable")
        # Equal comparison features need not mean equal guidance. Reject ambiguity.
        first = matches[0]
        if any(r["sections"] != first["sections"] for r in matches[1:]):
            raise ValueError("Ambiguous saved guidance")
        return {"schema": 1, "route_id": candidate["id"], "route_version": 1,
                "route_source": "REAL", "location_source": "REPLAY",
                "observed_date": sample["observed_date"], "raw_route": first}
