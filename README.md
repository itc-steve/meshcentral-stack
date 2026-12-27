# MeshCentral stack

Use a Model Context Protocol (MCP) client to search [MeshCentral](https://github.com/Ylianst/MeshCentral) inventory, count connected agents and review offline devices. The standard input/output (stdio) interface exposes **only three read-only tools**. Windows support and record removal use a separate interactive client.

[Try it locally](#try-it-locally) · [Deploy a reader](docs/DEPLOYMENT.md) · [Operations guide](docs/OPERATIONS.md)

![The stdio client reaches MeshCentral only through the Reader. The optional interactive Pi client uses separate Operator and Cleanup services.](assets/readme/access.svg)

## Find a computer by account

Call `mesh_list_devices` with `{"userContains":"alex"}` to find accounts such as `alex.smith`, or `{"user":"Administrator"}` to match the exact account across domains. Both searches include offline devices. Results reflect MeshCentral’s **User** column, not a history of sign-ins. See [account matching and pagination](docs/OPERATIONS.md#find-devices-by-account).

## How many devices have been offline for 30 days?

In an enrolled MCP client, call `mesh_list_devices` with `{"view":"stats"}`. A normal list stops at 100 rows. The stats view counts **every device in the approved groups** without returning device names or node IDs.

Here’s the `totals` section from the [synthetic test case](meshcentral-mcp/test/stats.test.js):

```json
{
  "total": 104,
  "agentConnected": 1,
  "otherConnected": 1,
  "offline": 102,
  "offlineStale30Days": 1,
  "offlineUnknownHistory": 100
}
```

Of 102 offline devices, **only one** was last seen at least 30 days ago. One was seen more recently. The other 100 have no recorded last contact. Missing history does not mean a device is retired.

For a read-only review, call `mesh_list_devices` with `{"view":"oldest_offline","limit":10}`. Known dates come first, oldest to newest.

## Try it locally

The [tests](meshcentral-mcp/test/) verify the counts above using generated credentials and local services. No MeshCentral account, agent or Docker daemon is needed. On Linux with Node.js 26 at `/usr/bin/node`, npm and OpenSSL, run from the repository root:

```sh
cd meshcentral-mcp
npm ci --ignore-scripts --no-audit
unset MESH_LAB_TEST
npm test
```

Expect the inventory and stats tests to pass. Two rendering tests skip if sandboxed Chromium is missing from `/usr/lib/chromium/chromium`.

## Connect a reader

The [deployment reference](docs/DEPLOYMENT.md) targets stock MeshCentral 1.3.3 and authenticated MongoDB 7.x. The [MCP services](meshcentral-mcp/src/) use HTTPS and WebSockets through an external proxy. Only MeshCentral connects to MongoDB. No server patch or plugin is required.

1. **Prepare a private deployment directory.** The [Compose template](deploy/compose.example.yaml) requires pinned images, database users, server settings, storage, DNS, networks, firewall rules and a proxy configured for mutual TLS. Never point a test stack at existing data.
2. **Enable only the `reader` profile.** Each role has its own MeshCentral account, key, policy and isolated network. Limit the reader to approved groups.
3. **[Enroll the workstation](docs/DEPLOYMENT.md#4-enroll-a-reader-workstation).** Keep certificates, credentials and policies outside Git. Register `/bin/sh` with two arguments: the absolute path to `meshcentral-mcp/start.sh` and `--remote`. Without the flag, the launcher selects the lab.

### Check the connection

- Call `mesh_server_info` with `{}`. Verify the server name, HTTPS port and time.
- Call `mesh_list_groups` with `{}`. Stop if the server or groups differ from what you authorized.
- Call `mesh_list_devices` with `{"search":"demo-pc","limit":5}`. Replace `demo-pc` with part of a device label or hostname.

## When is approval required?

Optional roles require a trusted [interactive Pi client](docs/OPERATIONS.md#interactive-access). The approval provider and local model service are not bundled. Without the trusted provider, the client denies commands, screenshots and deletions.

- **No prompt · Operator.** Check [Windows device status](docs/OPERATIONS.md#windows-support) first. Status, power history, directory listings, text previews and clipboard reads run immediately. **Clipboard writes also overwrite the previous contents without asking.**
- **Once per action and device · Operator.** Each CMD or PowerShell command and each view-only screenshot needs approval. Commands run as the agent service, potentially with full system access.
- **Once per batch · Cleanup.** [Review offline records](docs/OPERATIONS.md#retire-an-offline-record) before selecting 1–10 for permanent removal. This deletes their history, notes and access links. It does not erase computers or uninstall agents, which may reconnect.

> **Approval happens on the workstation.** It is not a second server login. Anyone with the workstation key, matching certificate, privileged role key and policy can bypass the prompt. Never expose privileged backends directly as model tools.

## Recovery

If an action times out or a batch partly succeeds, check each result before proceeding. **Do not replay the request.** See [troubleshooting, credential rotation and recovery](docs/OPERATIONS.md#troubleshooting-and-maintenance).

This repository contains source and deployment examples, not agent installers, a Windows VM, migration scripts or backups. A clone cannot restore the database, server identity or device trust.
