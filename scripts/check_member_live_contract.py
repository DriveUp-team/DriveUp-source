"""Exercise member navigation and growth over HTTP with SYNTHETIC fixes only.

Requires run_member_ui_fixture.py. Refuses non-loopback endpoints and requires
the synthetic fixture marker before creating any test records. This does not
test Android sensors, OAuth, map rendering, speech, or real driving.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import time
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from uuid import uuid4

ORIGIN = {"latitude": 37.0, "longitude": 127.0}
DESTINATION = {"latitude": 37.002, "longitude": 127.0}
PREFIX = "/api/v1/navigation/sessions"
GROWTH = "/api/v1/growth"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8032")
    parser.add_argument("--report", type=Path,
                        default=Path("reports/member-native-contract-20261109/result.json"))
    args = parser.parse_args()
    parsed = urlparse(args.url)
    if (parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or
            parsed.path not in ("", "/") or parsed.query or parsed.fragment or parsed.username):
        parser.error("Use the dedicated HTTP loopback fixture only.")
    base = args.url.rstrip("/")
    calls = 0

    def request(path, body=None, *, token="a.b.c", expected=200):
        nonlocal calls
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        req = Request(base + path,
                      data=json.dumps(body).encode() if body is not None else None,
                      headers=headers, method="POST" if body is not None else "GET")
        try:
            response = urlopen(req, timeout=20)
        except HTTPError as error:
            response = error
        with response:
            assert response.headers.get("X-DriveUp-Test-Fixture") == "synthetic-only", "Not the isolated fixture"
            result = json.load(response)
            assert response.status == expected, f"{path}: expected {expected}, received {response.status}"
        calls += 1
        return result

    def fix(point, age_ms=0):
        return {**point, "accuracy_m": 5.0, "observed_at_ms": int(time.time() * 1000) - age_ms}

    request("/health")  # Mandatory fixture check before all mutations.
    request(GROWTH, token=None, expected=401)
    other_growth = request(GROWTH, token="d.e.f")
    request(PREFIX + "/active", token=None, expected=401)
    request(PREFIX + "/active", token="invalid.test.token", expected=401)
    old = request(PREFIX + "/active")["attempt"]
    if old:
        request(PREFIX + "/" + old["id"] + "/finish",
                {"route_version": old["route_version"], "outcome": "ABORTED"})
    baseline = len(request(PREFIX + "?limit=100")["items"])
    before_search = request(GROWTH)
    search = {"origin": ORIGIN, "destination": DESTINATION}
    analyzed = request("/api/v1/routes/analyze", search)
    after_search = request(GROWTH)
    first_search_xp = 0 if "첫 경로 검색" in before_search["achievements"] else 5
    assert after_search["xp"] == before_search["xp"] + first_search_xp
    assert "첫 경로 검색" in after_search["achievements"]
    request("/api/v1/routes/analyze", search)
    assert request(GROWTH) == after_search
    start = {"request_id": "native-contract-" + str(uuid4()),
             "search_id": analyzed["search_id"], "route_id": analyzed["routes"][0]["id"],
             "location_source": "LIVE"}
    attempt = request(PREFIX, start)
    assert attempt["state"] == "READY" and attempt["location_source"] == "LIVE"
    assert request(PREFIX, start)["id"] == attempt["id"]
    request(PREFIX, {**start, "location_source": "REPLAY"}, expected=409)
    endpoint = PREFIX + "/" + attempt["id"]
    request(endpoint, token="d.e.f", expected=404)
    request(endpoint + "/guidance", token="d.e.f", expected=404)
    bundle = request(endpoint + "/guidance")
    assert bundle["route_version"] == bundle["stored_route_version"] == 1
    request(endpoint + "/matched", {"route_version": 1, "fix": fix(ORIGIN, 6000)}, expected=409)
    far = {**ORIGIN, "longitude": 127.001}
    request(endpoint + "/matched", {"route_version": 1, "fix": fix(far)}, expected=409)
    assert request(endpoint)["state"] == "READY"
    midpoint = {**ORIGIN, "latitude": 37.001}
    attempt = request(endpoint + "/matched", {"route_version": 1, "fix": fix(midpoint)})
    assert attempt["state"] == "NAVIGATING"
    assert len(request(PREFIX + "?limit=100")["items"]) == baseline
    request(endpoint + "/finish", {"route_version": 1, "outcome": "REPLAY_FINISHED"}, expected=409)

    # A reroute preserves attempt identity and advances navigation version, while
    # the individual stored search version remains 1.
    new_origin = {"latitude": 37.0007, "longitude": 127.0008}
    reroute = {"route_version": 1, "generation": 0, "course_deg": 90,
               "request_id": "reroute-" + str(uuid4()), "fix": fix(new_origin)}
    updated = request(endpoint + "/reroute", reroute)
    assert updated["attempt"]["id"] == attempt["id"]
    assert updated["attempt"]["route_version"] == 2
    assert updated["attempt"]["reroute_generation"] == 1
    assert updated["attempt"]["state"] == "READY"
    assert updated["bundle"]["route_version"] == 2
    assert updated["bundle"]["stored_route_version"] == 1
    assert updated["bundle"]["request_snapshot"]["origin"] == new_origin
    assert updated["bundle"]["request_snapshot"]["destination"] == DESTINATION
    assert len(request(PREFIX + "?limit=100")["items"]) == baseline
    retry = request(endpoint + "/reroute", reroute)
    assert retry == updated, "Lost successful reply must recover exactly the same reroute"
    assert request(GROWTH) == after_search, "Rerouting must not award search XP"
    changed = {**reroute, "fix": {**reroute["fix"], "observed_at_ms": reroute["fix"]["observed_at_ms"] + 1}}
    request(endpoint + "/reroute", changed, expected=409)
    request(endpoint + "/matched", {"route_version": 1, "fix": fix(new_origin)}, expected=409)
    attempt = request(endpoint + "/matched", {"route_version": 2, "fix": fix(new_origin)})
    assert attempt["state"] == "NAVIGATING"
    request(endpoint + "/reroute", {"route_version": 2, "generation": 1,
            "request_id": "too-soon-" + str(uuid4()), "fix": fix(new_origin)}, expected=429)

    # A rerouted arrival still requires fresh estimates to count as completed.
    # Cached arrival fixes cannot be reused after the user waits before ending.
    stale = [fix(DESTINATION, age) for age in (7000, 6500, 6000)]
    request(endpoint + "/finish", {"route_version": 2, "outcome": "ARRIVAL_ESTIMATED", "fixes": stale}, expected=409)
    imprecise = {**fix(DESTINATION), "accuracy_m": 21}
    request(endpoint + "/finish", {"route_version": 2, "outcome": "ARRIVAL_ESTIMATED", "fixes": [imprecise]}, expected=409)
    assert request(endpoint)["state"] == "NAVIGATING"
    finish = {"route_version": 2, "outcome": "ARRIVAL_ESTIMATED",
              "fixes": [fix(DESTINATION)]}
    result = request(endpoint + "/finish", finish)
    assert result["state"] == "ARRIVAL_ESTIMATED"
    assert result["completion_kind"] == "ARRIVAL_ESTIMATED"
    assert result["distance_kind"] == "PLANNED_ROUTE"
    assert result["reward_status"] == "NO_REWARD" and result["awarded_xp"] == 0
    after_reroute = request(GROWTH)
    assert after_reroute["xp"] == after_search["xp"]
    assert after_reroute["completed_sessions"] == after_search["completed_sessions"] + 1
    assert request(endpoint + "/finish", finish) == result
    request(endpoint + "/finish", {"route_version": 2, "outcome": "ABORTED"}, expected=409)
    request(endpoint + "/guidance", expected=409)
    assert request(PREFIX, start) == result, "Old create retry must not resurrect a finished attempt"
    assert request(PREFIX + "/active")["attempt"] is None
    items = request(PREFIX + "?limit=100")["items"]
    assert len(items) == baseline + 1 and items[0] == result
    assert request(GROWTH) == after_reroute

    original = request(PREFIX, {**start, "request_id": "original-" + str(uuid4())})
    original_url = PREFIX + "/" + original["id"]
    request(original_url + "/matched", {"route_version": 1, "fix": fix(ORIGIN)})
    arrival = {"route_version": 1, "outcome": "ARRIVAL_ESTIMATED",
               "fixes": [fix(DESTINATION, age) for age in (300, 200, 100)]}
    awarded = request(original_url + "/finish", arrival)
    assert awarded["reward_status"] == "AWARDED" and awarded["awarded_xp"] == 20
    assert request(original_url + "/finish", arrival) == awarded
    after_arrival = request(GROWTH)
    assert after_arrival["xp"] == after_reroute["xp"] + 20
    assert after_arrival["completed_sessions"] == after_reroute["completed_sessions"] + 1

    replay = request(PREFIX, {**start, "request_id": "replay-" + str(uuid4()), "location_source": "REPLAY"})
    replay_url = PREFIX + "/" + replay["id"]
    request(replay_url + "/matched", {"route_version": 1, "fix": fix(ORIGIN)})
    replay_result = request(replay_url + "/finish", {"route_version": 1, "outcome": "REPLAY_FINISHED"})
    assert replay_result["reward_status"] == "NO_REWARD" and replay_result["awarded_xp"] == 0

    cancelled = request(PREFIX, {**start, "request_id": "cancel-" + str(uuid4())})
    cancelled_result = request(PREFIX + "/" + cancelled["id"] + "/finish",
                               {"route_version": 1, "outcome": "ABORTED"})
    assert cancelled_result["reward_status"] == "NO_REWARD" and cancelled_result["awarded_xp"] == 0
    assert request(GROWTH) == after_arrival
    assert request(GROWTH, token="d.e.f") == other_growth

    report = {"passed": True, "environment": "synthetic-provider-and-fixes-real-FastAPI-SQLite",
              "requests": calls,
              "tested": ["Bearer rejection", "account isolation", "stable create retries", "fresh start matching",
                         "reroute identity and versions", "reroute retry payload identity", "reroute rate limit",
                         "stale and imprecise arrival fixes rejected", "explicit estimated arrival",
                         "immutable finish outcome and duplicate suppression", "history persistence",
                         "first real search +5", "original LIVE arrival +20 once", "rerouted arrival +0",
                         "replay/cancellation +0", "growth account isolation"],
              "actualAndroidSensorsOAuthSpeechMapRoad": False}
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
