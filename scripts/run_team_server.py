"""Team preview through an authenticated HTTPS tunnel, bound only to localhost."""
import os, sys, json, secrets, subprocess, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
os.chdir(ROOT)
sys.path.insert(0,str(ROOT/'backend'))
if __name__=='__main__':
    private=ROOT/'private'
    private.mkdir(exist_ok=True)
    codes=private/'team-codes.json'
    if not codes.exists():
        codes.write_text(json.dumps({u:secrets.token_urlsafe(24) for u in ('demo1','demo2','demo3')},indent=2),encoding='utf-8')
    os.environ['DRIVEUP_TEAM_CODES_FILE']=str(codes)
    os.environ['DRIVEUP_DB_PATH']=str(ROOT/'backend'/'data'/'team-preview.db')
    os.environ['DRIVEUP_MODE']='demo'
    if '--worker' in sys.argv:
        import uvicorn
        uvicorn.run('app.main:app',host='127.0.0.1',port=8001,proxy_headers=False,access_log=False)
    else:
        # Uvicorn's Windows signal-based reload can hang without a visible console.
        # This supervisor restarts only its own worker tree when source files change.
        def snapshot():
            return {str(p):p.stat().st_mtime_ns for p in (ROOT/'backend'/'app').rglob('*.py')}
        def start():
            print('Starting team preview worker',flush=True)
            return subprocess.Popen([sys.executable,str(Path(__file__).resolve()),'--worker'])
        def stop(worker):
            if worker.poll() is None:
                if os.name=='nt':
                    subprocess.run(['taskkill.exe','/PID',str(worker.pid),'/T','/F'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
                else:
                    worker.terminate()
                worker.wait(timeout=15)
        previous=snapshot()
        worker=start()
        try:
            while True:
                time.sleep(1)
                current=snapshot()
                if current!=previous:
                    print('Source changed; restarting team preview worker',flush=True)
                    stop(worker)
                    worker=start()
                    previous=current
                elif worker.poll() is not None:
                    time.sleep(5)
                    worker=start()
        finally:
            stop(worker)
