# MeshCentral MCP for Pi

Ask [Pi](https://pi.dev/) to find a computer in [MeshCentral](https://github.com/Ylianst/MeshCentral), check a Windows service, or help retire old records. Keep your existing server, database, and agents. No MeshCentral plugin is required.

**[Start here: connect your MeshCentral site to Pi →](docs/SETUP.md)** · [What’s new in 0.0.2](CHANGELOG.md)

Follow one walkthrough from creating the accounts and certificates to seeing your first device in Pi.

## What you can do

| Role | Features |
| --- | --- |
| **[Reader](docs/OPERATIONS.md#read-inventory-first) · 3 tools** | Search by label, hostname, ID, or last reported user. Check groups, connections, OS totals, offline age, and mismatched names. |
| **[Operator](docs/OPERATIONS.md#windows-support) · 7 tools** | Check Windows agent status and power history. Run PowerShell or CMD, take a screenshot, browse folders, preview text files, and read or replace clipboard text. |
| **[Cleanup](docs/OPERATIONS.md#retire-an-offline-record) · 1 tool** | Review offline devices and permanently remove 1–10 selected records at a time. This removes history, notes, and access links, not the agent or the computer’s files. |

## Install and connect

You need **Pi, Herdr, Ovis, and an existing HTTPS MeshCentral site**. Use a Linux workstation or **macOS (untested)**. A separate Linux gateway runs the three services behind Caddy and keeps MeshCentral tokens off your workstation.

**`pi-herdr-jev` is optional.** Without it, review requests in Pi’s terminal inside Ovis. If the trusted package is active, Pi uses its approval card instead. No switch or second prompt.

1. **[Create the three accounts](docs/SETUP.md#1-meshcentral--create-the-three-accounts)** on your existing site and choose the device groups Pi may access.
2. **[Install the Pi package](docs/SETUP.md#2-pi-workstation--install-and-request-a-certificate)** from GitHub in an Ovis terminal. The guide includes the prerequisite check, `doctor`, and shows how to generate your certificate request.
3. **[Sign the certificate offline](docs/SETUP.md#3-offline-signer--sign-the-workstation-certificate)** and [enroll Pi](docs/SETUP.md#4-pi-workstation--enroll-all-three-roles). The helper generates the keys and installs the profile. You don't need to edit JSON.
4. **[Start the gateway](docs/SETUP.md#5-gateway--configure-and-start-the-services)** and [verify the connection](docs/SETUP.md#6-pi-workstation--verify-before-making-changes). Start `pi` and open `/mcp`. Expect three Reader tools there; interactive Pi supplies the other eight.

Already have a proxy or want fewer roles? Use the [manual setup](docs/DEPLOYMENT.md#choose-fewer-roles).

## Try it

> Which computers last reported Alex as a user? Include offline devices.

> Show the ten devices offline longest, with both names and last contact. Wait for my selection.

Pi asks once per command, screenshot, or deletion batch. Commands run as the MeshAgent service, often **SYSTEM**. File previews and clipboard actions run immediately, including **overwriting the clipboard**. Never replay an uncertain request.

[Tool examples](docs/OPERATIONS.md) · [Offline tests](docs/OPERATIONS.md#run-the-offline-tests) · [Troubleshooting and recovery](docs/OPERATIONS.md#troubleshooting-and-maintenance)
