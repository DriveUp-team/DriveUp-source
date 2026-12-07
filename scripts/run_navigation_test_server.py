"""Explicit local-only navigation test server. No provider call during startup."""
import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def navigation_test_app():
    from app.main import configured_app
    from app import kakao

    if os.getenv("DRIVEUP_MODE") != "kakao":
        raise ValueError("Navigation test server requires DRIVEUP_MODE=kakao")
    if not os.getenv("KAKAO_REST_API_KEY", "").strip():
        raise ValueError("Configure KAKAO_REST_API_KEY in the root .env")
    if not os.getenv("DRIVEUP_DB_PATH", "").strip():
        raise ValueError("Choose an explicit test DRIVEUP_DB_PATH")

    async def collect(origin, destination):
        return await kakao.collect_with_metrics(origin, destination, os.environ["KAKAO_REST_API_KEY"])

    return configured_app(debug_reroute_collector=collect)


def main():
    os.chdir(ROOT)
    sys.path.insert(0, str(ROOT / "backend"))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error("port must be between 1024 and 65535")
    import uvicorn

    uvicorn.run(navigation_test_app(), host="127.0.0.1", port=args.port,
                proxy_headers=False, access_log=False)


if __name__ == "__main__":
    main()
