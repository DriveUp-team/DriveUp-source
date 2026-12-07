"""AWS-compatible member and web applications for the loopback deployment."""
import json
import os
import re
from pathlib import Path

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, Response

from run_shared_web import ANDROID_ASSOCIATION_PATH, ANDROID_CALLBACK_PATH, SAFE_HEADERS, shared_app


APK_ROUTES = {
    ("GET", "/api/v1/preferences"), ("PUT", "/api/v1/preferences"),
    ("GET", "/api/v1/places"), ("POST", "/api/v1/routes/analyze"),
    ("GET", "/api/v1/preview-status"), ("GET", "/api/v1/replay/guidance"),
    ("POST", "/api/v1/replay/reroute"), ("GET", "/api/v1/growth"),
    ("POST", "/api/v1/sessions"), ("GET", "/health"),
}
APK_SESSION_FINISH = re.compile(r"/api/v1/sessions/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/finish")
ANDROID_ROUTES = {ANDROID_ASSOCIATION_PATH, ANDROID_CALLBACK_PATH}


def member_app():
    from app.main import configured_app

    app = configured_app()
    settings = {
        "url": os.environ["SUPABASE_URL"].rstrip("/"),
        "publishable_key": os.environ["SUPABASE_PUBLISHABLE_KEY"],
    }

    @app.get("/auth-check/config", include_in_schema=False)
    def public_config():
        return JSONResponse(settings, headers={"Cache-Control": "no-store"})

    return app


async def relay_apk(request, code, guest, transport):
    path = request.url.path
    if (request.method, path) not in APK_ROUTES and not (
        request.method == "POST" and APK_SESSION_FINISH.fullmatch(path)
    ):
        return Response(status_code=404, headers=SAFE_HEADERS)

    if request.headers.getlist("authorization"):
        return Response(status_code=401, headers=SAFE_HEADERS)

    headers = {"Accept": "application/json"}
    if guest:
        if code or len(guest) != 1 or not re.fullmatch(r"[0-9a-f]{64}", guest[0]):
            return Response(status_code=401, headers=SAFE_HEADERS)
        headers["X-DriveUp-Guest-Token"] = guest[0]
    else:
        if len(code) != 1 or not code[0].isascii() or len(code[0]) > 128:
            return Response(status_code=401, headers=SAFE_HEADERS)
        headers["X-DriveUp-Team-Code"] = code[0]

    body = bytearray()
    async for chunk in request.stream():
        if len(chunk) > 65536 - len(body):
            return Response(status_code=413, headers=SAFE_HEADERS)
        body.extend(chunk)
    if request.method in {"POST", "PUT"}:
        headers["Content-Type"] = "application/json"

    try:
        async with httpx.AsyncClient(
            base_url="http://127.0.0.1:8001", transport=transport, timeout=65,
            follow_redirects=False, trust_env=False,
        ) as client:
            async with client.stream(
                request.method, path, params=request.query_params, content=bytes(body), headers=headers,
            ) as upstream:
                raw = bytearray()
                async for chunk in upstream.aiter_bytes():
                    if len(chunk) > 8 * 1024 * 1024 - len(raw):
                        return Response(status_code=502, headers=SAFE_HEADERS)
                    raw.extend(chunk)
                return Response(
                    bytes(raw), status_code=upstream.status_code,
                    media_type="application/json", headers=SAFE_HEADERS,
                )
    except httpx.HTTPError:
        return Response(status_code=502, headers=SAFE_HEADERS)


def web_app(private: Path, dist: Path, *, guest_enabled=False, transport=None):
    origin = (private / "team-fixed-url.txt").read_text(encoding="utf-8-sig").strip()
    codes = json.loads((private / "team-codes.json").read_text(encoding="utf-8"))
    association = private / "android-assetlinks.json"
    native_login = association.is_file()
    app = shared_app(
        dist, codes, origin, transport=transport, mobile_account=native_login,
        mobile_navigation=native_login, android_assetlinks=association if native_login else None,
    )
    public_host = origin.removeprefix("https://")

    async def dispatch(scope, receive, send):
        if scope["type"] != "http":
            return await app(scope, receive, send)
        request = Request(scope, receive)
        code = request.headers.getlist("x-driveup-team-code")
        guest = request.headers.getlist("x-driveup-guest-token") if guest_enabled else []
        if code or guest:
            if not request.client or request.client.host not in {"127.0.0.1", "::1"}:
                response = Response(status_code=403, headers=SAFE_HEADERS)
            else:
                response = await relay_apk(request, code, guest, transport)
            return await response(scope, receive, send)

        # The loopback ngrok policy sends Host: localhost. Restore the known
        # public Host for App Links only, using ngrok's exact forwarded Host.
        if (native_login and request.url.path in ANDROID_ROUTES
                and request.client and request.client.host == "127.0.0.1"
                and request.headers.getlist("host") == ["localhost"]
                and request.headers.getlist("x-forwarded-host") == [public_host]):
            scope = {
                **scope,
                "headers": [(name, public_host.encode("ascii") if name == b"host" else value)
                            for name, value in scope["headers"]],
            }
        return await app(scope, receive, send)

    return dispatch
