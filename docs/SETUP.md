# Connect MeshCentral to Pi

[Quick start](../README.md) · [Tool guide](OPERATIONS.md) · [Custom proxy or fewer roles](DEPLOYMENT.md)

Use this guide to connect your **first workstation and gateway** to an existing HTTPS MeshCentral site. It installs Reader, Operator and Cleanup together using **v0.0.3** on both machines.

Already enrolled? [Upgrade without replacing your keys](OPERATIONS.md#upgrading). Prefer to install from a local directory? Use [a reviewed checkout](#install-from-a-reviewed-checkout) instead of the Git package.

| Step | Where | Result |
| --- | --- | --- |
| [1. Create accounts](#1-meshcentral--create-the-three-accounts) | MeshCentral | Ordered group IDs and three login tokens for the gateway |
| [2. Request a certificate](#2-pi-workstation--install-and-request-a-certificate) | Workstation | `client.csr` and the reviewed `setup.py` |
| [3. Sign the request](#3-offline-signer--sign-the-workstation-certificate) | Offline signer | `client-ca.pem` and `client.crt` |
| [4. Enroll](#4-pi-workstation--enroll-all-three-roles) | Workstation | `client-ca.pem` and `verifiers.json` |
| [5. Start services](#5-gateway--configure-and-start-the-services) | Linux gateway | Caddy and three running role services |
| [6. Verify](#6-pi-workstation--verify-before-making-changes) | Pi in Ovis | Expected groups and a denied test command |

**Keep private keys in place:** `client.key` stays on the workstation and `ca.key` stays on the offline signer.

## Before you start

| Location | Prepare |
| --- | --- |
| Existing MeshCentral | An administrator account and an HTTPS site like `mesh.example.org` on port 443, default domain, no path prefix, certificate trusted by Node.js. The permission labels below are from MeshCentral 1.3.3. |
| Your computer | Linux or macOS, Git, curl, Node.js 26 with npm, Python 3.10+, OpenSSL 3+, Pi, Ovis with Herdr or herdr-core, and a trusted local model that supports tools. |
| Offline signer | An offline Linux or macOS account with Python 3.10+, OpenSSL 3+ and protected storage for the certificate authority (CA). |
| Linux gateway | Non-root user with Docker access, [Docker Engine](https://docs.docker.com/engine/install/), Compose v2+, Git, Python 3.10+ and OpenSSL 3+. The examples use authenticated SSH and `scp` to transfer files. |

- **DNS and ports:** point a new name such as `mcp.example.org` directly at the gateway. Check A and AAAA records if present. Give Caddy TCP 80 and 443 for public HTTPS. Don’t put another TLS terminator in front of it or change your MeshCentral DNS or proxy.
- **Routing:** allow the gateway to reach the certificate issuer and MeshCentral over HTTPS, including secure WebSockets to MeshCentral. Check LAN, VPN and Docker routes for overlap with `172.29.248.0/29`, `172.29.248.8/29` and `172.29.248.16/29`. Keep clocks synchronized.
- **File safety:** use trusted terminals, fresh destinations and `umask 077`. The helper refuses existing identities. Never paste credentials into chat, shell arguments or Git.

> **Stop on any error or hash mismatch.** Don’t overwrite or reuse partial output.

## 1. MeshCentral — create the three accounts

1. In **My Users → New Account**, create the three ordinary local users below with separate strong passwords. Open each user and select **Server Rights**.
2. Open **My Account → Device Groups**, select an approved group and choose **Add Users**. Add each user directly with only the permissions below. **Add Reader with all boxes clear**; removing membership is not the same as granting zero control rights.

| Exact username | Server Rights | Device group permissions |
| --- | --- | --- |
| `mcp-reader` | None (`0`) | All clear (`0`) |
| `mcp-operator` | No New Device Groups + No Tools (MeshCmd/Router) (`192`) | Remote Control & Relay + Remote Commands (`131080`) |
| `mcp-cleanup` | No New Device Groups + No Tools (MeshCmd/Router) (`192`) | Uninstall Agent / Delete Device (`32768`) |

Start with one group. Give all three users the same groups, without extra links, user groups, direct device grants or administrator rights. The integration checks for exact permissions. New devices added to an approved group become eligible too.

### Record the group IDs

On the group page, prefix the `gotomesh` query value with `mesh//`. Keep all 64 characters, including case, `@` and `$`. Don’t share the entire URL. **Use the same ID order for `enroll` and `server`.**

If the URL doesn’t change, inspect the group tile under **My Account → Device Groups** in the browser’s Elements panel. The `gotoMesh('mesh//…')` handler contains the full ID.

### Login tokens

Repeat these steps once per account:

1. Sign in normally as that user, not as the administrator or with another token. Choose **My Account → Account actions → Create login token** or **Active Login Tokens → New**.
2. Enter a **Token Name** and choose **Expire Time**. Choose the shortest practical lifetime. For Cleanup, select **24 hours** or less: an expiring token with more than 24 hours remaining is rejected at use.
3. Save the generated **Username** (`~t:…`) and **Password** immediately in a secure store for the gateway administrator. The password isn't shown again. The gateway needs this pair, not the account password.
4. Record the exact expiration in **Unix milliseconds**. The UI displays a formatted date. In browser developer tools, open **Network → WS**, reload while still signed in, then select **`control.ashx` → Messages**. Find the incoming [`loginTokens` list](https://github.com/Ylianst/MeshCentral/blob/1.3.3/meshuser.js#L5471-L5492), match `tokenUser` and copy its numeric `expire`. The outgoing creation request uses minutes, not milliseconds. Use `0` only for **Unlimited**. Don't share or export the capture.

If creation is missing, check **Lock Account Settings** and ask your administrator to review the default domain’s [`passwordRequirements.loginTokens` policy](https://github.com/Ylianst/MeshCentral/blob/1.3.3/meshcentral-config-schema.json). Don't broaden account permissions. Plan [token rotation](OPERATIONS.md#troubleshooting-and-maintenance) before expiration.

## 2. Pi workstation — install and request a certificate

### Platform prerequisites

Use the default `~/.pi/agent` directory. Install [Node.js 26 with npm](https://nodejs.org/en/download), Git, curl, Python 3.10+ and OpenSSL 3+. The installer selects x64 or arm64 and needs at least 600 MiB for the validator and temporary files. PowerShell checks require a sandbox; there is no unsandboxed fallback.

- **Linux:** use a glibc distribution where `/usr/bin/bwrap` can create user namespaces. On Debian/Ubuntu run `sudo apt install bubblewrap curl git python3 openssl unzip openssh-client`. On Arch run `sudo pacman -S --needed bubblewrap curl git python openssl unzip openssh`.
- **macOS:** verify `/usr/bin/sandbox-exec` exists. Run `xcode-select --install` if needed and finish the dialog. On Apple Silicon use a native terminal, install the native Node.js 26 package and run `brew install git python openssl@3` with [Homebrew](https://brew.sh/). Use `export PATH="$(brew --prefix openssl@3)/bin:$PATH"` to avoid Apple’s LibreSSL. On Intel, see [the bootstrap option](#intel-macos).

### Check the toolchain

```sh
export PATH="$HOME/.local/bin:$PATH"
node --version
npm --version
python3 --version
openssl version
git --version
```

The launcher looks for Node 26 at `/usr/bin/node`, `/opt/homebrew/bin/node` or `/usr/local/bin/node`. The setup helper checks `/usr/bin/openssl`, `/opt/homebrew/opt/openssl@3/bin/openssl` and `/usr/local/opt/openssl@3/bin/openssl`, including on the offline signer. Both also recognize the [Intel Mac helper’s paths](#intel-macos). A PATH-only install elsewhere won't work.

### Install Pi

If Pi is missing, install it as your normal user:

```sh
npm install --global --prefix "$HOME/.local" --ignore-scripts @earendil-works/pi-coding-agent@1.12.0
export PATH="$HOME/.local/bin:$PATH"
pi --version
```

### Install Ovis

**Already running Ovis with Herdr or herdr-core?** Keep it and continue to [native Chat](#native-pi-chat). Otherwise, this example uses the [Ovis 0.5.19 source installer](https://github.com/ovis-sh/ovis/blob/v0.5.19/INSTALL.md) on a fresh workstation. It can install the runtime, install or update Bun, start Ovis and change Tailscale Serve if active. Download and review it first:

```sh
curl -qfsSL https://raw.githubusercontent.com/ovis-sh/ovis/v0.5.19/install.sh -o "$HOME/ovis-install.sh" &&
less "$HOME/ovis-install.sh"
```

If those changes are appropriate, start Ovis without adding a login service:

```sh
OVIS_REF=v0.5.19 OVIS_FROM_SOURCE=1 sh "$HOME/ovis-install.sh" --no-service
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
ovis status
```

Keep terminal access private. Anyone controlling that session can answer prompts. Keep `~/.local/bin` on `PATH` in new terminals.

### Native Pi Chat

On herdr-core, install [Ovis’s own Pi integration](https://github.com/ovis-sh/ovis/blob/v0.5.19/docs/guide.md#supported-agents) from the source matching your Ovis version. For the fresh herdr-core source installation above:

```sh
(cd "$HOME/.local/share/ovis/app" && sh scripts/with-bun.sh scripts/install-pi-integration.ts)
```

For a different source location, run `bun scripts/install-pi-integration.ts` from that Ovis source root. The installer writes `~/.pi/agent/extensions/herdr-web-ui.js`. It doesn't provide `ask_user` or require `pi-herdr-jev`.

Open Ovis and start a **new Pi tab**. Configure a [local model with tool support](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/models.md#connect-local-models), select it with `/model` and send a harmless message. If Chat shows terminal text, check that the bridge is in the same agent directory that Pi uses and that the tab started after installation.

### Approval options

By default, review requests in **Pi’s terminal** in Ovis. No additional provider is needed. For a separate approval card, review [pi-herdr-jev v0.0.6](https://github.com/itc-steve/pi-herdr-jev/tree/v0.0.6) and optionally install it once at user scope:

```sh
pi install git:github.com/itc-steve/pi-herdr-jev@v0.0.6
```

An inactive, duplicate or untrusted `ask_user` provider blocks approval. A checkout alone doesn't prove that the provider loaded. Pi never falls back to a second prompt after rejection.

### Install the MeshCentral extension

From a trusted terminal, check `pi list` for an existing installation. Review [v0.0.3](https://github.com/itc-steve/meshcentral-stack/releases/tag/v0.0.3) before installing: npm’s `postinstall` runs the [workstation installer](../deploy/workstation.py) as your user. It verifies the downloads and extracted files for [PowerShell 7.7.1](https://github.com/PowerShell/PowerShell/releases/tag/v7.7.1) and [PSScriptAnalyzer 1.25.0](https://www.powershellgallery.com/packages/PSScriptAnalyzer/1.25.0) under `~/.local/share/meshcentral-preflight/`, installs locked dependencies and tests the sandbox.

```sh
export PATH="$HOME/.local/bin:$PATH"
STACK="$HOME/.pi/agent/git/github.com/itc-steve/meshcentral-stack"
pi install git:github.com/itc-steve/meshcentral-stack@v0.0.3 &&
git -C "$STACK" rev-parse HEAD
```

### Check the installation

Compare the printed commit with the [release notes](https://github.com/itc-steve/meshcentral-stack/releases/tag/v0.0.3). If npm lifecycle scripts are disabled, run `python3 "$STACK/deploy/setup.py" install` explicitly before `doctor`.

```sh
python3 "$STACK/deploy/setup.py" doctor
```

Expect `PowerShell preflight OK` and check the rest of the output. `doctor` checks local tools including Ovis and a Herdr runtime (`herdr`, `hc` or `herdr-core`). It tests five Windows reference profiles, a typo, invalid syntax and a blocked operation without executing the proposed commands. It does not recheck all file hashes or connect to MeshCentral.

**First install only:** create the certificate request. Skip this step for upgrades.

```sh
python3 "$STACK/deploy/setup.py" request
```

Keep `~/mesh-enroll/client.key` on this workstation and leave this terminal open so you can reuse `STACK`. Before enrollment, Pi starts with MeshCentral inactive. Don’t create the profile directory by hand.

## 3. Offline signer — sign the workstation certificate

Use a trusted empty transfer drive. Set `USB` to its mount point on each machine, e.g. `/Volumes/TRANSFER` on macOS. Compare all SHA-256 values over a separate authenticated channel.

**On the workstation**, copy only the public certificate signing request (CSR) and reviewed helper:

```sh
USB=/media/your-user/TRANSFER
cp "$HOME/mesh-enroll/client.csr" "$STACK/deploy/setup.py" "$USB/" &&
openssl dgst -sha256 "$HOME/mesh-enroll/client.csr" "$STACK/deploy/setup.py"
```

**On the offline signer**, start with no `~/client.csr`, `~/setup.py` or `~/mesh-ca`. Copy the files, then compare hashes with the workstation before running the helper:

```sh
USB=/media/your-user/TRANSFER
cp "$USB/client.csr" "$USB/setup.py" "$HOME/" &&
openssl dgst -sha256 "$HOME/client.csr" "$HOME/setup.py"
```

If both match and this workstation is authorized, create the encrypted CA and sign the request. Choose a strong CA passphrase and enter it again when prompted. Expect `client.crt: OK`.

```sh
python3 "$HOME/setup.py" sign &&
cp "$HOME/mesh-ca/client-ca.pem" "$HOME/mesh-ca/client.crt" "$USB/" &&
openssl dgst -sha256 "$HOME/mesh-ca/client-ca.pem" "$HOME/mesh-ca/client.crt"
```

Keep `~/mesh-ca/ca.key` offline. Back up the encrypted key and passphrase separately. The CA certificate lasts 1,825 days; the client certificate lasts 365 days. Return only the two public certificates.

## 4. Pi workstation — enroll all three roles

Back on your computer, use the same workstation `USB` and `STACK` paths. Install the certificates with owner-only permissions:

```sh
install -m 600 "$USB/client-ca.pem" "$USB/client.crt" "$HOME/mesh-enroll/" &&
openssl dgst -sha256 "$HOME/mesh-enroll/client-ca.pem" "$HOME/mesh-enroll/client.crt"
```

Compare both hashes with the offline signer. Only if they match:

```sh
python3 "$STACK/deploy/setup.py" enroll
```

Enter the existing MeshCentral hostname, the new gateway hostname (both **without `https://` or a path**) and the full group IDs separated by spaces. The helper verifies the certificate and matching key, generates three independent role keys and installs `~/.pi/agent/meshcentral/` outside the package checkout.

Verify the gateway SSH host key independently and make sure neither destination file already exists. Replace `admin@mcp.example.org` with the gateway login:

```sh
cd "$HOME/mesh-enroll" &&
openssl dgst -sha256 client-ca.pem verifiers.json &&
scp client-ca.pem verifiers.json admin@mcp.example.org:~/
```

These are the **only two files** the gateway needs from this workstation. `verifiers.json` contains role key digests and the client certificate fingerprint, not the role secrets. Protect the workstation profile: another authenticated client with those credentials can bypass Pi’s approval UI.

## 5. Gateway — configure and start the services

On the Linux gateway, use the same non-root account for all commands. Compare the two received hashes with the authorized workstation independently before proceeding:

```sh
cd "$HOME" && openssl dgst -sha256 client-ca.pem verifiers.json
```

Download the matching GitHub release, including [deploy/compose.mcp.yaml](../deploy/compose.mcp.yaml) and [deploy/Caddyfile](../deploy/Caddyfile):

```sh
git clone --depth 1 --branch v0.0.3 https://github.com/itc-steve/meshcentral-stack.git "$HOME/meshcentral-stack" &&
git -C "$HOME/meshcentral-stack" rev-parse HEAD
```

Confirm the commit matches your workstation. Run this only for a fresh gateway:

```sh
cd "$HOME/meshcentral-stack" && python3 deploy/setup.py server
```

Enter the **same two hostnames and ordered group IDs** from your records. Double-check the MeshCentral hostname: that is where the services will send the login tokens. Supply each generated token username, password and expiry at the prompts, not on the command line.

### Review and start the gateway

The helper writes `compose.yaml`, `Caddyfile`, `.env`, the public client CA and three role directories under `~/mesh-gateway/`. **It starts nothing.** Check these files locally before building the image:

| File | Check |
| --- | --- |
| `.env` | New gateway DNS name |
| Each `server.json` | Existing MeshCentral hostname and ordered groups |
| Each `clients.json` | Approved workstation verifier for that role |
| Each `mesh.json` | Keep private. It contains the role’s login token. |

Build the local image and start the four services:

```sh
unset MCP_HOST MCP_UID MCP_GID COMPOSE_FILE COMPOSE_PROJECT_NAME
docker build -t meshcentral-mcp:local "$HOME/meshcentral-stack/meshcentral-mcp" &&
cd "$HOME/mesh-gateway" &&
docker compose config --quiet && docker compose up -d && docker compose ps
```

**Expected:** `caddy`, `reader`, `operator` and `cleanup` stay up. Only Caddy publishes ports. Continue to [verify in Pi](#6-pi-workstation--verify-before-making-changes).

To stop these services, use `cd "$HOME/mesh-gateway" && docker compose stop`. This doesn’t revoke credentials.

### Which certificate goes where?

| Connection | How it works |
| --- | --- |
| Pi → Caddy | Caddy obtains and renews the gateway's public server certificate. It also requires Pi’s client certificate and verifies it against `client-ca.pem`. |
| Caddy → role service | Each role has a private Docker network. Caddy replaces `X-MCP-Cert` with the verified fingerprint. The role service checks the trusted proxy, hostname, role key, certificate binding and request scope. Never publish backend port 8080. |
| Role service → MeshCentral | HTTPS and secure WebSockets use the site's existing certificate. Each service signs in with its own login token. |

## 6. Pi workstation — verify before making changes

1. Open a **new Pi tab in Ovis** and select the trusted local model. Run `/mcp` in interactive Pi. Expect `meshcentral` with three Reader tools. The other eight are interactive Pi tools, not additional MCP servers. Don't also run `pi mcp add` or load a manual wrapper.
2. Ask **“Show the MeshCentral server and groups. Stop there.”** Match the results to your approved site and groups. A green `/mcp` entry alone doesn't verify remote authentication.
3. Ask for **agent status only** on a known Windows device. Listing offline devices uses Reader and does not test Cleanup. Don't delete a record to test setup.
4. On an authorized online Windows service agent, ask Pi to stage `Get-Service -Name EventLog`. Check the exact target, command, PowerShell risk summary and recipient. **Deny** it with Esc in the terminal or **Deny** on the optional card. Expect one prompt and no command output. **Approve once** would execute it immediately. Never replay an uncertain action.

If tools are missing, check for duplicate entries in `mcp.json`. `pi mcp list` doesn't load extensions. With the optional provider, check `/herd status`. See [troubleshooting](OPERATIONS.md#troubleshooting-and-maintenance).

**Screenshots only:** use a verified local `sglang` model route and a sandboxed browser at `/usr/lib/chromium/chromium` on Linux or `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` on macOS. A provider name alone doesn't prove the route is local.

## Where everything went

| Machine | Location |
| --- | --- |
| Offline signer | `~/mesh-ca/`: encrypted `ca.key`, public `client-ca.pem`, `client.crt` and signing records. |
| Pi workstation | `~/.pi/agent/meshcentral/`: `client.key`, `client.crt`, three `*-client.json` credentials and policies (`server.json`, `operator/server.json`, `cleanup/server.json`). `~/mesh-enroll/` retains the CSR, public CA, enrollment and verifiers. |
| Linux gateway | `~/mesh-gateway/`: Compose and Caddy configuration, `client-ca.pem`, `.env` and a directory per role containing `server.json`, `mesh.json` and `clients.json`. Caddy stores server keys in the Compose `certificates` volume. |

## Install from a reviewed checkout

If you already have the reviewed v0.0.3 source, use it **instead of** the Git package. After installing Pi and Ovis, run these commands from the reviewed source root on your workstation:

```sh
STACK="$PWD"
python3 "$STACK/deploy/setup.py" install && pi install "$STACK" &&
python3 "$STACK/deploy/setup.py" doctor
```

Pi loads this directory in place; don’t move it. Continue with [the first-install certificate request](#check-the-installation) if needed. In step 5 use the same reviewed, code-only snapshot in `~/meshcentral-stack/` on the gateway. Don’t transfer installed dependencies, credentials or workstation state.

### Intel macOS

On a fresh Intel Mac, finish `xcode-select --install` and verify `xcode-select -p`. Before installing Pi, get a copy of the tagged source:

```sh
git clone --depth 1 --branch v0.0.3 https://github.com/itc-steve/meshcentral-stack.git "$HOME/meshcentral-stack" &&
git -C "$HOME/meshcentral-stack" rev-parse HEAD
```

Compare the commit with the [release notes](https://github.com/itc-steve/meshcentral-stack/releases/tag/v0.0.3). Review [the Intel helper](../deploy/intel-mac.sh), then run:

```sh
/bin/bash "$HOME/meshcentral-stack/deploy/intel-mac.sh" && export PATH="$HOME/.local/bin:$PATH"
```

It verifies downloads for Node 26.15.1, standalone Python 3.14.11 and OpenSSL 3.5.10, builds OpenSSL and installs under `~/.local/` without Homebrew or sudo. Skip it if supported tools already work. Return to [check the toolchain](#check-the-toolchain). [Platform coverage and checks](OPERATIONS.md#run-the-offline-tests).
