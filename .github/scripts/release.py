"""Release gates. These commands read GitHub/npm; only the workflow's gh step writes."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen


def release_metadata(tag):
    package = json.loads(Path('package.json').read_text())
    version = package['version']
    if (package['name'] != 'loadstride'
            or not re.fullmatch(r'v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', tag)
            or tag != f'v{version}'):
        raise RuntimeError('A stable vX.Y.Z tag matching loadstride package.json is required')
    notes = Path('.github/releases') / f'{version}.md'
    if not notes.is_file() or not notes.read_text().strip():
        raise RuntimeError(f'Missing nonempty release notes: {notes}')
    return version, notes


def github_json(path):
    headers = {'Accept': 'application/vnd.github+json', 'User-Agent': 'LoadStride-release'}
    token = os.environ.get('GH_TOKEN')
    if token:
        headers['Authorization'] = f'Bearer {token}'
    request = Request(f'https://api.github.com/repos/{os.environ["GITHUB_REPOSITORY"]}/{path}',
                      headers=headers)
    with urlopen(request, timeout=30) as response:
        return json.load(response)


def ci_state(runs, sha):
    matching = [run for run in runs if run['head_sha'] == sha
                and run['head_branch'] == 'main' and run['event'] == 'push']
    if not matching:
        return None
    latest = max(matching, key=lambda run: run['id'])
    if latest['status'] != 'completed':
        return None
    if latest['conclusion'] != 'success':
        raise RuntimeError(f'CI did not succeed: {latest["html_url"]}')
    return latest


def wait_for_ci():
    release_metadata(os.environ['GITHUB_REF_NAME'])
    sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    query = urlencode({'head_sha': sha, 'event': 'push', 'branch': 'main', 'per_page': 100})
    deadline = time.monotonic() + 18 * 60
    while True:
        runs = github_json(f'actions/workflows/test.yml/runs?{query}')['workflow_runs']
        run = ci_state(runs, sha)
        if run:
            jobs = github_json(f'actions/runs/{run["id"]}/jobs?per_page=100')['jobs']
            expected = {'browser'} | {f'test ({node}, {system})'
                                      for node in (20, 22, 24)
                                      for system in ('ubuntu-latest', 'macos-latest')}
            passed = {job['name'] for job in jobs if job['conclusion'] == 'success'}
            if not expected <= passed:
                raise RuntimeError(f'Required CI jobs did not pass: {sorted(expected - passed)}')
            print(f'All seven required CI jobs passed: {run["html_url"]}', flush=True)
            return
        if time.monotonic() >= deadline:
            raise RuntimeError('Timed out waiting for successful main-branch CI on this exact commit')
        print('Waiting for main-branch CI on the tagged commit...', flush=True)
        time.sleep(30)


def archive_contents(path):
    result = {}
    with tarfile.open(path, 'r:gz') as archive:
        for member in archive.getmembers():
            if member.isdir():
                continue
            if not member.isfile() or member.name in result:
                raise RuntimeError('Package contains a non-file or duplicate archive entry')
            content = archive.extractfile(member).read()
            result[member.name] = (member.mode & 0o777, hashlib.sha256(content).hexdigest())
    if not result:
        raise RuntimeError('Empty package archive')
    return result


def pack(spec, destination):
    destination.mkdir()
    result = subprocess.check_output([
        'npm', 'pack', spec, '--ignore-scripts', '--json', '--prefer-online',
        '--registry=https://registry.npmjs.org', '--pack-destination', str(destination),
    ], text=True)
    filename = json.loads(result)[0]['filename']
    if Path(filename).name != filename:
        raise RuntimeError('Invalid npm archive filename')
    return destination / filename


def prepare_package():
    tag = os.environ['GITHUB_REF_NAME']
    version, notes = release_metadata(tag)
    # Preserve the public registry's exact archive as the downloadable release asset.
    root = Path(tempfile.mkdtemp(prefix='loadstride-release-', dir=os.environ['RUNNER_TEMP']))
    source = pack('.', root / 'source')
    published = pack(f'loadstride@{version}', root / 'registry')
    # gzip headers/tar ordering can differ across npm versions; compare files and modes.
    if archive_contents(source) != archive_contents(published):
        raise RuntimeError('Tagged source package differs from the published npm package')
    with open(os.environ['GITHUB_ENV'], 'a') as output:
        for key, value in {'RELEASE_TAG': tag, 'RELEASE_VERSION': version,
                           'RELEASE_NOTES': str(notes), 'RELEASE_ASSET': str(published)}.items():
            output.write(f'{key}={value}\n')
    print(f'Verified {tag}: source contents match the public npm package')


if __name__ == '__main__':
    if sys.argv[1:] == ['ci']:
        wait_for_ci()
    elif sys.argv[1:] == ['package']:
        prepare_package()
    else:
        raise SystemExit('Usage: release.py ci|package')
