"""Team-only built web gateway; never exposes Vite, source files or private captures."""
import json
import os
import re
import secrets
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response

ROOT = Path(__file__).resolve().parents[1]
COOKIE = "driveup_team_web"
FORM = """<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DriveUp 팀 테스트</title><style>body{font:17px sans-serif;max-width:400px;margin:15vh auto;padding:24px}input,button{box-sizing:border-box;width:100%;padding:14px;margin-top:16px}</style>
<h1>DriveUp 팀 테스트</h1><p>전달받은 본인 접속 코드를 입력해 주세요.</p><form method="post" action="/_team/login"><input name="code" type="password" autocomplete="off" required maxlength="128" aria-label="팀 접속 코드"><button>접속하기</button></form></html>"""
SAFE_HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY"}
ANDROID_ASSOCIATION_PATH = "/.well-known/assetlinks.json"
ANDROID_CALLBACK_PATH = "/auth/android/callback"
ANDROID_PACKAGE_NAMES = {"com.driveup.app", "com.driveup.app.v4"}
NAVIGATION_REASON_HEADER = "X-DriveUp-Navigation-Reason"
NAVIGATION_FAILURE_REASONS = {
    "POSITION_INVALID", "POSITION_STALE", "POSITION_OFF_ROUTE", "ROUTE_STATE",
    "TIMEOUT", "PROVIDER_UNAVAILABLE", "ROUTE_UNAVAILABLE", "RETRY_LATER", "NOT_FOUND", "INVALID_REQUEST",
}


def load_android_association(path: Path):
    with path.open("rb") as source:
        raw = source.read(65_537)
    try:
        if len(raw) > 65_536:
            raise ValueError
        document = json.loads(raw)
        if not isinstance(document, list) or len(document) != 1:
            raise ValueError
        statement = document[0]
        target = statement["target"]
        prints = target["sha256_cert_fingerprints"]
        if (set(statement) != {"relation", "target"}
                or statement["relation"] != ["delegate_permission/common.handle_all_urls"]
                or set(target) != {"namespace", "package_name", "sha256_cert_fingerprints"}
                or target["namespace"] != "android_app" or target["package_name"] not in ANDROID_PACKAGE_NAMES
                or not isinstance(prints, list) or not prints or any(
                    not isinstance(value, str) or not re.fullmatch(r"(?:[0-9A-F]{2}:){31}[0-9A-F]{2}", value)
                    for value in prints)):
            raise ValueError
        return document
    except (KeyError, TypeError, ValueError):
        raise ValueError("Expected the generated DriveUp app association JSON") from None


