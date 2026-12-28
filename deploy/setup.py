"""Workstation setup and first enrollment. Never connects to MeshCentral or starts a service."""
import getpass
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import sys
import time
import warnings

HERE = Path(__file__).resolve().parent
HOME = Path.home()
ROLES = {'reader': '172.29.248.2', 'operator': '172.29.248.10', 'cleanup': '172.29.248.18'}
KEY = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256']
CLEAN_ENV = {'PATH': '/usr/bin:/bin'}
NODE = ('/usr/bin/node', '/opt/homebrew/bin/node', '/usr/local/bin/node')
OPENSSL = ('/usr/bin/openssl', '/opt/homebrew/opt/openssl@3/bin/openssl', '/usr/local/opt/openssl@3/bin/openssl')


def save(path, value):
    with path.open('x') as stream:
        stream.write(json.dumps(value) + '\n')


def executable(paths, flag, pattern, requirement):
    for path in paths:
        try:
            version = subprocess.check_output([path, flag], env=CLEAN_ENV, stderr=subprocess.DEVNULL, timeout=5)
        except (OSError, subprocess.SubprocessError):
            continue
        if re.match(pattern, version):
            return path
    raise SystemExit(f'Install {requirement}. Checked: {", ".join(paths)}')


def mac_tool(relative, sha256=None):
    # Intel Macs cannot use a fresh Homebrew install. Never resolve tools from PATH or an overridden HOME.
    if sys.platform != 'darwin' or not os.getuid():
        return ()
    path = Path(pwd.getpwuid(os.getuid()).pw_dir)
    for part in ('.', '.local', 'lib', *Path(relative).parts):
        path /= part
        try:
            stat = path.lstat()
        except OSError:
            return ()
        if path.is_symlink() or stat.st_uid != os.getuid() or stat.st_mode & 0o022:
            return ()
    if not path.is_file() or (sha256 and hashlib.sha256(path.read_bytes()).hexdigest() != sha256):
        return ()
    return (str(path),)


def node_path():
    local = mac_tool('node-v26.15.1-darwin-x64/bin/node',
                     'e1c662e6fbcaa462bebf5aad30346e71c77ee18fb4b82cce2acdef5613985bda')
    return executable(NODE + local, '--version', rb'v26\.', 'Node.js 26')


def openssl_path():
    local = mac_tool('openssl-3.5.10/bin/openssl')
    return executable(OPENSSL + local, 'version', rb'OpenSSL (?:[3-9]|[1-9][0-9]+)\.', 'OpenSSL 3+ (see docs/SETUP.md)')


def install():
    import workstation
    workstation.install(node_path(), HOME, HERE.parent / 'meshcentral-mcp')


def doctor():
    print(f'Workstation: {sys.platform} | Python {sys.version.split()[0]}')
    if sys.platform == 'darwin':
        print('Check Ovis separately and verify enrollment and denial before use.')
    elif sys.platform != 'linux':
        raise SystemExit('Use a Linux or macOS workstation.')
    missing = sys.version_info < (3, 10)
    if missing:
        print('Python: use Python 3.10 or newer.')
    for label, lookup in [('Node', node_path), ('OpenSSL', openssl_path)]:
        try:
            print(f'{label}: {lookup()}')
        except SystemExit as error:
            print(f'{label}: {error}')
            missing = True
    for name in ('git', 'npm', 'pi', 'herdr', 'ovis'):
        path = shutil.which(name)
        if name == 'herdr' and not path:
            path = shutil.which('hc') or shutil.which('herdr-core')
        print(f'{name}: {path or "not found; install or check PATH in this terminal"}')
        if not path:
            missing = True
    ovis = HOME / '.local/share/ovis/bin'
    if (ovis / 'ovis-server.json').is_file() and not os.access(ovis / 'ovis-server', os.X_OK):
        print('Ovis: release manifest found but server executable missing. Check OS security alerts before proceeding.')
        missing = True
    browser = ('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' if sys.platform == 'darwin'
               else '/usr/lib/chromium/chromium')
    print(f'Optional screenshots: {shutil.which(browser) or "missing " + browser}')
    package = HOME / '.pi/agent/git/github.com/itc-steve/pi-herdr-jev/index.ts'
    print('Optional pi-herdr-jev Git checkout:', 'found' if package.is_file() else 'not found')
    print('Pi verifies the active provider at runtime. No ask_user: review in the Pi terminal. Test denial before use.')
    import workstation
    try:
        workstation.verify(node_path(), HOME, HERE.parent / 'meshcentral-mcp')
    except (OSError, SystemExit, subprocess.SubprocessError):
        print('PowerShell check failed. Run python3 deploy/setup.py install from the package root.')
        missing = True
    if missing:
        raise SystemExit(1)


