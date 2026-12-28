# Changelog

## 0.0.2 - 2026-12-28

Connect Pi to an existing HTTPS MeshCentral site without replacing its server, database or agents. The [setup guide](https://github.com/itc-steve/meshcentral-stack/blob/v0.0.2/docs/SETUP.md) takes you from account creation to a first inventory lookup and a denied test command.

### Installation and deployment

- Install the MeshCentral extension from GitHub. It registers the three read-only Reader tools automatically and adds seven Operator tools and one Cleanup tool in interactive Pi.
- Keep the workstation profile under `~/.pi/agent/meshcentral/`, outside the replaceable Git checkout. The new `--pi` launcher selects it; existing manual `--remote` profiles still work.
- Use `deploy/setup.py doctor` to check prerequisites without changing the workstation. The setup helper generates a workstation key and CSR, signs the request offline with an encrypted CA, enrolls the client and prepares gateway configuration. It refuses existing identities.
- Run the dedicated Linux gateway with Caddy, mutual TLS, separate role networks and separate credentials. MeshCentral login tokens stay on the gateway. The full-stack Compose example remains separate.
- Detect Node.js 26 and OpenSSL 3+ in supported system and Homebrew locations. Added macOS workstation paths for Apple Silicon and Intel. **macOS is untested.**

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