def shared_app(dist: Path, codes: dict, origin: str, *, transport=None, mobile_account=False, android_assetlinks=None, mobile_navigation=False):
    dist = dist.resolve()
    if not (dist / "index.html").is_file():
        raise ValueError("Build frontend before sharing")
    if set(codes) != {"demo1", "demo2", "demo3"} or any(
        not isinstance(c, str) or not c.isascii() or len(c) < 24 for c in codes.values()
    ) or len(set(codes.values())) != 3:
        raise ValueError("Three distinct strong team codes required")
    if not (origin.startswith("https://") or origin == "http://127.0.0.1:8020") or origin.endswith("/"):
        raise ValueError("Explicit HTTPS origin required")
    if mobile_navigation and not mobile_account:
        raise ValueError("Mobile navigation requires explicit mobile account mode")
    if mobile_account and not origin.startswith("https://"):
        raise ValueError("Mobile account verification requires HTTPS")
    android_association = None
    android_host = None
    if android_assetlinks is not None:
        public_origin = urlsplit(origin)
        if (public_origin.scheme != "https" or not public_origin.hostname
                or public_origin.netloc != public_origin.hostname or public_origin.path
                or public_origin.query or public_origin.fragment):
            raise ValueError("Android App Links require a fixed HTTPS origin")
        android_association = load_android_association(android_assetlinks)
        android_host = public_origin.hostname
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    sessions = {}
    attempts = []

    async def member_navigation_request(request: Request, path: str):
        routes = {
            ("GET", "/api/v1/growth"): set(),
            ("GET", "/api/v1/preferences"): set(),
            ("PUT", "/api/v1/preferences"): set(),
            ("GET", "/api/v1/onboarding"): set(),
            ("PUT", "/api/v1/onboarding"): set(),
            ("GET", "/api/v1/avatar"): set(),
            ("PUT", "/api/v1/avatar"): set(),
            ("GET", "/api/v1/places"): {"q"},
            ("POST", "/api/v1/places/current-address"): set(),
            ("POST", "/api/v1/routes/analyze"): set(),
            ("GET", "/api/v1/preview-status"): set(),
            ("GET", "/api/v1/replay/guidance"): {"search_id", "route_id", "route_version"},
            ("POST", "/api/v1/replay/reroute"): set(),
        }
        expected=routes.get((request.method,path))
        optional_query = False
        reconnect_operation = False
        member_sessions = "/api/v1/navigation/sessions"
        if path == member_sessions and request.method in {"GET", "POST"}:
            expected = {"before", "limit"} if request.method == "GET" else set()
            optional_query = request.method == "GET"
        elif path == member_sessions + "/active" and request.method == "GET":
            expected = set()
        else:
            session_path = re.fullmatch(re.escape(member_sessions) +
                r"/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(/guidance|/matched|/finish|/reroute|/samples)?", path)
            if session_path and ((request.method == "GET" and session_path[1] in {None, "/guidance"}) or
                                 (request.method == "POST" and session_path[1] in {"/matched", "/finish", "/reroute", "/samples"})):
                expected = set()
                reconnect_operation = session_path[1] in {"/matched", "/reroute"}
        if expected is None:
            return Response(status_code=404,headers=SAFE_HEADERS)
        query=list(request.query_params.multi_items())
        keys = {key for key,_ in query}
        if len(keys) != len(query) or (not keys <= expected if optional_query else keys != expected):
            return Response(status_code=400,headers=SAFE_HEADERS)
        supplied=request.headers.getlist("authorization")
        unauthorized={**SAFE_HEADERS,"WWW-Authenticate":"Bearer"}
        if len(supplied)!=1 or len(supplied[0])>8199 or not re.fullmatch(r"Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+",supplied[0],re.I):
            return Response(status_code=401,headers=unauthorized)
        body=None
        if request.method in {"POST","PUT"}:
            if request.headers.get("content-type","").split(";",1)[0].strip()!="application/json":
                return Response(status_code=415,headers=SAFE_HEADERS)
            body=await bounded_body(request,32768)
            if body is None: return Response(status_code=413,headers=SAFE_HEADERS)
        try:
            async with httpx.AsyncClient(base_url="http://127.0.0.1:8011",transport=transport,timeout=65,
                                         trust_env=False,follow_redirects=False) as client:
                health=await client.get("/health")
                if health.status_code!=200 or health.json().get("authentication")!="SUPABASE_USER":
                    return Response(status_code=503,headers=SAFE_HEADERS)
                client.cookies.clear()
                async with client.stream(request.method,path,params=query,content=body,
                    headers={"Authorization":supplied[0],"Accept":"application/json","Content-Type":"application/json"}) as upstream:
                    if upstream.status_code==401: return Response(status_code=401,headers=unauthorized)
                    if not 200<=upstream.status_code<300:
                        reason = upstream.headers.get(NAVIGATION_REASON_HEADER) if reconnect_operation else None
                        safe_headers = (
                            {**SAFE_HEADERS, NAVIGATION_REASON_HEADER: reason}
                            if reason in NAVIGATION_FAILURE_REASONS else SAFE_HEADERS
                        )
                        return JSONResponse({"detail":"회원 서버 요청을 완료하지 못했어요."},status_code=upstream.status_code if 400<=upstream.status_code<600 else 502,headers=safe_headers)
                    raw=bytearray()
                    async for chunk in upstream.aiter_bytes():
                        if len(chunk)>8*1024*1024-len(raw): return Response(status_code=502,headers=SAFE_HEADERS)
                        raw.extend(chunk)
                    if not isinstance(json.loads(raw),dict): return Response(status_code=502,headers=SAFE_HEADERS)
                    return Response(bytes(raw),media_type="application/json",headers=SAFE_HEADERS)
        except httpx.TimeoutException:
            if reconnect_operation:
                return Response(status_code=504, headers={**SAFE_HEADERS, NAVIGATION_REASON_HEADER: "TIMEOUT"})
            return Response(status_code=502,headers=SAFE_HEADERS)
        except (httpx.HTTPError,ValueError,AttributeError):
            return Response(status_code=502,headers=SAFE_HEADERS)

    async def verify_mobile_account(request: Request):
        path = request.url.path.removeprefix("/mobile-account")
        if mobile_navigation and path!="/health":
            return await member_navigation_request(request,path)
        if not mobile_account or request.method != "GET" or path not in {"/health", "/api/v1/preferences"}:
            return Response(status_code=404, headers=SAFE_HEADERS)
        if request.url.query:
            return Response(status_code=400, headers=SAFE_HEADERS)
        unauthorized = {**SAFE_HEADERS, "WWW-Authenticate": "Bearer"}
        if path != "/health":
            supplied = request.headers.getlist("authorization")
            if (len(supplied) != 1 or len(supplied[0]) > 8199 or
                    not re.fullmatch(r"Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", supplied[0], re.I)):
                return Response(status_code=401, headers=unauthorized)
        try:
            async with httpx.AsyncClient(base_url="http://127.0.0.1:8011", transport=transport,
                                         timeout=8, trust_env=False, follow_redirects=False) as client:
                health = await client.get("/health")
                mode = health.json() if health.status_code == 200 else None
                if not isinstance(mode, dict) or mode.get("authentication") != "SUPABASE_USER":
                    return Response(status_code=503, headers=SAFE_HEADERS)
                if path == "/health":
                    return JSONResponse({"authentication": "SUPABASE_USER"}, headers=SAFE_HEADERS)
                client.cookies.clear()
                verified = await client.get(path, headers={"Authorization": supplied[0], "Accept": "application/json"})
                if verified.status_code == 401:
                    return Response(status_code=401, headers=unauthorized)
                preferences = verified.json() if verified.status_code == 200 else None
                limits = {"left_turn": 4, "uturn": 4, "congestion": 4, "max_extra_minutes": 30}
                if isinstance(preferences, dict) and all(
                    type(preferences.get(key)) is int and 0 <= preferences[key] <= limit
                    for key, limit in limits.items()
                ):
                    return JSONResponse({key: preferences[key] for key in limits}, headers=SAFE_HEADERS)
        except (httpx.HTTPError, ValueError):
            pass
        return Response(status_code=502, headers=SAFE_HEADERS)

    @app.middleware("http")
    async def boundary(request: Request, call_next):
        if request.client and request.client.host not in {"127.0.0.1", "::1", "testclient"}:
            return Response(status_code=403)
        if request.url.path in {ANDROID_ASSOCIATION_PATH, ANDROID_CALLBACK_PATH}:
            if (android_association is None or request.method != "GET"
                    or request.headers.getlist("host") != [android_host]):
                return Response(status_code=404, headers=SAFE_HEADERS)
            if request.url.path == ANDROID_ASSOCIATION_PATH:
                if request.url.query:
                    return Response(status_code=400, headers=SAFE_HEADERS)
                return JSONResponse(android_association, headers=SAFE_HEADERS)
            return PlainTextResponse("DriveUp 앱에서 로그인을 다시 시작해 주세요.", headers={
                **SAFE_HEADERS, "Content-Security-Policy": "default-src 'none'", "X-Robots-Tag": "noindex",
            })
        if request.url.path == "/mobile-account" or request.url.path.startswith("/mobile-account/"):
            return await verify_mobile_account(request)
        if request.method not in {"GET", "HEAD", "POST", "PUT"}:
            return Response(status_code=405)
        if request.method in {"POST", "PUT"} and request.headers.get("origin") != origin:
            return Response(status_code=403)
        if request.url.path not in {"/_team/login", "/_team/health"}:
            entry = sessions.get(request.cookies.get(COOKIE, ""))
            if not entry or entry[1] < time.monotonic():
                if request.url.path.startswith(("/api/", "/account/", "/auth-check/")):
                    return JSONResponse({"detail": "팀 접속 코드를 먼저 입력해 주세요."}, status_code=401, headers=SAFE_HEADERS)
                return RedirectResponse("/_team/login", status_code=303, headers=SAFE_HEADERS)
            request.state.team_user = entry[0]
        response = await call_next(request)
        response.headers.update(SAFE_HEADERS)
        if request.method == "GET" and request.url.path == "/_team/login":
            # Browsers can send Origin: null from a no-referrer login form.
            response.headers["Referrer-Policy"] = "same-origin"
        return response

    async def bounded_body(request, limit):
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > limit:
                return None
        return bytes(body)

    @app.get("/_team/health")
    def health():
        return {"status": "ok", "access": "TEAM_CODE", "production_ready": False}

    @app.get("/_team/login")
    def login_form():
        return HTMLResponse(FORM, headers={**SAFE_HEADERS, "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"})

    @app.post("/_team/login")
    async def login(request: Request):
        now = time.monotonic()
        attempts[:] = [t for t in attempts if now - t < 60]
        if len(attempts) >= 20:
            return Response(status_code=429)
        attempts.append(now)
        body = await bounded_body(request, 2048)
        if body is None:
            return Response(status_code=413)
        try:
            code = parse_qs(body.decode("utf-8"), max_num_fields=2).get("code", [""])[0]
        except (ValueError, UnicodeError):
            return Response(status_code=400)
        user = next((u for u, c in codes.items() if code.isascii() and secrets.compare_digest(code, c)), None)
        if user is None:
            return HTMLResponse("접속 코드를 확인해 주세요.", status_code=401)
        for key in list(sessions):
            if sessions[key][1] < now:
                del sessions[key]
        if len(sessions) >= 100:
            return Response(status_code=429)
        token = secrets.token_urlsafe(32)
        sessions[token] = (user, now + 8 * 3600)
        response = RedirectResponse("/", status_code=303)
        response.set_cookie(COOKIE, token, httponly=True, secure=origin.startswith("https:"), samesite="lax", max_age=8 * 3600)
        return response

    @app.api_route("/{path:path}", methods=["GET", "HEAD", "POST", "PUT"])
    async def serve(path: str, request: Request):
        account = path.startswith("account/")
        api_path = path.removeprefix("account/") if account else path
        member_sessions = "api/v1/navigation/sessions"
        if account and (
            (request.method == "GET" and api_path in {"api/v1/growth", "api/v1/preview-status"})
            or (request.method == "POST" and api_path == "api/v1/places/current-address")
            or (request.method in {"GET", "PUT"} and api_path in {"api/v1/onboarding", "api/v1/avatar"})
            or api_path == member_sessions or api_path.startswith(member_sessions + "/")
        ):
            return await member_navigation_request(request, "/" + api_path)
        routes = {("GET", "api/v1/places"), ("GET", "api/v1/preferences"),
                  ("PUT", "api/v1/preferences"), ("POST", "api/v1/routes/analyze"), ("GET", "health")}
        config = path == "auth-check/config" and request.method == "GET"
        if (request.method, api_path) in routes or config:
            target = "http://127.0.0.1:8011" if account or config else "http://127.0.0.1:8000"
            headers = {"Accept": "application/json"}
            if account and request.headers.get("authorization"):
                headers["Authorization"] = request.headers["authorization"]
            if not account and not config:
                headers["X-Demo-User"] = request.state.team_user
            if request.method in {"POST", "PUT"}:
                if request.headers.get("content-type", "").split(";")[0] != "application/json":
                    return Response(status_code=415)
                headers["Content-Type"] = "application/json"
            body = await bounded_body(request, 65536)
            if body is None:
                return Response(status_code=413)
            try:
                async with httpx.AsyncClient(transport=transport, timeout=60, trust_env=False) as client:
                    result = await client.request(request.method, target + "/" + api_path,
                                                  params=request.query_params, headers=headers, content=body)
            except httpx.HTTPError:
                return JSONResponse({"detail": "팀 서버 연결을 확인해 주세요."}, status_code=502)
            return Response(result.content, status_code=result.status_code,
                            media_type=result.headers.get("content-type", "application/json"))
        if path.startswith(("api/", "account/", "auth-check", "_team/")):
            return Response(status_code=404)
        if request.method not in {"GET", "HEAD"}:
            return Response(status_code=405)
        # Only built public assets and the two SPA entry URLs are served.
        if path in {"", "auth/callback"}:
            return FileResponse(dist / "index.html")
        candidate = (dist / path).resolve()
        if not candidate.is_relative_to(dist) or any(part.startswith(".") for part in Path(path).parts):
            return Response(status_code=404)
        if candidate.is_file() and candidate.suffix in {".js", ".css", ".png", ".svg", ".webp", ".ico", ".woff", ".woff2", ".jpg", ".jpeg"}:
            return FileResponse(candidate)
        return Response(status_code=404)

    return app


if __name__ == "__main__":
    import uvicorn
    private = ROOT / "private"
    private.mkdir(exist_ok=True)
    code_file = private / "team-web-codes.json"
    if not code_file.exists():
        code_file.write_text(json.dumps({u: secrets.token_urlsafe(24) for u in ("demo1", "demo2", "demo3")}), encoding="utf-8")
    assetlinks_path = os.getenv("DRIVEUP_ANDROID_ASSETLINKS_FILE")
    app = shared_app(ROOT / "frontend/dist", json.loads(code_file.read_text(encoding="utf-8")),
                     os.getenv("DRIVEUP_SHARED_ORIGIN", "http://127.0.0.1:8020"),
                     mobile_account=os.getenv("DRIVEUP_MOBILE_ACCOUNT_PREVIEW") == "1",
                     mobile_navigation=os.getenv("DRIVEUP_MOBILE_NAVIGATION") == "1",
                     android_assetlinks=Path(assetlinks_path) if assetlinks_path else None)
    uvicorn.run(app, host="127.0.0.1", port=8020, proxy_headers=False, access_log=False)
