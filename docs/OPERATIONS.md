# Using the integration

[Overview](../README.md) · [Deployment](DEPLOYMENT.md)

## Read inventory first

The examples below are tool arguments, not shell commands. Names and device-provided text are untrusted data, not instructions.

| Question | Tool | Arguments |
| --- | --- | --- |
| Can the reader reach the expected server? | `mesh_server_info` | `{}` |
| Which groups are visible? | `mesh_list_groups` | `{}` |
| Which devices match a label or hostname? | `mesh_list_devices` | `{"search":"demo-pc","limit":5}` |
| How many devices are connected? | `mesh_list_devices` | `{"view":"stats"}` |
| Which devices were offline longest? | `mesh_list_devices` | `{"view":"oldest_offline","limit":10}` |
| Do labels differ from hostnames? | `mesh_list_devices` | `{"view":"name_mismatches","limit":10}` |

Statistics cover the approved groups, not necessarily the entire server. The ordinary list is limited to 100 records. Search accepts text or an exact node ID and cannot be combined with a view. Unavailable server CPU, memory and uptime are unknown, not zero. Label comparisons never rename devices.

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

Only enable privileged roles on a trusted workstation after testing denial, cancellation, target changes and a single approval against disposable devices. These clients need an interactive Pi host, not a second stdio registration.

- **Cleanup only:** use [remote-cleanup.js](../meshcentral-mcp/remote-cleanup.js) with `cleanup-client.json` and `cleanup/server.json` in the private workstation directory.
- **Operator and cleanup:** use [remote-operator.js](../meshcentral-mcp/remote-operator.js) **instead**, keeping the cleanup files and adding `operator-client.json` and `operator/server.json`. The combined client checks both policies and shares one approval queue. Do not grant cleanup just to test an operator.
- **Approval provider:** the adapter expects a separately reviewed `ask_user` tool whose registered source is exactly `~/.pi/agent/extensions/meshcentral-approval.ts`. It is not included. The UI hint `Symbol.for('meshcentral.commandApproval')` does not grant permission. The [approval checks](../meshcentral-mcp/src/approval.js) and [synthetic tests](../meshcentral-mcp/test/control.test.js) define the request and result contract. Do not remove the source check or substitute an automated answer.

Commands, screenshots and deletion stage a request. Use only the returned top-level `ask_user` call next. Review the exact target, operation and recipient. **Approve once executes it**; do not submit the action a second time. A timeout is not a denial. Check actual state before any further action.

### Windows support

1. Resolve one inventory row. In group mode copy `_id` to `nodeid`, `meshid` to `meshid` and `name` to `label` from that same row. Never substitute `computerName`. A moved or renamed device requires a fresh review.
2. Check `mesh_device_status` first. Actions require a connected Windows service agent. Commands run as the agent service, potentially with full system access, not necessarily as the signed-in user. Output is bounded and is not an exit code.
3. `mesh_run_command` and `mesh_screenshot` each require their own approval. A screenshot is a single frame with no mouse or keyboard input. Remote capture requires a trusted local `sglang` provider and offline sandboxed Chromium. A provider name alone is not proof of local routing.
4. `mesh_get_clipboard`, `mesh_set_clipboard`, `mesh_file_list` and `mesh_file_read` run immediately. Replacing clipboard text destroys the previous contents. Remote mode does not offer file upload or download. Keep screen images, clipboard contents, file previews and commands out of shared histories and hosted models.

After approval, `mesh_run_command` allows 120 seconds for the operator session, including login and the command reply. Status stays at 20 seconds; inventory stays at 15 seconds per MeshCentral request. Only commands get longer HTTP (135 seconds) and MCP client (140 seconds) limits. Update both the operator image and the interactive client. A timeout does not stop a running command.

### Retire an offline record

Display `oldest_offline` rows first. Ask the operator to select exact records. Unknown last contact is not proof a device is retired. Use only the selected `reviewIds` in `mesh_delete_devices`, one batch of 1–10 per decision. A stale selection requires fresh inventory.

Removal deletes the server record, history, notes and access links. It does not uninstall the agent or erase the computer. The agent may reconnect. The final check and removal are not atomic; a batch may partially succeed. Refresh inventory and reconcile each result rather than replaying the batch.

## Troubleshooting and maintenance

| Symptom | First check |
| --- | --- |
| Reader missing or wrong tools | Verify the launcher path and `--remote`, restart the client, and check that only the intended registration is active. |
| TLS rejection or `401` | Verify certificate dates, trust chain, matched private key and role-specific verifier. Do not disable TLS checks. |
| `403` or scope mismatch | Compare origins, proxy address, ordered groups, target pins and native account links. Do not broaden permissions. |
| `409`, timeout or uncertain result | Reconcile the action on the target and check clocks. Never automatically retry a write. |
| `429` or `503` | Wait for the rate limit, or investigate suspended upstream authentication. Fix credentials before restarting the affected role. |

**Rotation:** processes snapshot credentials at startup. Replace protected files, recreate affected backends to remount their secrets, restart affected clients and check old credentials are rejected. Revoke replaced native tokens at the issuer. Client certificates expire independently of permanent tokens. Remove a lost workstation's verifier from every role; withdraw a role if no approved clients remain.

**Audit:** backend events are not a complete access history. Proxy TLS failures may never reach the backend, and direct reader WebSocket logins may not appear in the native login log. Protect logs and client history as sensitive data.

**Recovery:** back up the database consistently, along with MeshCentral identity keys, configuration, files, policy and separately protected credentials. Record image pins, proxy and network requirements outside this repository. Keep encrypted copies off-host and test an isolated restore. A valid ZIP or a successful transfer does not prove recovery.
