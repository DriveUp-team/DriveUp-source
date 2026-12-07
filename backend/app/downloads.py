"""Browser download portal: no code in URLs, cookies, HTML or logs."""
from pathlib import Path
from urllib.parse import parse_qs
import json, re, secrets
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse

HEADERS = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
           'Referrer-Policy': 'no-referrer',
           'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"}
PAGE = '''<!doctype html><html lang="ko"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>DriveUp 다운로드</title>
<style>body{font:17px sans-serif;max-width:440px;margin:60px auto;padding:24px;line-height:1.7}input,button{box-sizing:border-box;width:100%;padding:15px;margin:8px 0}button{background:#57458f;color:white;border:0;border-radius:8px}</style>
<h1>DriveUp</h1><p>최신 앱을 새 APK 파일로 다운로드합니다.</p>
<form method="post" action="/download"><label for="code">개인별 팀 접속 코드</label>
<input id="code" name="code" type="password" required maxlength="256" autocomplete="off">
<button type="submit">최신 APK 다운로드</button></form>
<p>다운로드한 APK를 열어 설치해 주세요. 처음 설치하는 경우 브라우저의 앱 설치 허용이 필요할 수 있습니다.</p>
<p>기존 앱이 있으면 Android에서 업데이트로 설치됩니다. 앱을 삭제하면 저장된 연결 정보가 사라질 수 있습니다.</p>
</html>'''

def download_router(codes: dict | None, directory: Path):
    router = APIRouter()

    @router.get('/download', include_in_schema=False)
    def page():
        if codes is None: raise HTTPException(404)
        return HTMLResponse(PAGE, headers=HEADERS)

    @router.post('/download', include_in_schema=False)
    async def download(request: Request):
        if codes is None: raise HTTPException(404)
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 2048: raise HTTPException(413)
        try:
            values = parse_qs(body.decode('utf-8'), max_num_fields=4)
            code = values.get('code', [''])[0]
        except (ValueError, UnicodeError):
            raise HTTPException(400, '입력을 확인해 주세요.')
        if not code.isascii() or not any(secrets.compare_digest(code, v) for v in codes.values()):
            return HTMLResponse('<p>접속 코드가 맞지 않습니다.</p><a href="/download">다시 입력</a>', status_code=401, headers=HEADERS)
        try:
            release = json.loads((directory/'latest.json').read_text(encoding='utf-8'))
            name = release['filename']
            if not re.fullmatch(r'DriveUp-[A-Za-z0-9._-]+\.apk', name): raise ValueError()
            apk = directory/name
            if not apk.is_file(): raise ValueError()
        except (OSError, ValueError, KeyError, TypeError):
            raise HTTPException(503, '새 설치 파일을 준비 중입니다. 잠시 후 다시 시도해 주세요.')
        return FileResponse(apk, media_type='application/vnd.android.package-archive', filename=name, headers=HEADERS)
    return router
