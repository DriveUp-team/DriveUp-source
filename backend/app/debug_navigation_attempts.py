"""Transport for the isolated Android loopback probe with an injected collector."""
import asyncio
from dataclasses import asdict
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from .debug_reroute import DebugRerouteRequest, DebugRoute
from .navigation_attempts import AttemptConflict, EndState, LocationSource, NavigationAttemptStore
from .navigation_reroute import prepare_saved_reroute

PREFIX = "/api/v1/debug/navigation-attempts"


class StartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(min_length=1, max_length=80)
    search_id: str = Field(min_length=1, max_length=80)
    route_id: str = Field(min_length=1, max_length=128)
    location_source: LocationSource


class VersionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    route_version: int = Field(strict=True, gt=0)


class FinishRequest(VersionRequest):
    outcome: EndState


class AttemptRerouteRequest(DebugRerouteRequest):
    generation: int = Field(strict=True, ge=0)


def debug_navigation_attempt_router(store: NavigationAttemptStore, collector, who):
    router = APIRouter(prefix=PREFIX, route_class=DebugRoute, include_in_schema=False)

    def response(attempt):
        return JSONResponse(asdict(attempt), headers={"Cache-Control": "no-store"})

    @router.get("/active")
    def active(user=Depends(who)):
        attempt = store.get_active(user)
        return JSONResponse(
            {"attempt": asdict(attempt) if attempt is not None else None},
            headers={"Cache-Control": "no-store"},
        )

    @router.post("")
    def start(body: StartRequest, user=Depends(who)):
        try:
            return response(store.start(user, body.request_id, body.search_id, body.route_id, body.location_source))
        except LookupError:
            raise HTTPException(404, "선택 경로를 확인할 수 없습니다.") from None
        except ValueError:
            raise HTTPException(409, "안내 시작 조건이 충족되지 않았습니다.") from None

    @router.post("/{attempt_id}/matched")
    def matched(attempt_id: str, body: VersionRequest, user=Depends(who)):
        try:
            return response(store.mark_navigating(user, attempt_id, body.route_version))
        except LookupError:
            raise HTTPException(404, "안내 시도를 찾을 수 없습니다.") from None
        except AttemptConflict:
            raise HTTPException(409, "안내 상태나 버전이 바뀌었습니다.") from None

    @router.post("/{attempt_id}/finish")
    def finish(attempt_id: str, body: FinishRequest, user=Depends(who)):
        try:
            return response(store.finish(user, attempt_id, body.route_version, body.outcome))
        except LookupError:
            raise HTTPException(404, "안내 시도를 찾을 수 없습니다.") from None
        except AttemptConflict:
            raise HTTPException(409, "안내 상태나 버전이 바뀌었습니다.") from None

    @router.post("/{attempt_id}/reroute")
    async def reroute(attempt_id: str, body: AttemptRerouteRequest, user=Depends(who)):
        try:
            base = store.get(user, attempt_id)
            if (base.search_id, base.route_id) != (body.search_id, body.route_id):
                raise AttemptConflict("현재 선택 경로와 다릅니다.")
            pending = store.begin_reroute(user, attempt_id, body.route_version, body.generation)
            prepared = await asyncio.wait_for(
                prepare_saved_reroute(
                    store.store, user, base.search_id, base.route_id, body.stored_route_version, body.origin,
                    collect=collector, is_current=lambda: store.get(user, attempt_id) == pending,
                ),
                timeout=60,
            )
            updated = store.apply_reroute(
                user, attempt_id, base.route_version, pending.reroute_generation, prepared,
            )
            bundle = prepared.guidance
            bundle.update(location_source="REPLAY", observed_date=bundle.get("provider_observed_at") or "UNKNOWN")
            return JSONResponse({
                "owner": body.owner, "request_id": body.request_id, "base_search_id": base.search_id,
                "base_route_id": base.route_id, "base_route_version": base.route_version, "bundle": bundle,
                "attempt": asdict(updated),
            }, headers={"Cache-Control": "no-store"})
        except LookupError:
            raise HTTPException(404, "안내 시도나 선택 경로를 찾을 수 없습니다.") from None
        except ValueError:
            raise HTTPException(409, "현재 안내의 새 경로를 준비하지 못했습니다.") from None
        except TimeoutError:
            raise HTTPException(504, "새 경로 준비 시간이 초과됐습니다.") from None

    return router
