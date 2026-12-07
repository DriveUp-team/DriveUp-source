from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
import os, json, secrets
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from .models import AnalyzeRequest, AvatarSelection, OnboardingComplete, OnboardingRequest, Point, Preferences, SessionRequest
from .demo import demo_routes
from .its_overlay import compare_with_its, configured_overlay
from .incident_history import configured_incident_history
from .its_incidents import configured_incidents
from .store import Store
from . import kakao
from .guidance import navigation_context
from .navigation_speed import configured_speed_limits
from .road_mix import configured_road_mix
from .school_zones import configured_school_zones
from .downloads import download_router
from .user_auth import SupabaseUserAuth, AuthFailure
from .guest_access import GuestBudget, guest_identity

ROOT=Path(__file__).resolve().parents[1]
load_dotenv(ROOT.parent / ".env")

def create_app(db_path: Path | None=None, mode: str | None=None, team_codes: dict[str,str] | None=None,
               download_dir: Path | None=None, *, replay_provider=None, user_auth: SupabaseUserAuth | None=None,
               debug_reroute_collector=None, navigation_collector=None, guest_daily_calls: int=0, its_overlay=None,
               incident_lookup=None, speed_limits=None, school_zones=None, road_mix_lookup=None):
    selected=mode or os.getenv("DRIVEUP_MODE","demo")
    if selected not in {"demo","kakao","replay"}: raise ValueError("DRIVEUP_MODE must be demo, kakao or explicitly configured replay")
    if selected == "replay" and replay_provider is None: raise ValueError("replay requires a private saved-response provider")
    if user_auth is not None and team_codes is not None:
        raise ValueError('Choose user authentication or team preview, never both')
    if guest_daily_calls and (
        not 1 <= guest_daily_calls <= 1000 or db_path is None or user_auth is not None or selected != 'kakao'
    ):
        raise ValueError('Guest preview requires a Kakao preview backend and explicit database')
    if user_auth is not None and db_path is None:
        raise ValueError('Explicit DRIVEUP_DB_PATH required for authenticated users')
    if navigation_collector is not None and (user_auth is None or selected != 'kakao'):
        raise ValueError('Member navigation requires authenticated kakao mode')
    if team_codes is not None:
        if not team_codes or any(user not in {"demo1","demo2","demo3"} or not isinstance(code,str) or len(code)<24 for user,code in team_codes.items()):
            raise ValueError("Team preview requires separate strong codes for demo1/demo2/demo3")
        if len(set(team_codes.values())) != len(team_codes):
            raise ValueError("Team preview codes must be unique")
    @asynccontextmanager
    async def lifespan(app):
        app.state.store=Store(db_path or ROOT/"data"/"demo.db")
        if guest_daily_calls:
            app.state.guest_budget = GuestBudget(db_path.with_suffix('.guest-budget.db'), guest_daily_calls)
        if navigation_collector is not None:
            from .member_navigation import MemberNavigationStore
            app.state.member_navigation = MemberNavigationStore(app.state.store, speed_limits=speed_limits,
                                                               school_zones=school_zones)
        yield
    app=FastAPI(title="DriveUp 시작 서버 (로컬 연습용)",version="0.1.0",lifespan=lifespan,
                docs_url=None if team_codes or user_auth else "/docs", redoc_url=None if team_codes or user_auth else "/redoc", openapi_url=None if team_codes or user_auth else "/openapi.json",
                description="실제 회원 인증은 아직 없습니다. 인터넷에 공개하지 마세요.")
    app.state.mode=selected
    app.include_router(download_router(team_codes, download_dir or ROOT.parent/'share'))
    app.add_middleware(TrustedHostMiddleware,allowed_hosts=["127.0.0.1","localhost","10.0.2.2","testserver"])
    @app.middleware("http")
    async def local_only(request, call_next):
        host=request.client.host if request.client else ""
        if host not in {"127.0.0.1","::1","testclient"}:
            return JSONResponse({"detail":"로컬 연습용 서버입니다. 외부 접속은 허용하지 않습니다."},status_code=403)
        if guest_daily_calls and request.url.path.startswith('/api/') and (
            team_codes is None or request.headers.getlist('x-driveup-guest-token')
        ):
            tokens = request.headers.getlist('x-driveup-guest-token')
            if len(tokens) != 1 or request.headers.getlist('x-driveup-team-code') or request.headers.getlist('authorization'):
                return JSONResponse({'detail': '앱을 다시 열어 게스트 연결을 확인해 주세요.'}, status_code=401)
            identity = guest_identity(tokens[0])
            if identity is None:
                return JSONResponse({'detail': '앱을 다시 열어 게스트 연결을 확인해 주세요.'}, status_code=401)
            cost = {'/api/v1/places': 1, '/api/v1/routes/analyze': 3, '/api/v1/replay/reroute': 3}.get(request.url.path, 0)
            if not app.state.guest_budget.consume(identity, cost):
                return JSONResponse({'detail': '오늘 게스트 사용 한도에 도달했어요.'}, status_code=429)
            request.state.guest_user = identity
        if user_auth is None and request.url.path.startswith('/api/') and request.headers.getlist('authorization'):
            return JSONResponse({'detail':'회원 인증 서버가 설정되지 않았습니다.'},status_code=401,
                                headers={'WWW-Authenticate':'Bearer','Cache-Control':'no-store'})
        if user_auth is not None and request.url.path.startswith('/api/'):
            if len(request.headers.getlist('authorization')) != 1:
                return JSONResponse({'detail':'유효한 사용자 로그인이 필요합니다.'}, status_code=401, headers={'WWW-Authenticate':'Bearer','Cache-Control':'no-store'})
            try:
                request.state.auth_user = await user_auth.verify(request.headers.get('authorization'))
            except AuthFailure as exc:
                return JSONResponse({'detail':'인증 서버를 확인할 수 없습니다.' if exc.status == 503 else '유효한 사용자 로그인이 필요합니다.'},
                    status_code=exc.status, headers={'Cache-Control':'no-store', 'WWW-Authenticate':'Bearer'})
        if selected == "replay" and request.url.path.startswith("/api/v1/sessions"):
            return JSONResponse({"detail":"저장 응답 시연은 실제 주행·성장 보상으로 기록하지 않습니다."},status_code=409)
        if team_codes is not None and not hasattr(request.state, "guest_user") and request.url.path not in {"/health", "/download"}:
            supplied=request.headers.get("X-DriveUp-Team-Code","")
            matched=next((user for user,code in team_codes.items() if supplied.isascii() and secrets.compare_digest(code,supplied)),None)
            if matched is None:
                return JSONResponse({"detail":"팀 접속 코드를 확인해 주세요."},status_code=401)
            request.state.team_user=matched
        response = await call_next(request)
        if user_auth is not None: response.headers['Cache-Control'] = 'no-store'
        return response
    def who(request: Request, x_demo_user: Annotated[str, Header()]="demo1"):
        if hasattr(request.state, "guest_user"): return request.state.guest_user
        if user_auth is not None: return request.state.auth_user
        if team_codes is not None: return request.state.team_user
        if x_demo_user not in {"demo1","demo2","demo3"}:
            raise HTTPException(400,"연습 사용자 demo1, demo2, demo3 중 하나를 사용하세요.")
        return x_demo_user
    from fastapi import Depends
    User=Annotated[str,Depends(who)]
    if navigation_collector is not None:
        from .member_navigation import member_navigation_router
        app.include_router(member_navigation_router(who, navigation_collector, its_overlay=its_overlay,
                                                    incident_lookup=incident_lookup, speed_limits=speed_limits))
    if debug_reroute_collector is not None:
        from .debug_reroute import debug_reroute_router
        app.include_router(debug_reroute_router(debug_reroute_collector, who))
    @app.get("/health")
    def health(): return {"status":"ok","mode":selected,"authentication":"SUPABASE_USER" if user_auth else "TEAM_PREVIEW_CODE" if team_codes else "DEMO_ONLY","production_ready":False}
    replay_guidance = {}  # Bounded, ephemeral debug selections; no rewards or DB schema changes.
    if selected == "replay":
        @app.get("/api/v1/replay/samples", include_in_schema=False)
        def replay_samples(): return {"mode":"REPLAY","live_api_calls":0,"items":replay_provider.public_samples()}
        @app.get("/api/v1/replay/maneuvers", include_in_schema=False)
        def replay_maneuvers(route_id: Annotated[str,Query(min_length=1,max_length=80)]):
            data=replay_provider.maneuvers_for(route_id)
            if data is None: raise HTTPException(404,"선택한 경로의 저장 안내 위치를 확인할 수 없습니다.")
            return data
    if selected in {"kakao", "replay"}:
        @app.get("/api/v1/replay/guidance", include_in_schema=False)
        async def replay_selected_guidance(user: User, search_id: Annotated[str, Query(min_length=1, max_length=80)],
                route_id: Annotated[str, Query(min_length=1, max_length=128)], route_version: Annotated[int, Query(gt=0)]):
            if selected == "kakao":
                try:
                    bundle = app.state.store.selected_guidance(user, search_id, route_id, route_version)
                except LookupError as error:
                    raise HTTPException(404, str(error)) from None
                except ValueError as error:
                    raise HTTPException(409, str(error)) from None
                # Receipt time is not the provider's observation time or fresh traffic.
                bundle.update(location_source="REPLAY", observed_date=bundle["provider_observed_at"] or "UNKNOWN")
                return JSONResponse(bundle, headers={"Cache-Control": "no-store"})
            from time import monotonic
            saved = replay_guidance.get((user, search_id))
            if saved is None or monotonic() - saved[0] > 1800:
                raise HTTPException(404, "REPLAY 검색이 없거나 만료됐습니다. 다시 비교해 주세요.")
            if route_version != 1:
                raise HTTPException(409, "REPLAY 경로 버전이 일치하지 않습니다.")
            bundle = saved[1].get(route_id)
            if bundle is None:
                raise HTTPException(409, "선택 경로의 전체 안내를 확인할 수 없습니다.")
            return JSONResponse(bundle, headers={"Cache-Control": "no-store"})
    @app.get("/api/v1/preview-status")
    def preview_status(user: User):
        status=ROOT.parent/'preview-status.json'
        if not status.exists():
            return {"server_version":"local","summary":"로컬 연습 서버","latest_app_version_code":1, "saved_real_guidance": selected in {"kakao", "replay"}, "member_navigation": navigation_collector is not None}
        return {**json.loads(status.read_text(encoding="utf-8")), "saved_real_guidance": selected in {"kakao", "replay"}, "member_navigation": navigation_collector is not None}
    @app.get("/",include_in_schema=False)
    def home(): return FileResponse(ROOT/"app"/"static"/"index.html")
    @app.get("/api/v1/preferences")
    def get_pref(user: User):
        return app.state.store.pref(user, member=user_auth is not None)
    @app.put("/api/v1/preferences")
    def put_pref(pref: Preferences, user: User):
        return app.state.store.save_pref(user, pref, member=user_auth is not None)

    if user_auth is not None:
        @app.get("/api/v1/onboarding")
        def get_onboarding(user: User):
            return app.state.store.member_onboarding(user)

        @app.put("/api/v1/onboarding")
        def put_onboarding(request: OnboardingRequest, user: User):
            preferences = request.preferences if isinstance(request, OnboardingComplete) else None
            return app.state.store.finish_member_onboarding(user, preferences)

        @app.get("/api/v1/avatar")
        def get_avatar(user: User):
            return app.state.store.member_avatar(user)

        @app.put("/api/v1/avatar")
        def put_avatar(selection: AvatarSelection, user: User):
            return app.state.store.select_member_avatar(user, selection.avatar_kind)

    if selected == "kakao" and user_auth is not None:
        @app.post("/api/v1/places/current-address")
        async def current_address(point: Point, user: User):
            try:
                return await kakao.current_address(point, os.getenv("KAKAO_REST_API_KEY", ""))
            except kakao.ProviderError as error:
                raise HTTPException(502, "현재 주소를 확인할 수 없습니다.") from error

    @app.get("/api/v1/places")
    async def get_places(q: Annotated[str,Query(min_length=1,max_length=80)]):
        if selected == "replay": return {"mode":"REPLAY","items":await replay_provider.places_for(q)}
        if selected == "demo":
            items=[{"id":"demo-a","name":"연습 출발지","address":"실제 장소가 아닌 예시","latitude":37.,"longitude":127.},
                   {"id":"demo-b","name":"연습 목적지","address":"실제 장소가 아닌 예시","latitude":37.03,"longitude":127.03}]
            return {"mode":"MOCK","items":[i for i in items if q.strip() in i["name"]]}
        try: return {"mode":"REAL","items":await kakao.places(q,os.getenv("KAKAO_REST_API_KEY",""))}
        except kakao.ProviderError as e: raise HTTPException(502,str(e)) from e
    @app.post("/api/v1/routes/analyze")
    async def analyze(req: AnalyzeRequest,user: User):
        if selected == "demo":
            if req.scenario == "failure": raise HTTPException(503,"연습용 통신 실패입니다. 다시 시도하세요.")
            routes, flag=demo_routes(req.scenario),"MOCK"
            collection={"request_count":0,"request_success_count":0,"request_success_rate":None,
                        "requests":[],"raw_candidate_count":len(routes),"parsed_candidate_count":len(routes),
                        "parse_failure_count":0,"parse_failures":{},
                        "candidate_strategy":{"kind":"synthetic_demo","priorities":[]}}
        elif selected == "replay":
            if req.scenario != "normal": raise HTTPException(400,"저장 응답은 normal 시나리오만 재생합니다.")
            try: routes,collection=await replay_provider.collect(req.origin,req.destination)
            except kakao.ProviderError as e: raise HTTPException(502,str(e)) from e
            flag="REPLAY"
        else:
            if req.scenario != "normal": raise HTTPException(400,"오류 연습 시나리오는 demo 모드에서만 사용합니다.")
            try: routes,collection=await kakao.collect_with_metrics(req.origin,req.destination,os.getenv("KAKAO_REST_API_KEY",""))
            except kakao.ProviderError as e: raise HTTPException(502,str(e)) from e
            flag="REAL"
        result = await compare_with_its(routes, req.preferences, flag, its_overlay, incident_lookup,
                                        road_mix_lookup=road_mix_lookup)
        if selected == "replay":
            result["warnings"].insert(0,f"REPLAY {collection['replay_sample_id']} · {collection['observed_date']} 저장된 실제 Kakao 응답입니다. 현재 교통 정보가 아니며 추가 API 호출은 없습니다.")
        result["collection"] = {**collection, **result.pop("candidate_counts"),
                                "visible_candidate_count": len(result["routes"]),
                                "final_recommendation_count": sum(r["burden_score"] is not None for r in result["routes"])}
        if collection["request_success_count"] < collection["request_count"]:
            result["warnings"].append("일부 경로 우선순위 요청이 실패해 수집 후보가 불완전할 수 있습니다.")
        rejected=collection.get("parse_failures",{})
        if any(reason != "result_code_1" for reason in rejected):
            result["warnings"].append("일부 공급자 후보가 교통 장애·탐색 오류 또는 응답 형식 문제로 제외되어 비교할 수 있는 후보가 줄었을 수 있습니다.")
        if selected == "replay":
            import uuid
            result["search_id"]=f"replay-{uuid.uuid4()}" if result["routes"] else None
            if result["search_id"]:
                from time import monotonic
                bundles = {}
                for candidate in result["routes"]:
                    try:
                        bundle = replay_provider.guidance_for(collection["replay_sample_id"], candidate)
                    except ValueError:
                        continue
                    bundle["search_id"] = result["search_id"]
                    bundles[candidate["id"]] = bundle
                replay_guidance[(user, result["search_id"])] = (monotonic(), bundles)
                while len(replay_guidance) > 32:
                    replay_guidance.pop(next(iter(replay_guidance)))
        else:
            result["search_id"]=app.state.store.save_search(user,result,reward_search=not user.startswith("guest:"),
                legacy_searches_paid=user_auth is None,
                navigation=navigation_context(routes,result,req) if selected=="kakao" else None) if result["routes"] else None
        return result
    @app.post("/api/v1/sessions")
    def start(req: SessionRequest,user: User):
        try: return app.state.store.session(user,req.search_id,req.route_id)
        except LookupError as e: raise HTTPException(404,str(e)) from e
        except ValueError as e: raise HTTPException(409,str(e)) from e
    @app.post("/api/v1/sessions/{session_id}/finish")
    def finish(session_id: str,user: User):
        if user_auth is not None: raise HTTPException(409,'회원 안내의 종료 API를 이용해 주세요.')
        try: return app.state.store.finish(user,session_id)
        except LookupError as e: raise HTTPException(404,str(e)) from e
    @app.get("/api/v1/growth")
    def growth(user: User):
        return app.state.store.growth(user, legacy_searches_paid=user_auth is None, member=user_auth is not None)
    return app

