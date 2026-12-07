"""Always launch from the project root; only localhost is exposed."""
import argparse
import os, sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
os.chdir(ROOT)
sys.path.insert(0,str(ROOT/'backend'))
if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8000)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error('Port must be between 1 and 65535')
    import uvicorn
    uvicorn.run('app.main:app',host='127.0.0.1',port=args.port,proxy_headers=False,access_log=False)
