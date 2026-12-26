# Deployment reference

[Overview](../README.md) · [Operations](OPERATIONS.md)

The reference targets stock MeshCentral 1.3.3 on its default domain at the HTTPS root, authenticated MongoDB 7.x and a Linux workstation. Validate your exact images and networking in isolation. This is not an upgrade procedure.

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

Run `docker compose --profile reader config --quiet` in the deployment directory to validate interpolation. This does not test image availability, database authentication or the proxy. The optional Compose profiles are `reader`, `operator` and `cleanup`. Enable only approved roles.

## 2. Provide the external edge

Use different HTTPS origins for the normal MeshCentral site and the MCP endpoint. Do not require workstation client certificates on the browser or agent routes. The proxy configuration is intentionally not included.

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

## 4. Enroll a reader workstation

1. Install a runtime copy of `meshcentral-mcp/` outside Git and install its locked dependencies. Create a sibling `.local/meshcentral-mcp/` private directory. The relative location is part of the launcher contract.
2. In a separate private staging directory, generate a workstation key and obtain a matching, valid, non-CA `clientAuth` certificate. Keep the CA signing key offline. Save `client.key` and `client.crt` as owner-only PEM files. Verify the issuer and fingerprint separately.
3. Add a private `enrollment.json` with the MCP `origin`, an opaque `id` and `roles` initially set to `["reader"]`. Run `node /absolute/path/to/meshcentral-mcp/prepare-client.js` **from staging**. It generates independent keys offline. It neither grants access nor verifies CA trust. Never use partial output.
4. Give only the approved entries from `verifiers.json` to the server administrator over an authenticated channel. Install `client.crt`, `client.key`, `reader-client.json` and the matching reader `server.json` in the private workstation directory. The role file uses the MCP origin; the scope file uses the MeshCentral origin.
5. Register `/bin/sh` with arguments `/absolute/path/to/meshcentral-mcp/start.sh` and `--remote` as the `meshcentral` stdio server. Confirm that only the three reader tools appear. Validate group membership and test rejection of a wrong role and an unenrolled certificate in isolation.

Do not omit `--remote`: no flag selects the separate loopback lab, and `--configured` uses a direct MeshCentral token instead. Neither is a fallback for failed remote authentication. See [interactive access](OPERATIONS.md#interactive-access) before enrolling another role.
