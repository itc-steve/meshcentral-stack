# MeshCentral MCP for Pi

Ask [Pi](https://pi.dev/) in [Ovis](https://github.com/ovis-sh/ovis) which computers are offline, check a Windows service or review records for removal. Connect to your existing [MeshCentral](https://github.com/Ylianst/MeshCentral) site without replacing its server, database or agents.

**[Install and connect](#install-and-connect)** · [Step-by-step setup](docs/SETUP.md) · [All 11 tools](docs/OPERATIONS.md) · [Upgrade](docs/OPERATIONS.md#upgrading)

![Pi uses three read-only MCP tools for inventory. The interactive extension adds seven Operator tools for Windows and one Cleanup tool for offline records.](assets/readme/access.svg)

> How many computers have been offline for at least 30 days? Count missing dates separately.

Of the 102 offline devices in the [sample inventory](meshcentral-mcp/test/stats.test.js), **only one has a recorded last contact that old**. One checked in more recently and 100 have no date on record. [Reader’s stats view](docs/OPERATIONS.md#how-long-have-devices-been-offline) counts devices across approved groups without returning names.

## What you need

- **Workstation:** Linux with Bubblewrap or macOS with `sandbox-exec` ([platform requirements](docs/SETUP.md#platform-prerequisites)), Git, curl, Node.js 26 with npm, Python 3.10+, OpenSSL 3+, Pi, Ovis with Herdr or herdr-core, and a trusted local model.
- **MeshCentral:** HTTPS on port 443, default domain, no path prefix and a certificate trusted by Node.js. You need permission to create accounts and assign device groups.
- **Offline signer:** Linux or macOS with Python 3.10+ and OpenSSL 3+.
- **Gateway:** a separate Linux host with Git, Python 3.10+, OpenSSL 3+, Docker Engine and Compose v2+. Point a new DNS name such as `mcp.example.org` at it and open TCP 80 and 443.

The [gateway stack](deploy/compose.mcp.yaml) includes [Caddy](deploy/Caddyfile) for HTTPS and client certificate verification. **MeshCentral login tokens stay on the gateway.** Leave your MeshCentral proxy unchanged.

## Install and connect

For a **first install**, use [v0.0.3](https://github.com/itc-steve/meshcentral-stack/releases/tag/v0.0.3) on both machines. Compare the commit printed on each with the release notes. Stop on any error or mismatch.

Already enrolled? [Keep your keys and upgrade](docs/OPERATIONS.md#upgrading).

### 1. Install Pi and Ovis on your computer

Check the [Linux and macOS prerequisites](docs/SETUP.md#2-pi-workstation--install-and-request-a-certificate). If Pi is missing:

```sh
export PATH="$HOME/.local/bin:$PATH"
npm install --global --prefix "$HOME/.local" --ignore-scripts @earendil-works/pi-coding-agent@1.12.0
pi --version
```

[Install Ovis and its Pi Chat integration](docs/SETUP.md#install-ovis) or keep your existing setup. Open a Pi tab in Ovis, choose your local model with `/model` and send a message. **`pi-herdr-jev` is optional.** Pi can show approvals in the Ovis terminal without it.

### 2. Create three accounts in MeshCentral

In **My Users → New Account**, create `mcp-reader` for inventory, `mcp-operator` for Windows support and `mcp-cleanup` for removing offline records. [Set the exact permissions](docs/SETUP.md#1-meshcentral--create-the-three-accounts) on the groups you want Pi to see. Save their full `mesh//…` IDs.

Sign in as each account and open **My Account → Account actions → Create login token**. Save each generated username, password and [exact expiry](docs/SETUP.md#login-tokens) securely. Choose **24 hours or less** for Cleanup. Never paste credentials into chat.

### 3. Install the extension on your computer

In a new Ovis terminal, install the package. It automatically installs the locked dependencies, PowerShell and PSScriptAnalyzer for local command checks.

```sh
export PATH="$HOME/.local/bin:$PATH"
STACK="$HOME/.pi/agent/git/github.com/itc-steve/meshcentral-stack"
pi install git:github.com/itc-steve/meshcentral-stack@v0.0.3 &&
git -C "$STACK" rev-parse HEAD
```

After checking the commit, [verify the installation](docs/SETUP.md#check-the-installation) and generate your certificate request:

```sh
python3 "$STACK/deploy/setup.py" doctor &&
python3 "$STACK/deploy/setup.py" request
```

Keep this terminal open for enrollment. Pi works before enrollment, but MeshCentral stays inactive.

### 4. Sign the certificate and enroll your computer

1. **Offline signer:** [copy and sign the request](docs/SETUP.md#3-offline-signer--sign-the-workstation-certificate) using `python3 "$HOME/setup.py" sign`. The workstation key stays on your computer; the CA key stays offline.
2. **Your computer:** [verify the returned certificates](docs/SETUP.md#4-pi-workstation--enroll-all-three-roles), then run `python3 "$STACK/deploy/setup.py" enroll`. Enter the MeshCentral hostname, gateway hostname and group IDs.
3. **Transfer to the gateway:** send only `client-ca.pem` and `verifiers.json` from `~/mesh-enroll/` to the gateway user’s home. Verify both hashes before continuing.

### 5. Download and start the gateway on Linux

Use a non-root account with Docker access. The clone includes the [Compose YAML](deploy/compose.mcp.yaml), [Caddy configuration](deploy/Caddyfile) and all three services. No YAML or JSON editing is required.

```sh
git clone --depth 1 --branch v0.0.3 https://github.com/itc-steve/meshcentral-stack.git "$HOME/meshcentral-stack" &&
git -C "$HOME/meshcentral-stack" rev-parse HEAD
```

If the commit matches the workstation, generate the gateway configuration:

```sh
cd "$HOME/meshcentral-stack" && python3 deploy/setup.py server
```

Enter the same hostnames and group IDs in the same order. Verify the MeshCentral hostname, then enter the three login tokens at the prompts. The helper writes `~/mesh-gateway/`. [Check the gateway configuration](docs/SETUP.md#review-and-start-the-gateway), then start it:

```sh
unset MCP_HOST MCP_UID MCP_GID COMPOSE_FILE COMPOSE_PROJECT_NAME
docker build -t meshcentral-mcp:local "$HOME/meshcentral-stack/meshcentral-mcp" &&
cd "$HOME/mesh-gateway" &&
docker compose config --quiet && docker compose up -d && docker compose ps
```

Expect **caddy**, **reader**, **operator** and **cleanup** to stay up.

### 6. Verify the connection in Pi

Open a **new Pi tab** in Ovis. Run `/mcp` and look for `meshcentral` with three Reader tools. Pi adds the other eight tools automatically in interactive sessions. Ask:

> Show my MeshCentral server and device groups. Don’t make any changes.

Stop if the site or groups differ from your list. On an authorized online Windows service agent, [test the approval prompt by denying a command](docs/SETUP.md#6-pi-workstation--verify-before-making-changes).

## What needs approval?

- **Runs immediately:** inventory, device status, folder listings, file previews and clipboard access, including **replacing clipboard text**.
- **Once per device and action:** each [Windows command or screenshot](docs/OPERATIONS.md#windows-support). Commands can run as **SYSTEM**.
- **Once per batch:** [permanently remove 1–10 reviewed offline records](docs/OPERATIONS.md#retire-an-offline-record). This deletes their history, not the agents.

Pi [checks PowerShell commands locally](docs/OPERATIONS.md#powershell-preflight) before asking for approval. Review the exact command and risk warnings. CMD is not analyzed. If a request times out, check the result before doing anything else. **Do not replay it.**

[Examples and troubleshooting](docs/OPERATIONS.md) · [Custom proxy or fewer roles](docs/DEPLOYMENT.md) · [What’s new](CHANGELOG.md)
