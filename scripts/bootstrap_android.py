"""Download official Gradle wrapper files. Existing files are preserved."""
import hashlib, urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]/'android'
BASE='https://raw.githubusercontent.com/gradle/gradle/v8.13.0/'
TARGETS={'gradlew':'gradlew','gradlew.bat':'gradlew.bat','gradle/wrapper/gradle-wrapper.jar':'gradle/wrapper/gradle-wrapper.jar'}
def main():
    for rel,remote in TARGETS.items():
        out=ROOT/rel
        if out.exists():
            print('kept:',rel); continue
        with urllib.request.urlopen(BASE+remote,timeout=30) as r: data=r.read()
        if rel.endswith('.jar'):
            with urllib.request.urlopen('https://services.gradle.org/distributions/gradle-8.13-wrapper.jar.sha256',timeout=30) as r:
                expected=r.read().decode().strip().split()[0]
            if hashlib.sha256(data).hexdigest()!=expected: raise RuntimeError('Wrapper checksum mismatch')
        out.parent.mkdir(parents=True,exist_ok=True); out.write_bytes(data)
        if rel=='gradlew': out.chmod(0o755)
        print('saved:',rel)
    prop=ROOT/'gradle/wrapper/gradle-wrapper.properties'
    if not prop.exists():
        with urllib.request.urlopen('https://services.gradle.org/distributions/gradle-8.13-bin.zip.sha256',timeout=30) as r: sha=r.read().decode().strip().split()[0]
        prop.write_text('distributionBase=GRADLE_USER_HOME\ndistributionPath=wrapper/dists\ndistributionUrl=https\\://services.gradle.org/distributions/gradle-8.13-bin.zip\nzipStoreBase=GRADLE_USER_HOME\nzipStorePath=wrapper/dists\ndistributionSha256Sum='+sha+'\n',encoding='utf-8')
    print('Next: open the android folder in Android Studio. Build is not verified by this script.')
if __name__=='__main__':
    try: main()
    except Exception as e: raise SystemExit('Wrapper setup failed. Check internet and docs/04_android.md. '+str(e))
