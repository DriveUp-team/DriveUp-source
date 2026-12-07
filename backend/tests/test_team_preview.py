from fastapi.testclient import TestClient
from app.main import create_app
from app.models import Preferences
import pytest

CODES={'demo1':'a'*32,'demo2':'b'*32,'demo3':'c'*32}

@pytest.fixture
def team(tmp_path):
    with TestClient(create_app(tmp_path/'team.db','demo',CODES)) as c: yield c

def test_public_health_does_not_grant_api_access(team):
    assert team.get('/health').json()['authentication']=='TEAM_PREVIEW_CODE'
    assert team.get('/api/v1/preferences').status_code==401
    assert team.get('/api/v1/preferences',headers={'X-Demo-User':'demo1'}).status_code==401
    assert team.get('/api/v1/preferences',headers={'X-DriveUp-Team-Code':'wrong'}).status_code==401

def test_code_controls_user_and_preferences_survive_restart(tmp_path):
    db=tmp_path/'persist.db'
    headers={'X-DriveUp-Team-Code':CODES['demo2'],'X-Demo-User':'demo1'}
    with TestClient(create_app(db,'demo',CODES)) as c:
        pref=Preferences(left_turn=4).model_dump()
        assert c.put('/api/v1/preferences',headers=headers,json=pref).status_code==200
        assert c.get('/api/v1/preferences',headers={'X-DriveUp-Team-Code':CODES['demo1']}).json()['left_turn']==2
    with TestClient(create_app(db,'demo',CODES)) as c:
        assert c.get('/api/v1/preferences',headers=headers).json()['left_turn']==4

def test_docs_not_exposed_and_codes_not_in_response(team):
    h={'X-DriveUp-Team-Code':CODES['demo1']}
    assert team.get('/docs',headers=h).status_code==404
    assert team.get('/openapi.json',headers=h).status_code==404
    assert all(code not in team.get('/health').text for code in CODES.values())

def test_invalid_codes_fail_closed(tmp_path):
    with pytest.raises(ValueError): create_app(tmp_path/'bad.db','demo',{})
    with pytest.raises(ValueError): create_app(tmp_path/'bad.db','demo',{'demo1':'short'})
    with pytest.raises(ValueError): create_app(tmp_path/'bad.db','demo',{'demo1':'a'*32,'demo2':'a'*32})
