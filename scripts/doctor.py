import importlib.metadata as meta
import platform, shutil
from pathlib import Path
root=Path(__file__).resolve().parents[1]
print('DriveUp environment check')
print('Python:',platform.python_version())
for name in ['uv','git','gh','java','adb']:
    print(name,':',shutil.which(name) or 'not found')
for name in ['fastapi','uvicorn','pydantic','httpx','pytest']:
    try: print(name,':',meta.version(name))
    except meta.PackageNotFoundError: print(name,': not installed')
print('backend/uv.lock:',(root/'backend/uv.lock').exists())
print('.env exists:',(root/'.env').exists())
print('No secret values were printed. Keys missing are fine for DEMO mode.')
