# Roadmap

This is a rolling, living roadmap for the next year. It describes where maintainers intend to invest effort and what is out of scope; it is reviewed as priorities or volunteer capacity change. For released changes, see the GitHub Releases notes ([release process](docs/release-process.md)).

## In scope for the coming year

- **Protocol depth and parity:** improve Meshtastic, MeshCore, MeshCom, and Reticulum (LXMF) support across the shared chat, map, diagnostics, and settings surfaces, including routing visibility, repeater/room administration, and safe packet handling.
- **Reliability and diagnostics:** continue hardening connection recovery (BLE, serial, TCP, MQTT), packet parsing, local SQLite persistence, and log/diagnostic workflows so field users can recover quickly.
- **Security and supply chain:** keep reducing parser and IPC attack surface, expand property-based fuzzing and static checks, maintain signed release/update verification, and keep dependencies current and monitored.
- **Accessibility, localization, and documentation:** maintain keyboard/screen-reader accessibility, keep translations current, and keep setup, troubleshooting, and development guides in step with the app.
- **Cross-platform releases:** maintain macOS, Windows, Linux, and Flatpak builds and installation/update paths with the existing release verification gates.
- **Community and contributor experience:** make it easier to report bugs, test with real radios, contribute translations and docs, and understand project decisions (see [GOVERNANCE.md](GOVERNANCE.md) and [CONTRIBUTING.md](CONTRIBUTING.md)).

## Out of scope

- Internet-only messaging stacks that do not support an RF mesh path. Mesh-Client focuses on RF mesh networking; shipped protocols may still use internet transports alongside RF.
- Cryptocurrency features, payments, or dependencies.
- A hosted Mesh-Client account or cloud service; the app remains local-first with user-configured endpoints and MQTT brokers.
- Paid support or guaranteed response times beyond the best-effort security process in [SECURITY.md](SECURITY.md).

## How items are prioritized

Issues and pull requests are the source of truth for active work. Maintainers prioritize user safety and data integrity, protocol correctness, release quality, and contributions that are scoped and testable with the available volunteer capacity. Features parked for interest are tracked with the `needs interest` label on GitHub Issues.
