"""Offline first-install smoke test: no network, accounts, Docker daemon or Pi settings."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import setup


class Installation(unittest.TestCase):
    def test_homebrew(self):
        for prefix in ('/opt/homebrew', '/usr/local'):
            versions = {'/usr/bin/node': b'v24.1.0', '/usr/bin/openssl': b'LibreSSL 3.3.6',
                        prefix + '/bin/node': b'v26.1.0', prefix + '/opt/openssl@3/bin/openssl': b'OpenSSL 3.5.0'}

            def probe(args, **kwargs):
                if args[0] not in versions:
                    raise FileNotFoundError
                return versions[args[0]]

            with patch('subprocess.check_output', side_effect=probe):
                self.assertEqual(setup.node_path(), prefix + '/bin/node')
                self.assertEqual(setup.openssl_path(), prefix + '/opt/openssl@3/bin/openssl')

    def test_doctor(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(setup, 'HOME', Path(temp)), \
                patch('shutil.which', return_value='/bin/fixture') as which, patch('builtins.print') as log:
            setup.doctor()
            log.assert_any_call('Optional pi-herdr-jev Git checkout:', 'not found')
            self.assertEqual(list(Path(temp).iterdir()), [])
            package = Path(temp) / '.pi/agent/git/github.com/itc-steve/pi-herdr-jev/index.ts'
            package.parent.mkdir(parents=True)
            package.touch()
            with patch('sys.platform', 'darwin'):
                setup.doctor()
            log.assert_any_call('Optional pi-herdr-jev Git checkout:', 'found')
            commands = {call.args[0] for call in which.call_args_list if not call.args[0].startswith('/')}
            self.assertEqual(commands, {'git', 'npm', 'pi', 'herdr', 'ovis'})
            for runtime in ('hc', 'herdr-core'):
                which.side_effect = lambda name: None if name in {'herdr', 'hc', 'herdr-core'} - {runtime} else '/bin/fixture'
                setup.doctor()
            which.side_effect = None
            which.return_value = None
            with self.assertRaises(SystemExit) as result:
                setup.doctor()
            self.assertEqual(result.exception.code, 1)

    def test_missing_prerequisites(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(setup, 'HOME', Path(temp)), \
                patch('subprocess.check_output', return_value=b'OpenSSL 1.1.1'):
            with self.assertRaisesRegex(SystemExit, 'OpenSSL 3'):
                setup.request()
            self.assertFalse((Path(temp) / 'mesh-enroll').exists())
            with self.assertRaisesRegex(SystemExit, 'Node.js 26'):
                setup.node_path()
        with patch('sys.platform', 'darwin'), self.assertRaisesRegex(SystemExit, 'Linux'):
            setup.server()

    def test_bad_ca_before_prompts(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(setup, 'HOME', Path(temp)), \
                patch('sys.platform', 'linux'), patch('builtins.input') as prompt, patch('getpass.getpass') as secret:
            (Path(temp) / 'client-ca.pem').write_text('not a certificate')
            with self.assertRaisesRegex(SystemExit, 'client-ca.pem'):
                setup.server()
            prompt.assert_not_called()
            secret.assert_not_called()
            self.assertFalse((Path(temp) / 'mesh-gateway').exists())

    def test_bad_scope_and_expired_token(self):
        with patch('builtins.input', side_effect=['mesh.example.org', 'mesh.example.org', 'mesh//' + 'X' * 64]):
            with self.assertRaises(SystemExit):
                setup.settings()
        with patch('builtins.input', return_value='1'), patch('getpass.getpass', side_effect=['~t:test', 'fixture']):
            with self.assertRaises(SystemExit):
                setup.token('reader', 'https://mesh.example.org')

    def test_first_install(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp).resolve()
            old = os.umask(0o077)
            self.addCleanup(os.umask, old)
            node = home / 'node with spaces'
            node.symlink_to(setup.node_path())
            with patch.object(setup, 'HOME', home), patch.object(setup, 'NODE', (str(node),)):
                self.install(home)

    def install(self, home):
        setup.request()
        with self.assertRaises(FileExistsError):
            setup.request()
        stage = home / 'mesh-enroll'
        shutil.copyfile(stage / 'client.csr', home / 'client.csr')
        phrase = secrets.token_hex(20).encode() + b'\n'

        def offline_signer(binary, directory, *args):
            option = {'req': ['-passout', 'stdin'], 'x509': ['-passin', 'stdin']}.get(args[0], [])
            subprocess.run([binary, *args, *option], cwd=directory, check=True, input=phrase)

        with patch.object(setup, 'openssl', offline_signer):
            setup.sign()
        ca = home / 'mesh-ca'
        self.assertIn('ENCRYPTED', (ca / 'ca.key').read_text().splitlines()[0])
        for file in ['client.crt', 'client-ca.pem']:
            shutil.copyfile(ca / file, stage / file)
        answers = ['mesh.example.org', 'mcp.example.org', 'mesh//' + 'X' * 64]
        app = home / 'local app'
        app.symlink_to(setup.HERE.parent / 'meshcentral-mcp')
        with patch.object(Path, 'cwd', return_value=app), patch('builtins.input', side_effect=answers):
            backup = home / 'fixture'
            shutil.copytree(stage, backup)
            setup.enroll(local=True)
            self.assertTrue((home / '.local/meshcentral-mcp/client.key').is_file())
            stage.rename(home / 'local-stage')
            backup.rename(stage)
        with patch('builtins.input', side_effect=answers):
            setup.enroll()
            with self.assertRaises(SystemExit):
                setup.enroll()
        for file in ['client-ca.pem', 'verifiers.json']:
            shutil.copyfile(stage / file, home / file)
        tokens = [s for r in setup.ROLES for s in ('~t:' + r, secrets.token_hex(20))]
        with patch('builtins.input', side_effect=answers + ['0'] * 3), patch('getpass.getpass', side_effect=tokens):
            with patch('sys.platform', 'linux'):
                setup.server()
        profile = home / '.pi/agent/meshcentral'
        gateway = home / 'mesh-gateway'
        self.assertEqual((gateway / 'client-ca.pem').read_bytes(), (ca / 'client-ca.pem').read_bytes())
        for folder in [profile, gateway]:
            for path in folder.rglob('*'):
                self.assertFalse(path.stat().st_mode & 0o077)
        self.assertFalse(list(profile.rglob('mesh.json')) or list(gateway.rglob('*.key')))
        for role, proxy in setup.ROLES.items():
            clients = json.loads((gateway / role / 'clients.json').read_text())
            self.assertEqual(clients['proxy'], proxy)
            self.assertIn(f'{role}: {{ipv4_address: {proxy}}}', (gateway / 'compose.yaml').read_text())
        subprocess.run([setup.node_path(), '--input-type=module', '-e', r'''
          import assert from 'node:assert/strict';
          import { pathToFileURL } from 'node:url';
          import { Client } from '@modelcontextprotocol/sdk/client/index.js';
          import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
          import { backend } from './src/backend.js';
          import extension from '../extensions/meshcentral.js';
          for (const role of ['reader', 'operator', 'cleanup'])
            backend(role, pathToFileURL(`${process.env.HOME}/mesh-gateway/${role}/`));
          const hooks = {}, tools = [];
          let reader;
          extension({ on(name, fn) { (hooks[name] ??= []).push(fn); },
            registerTool(tool) { tools.push(tool.name); },
            registerMcpServer(name, config) { assert.equal(name, 'meshcentral'); reader = config; } });
          await hooks.session_start[0]({}, { mode: 'tui', hasUI: true });
          assert.equal(tools.length, 8);
          assert.ok(tools.includes('mesh_delete_devices'));
          const client = new Client({ name: 'fixture', version: '1' });
          await client.connect(new StdioClientTransport({ ...reader, env: { HOME: process.env.HOME } }));
          assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(),
            ['mesh_list_devices','mesh_list_groups','mesh_server_info']);
          await client.close();
          for (const fn of hooks.session_shutdown) await fn();
        '''], cwd=setup.HERE.parent / 'meshcentral-mcp', env={'HOME': str(home), 'PATH': '/usr/bin:/bin'}, check=True, timeout=20)


if __name__ == '__main__':
    unittest.main()
