# Governance

Mesh-Client is a volunteer-run open-source project under the Colorado-Mesh organization. This document describes who does what, how decisions are made, and how the project keeps working if a maintainer is unavailable.

## Roles and responsibilities

- **Contributors** report bugs, propose ideas, improve documentation and translations, test on real radios, and submit pull requests. Everyone follows [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [CONTRIBUTING.md](CONTRIBUTING.md).
- **Maintainers** are the members of the `@Colorado-Mesh/mesh-client-maintainers` team referenced in [`.github/CODEOWNERS`](.github/CODEOWNERS). Maintainers review and merge pull requests, triage issues and security reports, steward protocol scope and documentation, and cut and publish releases.
- **Colorado-Mesh organization administrators** manage GitHub organization membership, repository administration, and access to protected environments. They are responsible for keeping organization-level access recoverable and for backing up release credentials outside a single personal account.

## Decision making

- Day-to-day changes are proposed through issues and pull requests. Maintainers seek rough consensus on scope and design; a maintainer approves and merges changes that meet the required checks and [CONTRIBUTING.md](CONTRIBUTING.md) expectations.
- Protocol scope is defined in [README.md](README.md#why) and [CONTRIBUTING.md](CONTRIBUTING.md#protocol-scope): Mesh-Client focuses on RF mesh networking, and internet-only messaging is out of scope.
- Larger design changes should be described in an issue or draft pull request before implementation so contributors and maintainers can review the approach. Security issues are handled privately through the process in [SECURITY.md](SECURITY.md), never in public issues.
- Decisions are recorded in issues, pull requests, and repository documentation so they remain searchable and reviewable later.

## Reviews, releases, and access continuity

- Changes to `main` flow through pull requests and the repository's protected-branch ruleset, with required reviews and status checks. Releases follow [docs/release-process.md](docs/release-process.md), including protected tags and environments; release credentials live in protected environments, not arbitrary-ref builds.
- To continue operating if a maintainer becomes unavailable, the project keeps repository ownership and release access with the Colorado-Mesh organization rather than an individual account. At least two organization administrators should retain access to repository settings, protected-environment secrets, and signing/update keys so issues can be handled, pull requests merged, and releases published within a week. Protected environments and the release workflow that uses them are described in [docs/release-process.md](docs/release-process.md) and [docs/ci-cd.md](docs/ci-cd.md); organization administrators must maintain their own backup and recovery procedures for those credentials.
- Community support happens primarily on Discord, with GitHub Issues for actionable reports and GitHub Discussions for searchable, asynchronous questions. See [CONTRIBUTING.md](CONTRIBUTING.md#community--support).
