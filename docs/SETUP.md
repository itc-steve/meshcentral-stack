# Connect an existing MeshCentral site to Pi

Connect **Pi in Ovis with Herdr** to your existing HTTPS MeshCentral site. You’ll get **Reader, Operator and Cleanup** without replacing the server, moving its database or reinstalling agents. **Linux workstation tested offline. macOS workstation untested.** The gateway stays on Linux.

**`pi-herdr-jev` is optional.** Pi automatically uses its trusted `ask_user` card when active. With no provider, review and decide in the Pi terminal inside Ovis instead. No extra extension or approval setting is required.

The [setup helper](../deploy/setup.py) creates the files without JSON editing: `doctor` → `request` on Pi, `sign` offline, `enroll` on Pi, then `server` on the gateway. Plan one round trip to the offline signer.

## Before you start

| Where | What you need |
| --- | --- |
| Existing MeshCentral | A working HTTPS site like `mesh.example.org` on port 443, default domain, no URL prefix, Node-trusted certificate. This guide targets MeshCentral 1.3.3. You need permission to create accounts and grant access to the chosen groups. |
| Pi workstation | Linux or macOS (untested), Git, Node.js 26 with npm, Python 3.10+, OpenSSL 3+, Pi 1.12.0, Herdr and Ovis. Use the default `~/.pi/agent` directory and a trusted local model. |
| Offline signer | Python 3.10+, OpenSSL 3+, and secure storage for the encrypted CA key. No Git, Docker, or network required. |
| MCP gateway | A separate Linux host with Git, Python 3.10+, OpenSSL 3+, Docker Engine and Compose v2 or later. Use a non-root account with Docker access. The gateway must reach MeshCentral over HTTPS and WebSockets. |

Point a **new DNS name**, such as `mcp.example.org`, directly at the gateway. Give Caddy TCP 80 and 443 for automatic public HTTPS. Do not put a TLS-terminating proxy in front of it. Leave the existing site's DNS and ports alone. Check that `172.29.248.0/29`, `172.29.248.8/29` and `172.29.248.16/29` are free on the gateway. For an existing reverse proxy or fewer roles, use the [manual deployment guide](DEPLOYMENT.md) instead.

Use the same reviewed source revision throughout. Run the commands yourself in trusted terminals, not through an AI chat. Stop on any error. The helper refuses existing identities; it is not a rotation tool.

## 1. MeshCentral — create the three accounts

In **My Users**, create these local accounts with separate strong passwords. Edit each account's site permissions. In **My Devices**, open each approved device group and add the same three accounts with only the rights shown. Clear other defaults. Start with one group if possible.

| Exact username | Site permissions | Rights on each approved group |
| --- | --- | --- |
| `mcp-reader` | None (`0`) | Add as a member with no control rights (`0`) |
| `mcp-operator` | No new groups + No MeshCMD/Tools (`192`) | Remote Control + Remote Commands (`131080`) |
| `mcp-cleanup` | No new groups + No MeshCMD/Tools (`192`) | Remove/Uninstall Agent (`32768`) |

Do not grant administrator rights, extra links, or individual device grants. The tools check these exact rights. New devices in an approved group also become eligible. Native permissions are broader than the tools: protect the accounts accordingly.

- **Group ID:** use the full `mesh//` ID from your administrative inventory. If you only know the name, open **Add Mesh Agent** for that group and inspect the Windows agent link without running it. Take only the 64 characters after `meshid=` up to the next `&`, decode `%24` as `$` and `%40` as `@`, and prefix `mesh//`. Never share the full link. Keep the IDs in the same order on Pi and the gateway.
- **Tokens:** sign in as each new account, open **My Account → Login tokens**, and create a separate token. Save its generated username (`~t:…`), password, and expiry securely for step 5. The gateway needs the token, not the account password. Use `0` only for a genuinely non-expiring token; otherwise use the issuer's expiry in Unix milliseconds. Never put these values in shell commands, Pi, or Git.

