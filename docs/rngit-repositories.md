# Git over Reticulum — Repositories

The **Git → Repositories** page is the client side of [rngit](https://github.com/rettui-dev/rngit-rs), Git over Reticulum. It uses mesh-client's live Reticulum stack and active identity as the transport source, so no separate rngit CLI, Reticulum instance, or working `git` binary is required.

## Requirements

- Reticulum must be selected and its stack started (Connection → Start stack).
- A repository is addressed by the node's `git.repositories` destination hash plus group and repository name:

  ```text
  rns://NODE_HASH/GROUP/REPO
  ```

- Clones, bundles, and release artifacts can be large. Prefer a TCP/network path for big transfers; slow RF/LoRa links may time out.
- Nodes authorize writes and private reads by your **client identity hash**, shown in the page header with a copy button. Add that hash to the node's `.allowed` rules (or ask the node owner).

## Opening a repository

Paste a full `rns://NODE_HASH/GROUP/REPO` address and click **Open**.

- A bare node address (`rns://NODE_HASH`) is **not** a repository address. rngit has no node-wide repository directory request, so the page explains that you need to add `/GROUP/REPO`. Discovered-node rows offer **Save node** / **Forget node**; paste a full repository address to open one.
- Trailing slashes are normalized.

## Git hosting nodes

The **Git hosting nodes** card explains and lists nodes:

- **My hosted node** shows your own hosting destination, its hosted repository names, and a full `rns://NODE_HASH/GROUP/REPO` path for each repository. Click a path to open it, or use **Copy repository URL** to copy the complete address (a bare node hash cannot be opened in the Repositories page).
- Discovered/saved remote nodes show their name (or **Unnamed node**), the full destination hash (wrapped, not cut off), and **Save node / Forget node**. Remote nodes do not announce repository names; paste a full repository address to open one.
- Remote nodes do not advertise their hosted repository names. Use a node's group/repo, discover them elsewhere, or open a saved local copy.
- **Find nodes** listens for `git.repositories` announces for 30 seconds; **Stop discovery** cancels the wait.

## Local copies

Opening a remote repository lists advertised refs. Click **Clone local copy…**, choose a parent folder, and a bare `name.git` copy is created inside it. Local copies appear in the left column.

- **Update** fetches new commits/refs into an existing local copy.
- The folder-open button reveals the local copy; recently picked folders and exact paths restored from sidecar repository/hosting state are allowed.
- Local copies are read and browsed in-process; the app does not need a working `git` binary.

## Repository tabs

### Files

Browse history, a commit's message and changed files, the tree, and file contents. The commit list paginates; the file viewer shows text with a truncation notice for large files and a size notice for binary files. A branch/tag selector is populated from refs. This tab requires a local copy.

### Releases

Lists releases and displays one release's notes, signer, and artifacts.

- **Download & verify…** asks for a destination folder and an optional expected signer identity hash.
- When no signer is supplied, the manifest signature is checked and the actual signer is shown in the completed download result (along with the saved path); leave it empty to accept any verified signer for a first look.
- When a signer hash is supplied, a release signed by any other identity is refused.
- A valid signature only proves who made the files — verify the signer hash before trusting an artifact. Downloaded files are never executed by mesh-client.

### Work documents

View active, completed, and proposed work documents, including author, signature-verified badge, content, and comments. Create or propose a document, add comments, complete, activate, or delete documents using the active identity. There is no in-panel work-document edit form. Signature checks depend on the node returning the author's key; an unverified badge is shown when it cannot be confirmed.

### Admin

Repository administration actions on the node: **Create repository**, **Fork**, **Mirror**, **Sync**, **Delete ref**, and **Repository/Group rules** read and set (permission edits may be refused by stock nodes). Destructive actions require confirmation. `git clone rns://NODE_HASH/GROUP/REPO` can be copied for users who have the `git-remote-rns` helper installed.

## Jobs and logging

Clone, update, and release downloads run as sidecar jobs with phases and a cancel button where best-effort cancellation is available. The Repositories panel does not expose a push-job button. All failures are shown as human-readable messages; detailed diagnostics are logged to the DevTools console with `[RngitPanel]`, `[rngitStore]`, or sidecar prefixes.

## Related docs

- [Git over Reticulum — Hosting](rngit-hosting.md)
- [Reticulum user guide](reticulum.md)
- [Reticulum sidecar IPC](reticulum-sidecar-ipc.md)