def openssl(binary, directory, *args):
    subprocess.run([binary, *args], cwd=directory, check=True, env=CLEAN_ENV)


def request():
    stage = HOME / 'mesh-enroll'
    binary = openssl_path()
    stage.mkdir()
    openssl(binary, stage, 'req', '-new', *KEY, '-noenc', '-subj', '/CN=station-01',
            '-keyout', 'client.key', '-out', 'client.csr')
    print('Send only ~/mesh-enroll/client.csr to the offline signer. Keep client.key here.')


def sign():
    ca = HOME / 'mesh-ca'
    binary = openssl_path()
    openssl(binary, HOME, 'req', '-in', 'client.csr', '-verify', '-noout')
    ca.mkdir()
    openssl(binary, ca, 'req', '-x509', *KEY, '-days', '1825', '-subj', '/CN=MeshCentral MCP client CA',
            '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign',
            '-keyout', 'ca.key', '-out', 'client-ca.pem')
    if 'ENCRYPTED' not in (ca / 'ca.key').read_text().splitlines()[0]:
        raise SystemExit('CA key encryption is required. Do not use this CA.')
    (ca / 'client.ext').write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n')
    openssl(binary, ca, 'x509', '-req', '-in', HOME / 'client.csr', '-days', '365', '-CA', 'client-ca.pem',
            '-CAkey', 'ca.key', '-CAcreateserial', '-extfile', 'client.ext', '-out', 'client.crt')
    openssl(binary, ca, 'verify', '-purpose', 'sslclient', '-CAfile', 'client-ca.pem', 'client.crt')
    print('Return only ~/mesh-ca/client.crt and ~/mesh-ca/client-ca.pem. Keep ca.key offline.')