## 2. Pi workstation — install and request a certificate

**Check the workstation first.** On Linux use distribution packages or the official [Node.js 26](https://nodejs.org/en/download) distribution. On macOS use the Node.js 26 `.pkg` or an existing Node 26 Homebrew install. If using [Homebrew](https://brew.sh/), `brew install git python openssl@3` supplies the other dependencies. The helper checks `/usr/bin/openssl` and both Homebrew `opt/openssl@3/bin/openssl` locations, not Apple's LibreSSL. These OpenSSL requirements also apply on the offline signer.

```sh
export PATH="$HOME/.local/bin:$PATH"
node --version
npm --version
python3 --version
git --version
```

Expect Node `v26.x` and Python 3.10 or newer. For security, the launcher selects Node 26 only from `/usr/bin/node`, `/opt/homebrew/bin/node` or `/usr/local/bin/node`, in that order. A shell-only version manager isn't enough.

If [Pi](https://pi.dev/) is missing, install it for your user:

```sh
npm install --global --prefix "$HOME/.local" --ignore-scripts @earendil-works/pi-coding-agent@1.12.0
export PATH="$HOME/.local/bin:$PATH"
```

**Already using Ovis with Herdr?** Keep your runtime and check `ovis status`. If using a source install without the CLI, `doctor` will report `ovis` missing. Verify the running Ovis terminal and Herdr runtime manually; don't install a second copy. Otherwise, on Linux or macOS, review the [official installer and its side effects](https://github.com/devswha/ovis/blob/main/INSTALL.md). It can install Herdr, start login services and change Tailscale Serve. Only proceed if you authorize those changes. Keep terminal access private; anyone controlling it can answer prompts.

```sh
curl -fsSL https://ovis.sh/install.sh -o "$HOME/ovis-install.sh"
less "$HOME/ovis-install.sh"
OVIS_RUNTIME=herdr sh "$HOME/ovis-install.sh"
ovis status
```

Open a **fresh terminal in Ovis**. Check for an existing MeshCentral wrapper or `ask_user` provider. Do not install duplicates. Find the revision for [release 0.0.2](https://github.com/itc-steve/meshcentral-stack/tree/v0.0.2), then review that commit before installing. Pi packages run as your user.

```sh
export PATH="$HOME/.local/bin:$PATH"
pi --version
pi list
REV=$(git ls-remote https://github.com/itc-steve/meshcentral-stack.git refs/tags/v0.0.2 | cut -f1)
printf 'Review this revision: %s\n' "${REV:?release tag not found}"
```

**Optional:** for the separate Ovis question card, review [pi-herdr-jev](https://github.com/itc-steve/pi-herdr-jev/tree/v0.0.6) and run `pi install git:github.com/itc-steve/pi-herdr-jev@v0.0.6` once at user scope. Otherwise skip it. On macOS start without this package; its Mac behavior is not verified. An unknown, inactive or wrong-version `ask_user` blocks approvals rather than falling back to a second prompt.

**Required:** in the same terminal install the reviewed MeshCentral package and check prerequisites:

```sh
STACK="$HOME/.pi/agent/git/github.com/itc-steve/meshcentral-stack"
pi install "git:github.com/itc-steve/meshcentral-stack@${REV:?missing reviewed commit}" &&
test "$(git -C "$STACK" rev-parse HEAD)" = "$REV" &&
python3 "$STACK/deploy/setup.py" doctor
```

`doctor` changes nothing. It looks for Node 26, OpenSSL 3+, Python, Git, npm, Pi, a Herdr runtime (`herdr`, `hc` or `herdr-core`) and `ovis`. Fix missing prerequisites in this terminal before proceeding. The browser and `pi-herdr-jev` Git checkout are informational only. A checkout on disk does not mean Pi loaded it. This check cannot prove service health, model locality or approval routing.

```sh
npm ci --prefix "$STACK/meshcentral-mcp" --ignore-scripts --no-audit &&
python3 "$STACK/deploy/setup.py" request
```

`request` creates `~/mesh-enroll/client.key` and `~/mesh-enroll/client.csr`. **Only the CSR leaves the workstation.** The key stays here. Don't start Pi until enrollment is complete.

## 3. Offline signer — sign the workstation certificate

Use a trusted removable drive. Replace `/media/your-user/TRANSFER` on each machine (typically `/Volumes/TRANSFER` on macOS). On the **Pi workstation**, copy the public request and the reviewed helper:

```sh
USB=/media/your-user/TRANSFER
cp "$HOME/mesh-enroll/client.csr" "$STACK/deploy/setup.py" "$USB/"
openssl dgst -sha256 "$HOME/mesh-enroll/client.csr" "$STACK/deploy/setup.py"
```

On the **offline signer**, check the hashes against the workstation over an independent channel before running the helper. Use a fresh directory/account with no existing `~/client.csr`, `~/setup.py`, or `~/mesh-ca`.

```sh
USB=/media/your-user/TRANSFER
cp "$USB/client.csr" "$USB/setup.py" "$HOME/"
openssl dgst -sha256 "$HOME/client.csr" "$HOME/setup.py"
```

If both match and this is the authorized workstation, sign the request. Choose a strong CA passphrase when prompted, then enter it again to sign.

```sh
python3 "$HOME/setup.py" sign
```

Expect `client.crt: OK`. The client certificate lasts one year. Keep `~/mesh-ca/ca.key` and its passphrase offline with separate secure backups. **Never copy the CA key** to the gateway or Pi. Return just the two public certificates:

```sh
cp "$HOME/mesh-ca/client-ca.pem" "$HOME/mesh-ca/client.crt" "$USB/"
openssl dgst -sha256 "$HOME/mesh-ca/client-ca.pem" "$HOME/mesh-ca/client.crt"
```

## 4. Pi workstation — enroll all three roles

Copy the two public certificates into staging, then check **the local copies**:

```sh
USB=/media/your-user/TRANSFER
install -m 600 "$USB/client-ca.pem" "$USB/client.crt" "$HOME/mesh-enroll/" &&
openssl dgst -sha256 "$HOME/mesh-enroll/client-ca.pem" "$HOME/mesh-enroll/client.crt"
```

Compare both hashes independently with the signer. Only if both match:

```sh
STACK="$HOME/.pi/agent/git/github.com/itc-steve/meshcentral-stack"
python3 "$STACK/deploy/setup.py" enroll
```

Enter the **existing MeshCentral DNS name**, the **new gateway DNS name** (both without `https://`), then the full group IDs separated by spaces. The helper verifies the certificate and matching key, runs `prepare-client.js`, and installs the profile under `~/.pi/agent/meshcentral/` outside Git.

Send only the public client CA and verifier records to the gateway administrator. For example, replace `admin@mcp.example.org` with the verified gateway login. Verify the SSH host key independently first. Use a fresh destination with neither file present.

```sh
cd "$HOME/mesh-enroll"
openssl dgst -sha256 client-ca.pem verifiers.json
scp client-ca.pem verifiers.json admin@mcp.example.org:~/
```

## 5. Gateway — configure and start the services

Check the SSH host identity and compare the two hashes with the authorized workstation independently. Do not authorize a request just because it arrived.

```sh
cd "$HOME"
openssl dgst -sha256 client-ca.pem verifiers.json
git clone --no-checkout https://github.com/itc-steve/meshcentral-stack.git && cd meshcentral-stack
```

Use the exact 40-character revision from `git -C "$STACK" rev-parse HEAD` on Pi, not a moving branch:

```sh
REV='replace-with-reviewed-commit'
git checkout --detach "$REV" && test "$(git rev-parse HEAD)" = "$REV"
```

Review the [gateway Compose file](../deploy/compose.mcp.yaml) and [Caddy configuration](../deploy/Caddyfile). Run the setup command on the gateway **as the user who will run Compose**, not with `sudo`:

```sh
python3 deploy/setup.py server
```

Enter the same two hostnames and group IDs **from your approved records**. Double-check the existing site name: that is where the gateway will send the tokens. Supply each account's token username, password, and expiry at the prompts. Credentials are hidden during entry. The command writes `~/mesh-gateway/` and starts nothing.

Build and start only the gateway. **Do not run the full-stack Compose example** against your existing installation.

```sh
unset MCP_HOST MCP_UID MCP_GID COMPOSE_FILE COMPOSE_PROJECT_NAME
docker build -t meshcentral-mcp:local "$HOME/meshcentral-stack/meshcentral-mcp" &&
cd "$HOME/mesh-gateway" &&
docker compose config --quiet && docker compose up -d && docker compose ps
```

Expect `caddy`, `reader`, `operator`, and `cleanup` to stay up. Only Caddy publishes ports. Caddy obtains and renews the gateway's **server** certificate; the offline CA authenticates **clients** only. Nothing is installed on managed computers.

## 6. Pi workstation — verify before making changes

Open a fresh terminal in Ovis and run `pi`. Use a [trusted local model](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/models.md) for inventory and host data. For screenshots only, verify `sglang` really routes locally and install sandboxed Chromium at `/usr/lib/chromium/chromium` on Linux or Google Chrome in `/Applications` on macOS (untested).

1. Open `/mcp`. Only if using `pi-herdr-jev`, also check `/herd status`. Expect **meshcentral** with three Reader tools. The Git extension registers these automatically; **do not** run `pi mcp add` or `pi -e` as well. `pi mcp list` does not load extensions. An old `mcp.json` entry of the same name takes precedence.
2. Ask: **“Show the MeshCentral server and groups. Stop there.”** Compare the result with your site and approved groups. A green `/mcp` entry alone doesn't test remote authentication.
3. Ask: **“Check the agent status of OFFICE-PC-07, then list the five oldest offline records. Do not run commands or remove anything.”** Substitute a known device. Status should work without an approval. The offline list is a Reader operation, not a deletion test.
4. To check the approval connection, choose an authorized online Windows service agent and ask Pi to stage `Get-Service -Name EventLog`. Check the exact machine, command and recipient, then **deny**. Without the package, use Up/Down to page through the Pi terminal review and press Esc. With the pinned package, choose **Deny** on the Pi/Ovis card. Expect one prompt and no command output. Don't test with a deletion. **Approve once** on a real request executes it immediately. [How approval works](OPERATIONS.md#interactive-access).

## Where everything went

| Machine | Files |
| --- | --- |
| Offline signer | `~/mesh-ca/ca.key` (encrypted), `client-ca.pem`, `client.crt`, signing files |
| Pi | `~/.pi/agent/meshcentral/` holds `client.key`, `client.crt`, three `*-client.json` keys, `server.json`, `operator/server.json`, `cleanup/server.json`. `~/mesh-enroll/` holds the CSR, public CA, enrollment and verifier records. |
| Gateway | `~/mesh-gateway/` holds `compose.yaml`, `Caddyfile`, public `client-ca.pem`, non-secret `.env` and `reader/`, `operator/`, `cleanup/` each containing `server.json`, `mesh.json`, `clients.json`. Caddy's server keys live in the Docker `certificates` volume. |

**If something fails:** stop before retrying. For an absent prompt, check the Pi terminal, duplicate extensions and, only if using the optional package, the [Ovis Pi question bridge](https://github.com/itc-steve/pi-herdr-jev#ovis-updates-and-troubleshooting). A terminal connection alone does not verify the bridge. For TLS failures, check DNS, certificate dates and trust. For `403` or `SCOPE`, compare the exact role, group order and account rights. Never disable verification or broaden permissions. To stop just this gateway, run `cd "$HOME/mesh-gateway" && docker compose stop`. This does not revoke keys. See [rotation and recovery](OPERATIONS.md#troubleshooting-and-maintenance) before expiry or after a compromise.
