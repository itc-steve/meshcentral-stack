"""Install the workstation linter as the current user, never from a tool call."""
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
import zipfile

# Microsoft release archive SHA-256, then the digest of the extracted files for safe reuse.
RUNTIMES = {
    'linux-x64': ('a65a8c81e51dbc4d4f492c737b0a0c635444107748bfb470b04819932dde79eb',
                  'bac74a4633d24ee0fed6bd4032fdf63fa11f763855d93e2ab748c0cfbc013311'),
    'linux-arm64': ('e406d329edfec0a7c14b97acfce69c58365a4c709c8b682f1b4f71c0988d8ea1',
                    '7f7cff8b01e9305244128361ec41973676825094827f287b193d1193c3760dd9'),
    'osx-x64': ('d81d48109194f69b072c2bb518d6adabb5d9b5e7e29df81f1356ab426fb84d90',
                'a4f64a00b9090c836e5b4365e9c4e14416698a794ed4d15111dc1933781eaeee'),
    'osx-arm64': ('3f52dfa9246041c054f5014f43662e0823c25ad4a0e61401c878ad15b7863e27',
                  '3e5dcc22c81e688a348942f2007ec6a763bd0dea0aead00804aca084f1d4e898'),
}
ANALYZER = ('14e634c828eb98efb9f40b2918ba90f139ed5eccdf663a2a747736d996995d60',
            'b4ed37056408fd10d7fd6b255256559182b17b261fe9a3f1e11a1f9c6df813d3')


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.digest()


def check_path(path):
    stat = path.lstat()
    if path.is_symlink() or stat.st_uid != os.getuid() or stat.st_mode & 0o022:
        raise SystemExit(f'Expected an owner-controlled, non-symlink path: {path}')


def verify_tree(root, expected):
    check_path(root)
    h = hashlib.sha256()
    for path in sorted(root.rglob('*'), key=lambda p: p.relative_to(root).as_posix()):
        check_path(path)
        if path.is_dir():
            continue
        if not path.is_file():
            raise SystemExit(f'Unexpected entry under {root}')
        h.update(path.relative_to(root).as_posix().encode() + b'\0' + digest(path))
    if h.hexdigest() != expected:
        raise SystemExit(f'File verification failed under {root}. Inspect the installation; nothing overwritten.')


def provision(target, url, hashes):
    target.parent.mkdir(exist_ok=True)
    check_path(target.parent)
    if target.exists() or target.is_symlink():
        verify_tree(target, hashes[1])
        return
    with TemporaryDirectory(dir=target.parent) as work:
        archive = Path(work) / 'download'
        subprocess.run(['/usr/bin/curl', '-qfsSL', '--proto', '=https', '--proto-redir', '=https',
                        '--max-time', '240', '--max-filesize', '157286400', '-o', archive, url],
                       env={'PATH': '/usr/bin:/bin'}, check=True)
        if digest(archive).hex() != hashes[0]:
            raise SystemExit(f'Download verification failed: {target.parent.name}. Not installed.')
        stage = Path(work) / 'files'
        stage.mkdir()
        if url.endswith('.tar.gz'):
            with tarfile.open(archive, 'r:gz') as package:
                for entry in package:
                    if not (entry.isfile() or entry.isdir()) or Path(entry.name).is_absolute() or '..' in Path(entry.name).parts:
                        raise SystemExit('Unexpected PowerShell archive entry.')
                    if entry.isfile():
                        path = stage / entry.name
                        path.parent.mkdir(parents=True, exist_ok=True)
                        with package.extractfile(entry) as source, path.open('xb') as out:
                            shutil.copyfileobj(source, out)
            (stage / 'pwsh').chmod(0o700)
        else:
            with zipfile.ZipFile(archive) as package:
                # Omit NuGet packaging metadata, as Save-PSResource does.
                for name in package.namelist():
                    if not name.startswith(('_rels/', 'package/', 'PSScriptAnalyzer.nuspec', '[Content_Types].xml')):
                        package.extract(name, stage)
        verify_tree(stage, hashes[1])
        stage.rename(target)


def install(node, home, app):
    if os.getuid() == 0 or sys.version_info < (3, 10):
        raise SystemExit('Install as your normal user with Python 3.10 or newer, not sudo.')
    os_name = {'linux': 'linux', 'darwin': 'osx'}.get(sys.platform)
    arch = {'x86_64': 'x64', 'aarch64': 'arm64', 'arm64': 'arm64'}.get(platform.machine())
    if not os_name or not arch:
        raise SystemExit('Use Linux or macOS on x64 or arm64.')
    if os_name == 'linux' and not os.access('/usr/bin/bwrap', os.X_OK):
        raise SystemExit('Install bubblewrap with your Linux package manager and retry. No unsandboxed fallback.')
    if os_name == 'osx' and not os.access('/usr/bin/sandbox-exec', os.X_OK):
        raise SystemExit('macOS sandbox-exec is required. No unsandboxed fallback.')
    root = home / '.local/share/meshcentral-preflight'
    root.mkdir(parents=True, exist_ok=True)
    check_path(root)
    platform_id = f'{os_name}-{arch}'
    provision(root / 'powershell/7.7.1',
              f'https://github.com/PowerShell/PowerShell/releases/download/v7.7.1/powershell-7.7.1-{platform_id}.tar.gz',
              RUNTIMES[platform_id])
    provision(root / 'PSScriptAnalyzer/1.25.0',
              'https://www.powershellgallery.com/api/v2/package/PSScriptAnalyzer/1.25.0', ANALYZER)
    subprocess.run(['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], cwd=app, check=True)
    verify(node, home, app)


def verify(node, home, app):
    subprocess.run([node, app / 'check-preflight.js'], cwd=app,
                   env={'HOME': str(home), 'PATH': '/usr/bin:/bin'}, check=True, timeout=100)
