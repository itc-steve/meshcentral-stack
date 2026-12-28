# Manual deployment reference

[Overview](../README.md) · [Operations](OPERATIONS.md)

**Already running MeshCentral?** Use the [step-by-step setup](SETUP.md) for a dedicated gateway and the Pi Git package. This page covers a different layout: your own proxy, manual enrollment, or a smaller role set. Do not combine the two Pi installations.

The full setup connects a Linux or macOS (untested) workstation to three Linux MCP services: Reader, Operator, and Cleanup. It targets stock MeshCentral 1.3.3 on its default domain at the HTTPS root with authenticated MongoDB 7.x. If the services already exist, start at [workstation enrollment](#4-enroll-the-workstation). For a smaller installation, [choose fewer roles](#choose-fewer-roles) before provisioning.

![Reader connects over stdio on the workstation. The interactive Pi extension connects to Operator and Cleanup. All three services reach MeshCentral.](../assets/readme/access.svg)

The full-stack template expects your own proxy. The [dedicated gateway](../deploy/compose.mcp.yaml) includes a [Caddy configuration](../deploy/Caddyfile) instead. The repository does not include agent installers, migration scripts, or backups. Validate your images and networking in isolation. A clone cannot restore server identity or device trust.

## 1. Keep deployment state separate

Copy [the template](../deploy/compose.example.yaml) to a new private deployment directory as `compose.yaml`. Relative bind mounts and secret paths are relative to that directory, not this repository. Never attach a test stack to an existing database.

| Relative path | Supply before startup |
| --- | --- |
| `state/mongodb/{data,config}/` | Dedicated storage for MongoDB. Bootstrap authentication separately with a restricted application user and a separate recovery identity. |
| `state/meshcentral/data/` | Private server settings, database connection, certificates and identity keys. Preserve these across upgrades. |
| `state/meshcentral/{files,web,backups}/` | User files, web customizations and native backup destination. Create the directories even if empty. |
| `mcp/policy.json` | Reader scope. Privileged roles have their own policy files. |
| `secrets/<role>/` | Backend credentials and client verifiers for that role only. |

Use private directories (`0700`), set ownership for the corresponding non-root service and use regular, single-link, owner-only credential files (`0600`). Do not loosen permissions to work around a UID mismatch. The template will not create missing bind mount directories.

Build the backend from `meshcentral-mcp/` using its [Dockerfile](../meshcentral-mcp/Dockerfile). Review the image, record its digest and pre-load the approved images. The template uses `pull_policy: never` and leaves automatic restarts off. Supply these non-secret inputs when rendering the private copy:

- `MONGO_SHA256`, `MESH_SHA256`, `MCP_SHA256`: image digests without the `sha256:` prefix. `MCP_REPOSITORY` is the backend image repository, without a tag or digest.
- `MONGO_UID`, `MONGO_GID`, `MESH_UID`, `MESH_GID`, `MCP_UID`, `MCP_GID`: numeric service identities matching the files they must access.
- `MESH_EDGE_NETWORK`: pre-existing network between MeshCentral and the external proxy.

The template uses three Compose profiles. Select all three explicitly in the private deployment directory. This check validates interpolation without starting anything or printing the expanded configuration:

```sh
docker compose --profile reader --profile operator --profile cleanup config --quiet
```

Check image availability, database authentication, and proxy connectivity separately. Configure the accounts and workstation verifiers below before starting the MCP services.

## 2. Provide the external edge

Use different HTTPS origins for the normal MeshCentral site and the MCP endpoint. Do not require workstation client certificates on the browser or agent routes. The [gateway example](../deploy/Caddyfile) illustrates the MCP hostname only.

- Expose only `POST /mcp/reader`, `POST /mcp/operator` and `POST /mcp/cleanup` for enabled roles on the MCP hostname. Verify client certificates against a dedicated client CA and enforce the expected hostname. Never publish backend port `8080` or MongoDB to the host.
- Connect the proxy to each role's private bridge with a stable IPv4 address. Keep other peers off those bridges. The template requires Docker support for isolated internal bridges. The proxy must be able to reach MeshCentral; the backends must resolve and reach its trusted HTTPS origin through that proxy, including WebSocket upgrades for control and permitted relays. Plan private DNS and network aliases explicitly.
- Replace untrusted forwarding headers. Send the correct `Host`, a single client address in `X-Forwarded-For`, `X-Forwarded-Proto: https` and `X-MCP-Cert` derived from the **verified** client leaf (lowercase SHA-256 of DER). Never trust a client-supplied fingerprint. Pass the authorization, scope and idempotency headers unchanged. Do not log them or request bodies.
- Run one backend per role. Rate limits, bans, replay checks and operation locks are in memory and are not shared between replicas. Keep clocks synchronized. A TCP health check alone does not prove that a role can authenticate.

## 3. Provision the accounts and scope

Create separate native accounts. The integration checks exact account names, permission values and links. Do not grant administrator access to work around a denied request.

| Account | `siteadmin` | Link rights | Allowed links |
| --- | ---: | ---: | --- |
| `mcp-reader` | 0 | 0 | Explicit inventory groups |
| `mcp-operator` | 192 | 131080 | Approved groups **or** individually pinned devices, never both |
| `mcp-cleanup` | 192 | 32768 | Approved groups only |

Use a canonical HTTPS origin without a trailing slash. Example reader policy with a **synthetic** group ID:

```json
{
  "origin": "https://mesh.example.invalid",
  "groups": ["mesh//aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]
}
```

The cleanup policy adds `cleanupGroups` equal to `groups`. Group-mode operator adds `operatorGroups` equal to `groups`. Keep the same group order as the reader and leave other scopes empty. Later devices entering an approved group become eligible; new groups do not. For direct operator pins instead, omit `operatorGroups`, restrict `groups` to the approved subset and provide `targets` entries containing `nodeid`, `meshid` and the exact MeshCentral `name`.

Each backend receives exactly three files under `/run/secrets/`:

| File | Contents |
| --- | --- |
| `server.json` | Matching role policy. Mount `mcp/policy.json` for reader, `secrets/<role>/server.json` otherwise. |
| `mesh.json` | Native token fields `origin`, `tokenUser`, `tokenPass`, `expire`. The origin is MeshCentral. `0` means a genuinely non-expiring token; otherwise use issuer-provided Unix milliseconds. |
| `clients.json` | `role`, MCP HTTPS `origin`, proxy IPv4 `proxy` and `clients`. Each entry has a unique opaque `id`, role key digest `sha256` and client leaf fingerprint `certSha256`. |

Keep native MeshCentral tokens on the server in remote mode. Do not put keys, tokens or passwords in Git, shell arguments, URLs, examples or chat.

## 4. Enroll the workstation

Use a separate identity for each workstation. Install a runtime copy of `meshcentral-mcp/` outside Git with [Node.js 26 in a supported location](SETUP.md#2-pi-workstation--install-and-request-a-certificate) and run `npm ci --ignore-scripts --no-audit` there. The launcher looks for `../.local/meshcentral-mcp/` relative to that copy, not your current shell directory.

1. Set `umask 077`. In a new private staging directory, generate a workstation key and obtain a matching, valid, non-CA `clientAuth` certificate. Keep the CA signing key offline. Save `client.key` and `client.crt` as owner-only PEM files. Verify issuer and fingerprint independently.
2. Create `enrollment.json` in staging. Replace the example MCP origin and opaque workstation ID. Use the approved roles for this workstation:

   ```json
   {"origin":"https://mcp.example.invalid","id":"station-01","roles":["reader","operator","cleanup"]}
   ```

3. From staging, run `node /absolute/path/to/meshcentral-mcp/prepare-client.js`. It generates independent keys offline. It neither grants access nor verifies CA trust. Never use partial output.
4. Send **only the approved verifier records** from `verifiers.json` to the administrator over an authenticated channel. Add each record to the corresponding role’s `clients.json`, then start or recreate those services with the selected profiles. Verify the proxy, client certificate binding, role isolation, and scope before use.
5. Install the following workstation files. Use private directories (`0700`) and regular owner-only files (`0600`). Each `server.json` matches the corresponding backend policy from [step 3](#3-provision-the-accounts-and-scope) and uses the **MeshCentral** origin. The generated `*-client.json` files use the **MCP** origin.

```text
meshcentral-mcp/                 installed code
.local/meshcentral-mcp/          sibling private profile
├── client.crt
├── client.key
├── reader-client.json
├── operator-client.json
├── cleanup-client.json
├── server.json                 Reader policy
├── operator/server.json        Operator policy
└── cleanup/server.json         Cleanup policy
```

## 5. Connect Pi

For **manual installations only**, use [Ovis with Herdr](SETUP.md#2-pi-workstation--install-and-request-a-certificate) with Pi's [automatic approval selection](OPERATIONS.md#interactive-access). Don't install the MeshCentral Git package. From the installed `meshcentral-mcp/` directory, run the commands below. Check for an existing entry first: `pi mcp add` replaces a matching `meshcentral` entry in `~/.pi/agent/mcp.json`. `--remote` is required here: omitting it selects a loopback lab; `--configured` selects direct token access.

```sh
pi mcp add meshcentral --exposure direct -- /bin/sh "$PWD/start.sh" --remote
pi -e "$PWD/remote-operator.js"
```

For fewer roles, change or omit the last command using the table below. Reader alone never prompts. `pi-herdr-jev` is optional for all roles.

`pi -e` loads the extension for one session. To make it persistent, add the absolute path to [remote-operator.js](../meshcentral-mcp/remote-operator.js) to the `extensions` array in `~/.pi/agent/settings.json`, preserving other settings. Start Pi normally in a fresh process, without `-e`. Load only one MeshCentral control extension. The [discovery helper](../meshcentral-mcp/meshcentral-discovery.js) can also be loaded to show active tools in search results.

In `/mcp`, verify the three Reader tools. Check the expected server and groups, then [verify interactive access](OPERATIONS.md#interactive-access) on disposable targets. Test rejection of a wrong role and an unenrolled certificate in isolation. The privileged services are **not** generic MCP registrations: the workstation handles approvals, not the HTTP backends. Protect the certificate, private key, role keys, and policies together; someone with those credentials can bypass the prompts.

## Choose fewer roles

| Tools wanted | Compose profiles and enrollment roles | Interactive extension |
| --- | --- | --- |
| Inventory, Windows support, and removal | `reader`, `operator`, `cleanup` | `remote-operator.js` |
| Inventory and removal | `reader`, `cleanup` | `remote-cleanup.js` |
| Inventory only | `reader` | None; any compatible stdio client can launch `/bin/sh /absolute/path/to/meshcentral-mcp/start.sh --remote`. |

The combined extension loads Cleanup as well as Operator. There is no Operator-only entry point for this three-policy setup. Do not grant an unwanted role just to satisfy the extension.

For a new installation omit unused roles from enrollment, workstation files, and proxy routes. To remove existing access, switch or disable the extension, restart Pi, and [revoke that workstation’s verifier](OPERATIONS.md#troubleshooting-and-maintenance) for each removed role. Keep shared services running for other authorized workstations.
