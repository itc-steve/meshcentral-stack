# Changelog

[Install v0.0.3](README.md#install-and-connect) · [Upgrade an existing installation](docs/OPERATIONS.md#upgrading) · [Release notes](https://github.com/itc-steve/meshcentral-stack/releases/tag/v0.0.3)

| Version | Main change |
| --- | --- |
| [0.0.3](#003---2026-12-28) | Check PowerShell locally before approval. |
| [0.0.2](#002---2026-12-28) | Connect Pi to an existing MeshCentral site with a dedicated gateway. |
| [0.0.1](#001---2026-12-26) | Search inventory and separate Windows support from record removal. |

## 0.0.3 - 2026-12-28

### Workstation installation

- The Pi Git package now provisions PowerShell 7.7.1, PSScriptAnalyzer 1.25.0, Windows compatibility profiles and locked MCP dependencies. The installer checks archive and extracted-file digests and runs the real sandbox before reporting success. `deploy/setup.py install` provides an explicit install or repair path; `doctor` runs an offline smoke test.
- Added an [Intel Mac bootstrap](deploy/intel-mac.sh) for user-local Node.js 26, Python and OpenSSL. Linux uses Bubblewrap; macOS uses `sandbox-exec`. Missing sandbox support blocks installation and PowerShell review.
- Pi can start before enrollment. A missing profile directory leaves MeshCentral inactive; an existing invalid profile still fails validation. Restart Pi after enrollment.

### Command review

- Interactive Pi now checks PowerShell syntax, Windows compatibility, command names, named parameters and required arguments **before** asking for approval. It suggests corrections and blocks unsupported constructs and destructive disk operations. Proposed commands are analyzed as text, not executed locally.
- Both approval paths display the exact command, reference profile, risk level and warnings. An interrupted or failed check cannot create an approval. CMD remains unchecked; direct PowerShell wrappers are rejected.
- This is a workstation change. [Upgrading from 0.0.2](docs/OPERATIONS.md#upgrading) does not require a new gateway, keys or MeshAgent deployment.

### Setup and verification

- The [quick start](README.md#install-and-connect) covers an existing MeshCentral installation. The [setup guide](docs/SETUP.md) includes exact permissions, login tokens, offline signing, Caddy mutual TLS, enrollment and a denial test. [Native Ovis Chat](docs/SETUP.md#native-pi-chat) uses Ovis’s own Pi integration, independently of the optional `pi-herdr-jev` approval provider.
- Verified local installation, sandboxed preflight and denial on Linux x64 and Intel macOS Tahoe. Native Ovis Chat also worked on Intel macOS without `pi-herdr-jev`. This does not establish Apple Silicon, macOS screenshot decoding or live MeshCentral authentication from macOS.

[Compare v0.0.2 to v0.0.3](https://github.com/itc-steve/meshcentral-stack/compare/v0.0.2...v0.0.3)

## 0.0.2 - 2026-12-28

Connect Pi to an existing HTTPS MeshCentral site without replacing its server, database or agents. The [setup guide](https://github.com/itc-steve/meshcentral-stack/blob/v0.0.2/docs/SETUP.md) takes you from account creation to a first inventory lookup and a denied test command.

### Installation and deployment

- Install the MeshCentral extension from GitHub. It registers the three read-only Reader tools automatically and adds seven Operator tools and one Cleanup tool in interactive Pi.
- Keep the workstation profile under `~/.pi/agent/meshcentral/`, outside the replaceable Git checkout. The new `--pi` launcher selects it; existing manual `--remote` profiles still work.
- Use `deploy/setup.py doctor` to check prerequisites without changing the workstation. The setup helper generates a workstation key and CSR, signs the request offline with an encrypted CA, enrolls the client and prepares gateway configuration. It refuses existing identities.
- Run the dedicated Linux gateway with Caddy, mutual TLS, separate role networks and separate credentials. MeshCentral login tokens stay on the gateway. The full-stack Compose example remains separate.
- Detect Node.js 26 and OpenSSL 3+ in supported system and Homebrew locations. Added macOS workstation paths for Apple Silicon and Intel. macOS had not been tested at the time of this release.

### Human approval and screenshots

- Pi, Herdr and Ovis are required for the documented setup. **`pi-herdr-jev` is optional.** The trusted `v0.0.6` user package supplies the approval card when active. With no `ask_user` provider, Pi shows a paged, read-only terminal review with denial as the default.
- Commands, screenshots and deletion batches each require one explicit decision. Both paths check the live, standalone tool call, model, session and provider. Cancellation, a changed or untrusted provider, or a stale review blocks dispatch. A rejected card never opens a second prompt.
- Check for a local browser before requesting desktop pixels. Screenshots use sandboxed Chromium on Linux or Google Chrome on macOS and still require trusted local `sglang` routing.

### Inventory and Windows support

- Find devices by exact account (`user`) or partial name (`userContains`), including offline devices. Follow `nextOffset` for more matches. Account searches reject incomplete inventories.
- Device searches and status now include `lastReportedUsers` from the MeshCentral User column. These reports can be stale and are not login history or proof of ownership. Fleet statistics and cleanup reviews omit account names.
- Windows commands now have a 120-second operator deadline, with 135 seconds for HTTP and 140 seconds for the MCP client. Inventory and status timeouts are unchanged. A timeout does not cancel a remote command; check its state before retrying.

### Upgrading and verification

- Update both the workstation code and the Operator image for the longer command timeout. Keep existing profiles and keys. Do not rerun first-install enrollment or register the same tools twice. Restart Pi and verify the denial path before approving any action.
- Expanded offline coverage for enrollment, tool registration, provider selection, cancellation, narrow-terminal reviews, screenshot prerequisites, account pagination and timeouts. Both approval paths were exercised in isolated Linux Pi sessions. The live gateway and Ovis bridge were not tested in that exercise.

[Compare v0.0.1 to v0.0.2](https://github.com/itc-steve/meshcentral-stack/compare/v0.0.1...v0.0.2)

## 0.0.1 - 2026-12-26

- First public release: read-only MCP inventory, device search, group statistics and offline history.
- Separate interactive roles for Windows support and reviewed removal of offline device records.
- Compose reference, deployment and operations guides, and synthetic tests.
