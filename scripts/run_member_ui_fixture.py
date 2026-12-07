"""Loopback-only UI contract fixture: real FastAPI/SQLite, synthetic auth/routes.

Run with the handoff backend virtualenv and --backend-root pointing to its checkout.
This helper never loads .env and blocks non-loopback sockets/DNS. Its test tokens
are deliberately public and accepted only by the injected authentication double.
It is not a member server and must never be used to claim a real login or route.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import math
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory


USERS = {
    "a.b.c": "11111111-1111-4111-8111-111111111111",
    "d.e.f": "22222222-2222-4222-8222-222222222222",
}
ORIGIN = {"latitude": 37.0, "longitude": 127.0}
DESTINATION = {"latitude": 37.002, "longitude": 127.0}


def raw_route(origin, destination, *, duration: int, turn: int):
    lat, lon = origin.latitude, origin.longitude
    end_lat, end_lon = destination.latitude, destination.longitude
    mid_lat, mid_lon = (lat + end_lat) / 2, (lon + end_lon) / 2
    # A separate, nearby branch keeps each selectable route and guide unambiguous.
    if turn == 2:
        mid_lon += 0.00012
    distance = max(2, round(math.hypot((end_lat - lat) * 111_000,
                                     (end_lon - lon) * 88_000)))
    first = distance // 2
    return {
        "result_code": 0,
        "summary": {"distance": distance, "duration": duration},
        "sections": [{
            "distance": distance,
            "roads": [{"name": "합성 시험 도로", "distance": distance,
                       "duration": duration, "traffic_state": 4, "traffic_speed": 30,
                       "vertexes": [lon, lat, mid_lon, mid_lat, end_lon, end_lat]}],
            "guides": [
                {"type": 100, "guidance": "합성 출발", "x": lon, "y": lat,
                 "distance": 0, "duration": 0, "road_index": 0},
                {"type": turn, "guidance": "합성 좌회전" if turn == 1 else "합성 우회전",
                 "x": mid_lon, "y": mid_lat, "distance": first,
                 "duration": duration // 2, "road_index": 0},
                {"type": 101, "guidance": "합성 목적지", "x": end_lon, "y": end_lat,
                 "distance": distance - first, "duration": duration - duration // 2,
                 "road_index": -1},
            ],
        }],
    }


def create_fixture(backend_root: Path, database: Path):
    # These process-local values precede importing app.main, whose normal launcher
    # loads its root .env. The disable flag also prevents reading real credentials.
    os.environ.update({
        "PYTHON_DOTENV_DISABLED": "1", "DRIVEUP_MODE": "demo",
        "DRIVEUP_AUTH_MODE": "demo", "DRIVEUP_MEMBER_NAVIGATION": "0",
        "DRIVEUP_TEAM_CODES_FILE": "", "DRIVEUP_DB_PATH": str(database),
        "KAKAO_REST_API_KEY": "", "SUPABASE_URL": "", "SUPABASE_PUBLISHABLE_KEY": "",
    })
    sys.path.insert(0, str(backend_root / "backend"))
    sys.path.insert(0, str(backend_root / "scripts"))
    from run_replay_server import block_external_network
    block_external_network()

    import httpx
    from app import kakao
    from app.main import create_app
    from app.user_auth import SupabaseUserAuth

    def verify(request):
        if str(request.url) != "https://unit-test.supabase.co/auth/v1/user":
            return httpx.Response(404)
        token = request.headers.get("Authorization", "").removeprefix("Bearer ")
        user = USERS.get(token)
        return (httpx.Response(200, json={"id": user, "role": "authenticated", "is_anonymous": False})
                if user else httpx.Response(401))

    async def collect(origin, destination, _key=None, *, course_deg=None):
        routes, failures = kakao.parse_candidates({"routes": [
            raw_route(origin, destination, duration=300, turn=1),
            raw_route(origin, destination, duration=301, turn=2),
        ]}, "RECOMMEND", received_at=datetime.now(timezone.utc).isoformat())
        return routes, {
            "request_count": 0, "request_success_count": 0, "request_success_rate": None,
            "requests": [], "raw_candidate_count": 2, "parsed_candidate_count": len(routes),
            "parse_failure_count": sum(failures.values()), "parse_failures": failures,
            "candidate_strategy": {"kind": "synthetic_ui_fixture", "priorities": []},
        }

    async def places(query, _key):
        if query.strip() == "실패":
            raise kakao.ProviderError("합성 공급자 실패입니다.")
        rows = [
            {"id": "fixture-origin", "name": "연습 출발지", "address": "합성 시험 위치", **ORIGIN},
            {"id": "fixture-destination", "name": "연습 목적지", "address": "합성 시험 위치", **DESTINATION},
        ]
        return [row for row in rows if query.strip() in row["name"]]

    kakao.collect_with_metrics = collect
    kakao.places = places
    authentication = SupabaseUserAuth(
        "https://unit-test.supabase.co", "sb_publishable_test_only", httpx.MockTransport(verify))
    application = create_app(database, "kakao", user_auth=authentication, navigation_collector=collect)

    @application.middleware("http")
    async def mark_synthetic(request, call_next):
        response = await call_next(request)
        response.headers["X-DriveUp-Test-Fixture"] = "synthetic-only"
        return response

    return application


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend-root", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8032)
    args = parser.parse_args()
    backend_root = args.backend_root.resolve()
    if not (backend_root / "backend/app/member_navigation.py").is_file():
        parser.error("The supplied backend checkout must implement member navigation.")
    if not 1024 <= args.port <= 65535:
        parser.error("Port must be between 1024 and 65535.")
    with TemporaryDirectory(prefix="driveup-member-ui-fixture-") as directory:
        application = create_fixture(backend_root, Path(directory) / "fixture.db")
        import uvicorn
        print("SYNTHETIC UI FIXTURE: loopback only, external network disabled, temporary SQLite.", flush=True)
        uvicorn.run(application, host="127.0.0.1", port=args.port, proxy_headers=False, access_log=False)


if __name__ == "__main__":
    main()
