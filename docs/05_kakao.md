# 실제 카카오 데이터 연결

## 먼저 할 일
예시 서버를 한 번 실행한 후 진행합니다. API 사용 조건, 호출 한도, 요금과 데이터 보관 조건은 계정 담당자가 공식 문서에서 확인합니다. 이 패키지는 특정 무료 횟수나 무료 사용을 보장하지 않습니다.

## 1. 키 준비
Kakao Developers에서 팀 프로젝트용 앱을 만들고 Local/자동차 길찾기에 필요한 사용 설정을 확인합니다. 서버에는 REST API 키가 필요합니다. Android 지도에는 별도의 플랫폼 정보와 Native App Key 설정이 필요하므로 둘을 혼동하지 않습니다.

## 2. 로컬 환경 파일
driveup의 `.env.example`을 복사해 같은 위치에 `.env`를 만듭니다. 파일 확장명이 `.env.txt`가 되지 않게 합니다. 다른 사람에게 보이게 화면을 공유하지 않습니다.

```env
DRIVEUP_MODE=kakao
KAKAO_REST_API_KEY=여기에_본인_키를_입력
```

실제 값은 본인 PC에만 입력합니다. 현재 `.env.example`의 Supabase 값은 이 단계에서 사용하지 않습니다. 서버를 껐다가 켜야 변경이 반영됩니다. `/health`에서 mode가 kakao인지 확인합니다.

## 3. 장소 검색
브라우저의 서버 기능 목록 `/docs`에서 GET `/api/v1/places`를 엽니다. Try it out → q에 학교나 역 같은 공개 장소 입력 → Execute를 누릅니다. 결과의 latitude가 위도, longitude가 경도입니다.

## 4. 실제 경로 요청
POST `/api/v1/routes/analyze`의 origin과 destination에 검색된 두 장소의 좌표를 입력합니다. scenario는 `normal`입니다. 실제 모드에서는 오류 연습 시나리오가 거부됩니다.

```json
{
  "origin": {"latitude": 37.0, "longitude": 127.0},
  "destination": {"latitude": 37.03, "longitude": 127.03},
  "preferences": {"left_turn": 4, "uturn": 4, "congestion": 2, "max_extra_minutes": 10},
  "scenario": "normal"
}
```

위 좌표는 형식 설명값입니다. 실제 시험은 검색한 공개 장소의 좌표로 바꿉니다. 집 주소를 시험 기록에 올리지 않습니다.
결과가 REAL인지, 경로의 시간과 거리, 회전 횟수와 좌표가 들어 있는지 확인합니다. 키가 없거나 요청이 실패하면 오류가 나며 MOCK으로 몰래 바뀌지 않습니다.

## 5. 원본 응답 점검
`scripts/capture_kakao.py --help`로 입력 형식을 확인하고 공개 장소 두 곳으로 원본 한 건을 저장합니다. 저장 위치는 Git에서 제외된 `data/private`입니다. 보관과 재배포 조건을 확인하고 개인정보가 제거된 시험자료만 별도 공유합니다.

안내 코드와 교통 코드는 `backend/app/kakao.py`에 분리했습니다. 공식 안내의 의미와 실제 응답을 대조해야 합니다. 현재 교통 가중치와 80% 정보 확보 기준은 프로젝트 초기 설정이지 카카오의 추천 규칙이 아닙니다.

## 6. 지도는 별도 연결
카카오 지도 SDK에서 요구하는 패키지명과 키 해시를 프로젝트 앱에 등록하고, 앱에서 실제 지도 한 장을 띄워 봅니다. 그다음 서버가 보낸 geometry를 경로선으로 표시합니다. 현재 시작 코드에는 지도 SDK 연결이 아직 없습니다.

공식 자료:
- https://developers.kakaomobility.com/guide/navi-api/directions
- https://developers.kakaomobility.com/guide/navi-api/reference
- https://developers.kakao.com/docs/latest/ko/local/dev-guide
- https://apis.map.kakao.com/android_v2/docs/getting-started/quickstart/

## 내비게이션 기능에 쓸 때 추가 확인
지도표시와 REST 길찾기 응답만으로 음성 길안내가 구현되는 것은 아닙니다. 먼저 인앱 내비게이션 SDK 샘플을 시험하고, DriveUp에서 비교한 후보와 실제 안내할 경로가 같은지 확인합니다. SDK가 목적지만 받아 새 경로를 계산한 경우에는 기존 추천이 유지됐다고 하지 않습니다.
REST 경로를 직접 안내하는 대안을 검토할 때는 summary=false에 해당하는 상세 응답, geometry와 guides 매칭이 필요합니다. guides.distance는 이전 안내부터의 거리이므로 현재 위치→회전 거리로 그대로 쓰지 않습니다. priority는 RECOMMEND/TIME/DISTANCE를 구분해 시험하고 alternatives 요청 결과도 중복을 제거합니다. ‘큰길 우선’이라는 확인되지 않은 옵션이나 후보수 보장을 넣지 않습니다. 하나면 대안 없음, 0개면 경로 없음입니다.
일반 자동차 REST와 affiliate 파트너 API, 인앱 SDK를 혼동하지 않습니다. 기존 안내에서 ‘모든 길찾기는 제휴 필수’라는 설명이 있었다면 부정확합니다. 이용조건/한도/요금은 현재 계정과 공식 자료에서 각각 확인합니다.
참고: https://developers.kakaomobility.com/product/navisdk.html
https://developers.kakaomobility.com/guide/android-ui/driving.html
https://developers.kakao.com/docs/ko/kakaonavi/android
