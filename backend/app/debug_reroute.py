"""Opt-in local diagnostic transport. Never installed by environment/default startup."""
from time import monotonic
import asyncio
from typing import Literal
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field
from .models import Point
from .navigation_reroute import prepare_saved_reroute


class DebugRerouteRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    owner: str = Field(pattern=r'^[a-zA-Z0-9-]{1,80}$')
    request_id: str = Field(pattern=r'^[a-zA-Z0-9-]{1,80}$')
    search_id: str = Field(min_length=1, max_length=80)
    route_id: str = Field(min_length=1, max_length=128)
    route_version: int = Field(strict=True, gt=0, lt=1_000_000)
    stored_route_version: Literal[1]
    origin: Point


class DebugRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        async def private_errors(request):
            try:
                return await handler(request)
            except RequestValidationError:
                raise HTTPException(422, '재탐색 입력 형식을 확인해 주세요.') from None
        return private_errors


def debug_reroute_router(collector, who):
    from fastapi import Depends
    router = APIRouter(route_class=DebugRoute)
    attempts = {}  # bounded process-local diagnostic budget; not server session state

    @router.post('/api/v1/replay/reroute', include_in_schema=False)
    async def reroute(body: DebugRerouteRequest, request: Request, user=Depends(who)):
        # Verify ownership even for cached requests.
        try:
            request.app.state.store.selected_guidance(user, body.search_id, body.route_id, body.stored_route_version)
        except LookupError:
            raise HTTPException(404, '선택 경로를 확인할 수 없습니다.') from None
        except ValueError:
            raise HTTPException(409, '선택 경로 안내가 준비되지 않았습니다.') from None
        now = monotonic()
        for key in list(attempts):
            if now - attempts[key]['time'] > 1800 and not attempts[key]['pending']:
                del attempts[key]
        key = (user, body.owner)
        old = attempts.get(key)
        if old:
            if old['body'].request_id == body.request_id:
                if old['body'] != body:
                    raise HTTPException(409, '같은 요청 ID의 내용이 다릅니다.')
                if old.get('response') is not None:
                    return JSONResponse(old['response'], headers={'Cache-Control': 'no-store'})
                raise HTTPException(409, '처리 중이거나 종료된 요청입니다.')
            if old['pending'] or now - old['time'] < 10:
                raise HTTPException(429, '재탐색 요청 간격을 확인해 주세요.')
        elif len(attempts) >= 64:
            raise HTTPException(429, '시험 요청 한도에 도달했습니다.')
        entry = {'body': body, 'time': now, 'pending': True}
        attempts[key] = entry
        try:
            result = await asyncio.wait_for(prepare_saved_reroute(request.app.state.store, user, body.search_id,
                body.route_id, body.stored_route_version, body.origin, collect=collector,
                is_current=lambda: attempts.get(key) is entry), timeout=60)
            bundle = result.guidance
            bundle.update(location_source='REPLAY', observed_date=bundle.get('provider_observed_at') or 'UNKNOWN')
            response = {'owner': body.owner, 'request_id': body.request_id,
                'base_search_id': body.search_id, 'base_route_id': body.route_id,
                'base_route_version': body.route_version, 'bundle': bundle}
            entry['response'] = response
            return JSONResponse(response, headers={'Cache-Control': 'no-store'})
        except (LookupError, ValueError):
            raise HTTPException(409, '새 경로의 전체 안내를 준비하지 못했습니다.') from None
        except TimeoutError:
            raise HTTPException(504, '새 경로 준비 시간이 초과됐습니다.') from None
        finally:
            entry['pending'] = False

    return router