def configured_app(*, debug_reroute_collector=None):
    codes_path=os.getenv("DRIVEUP_TEAM_CODES_FILE")
    codes=json.loads(Path(codes_path).read_text(encoding="utf-8")) if codes_path else None
    db_path=Path(os.environ["DRIVEUP_DB_PATH"]) if os.getenv("DRIVEUP_DB_PATH") else None
    auth_mode=os.getenv('DRIVEUP_AUTH_MODE','demo')
    if auth_mode not in ('demo','supabase'): raise ValueError('Invalid DRIVEUP_AUTH_MODE')
    auth=SupabaseUserAuth(os.getenv('SUPABASE_URL',''),os.getenv('SUPABASE_PUBLISHABLE_KEY','')) if auth_mode=='supabase' else None
    navigation_collector = None
    if os.getenv('DRIVEUP_MEMBER_NAVIGATION') == '1':
        if auth is None or os.getenv('DRIVEUP_MODE','demo') != 'kakao' or not os.getenv('KAKAO_REST_API_KEY','').strip():
            raise ValueError('Member navigation requires supabase authentication, kakao mode and REST key')
        async def navigation_collector(origin, destination, *, course_deg=None):
            return await kakao.collect_with_metrics(origin, destination, os.environ['KAKAO_REST_API_KEY'],
                                                    course_deg=course_deg)
    its_overlay = None
    incident_lookup = None
    network_dir = os.getenv("DRIVEUP_ITS_NODELINK_DIR")
    incident_key = os.getenv("ITS_INCIDENT_API_KEY") or os.getenv("ITS_TRAFFIC_API_KEY", "")
    gyeonggi_key = os.getenv("DRIVEUP_GITS_INCIDENT_API_KEY", "")
    history_file = os.getenv("DRIVEUP_INCIDENT_HISTORY_FILE")
    if os.getenv("DRIVEUP_MODE") == "kakao" and network_dir and (incident_key.strip() or gyeonggi_key.strip() or history_file):
        history_lookup = configured_incident_history(Path(history_file)) if history_file else None
        incident_lookup = configured_incidents(
            Path(network_dir), incident_key, gyeonggi_key=gyeonggi_key, history_lookup=history_lookup,
        )
    if os.getenv("DRIVEUP_ITS_EXPERIMENT") == "1" and os.getenv("DRIVEUP_MODE") == "kakao":
        its_overlay = configured_overlay(Path(os.environ["DRIVEUP_ITS_NODELINK_DIR"]), os.getenv("ITS_TRAFFIC_API_KEY", ""))
    return create_app(db_path=db_path,team_codes=codes,user_auth=auth,debug_reroute_collector=debug_reroute_collector,
                      navigation_collector=navigation_collector,guest_daily_calls=int(os.getenv("DRIVEUP_GUEST_DAILY_CALLS", "0")),
                      its_overlay=its_overlay, incident_lookup=incident_lookup,
                      road_mix_lookup=configured_road_mix(Path(network_dir))
                      if os.getenv("DRIVEUP_MODE") == "kakao" and network_dir else None,
                      school_zones=configured_school_zones() if navigation_collector else None,
                      speed_limits=configured_speed_limits(Path(network_dir))
                      if navigation_collector and network_dir else None)

app=configured_app()
