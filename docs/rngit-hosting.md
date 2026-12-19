# Git over Reticulum — Hosting

The **Git → Hosting** page runs an rngit node (`git.repositories` destination) from mesh-client using the embedded rngit-rs server. It is the self-hosting counterpart to the **Repositories** client page.

## Quick start

1. **Choose a repositories folder.** The native folder picker roots hosted `group/name.git` repositories; `.allowed` rule files, releases, and work documents live beside them. Use the folder-open button to reveal it. Changing the folder while hosting is enabled restarts hosting if valid.
2. **Create a repository** with a group and name (letters, digits, dot, dash, underscore; spaces are converted to `-`). Optionally check **Anyone can read (public repository)** to grant `r:all` — otherwise new repositories are **private** and are created with an explicit read rule so group or host defaults cannot expose them. Or use **Fork / mirror** with an `rns://` source and fork/mirror kind (the same visibility option applies).
3. **Start hosting.** The status card shows the node destination and host identity. Check **Start hosting automatically when Reticulum starts** and click **Save settings** to restore hosting on future stack starts.
4. **Share a repository** using **Copy repository URL** in its row: `rns://NODE_HASH/GROUP/REPO`. The status card shows the node hash as a reference only; a repository URL adds `/GROUP/REPO` and cannot be opened from the bare hash in the Repositories page.

The **Quick start** card at the top of the page links to this document. The **Docs ↗** link appears in the page header as well.

## Hosting controls

- **Start hosting / Stop hosting** toggles the live destination. Starting requires a validated repositories folder and a live Reticulum stack. Stopping does not delete repositories or rules.
- **Autostart** is a separate persisted option. With it enabled, hosting starts automatically when the live Reticulum stack attaches, even if it was stopped manually during the previous session. If hosting was enabled when the stack detached, it is restored on reattach even without autostart.
- A dedicated host identity is stored beside sidecar state (`rngit_host_identity`) so the destination address stays stable across client identity switches. The host identity hash is shown on the page; do not share it as your personal client identity. Forks, mirrors, and syncs authenticate as this host identity, so a private source must grant the host hash (not only the client hash).
- Errors are shown inline in human-readable form. Hosting failures leave the option state visible with a `last_error` explanation instead of silently failing.

## Hosted repositories

Each row shows the group/repository, disk size, public-read/private badge, follow source, and actions:

- **Copy repository URL** — `rns://NODE_HASH/GROUP/REPO` for clients.
- **Allow anyone to read** / **Restrict access** — quick visibility toggle. Public adds `r:all` and removes a conflicting `r:none`. Restricting removes public read rules, keeps administrators readable, and falls back to `r:none` when no administrator identity is listed.
- **Permissions…** — push-button selection panel used for both Host settings default rules and each repository/group: choose **Anyone can read**, **Restricted**, or **Block read**, add identities by hash (or **Add my identity** / **Make my identity admin**), and toggle permission chips (Read, Write, Releases, Issues / comments, Proposals, Admin, Create repos). The exact generated `perm:who` rules are shown in a preview; contradictory entries such as `r:all` alongside per-identity read rules are removed automatically. A warning appears when a restricted repository is inside a public-read group until an administrator or restricted reader is added.
- **Sync** — for forks/mirrors, fetches from the configured source as a job.
- **Rename** — moves a repository to a new group/name. rngit-rs `Node::rename_repository` already moves rules, releases, and work documents with it.
- **Delete** — permanently removes the repository, its rules, releases, and work documents from disk after confirmation.

`Adm:` rules are written for the current identity when **Make my current identity administrator** is checked on creation.

## Permissions and visibility

New repositories start private: creation and follow write an explicit read rule for the repository at the same time (`adm:<admin>` plus `r:<admin>` when an administrator identity is available, or `r:none` when no administrator is selected), and public creation writes `r:all`. Because repository rules override group and node defaults for the read permission, a private repository stays private even when its group or host default rules grant `r:all`. Existing repositories with empty or partial rule files still inherit from their group/node defaults; check **Permissions…** for the effective settings before relying on privacy. `public read` means an anonymous peer can list/clone; it does not grant write or release permissions.

Rules are line-based `permission:who` entries:

| Permission | Meaning                                                                   |
| ---------- | ------------------------------------------------------------------------- |
| `r`        | Read: list refs, clone/fetch; required to see the repository              |
| `w`        | Push / update / delete refs                                               |
| `c`        | Create repositories in a group (group-level; fork/mirror also needs this) |
| `rel`      | Create, delete, or mark latest releases                                   |
| `i`        | Interact with work documents (comments/state changes)                     |
| `p`        | Propose work documents                                                    |
| `adm`      | Admin: edit rules and hold permissions the repo does not explicitly list  |
| `rw`       | Shorthand for read + write                                                |

`who` is `all`, `none`, or a 32-hex Reticulum identity hash. Resolution is per permission: work document → repository → group → node default. A repository rule for a permission overrides the group rule; `none` beats `all` beats a named identity at the same level; no read permission hides the repository as `Not found`. Keep node default rules empty (the default-deny behavior); avoid adding a blanket `r:none` fallback because `none` beats named grants.

Rule writes from **Permissions…** are bound to the repository/group instance that was loaded from the current repositories folder; if the folder changes before saving, the sidecar rejects the stale edit instead of writing to a same-named repository in the new folder. Use **Preview as peer** with a 32-hex identity hash to see which repositories that identity can read and the group-level permission summary via the sidecar's access-check endpoint. Use the group selector and **Edit group rules…** to change group-level defaults for a chosen group.

## Reserved functions and limits

The host answers `/git/list`, `/git/fetch`, `/git/push`, `/git/create`, `/git/delete`, `/git/fork`, `/git/mirror`, `/git/sync`, `/mgmt/release`, `/mgmt/perms`, and `/mgmt/work` from the repositories folder. Quotas cap pushes, release artifact size, repository size, and repositories per group. HTTPS-source forks/mirrors are disabled in this build; use `rns://` sources. Hosting is intended to be explicitly started or opted into via autostart, not exposed accidentally.

## Related docs

- [Git over Reticulum — Repositories](rngit-repositories.md)
- [Reticulum user guide](reticulum.md)
- [Reticulum sidecar IPC](reticulum-sidecar-ipc.md)
- [License and credits](license.md)