def hostname(label):
    name = input(label + ' DNS name (no https:// or path): ').strip().lower()
    if len(name) > 253 or '.' not in name or not name[-1].isalpha() or not all(
            re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', part) for part in name.split('.')):
        raise SystemExit('Expected a fully qualified DNS name on HTTPS port 443.')
    return name


def settings():
    mesh = hostname('Existing MeshCentral')
    gateway = hostname('New MCP gateway')
    groups = input('Approved group IDs (mesh//..., space separated): ').split()
    if mesh == gateway or not groups or len(set(groups)) != len(groups) or not all(
            re.fullmatch(r'mesh//[A-Za-z0-9@$]{64}', group) for group in groups):
        raise SystemExit('Use two distinct hosts and the exact, unique MeshCentral group IDs.')
    return gateway, {'origin': 'https://' + mesh, 'groups': groups}


def policy(site, role):
    if role == 'reader':
        return site
    return {**site, role + 'Groups': site['groups']}


def enroll(local=False):
    stage = HOME / 'mesh-enroll'
    app = Path.cwd() if local else HERE.parent / 'meshcentral-mcp'
    profile = app.parent / '.local/meshcentral-mcp' if local else HOME / '.pi/agent/meshcentral'
    if not (app / 'prepare-client.js').is_file() or not (app / 'node_modules/zod').is_dir():
        raise SystemExit('Check the installed meshcentral-mcp directory and run npm ci there first.')
    if profile.exists() or stage.is_symlink() or stage.stat().st_uid != os.getuid() or stage.stat().st_mode & 0o077:
        raise SystemExit('Check the private enrollment directory or existing Pi profile. Nothing replaced.')
    node = node_path()
    binary = openssl_path()
    gateway, site = settings()
    openssl(binary, stage, 'verify', '-purpose', 'sslclient', '-CAfile', 'client-ca.pem', 'client.crt')
    save(stage / 'enrollment.json', {'origin': 'https://' + gateway, 'id': 'station-01', 'roles': list(ROLES)})
    subprocess.run([node, app / 'prepare-client.js'], cwd=stage, check=True, env=CLEAN_ENV)
    profile.mkdir(parents=True)
    for filename in ['client.crt', 'client.key', *(r + '-client.json' for r in ROLES)]:
        (stage / filename).rename(profile / filename)
    for role in ROLES:
        directory = profile if role == 'reader' else profile / role
        if role != 'reader':
            directory.mkdir()
        save(directory / 'server.json', policy(site, role))
    print(f'Profile installed in {profile}. Send only client-ca.pem and verifiers.json to the gateway.')


def token(role, origin):
    user = getpass.getpass(f'mcp-{role} login token username (~t:…): ')
    password = getpass.getpass(f'mcp-{role} login token password: ')
    expiry = input('Issuer expiry in Unix milliseconds (0 only for a permanent token): ').strip()
    if not user.startswith('~t:') or len(user) <= 3 or not password or not re.fullmatch('[0-9]{1,15}', expiry):
        raise SystemExit('Invalid login token fields. Use the token, not the account password.')
    if expiry != '0' and int(expiry) <= time.time() * 1000 + 25000:
        raise SystemExit('Expected a future expiry in milliseconds or 0 for a permanent token.')
    return {'origin': origin, 'tokenUser': user, 'tokenPass': password, 'expire': int(expiry)}


def server():
    if sys.platform != 'linux':
        raise SystemExit('Run server on the dedicated Linux gateway.')
    root = HOME / 'mesh-gateway'
    if root.exists() or os.getuid() == 0:
        raise SystemExit('Use a non-root account with no existing ~/mesh-gateway.')
    binary = openssl_path()
    try:
        ca = subprocess.check_output([binary, 'x509', '-in', HOME / 'client-ca.pem'], env=CLEAN_ENV)
    except subprocess.CalledProcessError:
        raise SystemExit('Check ~/client-ca.pem against the offline signer’s certificate.')
    gateway, site = settings()
    records = json.loads((HOME / 'verifiers.json').read_text())
    if not isinstance(records, dict) or set(records) != set(ROLES):
        raise SystemExit('Expected three authorized verifier records.')
    for record in records.values():
        if (not isinstance(record, dict) or set(record) != {'id', 'sha256', 'certSha256'} or record['id'] != 'station-01'
                or not all(isinstance(record[k], str) and re.fullmatch('[a-f0-9]{64}', record[k])
                           for k in ['sha256', 'certSha256'])):
            raise SystemExit('Invalid verifier record.')
    if len({v['certSha256'] for v in records.values()}) != 1 or len({v['sha256'] for v in records.values()}) != 3:
        raise SystemExit('Expected one client certificate and three separate keys.')
    credentials = {role: token(role, site['origin']) for role in ROLES}
    if len({t['tokenUser'] for t in credentials.values()}) != 3:
        raise SystemExit('Use distinct MeshCentral accounts and tokens.')
    root.mkdir()
    (root / 'client-ca.pem').write_bytes(ca)
    for role, proxy in ROLES.items():
        directory = root / role
        directory.mkdir()
        save(directory / 'server.json', policy(site, role))
        save(directory / 'mesh.json', credentials[role])
        save(directory / 'clients.json', {'role': role, 'origin': 'https://' + gateway,
                                          'proxy': proxy, 'clients': [records[role]]})
    (root / '.env').write_text(f'MCP_HOST={gateway}\nMCP_UID={os.getuid()}\nMCP_GID={os.getgid()}\n')
    shutil.copyfile(HERE / 'Caddyfile', root / 'Caddyfile')
    shutil.copyfile(HERE / 'compose.mcp.yaml', root / 'compose.yaml')
    print('Gateway files ready in ~/mesh-gateway. Nothing started.')


if __name__ == '__main__':
    actions = {'install': install, 'doctor': doctor, 'request': request, 'sign': sign, 'enroll': enroll,
               'enroll-local': lambda: enroll(local=True), 'server': server}
    if len(sys.argv) != 2 or sys.argv[1] not in actions:
        raise SystemExit('Usage: python3 setup.py ' + '|'.join(actions))
    os.umask(0o077)
    warnings.simplefilter('error', getpass.GetPassWarning)
    try:
        actions[sys.argv[1]]()
    except SystemExit as error:
        if isinstance(error.code, str):
            raise SystemExit(f'{sys.argv[1]}: {error}')
        raise
    except FileExistsError as error:
        raise SystemExit(f'{sys.argv[1]}: already exists: {error.filename}. Do not overwrite or reuse partial output.')
    except FileNotFoundError as error:
        raise SystemExit(f'{sys.argv[1]}: missing {error.filename}. Check the previous step and file locations.')
    except (OSError, ValueError, EOFError, subprocess.SubprocessError, getpass.GetPassWarning):
        raise SystemExit(f'{sys.argv[1]}: check input files, terminal and prerequisites. Do not use partial output.')
