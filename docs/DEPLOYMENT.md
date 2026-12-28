# Manual deployment reference

[Overview](../README.md) · [Standard setup](SETUP.md) · [Choose fewer roles](#choose-fewer-roles) · [Operations](OPERATIONS.md)

**Use one Pi registration per workstation.** Choose the path that matches what you already run:

- **Existing MeshCentral site:** [install the standard gateway](../README.md#install-and-connect). The [Compose file](../deploy/compose.mcp.yaml) includes and requires Caddy. Three Linux services connect to your HTTPS site without adding a MeshCentral or database container.
- **Custom proxy or a separate test stack:** start at [step 1](#1-keep-deployment-state-separate). The [full-stack example](../deploy/compose.example.yaml) includes MeshCentral, authenticated MongoDB and optional MCP profiles. You supply the [proxy](#2-provide-the-external-edge).
- **Services already running:** skip server setup and [enroll the workstation](#4-enroll-the-workstation) for manual access.

| Registration | Launcher | Workstation profile |
| --- | --- | --- |
| Git package | `--pi` | `~/.pi/agent/meshcentral/` |
| Manual | `--remote` | `.local/meshcentral-mcp/` beside `meshcentral-mcp/` |

Both paths support a [Linux or macOS workstation](OPERATIONS.md#run-the-offline-tests). The reference site uses stock MeshCentral 1.3.3 on the default domain at the HTTPS root. MongoDB 7.x is an example, not a requirement for an existing site.

![Reader connects over stdio on the workstation. The interactive Pi extension connects to Operator and Cleanup. All three services reach MeshCentral.](../assets/readme/access.svg)

The diagram shows roles, not network routes. **All three services sit behind the proxy.**

> A clone cannot restore server identity or device trust. Validate images, networking and backups in isolation.

## 1. Keep deployment state separate

**Full-stack example only:** copy [the template](../deploy/compose.example.yaml) to a new private deployment directory as `compose.yaml`. Relative bind mounts and secret paths are relative to that directory, not this repository. Never attach a test stack to an existing database.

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

### Standard gateway

[Caddy](../deploy/Caddyfile) owns ports 80/443 on the new MCP hostname, handles public HTTPS and enforces mutual TLS. It verifies the workstation certificate against `client-ca.pem`, overwrites `X-MCP-Cert` and proxies each route over private HTTP to port 8080.

| Role | Route | Trusted Caddy address |
| --- | --- | --- |
| Reader | `POST /mcp/reader` | `172.29.248.2` |
| Operator | `POST /mcp/operator` | `172.29.248.10` |
| Cleanup | `POST /mcp/cleanup` | `172.29.248.18` |

[The helper](../deploy/setup.py) writes the matching address into each role’s `clients.json`. These networks allow outbound connections to the existing MeshCentral site.

### Custom proxy

Caddy itself is replaceable; these checks are not. Use separate HTTPS origins for MeshCentral and MCP. Do not require workstation client certificates on browser or agent routes. Manage the MCP server certificate separately from the offline client CA. The standard Caddyfile is not a drop-in for the full-stack template: the latter uses service names `mcp-reader`, `mcp-operator` and `mcp-cleanup` and different networks.

- **Routes:** expose only the POST routes above for enabled roles on the MCP hostname. Limit request bodies to 32 KiB. Require and verify client certificates against a dedicated client CA and enforce the expected hostname. Never publish backend port `8080` or MongoDB to the host.
- **Isolation:** connect the proxy to each role’s private bridge with a stable IPv4 address. Keep other peers off those bridges. The template requires Docker support for isolated internal bridges. The proxy must be able to reach MeshCentral; the backends must resolve and reach its trusted HTTPS origin through that proxy, including WebSocket upgrades for control and permitted relays. Plan private DNS and network aliases explicitly.
- **Headers:** replace untrusted forwarding headers. Send the correct `Host`, a single client address in `X-Forwarded-For`, `X-Forwarded-Proto: https` and `X-MCP-Cert` derived from the **verified** client leaf (lowercase SHA-256 of DER). Never trust a client-supplied fingerprint. Pass `Authorization`, `X-MCP-Scope` and `Idempotency-Key` unchanged. Do not log them or request bodies.
- **Replication:** run one backend per role. Rate limits, bans, replay checks and operation locks are in memory and are not shared between replicas. Keep clocks synchronized. A TCP health check alone does not prove that a role can authenticate.

## 3. Provision the accounts and scope

Create [separate native accounts and login tokens](SETUP.md#1-meshcentral--create-the-three-accounts) for enabled roles. The integration checks exact account names, permission values and links. Do not grant administrator access to work around a denied request.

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

- **Cleanup:** set `cleanupGroups` equal to `groups`.
- **Operator by group:** set `operatorGroups` equal to `groups`.
- **Operator by device:** omit `operatorGroups`. Give the account direct device links instead of group links. Each `targets` entry needs `nodeid`, `meshid` and the exact MeshCentral `name`. Set `groups` to exactly the distinct `meshid` values in `targets`, all within Reader scope.

Keep the same group order as Reader and leave other scopes empty. Group access includes later devices in approved groups, **not new groups**.

Each backend receives exactly three files under `/run/secrets/`:

| File | Contents |
| --- | --- |
| `server.json` | Matching role policy. Mount `mcp/policy.json` for reader, `secrets/<role>/server.json` otherwise. |
| `mesh.json` | Native token fields `origin`, `tokenUser`, `tokenPass`, `expire`. The origin is MeshCentral. `0` means a genuinely non-expiring token; otherwise use issuer-provided Unix milliseconds. |
| `clients.json` | `role`, MCP HTTPS `origin`, proxy IPv4 `proxy` and a `clients` array of 1–64 records. The opaque `id`, role key digest `sha256` and client leaf fingerprint `certSha256` must each be unique within that role. |

For an expiring [Cleanup token](../meshcentral-mcp/src/cleanup.js), the remaining lifetime must be more than 25 seconds and no more than 24 hours at use. Keep native MeshCentral tokens on the gateway in remote mode. Do not put keys, tokens or passwords in Git, shell arguments, URLs, examples or chat.

## 4. Enroll the workstation

Use a separate identity for each workstation. Keep the reviewed release tree outside your development checkout with [the workstation prerequisites](SETUP.md#2-pi-workstation--install-and-request-a-certificate). For Operator, check the [sandbox requirements](SETUP.md#platform-prerequisites) and run `python3 deploy/setup.py install` from the source root to install and check the PowerShell validator and locked dependencies. For Reader alone, run `npm ci --prefix meshcentral-mcp --ignore-scripts --no-audit` instead. From `meshcentral-mcp/`, the launcher resolves `../.local/meshcentral-mcp/` relative to its own directory, not the shell working directory. Keep this private sibling directory outside version control.

1. Set `umask 077`. In a new private staging directory, generate a workstation key and obtain a matching, valid, non-CA `clientAuth` certificate. Keep the CA signing key offline. Save `client.key` and `client.crt` as owner-only PEM files. Verify issuer and fingerprint independently.
2. Create `enrollment.json` in staging. Replace the example MCP origin and opaque workstation ID. Use the approved roles for this workstation:

   ```json
   {"origin":"https://mcp.example.invalid","id":"station-01","roles":["reader","operator","cleanup"]}
   ```

3. From staging, run `node /absolute/path/to/meshcentral-mcp/prepare-client.js`. It generates independent keys offline. It neither grants access nor verifies CA trust. Never use partial output.
4. Send **only the approved verifier records** from `verifiers.json` to the administrator over an authenticated channel. Append each role’s record (e.g. the `reader` value) to that role’s `clients` array in `clients.json`, not the whole `verifiers.json` mapping. Then start or recreate those services with the selected profiles. Verify the proxy, client certificate binding, role isolation, and scope before use.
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

For **manual installations only**, use [Ovis with Herdr](SETUP.md#2-pi-workstation--install-and-request-a-certificate) with Pi's [automatic approval selection](OPERATIONS.md#interactive-access). Don't install the MeshCentral Git package. From the installed `meshcentral-mcp/` directory, run the commands below. Check for an existing entry first: `pi mcp add` replaces a matching `meshcentral` entry in `~/.pi/agent/mcp.json`. Always pass `--remote` for this setup. No flag and `--configured` select different credential profiles.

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
