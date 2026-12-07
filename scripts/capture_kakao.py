"""One live API call with user-supplied coordinates; stores PRIVATE local evidence."""
import argparse, asyncio, json, os, sys
from datetime import datetime,timezone
from pathlib import Path
from dotenv import load_dotenv
import httpx
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from app.models import Point
from app.kakao import get_json
async def main():
    p=argparse.ArgumentParser()
    p.add_argument('--origin-lat',type=float,required=True); p.add_argument('--origin-lng',type=float,required=True)
    p.add_argument('--destination-lat',type=float,required=True); p.add_argument('--destination-lng',type=float,required=True)
    a=p.parse_args(); load_dotenv(ROOT/'.env')
    o=Point(latitude=a.origin_lat,longitude=a.origin_lng); d=Point(latitude=a.destination_lat,longitude=a.destination_lng)
    async with httpx.AsyncClient(timeout=15) as c:
        data=await get_json(c,'https://apis-navi.kakaomobility.com/v1/directions',os.getenv('KAKAO_REST_API_KEY',''),{
            'origin':f'{o.longitude},{o.latitude}','destination':f'{d.longitude},{d.latitude}',
            'summary':'false','alternatives':'true','road_details':'true','priority':'RECOMMEND'})
    out=ROOT/'data/private'/('kakao_'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S_%f')+'.json')
    out.parent.mkdir(parents=True,exist_ok=True); out.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
    print('Saved:',out.relative_to(ROOT)); print('Inspect result_code in each route. HTTP success is not route success. Do NOT publish private location records.')
if __name__=='__main__': asyncio.run(main())
