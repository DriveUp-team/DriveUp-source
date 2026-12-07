"""Run a DriveUp service on its assigned loopback port."""
import argparse
import os
import sys
from pathlib import Path

import uvicorn
from dotenv import dotenv_values


ROOT = Path(__file__).resolve().parents[1]
PORTS = {"guest": 8000, "apk": 8001, "member": 8011, "web": 8020}
sys.path[:0] = [str(ROOT), str(ROOT / "scripts"), str(ROOT / "backend")]


def application_for(role, *, state_dir=None, private_dir=None, dist=None, transport=None):
    if role not in PORTS:
        raise ValueError(f"Unknown service role: {role}")
    private = Path(private_dir) if private_dir is not None else ROOT / "private"
    if role == "web":
        from deploy.team_web import web_app

        return web_app(
            private,
            Path(dist) if dist is not None else ROOT / "frontend/dist",
            guest_enabled=int(os.getenv("DRIVEUP_GUEST_DAILY_CALLS", "0")) > 0,
            transport=transport,
        )

    config = dotenv_values(private / "runtime.env")
    required = ["KAKAO_REST_API_KEY"]
    if role == "member":
        required += ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"]
    for name in required:
        value = config.get(name)
        if not value or not value.strip():
            raise ValueError(f"Missing runtime setting: {name}")
        os.environ[name] = value

    directory = Path(state_dir or os.getenv("DRIVEUP_STATE_DIR", "/var/lib/driveup"))
    directory.mkdir(parents=True, exist_ok=True)
    os.environ.update(
        DRIVEUP_MODE="kakao",
        DRIVEUP_AUTH_MODE="supabase" if role == "member" else "demo",
        DRIVEUP_MEMBER_NAVIGATION="1" if role == "member" else "0",
        DRIVEUP_TEAM_CODES_FILE=str(private / "team-codes.json") if role == "apk" else "",
        DRIVEUP_DB_PATH=str(directory / f"{role}.db"),
    )
    if role != "apk":
        os.environ["DRIVEUP_GUEST_DAILY_CALLS"] = "0"

    if role in {"guest", "apk"}:
        from run_navigation_test_server import navigation_test_app

        return navigation_test_app()

    from deploy.team_web import member_app

    return member_app()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=PORTS)
    role = parser.parse_args().role
    uvicorn.run(application_for(role), host="127.0.0.1", port=PORTS[role],
                proxy_headers=False, access_log=False)


if __name__ == "__main__":
    main()
