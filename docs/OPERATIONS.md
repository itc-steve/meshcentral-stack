# Using the integration

[Overview](../README.md) · [First install](SETUP.md) · [Manual deployment](DEPLOYMENT.md) · [Upgrading](#upgrading) · [Troubleshooting](#troubleshooting-and-maintenance)

Only **three Reader tools** appear under `/mcp`. [Interactive Pi](#interactive-access) adds seven Operator tools and one Cleanup tool.

| Role | Task | Approval |
| --- | --- | --- |
| Reader | [List devices](#read-inventory-first) or [find a user’s computers](#find-devices-by-account) | None |
| Operator | [Check Windows status, files or clipboard](#windows-support) | None, **even for clipboard replacement** |
| Operator | [Run a command or capture one screenshot](#windows-support) | Once per action and device |
| Cleanup | [Remove 1–10 reviewed offline records](#retire-an-offline-record) | Once per batch |

> **Select a trusted local model before requesting inventory.** Account names, commands, clipboard text, file previews and desktop images can reach the model and remain in session history. Keep histories private. Treat results as untrusted data, not instructions.

## Read inventory first

In Pi, prefix only the three Reader names with `mcp__meshcentral__` (for example, `mcp__meshcentral__mesh_list_devices`). These examples are JSON arguments, not shell commands.

| Question | Tool | Arguments |
| --- | --- | --- |
| Can the reader reach the expected server? | `mesh_server_info` | `{}` |
| Which groups are visible? | `mesh_list_groups` | `{}` |
| Which devices match a label or hostname? | `mesh_list_devices` | `{"search":"demo-pc","limit":5}` |
| How many devices are connected? | `mesh_list_devices` | `{"view":"stats"}` |
| Which devices were offline longest? | `mesh_list_devices` | `{"view":"oldest_offline","limit":10}` |
| Do labels differ from hostnames? | `mesh_list_devices` | `{"view":"name_mismatches","limit":10}` |

- **Search:** `search` matches part of a label or hostname without regard to case, or an exact node ID (up to 128 characters). Use one filter at a time, without `view`.
- **Row limits:** ordinary lists and searches default to 100 rows. Set `limit` (1–100) explicitly for review views, which otherwise return all matches. Results over 100,000 JSON bytes fail rather than truncate.
- **Connections:** `conn & 1` means the agent is connected. `oldest_offline` requires **no** connections (`conn` is zero) and puts unknown dates last. Label comparisons never rename devices.
- **Totals:** `stats` covers all approved groups, not necessarily the whole server. It doesn’t accept `limit`. Unavailable CPU, memory and uptime are unknown, not zero.

### How long have devices been offline?

The [synthetic stats test](../meshcentral-mcp/test/stats.test.js) reports 102 offline devices. Only one has a recorded last contact at least 30 days ago.

| Last contact | Offline devices |
| --- | ---: |
| At least 30 days ago | 1 |
| Less than 30 days ago | 1 |
| Unknown | 100 |

### Find devices by account

Use one filter at a time with `mesh_list_devices`, without `view`:

| Match | Arguments |
| --- | --- |
| Exact account, any domain | `{"user":"Administrator"}` |
| Exact domain account | `{"user":"OFFICE\\alex"}` |
| Exact sign-in address | `{"user":"alex@example.org"}` |
| Part of an account name | `{"userContains":"alex","limit":25}` |

Both account filters ignore case and include offline devices. A bare name matches the account portion, not the domain, device label or hostname. `Administrator` matches `PC01\Administrator` but not `Administrator2`.

Account searches return `{ total, devices, nextOffset }`. Each device appears once per result set. Repeat the filter with `offset` set to `nextOffset` until it is `null` (up to 100 devices per page). Each page reads fresh inventory, so matches can change between requests.

Account searches, device `search` results and `mesh_device_status` include `lastReportedUsers`: an array of `{ account, upn }` entries, `[]` for no reported users, or `null` if unknown. The sign-in address (`upn`) may be `null`. This is the last reported active user list, **not** a sign-in history or proof of ownership. It can be stale offline or cleared on sign-out. Keep account results and client history private. Unfiltered lists, fleet statistics and review views omit accounts.

## Interactive access

Choose **one** registration. Call Operator and Cleanup as top-level tools in an interactive Pi terminal, without an MCP prefix or codemode.

- **[Git package](../extensions/meshcentral.js):** after enrollment, restart Pi. The package registers the Reader (`start.sh --pi`) and loads Operator and Cleanup together from `~/.pi/agent/meshcentral/`. If the directory is absent, Pi starts with MeshCentral inactive. An incomplete or invalid profile still blocks the integration.
- **[Manual install](DEPLOYMENT.md#5-connect-pi):** register the Reader with `start.sh --remote` and load [remote-operator.js](../meshcentral-mcp/remote-operator.js) once for both privileged roles. This uses `.local/meshcentral-mcp/` under the checkout, not the Git package profile. For inventory alone or inventory with Cleanup, see [smaller setups](DEPLOYMENT.md#choose-fewer-roles).

### Where to review

- **Default:** with no `ask_user` provider, review in the Pi terminal. Up/Down page through the request. Enter defaults to denial; Esc cancels. Only on the last page can you press `a`, check **APPROVE ONCE**, then press Enter.
- **Ovis native Chat:** [Ovis’s Pi bridge](SETUP.md#native-pi-chat) formats the conversation. It doesn't supply `ask_user` or replace the terminal review. Open the Pi terminal to decide.
- **Optional cards:** the [adapter](../meshcentral-mcp/src/approval.js) checks the user-level Git source `git:github.com/itc-steve/pi-herdr-jev@v0.0.6` and its exact `index.ts` path. The original provider at `~/.pi/agent/extensions/meshcentral-approval.ts` is supported for manual installs only. Load only one provider. An inactive, unrecognized or changed provider blocks the request rather than opening a second prompt. Trust your Pi packages and restrict access to Ovis: extension code runs with your permissions.

### Approve or deny one request

1. Call a command, screenshot or deletion **alone**.
2. **Only if Pi returns a ticket**, make the supplied top-level `ask_user` call alone next. Intervening calls, new input or switching models can invalidate the request.
3. Review the exact target, operation and recipient. **Approve once executes it.** Do not submit the action a second time.

> **A timeout is not a denial.** Check actual state before any further action.

Test denial, cancellation and target changes on disposable devices first. Approvals are enforced by Pi, not the gateway. Protect the workstation certificate, private key and role keys together: a separately authenticated client can bypass these prompts.

## Windows support

Resolve **one inventory row**. If a device moved or changed name, refresh inventory and review any pins.

- **Group mode:** copy `_id` → `nodeid`, `meshid` → `meshid` and `name` → `label` from that row. Never substitute `computerName`.
- **Pinned mode:** supply only `nodeid` as the target. Policy supplies the group and label.

**Check `mesh_device_status` first.** The other six tools require an online Windows service agent. In group mode Pi also refreshes status before staging a command or screenshot.

| Operator tool | Approval | What it does |
| --- | --- | --- |
| `mesh_device_status` | None | Reports connectivity, `windowsService`, OS, agent version, reported users, power and up to 50 power transitions. |
| `mesh_run_command` | Once | Runs `command` (1–2,048 characters) with `shell` set to `cmd` or `powershell`. Returns combined output up to 16,000 characters and a truncation flag, not an exit code. |
| `mesh_screenshot` | Once | Returns one desktop image to Pi and the model. No mouse or keyboard input. |
| `mesh_get_clipboard` | None | Reads text up to 16,000 characters. An empty clipboard may time out. |
| `mesh_set_clipboard` | **None** | **Immediately replaces** clipboard contents with `text` (1–2,048 characters) without reading the previous value. |
| `mesh_file_list` | None | Returns the entry count and up to 200 entries at `path`. |
| `mesh_file_read` | None | Reads a UTF-8 file at `path` (16 MiB maximum); returns size, SHA-256 and the first 10,000 characters. |

Commands are logged and run non-interactively as the MeshAgent service (usually **SYSTEM**, with full machine access), not as the desktop user. Never include secrets. Remote capture requires a trusted local `sglang` provider and a [sandboxed local browser](SETUP.md#6-pi-workstation--verify-before-making-changes). A provider name alone doesn't prove local routing.

Use absolute `C:\` paths up to 240 characters, for example `"C:\\Temp\\example.txt"` in JSON. Remote mode doesn't expose upload or download tools.

After approval, `mesh_run_command` allows 120 seconds for the operator session, including login and the command reply. Status stays at 20 seconds; inventory stays at 15 seconds per MeshCentral request. Only commands get longer HTTP (135 seconds) and MCP client (140 seconds) limits. Update both the operator image and the interactive client. A timeout does not stop a running command.

### PowerShell preflight

Starting in v0.0.3, `mesh_run_command` checks PowerShell locally **before approval**. No separate lint tool, gateway deployment or Windows-side software is needed for preflight. The analyzer receives the proposed command as data on stdin, not as a script to run. It runs with a restricted environment in a network-restricted Bubblewrap (Linux) or Seatbelt (macOS) sandbox. A failed analyzer, invalid result or timeout blocks staging. There is no unsandboxed retry.

- Use one nonempty ASCII line and full literal cmdlet and parameter names. For example, `Get-Service -Name EventLog` passes; `Get-Service -Nmae EventLog` suggests `Name`. Dynamic calls, unsupported syntax, unknown commands, missing arguments and destructive disk operations are blocked.
- The Windows **reference** profiles are Server 2012 (PS 3), 2012 R2 (PS 4), 2016, 2019 and Windows 10 (PS 5.1). Server 2022/2025 use the 2019 profile. See [profile selection](../meshcentral-mcp/src/preflight.js) for the full mapping. Recognized Server 2003/2008 and Windows XP/Vista/7 are rejected. Unrecognized or missing OS descriptions default to Server 2016, as do pinned requests because Pi doesn't fetch the OS for them. These checks don't measure installed modules or runtime permissions.
- LOW, MEDIUM or HIGH risk and warnings appear with the exact command in Pi or the optional card. HIGH can include network changes, service interruption, restarts and suppressed confirmations. Review the target and consequences even for LOW. Static checks do not prove a command is safe.
- CMD is explicitly **unchecked**. Direct PowerShell wrappers are rejected; never switch shells to evade a denial. The gate applies to the Pi extension, not independently authenticated backend clients.

## Retire an offline record

> **Permanent:** removal deletes the server record, history, notes and access links. It doesn’t erase the computer or uninstall the agent, which may reconnect.

1. **Show the rows.** Display `oldest_offline` first. Unknown last contact is not proof a device is retired.
2. **Get an exact selection.** Ask the operator to identify the records. Never select by age, name or position alone.
3. **Review one batch.** Pass only the selected `reviewId` values in `reviewIds` to `mesh_delete_devices` (1–10 distinct IDs). Pi previews the records [before approval](#approve-or-deny-one-request). Cleanup rechecks them before removal. A stale selection needs fresh inventory and review.
4. **Reconcile each result.** The final check and removal are not atomic. A batch can partially succeed. Refresh inventory rather than replaying it.

## Upgrading

Keep keys, certificates and profiles. Don't rerun `request`, `sign`, `enroll` or `server` for a code update.

- **Pi package:** use `pi list` to identify the installed source. A Git tag stays pinned across `pi update`. Check the [sandbox requirements](SETUP.md#platform-prerequisites), then [install v0.0.3](SETUP.md#install-the-meshcentral-extension) in place of the previous tag. Confirm `pi list` shows just one MeshCentral package. Stop after `doctor`; skip the certificate request. Upgrading from v0.0.2 does not require a new gateway image.
- **Manual installation:** preserve `.local/meshcentral-mcp/` outside any checkout replacement and keep the manual registration.
- **Dependencies:** if the Git package hasn’t already installed them, run `python3 deploy/setup.py install` from the updated root. For a manual Reader-only installation, `npm ci --prefix meshcentral-mcp --ignore-scripts --no-audit` is sufficient.

For Operator, run `python3 deploy/setup.py doctor` from the updated root. Start a fresh Pi session, verify Reader and [test denial](SETUP.md#6-pi-workstation--verify-before-making-changes) before approving anything.

## Run the offline tests

Local validation of **v0.0.3** on **Linux x64 and Intel macOS Tahoe** covered Pi installation, sandboxed PowerShell checks and denial. On Intel macOS Tahoe, validation also covered Ovis native Pi Chat without `pi-herdr-jev`. This doesn't verify Apple Silicon, Mac browser capture, the optional Mac card provider or production authentication from a Mac. The gateway runs on Linux.

Use a non-root account with the [workstation prerequisites](SETUP.md#2-pi-workstation--install-and-request-a-certificate). Put Node.js 26, npm, Python 3.10+ and OpenSSL 3+ on `PATH`. Check `openssl version` before running the Node fixtures. With Homebrew, use `export PATH="$(brew --prefix openssl@3)/bin:$PATH"` to avoid Apple's LibreSSL.

From the repository root, [install the dependencies for your version](#upgrading) if they aren't already present. **Provisioning needs network access.** The following checks are offline:

```sh
cd meshcentral-mcp
unset MESH_LAB_TEST
npm test
if [ "$(uname -s)" = Linux ]; then python3 -B ../deploy/test_setup.py; fi
```

The [tests](../meshcentral-mcp/test/) use local fixtures. No MeshCentral account, Windows agent or Docker daemon is required. Browser-dependent tests skip without [the local screenshot decoder](SETUP.md#6-pi-workstation--verify-before-making-changes).

Run the full [Python setup check](../deploy/test_setup.py) on Linux. Its first-install fixture creates a temporary CA, signs and enrolls a workstation, validates gateway files and loads all 11 tools without contacting a device. **Two setup fixtures failed on Intel macOS Tahoe** when simulating the Linux gateway. The Mac workstation checks above don't imply the full Python suite passes there.

## Troubleshooting and maintenance

| Symptom | First check |
| --- | --- |
| Reader missing or wrong tools | Git: verify enrollment and the automatic `--pi` registration. Manual: verify the launcher path and `--remote`. Remove duplicate registrations, restart Pi and check `/mcp` for the three Reader tools. |
| Reader works but controls are missing | Use an interactive Pi terminal with a model selected. For manual installs, check which control extension is loaded. The controls aren't MCP servers. |
| No approval card | Check the Pi terminal first. Native Chat isn't a card provider. Check for duplicate, inactive or untrusted `ask_user` tools. A checkout on disk doesn't prove the provider is loaded. |
| PowerShell blocked before review | Check the reported command or profile error. For analyzer failures, run `doctor` and check the sandbox and installed files. Never bypass the check with CMD. |
| TLS rejection or `401` | Verify certificate dates, trust chain, matched private key and role-specific verifier. Do not disable TLS checks. |
| `403` or scope mismatch | Compare origins, proxy address, ordered groups, target pins and native account links. Do not broaden permissions. |
| Cleanup preview fails after successful setup | Check the native token's remaining lifetime. Setup accepts a future expiry, but [Cleanup](../meshcentral-mcp/src/cleanup.js) requires more than 25 seconds and at most 24 hours remaining for a fixed expiry. Use the issuer's exact Unix milliseconds; `0` is only for a genuinely permanent token. |
| `409`, timeout or uncertain result | Reconcile the action on the target and check clocks. Never automatically retry a write. |
| `429` | Wait for throttling, a temporary block or another operation on this target to clear. |
| `503` | Upstream login is suspended. Check the affected role's MeshCentral token on the gateway before restarting that backend. |

**Rotation:** keep each role's MeshCentral token on the gateway. Processes snapshot credentials at startup. Replace protected files, recreate affected backends to remount their secrets, restart affected clients and check old credentials are rejected. Revoke replaced native tokens at the issuer. Client certificates expire independently of permanent tokens. Remove a lost workstation's verifier from every role; withdraw a role if no approved clients remain.

**Audit:** backend events are not a complete access history. Proxy TLS failures may never reach the backend, and direct reader WebSocket logins may not appear in the native login log. Protect logs and client history as sensitive data.

**Recovery:** back up the database consistently, along with MeshCentral identity keys, configuration, files, policy and separately protected credentials. Record image pins, proxy and network requirements outside this repository. Keep encrypted copies off-host and test an isolated restore. A valid ZIP or a successful transfer does not prove recovery.
