"""Build and validate a fresh relative Android UI bundle."""
from html.parser import HTMLParser
from pathlib import Path
import os
import shutil
import subprocess
from urllib.parse import urlsplit, unquote

ROOT = Path(__file__).resolve().parents[1]


class AssetLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == 'script' and values.get('src'):
            self.urls.append(values['src'])
        if tag == 'link' and values.get('href'):
            self.urls.append(values['href'])


def validate(source):
    for html in source.rglob('*.html'):
        links = AssetLinks()
        links.feed(html.read_text(encoding='utf-8'))
        if not links.urls:
            raise ValueError('android_html_has_no_assets')
        for url in links.urls:
            parsed = urlsplit(url)
            target = (html.parent / unquote(parsed.path)).resolve()
            if parsed.scheme or parsed.netloc or parsed.path.startswith('/') or not target.is_relative_to(source.resolve()) or not target.is_file():
                raise ValueError('android_assets_must_be_relative_local_files')


if __name__ == '__main__':
    args = ['pnpm', 'exec', 'vite', 'build', '--base=./', '--outDir', 'dist/android-member']
    command = ['cmd', '/d', '/c', *args] if os.name == 'nt' else args
    subprocess.run(command, cwd=ROOT/'frontend', check=True)
    source = ROOT/'frontend/dist/android-member'
    validate(source)
    if not (source/'assets/PretendardVariable.woff2').is_file():
        raise ValueError('bundled_pretendard_font_missing')
    destination = ROOT/'android/app/src/main/assets/ui-preview'
    if destination.resolve() != destination or not destination.is_relative_to(ROOT):
        raise ValueError('unexpected_generated_ui_destination')
    # This directory contains generated assets only. Do not package leftovers
    # from another web build, including a local route preview.
    if destination.exists():
        shutil.rmtree(destination)
    shutil.copytree(source, destination)
    print('Android relative UI assets validated and refreshed.')
