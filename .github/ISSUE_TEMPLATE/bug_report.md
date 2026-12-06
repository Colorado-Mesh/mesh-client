---
name: Bug report
about: Create a report to help us improve
title: ''
labels: 'bug'
assignees: ''
---

**Describe the bug**
A clear and concise description of what the bug is.

**Protocol**

- [ ] Meshtastic
- [ ] MeshCore
- [ ] MeshCom
- [ ] Reticulum

**To Reproduce**
Steps to reproduce the behavior:

1. Go to '...'
2. Click on '....'
3. Scroll down to '....'
4. See error

**Expected behavior**
A clear and concise description of what you expected to happen.

**Screenshots**
If applicable, add screenshots to help explain your problem.

**Desktop (please complete the following information):**

- OS: [e.g. macOS 14, Windows 11, Ubuntu 24.04, Flatpak]
- App version: [e.g. 5.0.1]

**Connection type (check all that apply):**

- [ ] BLE (Bluetooth)
- [ ] USB Serial
- [ ] TCP/HTTP (WiFi)
- [ ] MQTT

**Steps already tried**
Describe any troubleshooting steps you've already attempted.

**Diagnostic bundle**

Attach the zip from **App → Support / Bug reports → Export for GitHub** (includes debug snapshot + logs). See [Troubleshooting — Reporting bugs](https://github.com/Colorado-Mesh/mesh-client/blob/main/docs/troubleshooting.md#reporting-bugs-export-for-github-app-tab).

**Connection problems: capture connection debug first**

If this is a connection problem, open **Connection troubleshooter → Capture connection debug (10 min)**, reproduce the problem, then export the bundle. Capture logs connection details only and stops by itself; debug logging is not turned on for everyone.

- [ ] I captured connection debug and reproduced the problem while the capture was on (or this is not a connection problem)

**Do not** attach **Export for Developer** or `mesh-client.db` to this public issue — the database may contain saved passwords. Share the developer bundle only via a private channel if a maintainer requests it.

**Additional context**
Add any other context about the problem here.
