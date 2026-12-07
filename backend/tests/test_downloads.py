import json
from fastapi.testclient import TestClient
from app.main import create_app

def test_download_requires_code_and_serves_only_published_file(tmp_path):
    share=tmp_path/'share'; share.mkdir()
    code='a'*32
    with TestClient(create_app(tmp_path/'db', 'demo', {'demo1':code}, share)) as c:
        assert c.get('/download').status_code==200
        assert code not in c.get('/download').text
        assert c.get('/api/v1/preferences').status_code==401
        assert c.post('/download', data={'code':'wrong'}).status_code==401
        assert c.post('/download', data={'code':code}).status_code==503
        (share/'DriveUp-test.apk').write_bytes(b'test-apk')
        (share/'latest.json').write_text(json.dumps({'filename':'DriveUp-test.apk'}))
        result=c.post('/download', data={'code':code})
        assert result.content==b'test-apk'
        assert result.headers['cache-control']=='no-store'
        assert 'DriveUp-test.apk' in result.headers['content-disposition']
        (share/'latest.json').write_text(json.dumps({'filename':'../secret.apk'}))
        assert c.post('/download', data={'code':code}).status_code==503
        assert c.post('/download', content=b'x'*2049).status_code==413

def test_local_mode_does_not_publish_apk(tmp_path):
    with TestClient(create_app(tmp_path/'db','demo')) as c:
        assert c.get('/download').status_code==404
        assert c.post('/download',data={'code':'anything'}).status_code==404
