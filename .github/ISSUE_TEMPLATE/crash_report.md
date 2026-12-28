---
name: Crash report
about: Auto-generated from an app crash (or a manual crash report)
title: '[Crash] '
labels: 'bug,crash'
assignees: ''
---

<!--
  This template is normally pre-filled by Mesh-Client when a crash is reported.
  If you are filing manually, complete the sections below.
-->

**Crash source:** `(filled by app — e.g. uncaughtException, unhandledRejection, render-process-gone)`

**Desktop:**

- OS: [e.g. macOS 14, Windows 11, Ubuntu 24.04, Flatpak]
- App: [e.g. 6.15.0 (release) or 6.15.0 (test, run #123)]
- Runtime: [Electron / Node versions]
- Process: [uptime, RSS / heap, main liveness]

**Error message:**

```
(filled by app)
```

**Stack trace:**

```
(filled by app)
```

**Recent logs:**

```
(filled by app — recent redacted log excerpt)
```

---

**Crash bundle:**

When reporting from the crash dialog, Mesh-Client saves a public-safe redacted crash bundle zip (`mesh-client-crash-report-*.zip`) under `<userData>/crash-reports/` and opens it in your file manager — drag and drop that zip here to attach full redacted logs (`mesh-client.log`, `mesh-client.log.1`) and structured diagnostics.

If filing manually, please attach the zip from **App → Support / Bug reports → Export for GitHub** (includes debug snapshot + logs) if the app is still responsive. See [Troubleshooting — Reporting bugs](https://github.com/Colorado-Mesh/mesh-client/blob/main/docs/troubleshooting.md#reporting-bugs-export-for-github-app-tab).

**Do not** attach **Export for Developer** or `mesh-client.db` to this public issue — the database may contain saved passwords. Share the developer bundle only via a private channel if a maintainer requests it.

**Steps to reproduce (please fill in):**

1.
2.
3.

**Additional context**
Add any other context about the crash here (what you were doing when it happened, connection type, protocol, etc.).
