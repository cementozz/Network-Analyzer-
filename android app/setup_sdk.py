"""Download official Android SDK archives into this workspace; verify SHA-1 checksums."""
import hashlib
import json
from pathlib import Path
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parent
SDK = ROOT.parent / '.tools' / 'android-sdk'
BASE = 'https://dl.google.com/android/repository/'


def fetch(url, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(url, timeout=90) as source, path.open('wb') as dest:
        while chunk := source.read(1024 * 1024):
            dest.write(chunk)


def main():
    cache = SDK.parent / 'downloads'
    cache.mkdir(parents=True, exist_ok=True)
    repository = cache / 'repository2-1.xml'
    fetch(BASE + repository.name, repository)
    tree = ET.parse(repository)
    packages = {x.attrib['path']: x for x in tree.findall('.//remotePackage')}
    manifest = []
    for package, dest in [('platforms;android-35', 'platforms/android-35'),
                          ('build-tools;35.0.0', 'build-tools/35.0.0'),
                          ('platform-tools', 'platform-tools')]:
        item = packages[package]
        archives = item.findall('./archives/archive')
        archive = next(x for x in archives if x.findtext('host-os') in (None, 'windows'))
        entry = archive.find('complete')
        name, digest = entry.findtext('url'), entry.findtext('checksum')
        downloaded = cache / name
        if not downloaded.exists() or hashlib.file_digest(downloaded.open('rb'), 'sha1').hexdigest() != digest:
            print('Downloading', name, flush=True)
            fetch(BASE + name, downloaded)
        with downloaded.open('rb') as stream:
            assert hashlib.file_digest(stream, 'sha1').hexdigest() == digest, 'SDK checksum mismatch'
        target = SDK / dest
        if not target.exists():
            with zipfile.ZipFile(downloaded) as bundle:
                prefixes = {x.split('/')[0] for x in bundle.namelist() if '/' in x}
                assert len(prefixes) == 1, prefixes
                prefix = next(iter(prefixes)) + '/'
                for info in bundle.infolist():
                    relative = info.filename.removeprefix(prefix)
                    if not relative:
                        continue
                    out = (target / relative).resolve()
                    if not out.is_relative_to(target.resolve()):
                        raise ValueError('Unsafe archive path')
                    if info.is_dir():
                        out.mkdir(parents=True, exist_ok=True)
                    else:
                        out.parent.mkdir(parents=True, exist_ok=True)
                        out.write_bytes(bundle.read(info))
        manifest.append({'package': package, 'url': BASE + name, 'sha1': digest})
    (SDK / 'download-manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    print('SDK ready:', SDK)


if __name__ == '__main__':
    main()
