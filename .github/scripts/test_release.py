import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import release


class ReleaseGates(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.previous = Path.cwd()
        os.chdir(self.temp.name)
        self.addCleanup(os.chdir, self.previous)
        Path('package.json').write_text(json.dumps({'name': 'loadstride', 'version': '0.1.0'}))
        Path('.github/releases').mkdir(parents=True)
        Path('.github/releases/0.1.0.md').write_text('First release')

    def test_version_and_notes_required(self):
        self.assertEqual(release.release_metadata('v0.1.0')[0], '0.1.0')
        for tag in ('v0.1.1', 'v0.1.0-preview.1', 'v00.1.0', '../0.1.0', '0.1.0'):
            with self.subTest(tag=tag), self.assertRaises(RuntimeError):
                release.release_metadata(tag)
        Path('.github/releases/0.1.0.md').write_text('  ')
        with self.assertRaises(RuntimeError):
            release.release_metadata('v0.1.0')

    def test_ci_requires_exact_commit_and_main_push(self):
        run = {'id': 1, 'head_sha': 'abc', 'head_branch': 'main', 'event': 'push',
               'status': 'completed', 'conclusion': 'success', 'html_url': 'https://example.org/ci'}
        self.assertEqual(release.ci_state([run], 'abc'), run)
        self.assertIsNone(release.ci_state([run], 'other'))
        for overrides in ({'head_branch': 'feature'}, {'event': 'pull_request'},
                          {'status': 'in_progress'}):
            self.assertIsNone(release.ci_state([dict(run, **overrides)], 'abc'))
        for conclusion in ('failure', 'cancelled', 'skipped', 'neutral'):
            with self.subTest(conclusion=conclusion), self.assertRaises(RuntimeError):
                release.ci_state([dict(run, conclusion=conclusion)], 'abc')
        with self.assertRaises(RuntimeError):
            release.ci_state([run, dict(run, id=2, conclusion='failure')], 'abc')

    @patch.dict(os.environ, {'GITHUB_REF_NAME': 'v0.1.0'})
    @patch.object(release.subprocess, 'check_output', return_value='abc\n')
    def test_skipped_or_missing_required_job_blocks_release(self, _):
        run = {'id': 1, 'head_sha': 'abc', 'head_branch': 'main', 'event': 'push',
               'status': 'completed', 'conclusion': 'success', 'html_url': 'https://example.org/ci'}
        jobs = [{'name': f'test ({node}, {system})', 'conclusion': 'success'}
                for node in (20, 22, 24) for system in ('ubuntu-latest', 'macos-latest')]
        with patch.object(release, 'github_json', side_effect=[{'workflow_runs': [run]}, {'jobs': jobs}]):
            with self.assertRaisesRegex(RuntimeError, 'browser'):
                release.wait_for_ci()
        jobs.append({'name': 'browser', 'conclusion': 'skipped'})
        with patch.object(release, 'github_json', side_effect=[{'workflow_runs': [run]}, {'jobs': jobs}]):
            with self.assertRaisesRegex(RuntimeError, 'browser'):
                release.wait_for_ci()
        jobs[-1]['conclusion'] = 'success'
        with patch.object(release, 'github_json', side_effect=[{'workflow_runs': [run]}, {'jobs': jobs}]):
            release.wait_for_ci()

    def archive(self, name, content=b'hello', mode=0o644, mtime=0):
        path = Path(name)
        with tarfile.open(path, 'w:gz') as archive:
            member = tarfile.TarInfo('package/bin/loadstride.js')
            member.size, member.mode, member.mtime = len(content), mode, mtime
            archive.addfile(member, io.BytesIO(content))
        return path

    def test_archive_equality_ignores_metadata_but_checks_bytes_and_modes(self):
        first = release.archive_contents(self.archive('a.tgz'))
        self.assertEqual(first, release.archive_contents(self.archive('b.tgz', mtime=100)))
        self.assertNotEqual(first, release.archive_contents(self.archive('c.tgz', content=b'changed')))
        self.assertNotEqual(first, release.archive_contents(self.archive('d.tgz', mode=0o755)))

    def test_package_mismatch_does_not_set_release_outputs(self):
        source, published = self.archive('source.tgz'), self.archive('published.tgz', content=b'bad')
        with patch.dict(os.environ, {'GITHUB_REF_NAME': 'v0.1.0', 'RUNNER_TEMP': self.temp.name,
                                     'GITHUB_ENV': 'output.env'}):
            with patch.object(release, 'pack', side_effect=[source, published]):
                with self.assertRaisesRegex(RuntimeError, 'differs'):
                    release.prepare_package()
        self.assertFalse(Path('output.env').exists())


if __name__ == '__main__':
    unittest.main()
