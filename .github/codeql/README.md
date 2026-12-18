# CodeQL configuration

## Faster advanced workflow and activation

[`.github/workflows/codeql.yaml`](../workflows/codeql.yaml) avoids rebuilding unchanged Swift code on
pull requests. Swift analysis runs whenever Swift source or a `Package.resolved`, the native AI
helpers under `native/ai`, the helper build script, or this analysis's own workflow or config
(`.github/workflows/codeql.yaml`, `.github/codeql/`, `scripts/*codeql*`) changes. The helper's
dependencies are Swift packages under `native/ai`, so pnpm manifests and other workflows do not
start the macOS build. Manual runs analyze Swift. `main` pushes, merge groups and weekly scans run
this workflow, and so analyze Swift, only when the repository Actions variable
`CODEQL_ADVANCED_ENABLED` is `true`. A failed or ambiguous PR path detector scans Swift.
It retains the six
languages currently scanned by default setup (Actions, C#, JavaScript/TypeScript, Python, Rust,
and Swift), the `security-extended` suite, the remote threat model, and the existing model-pack files.
It does not load the legacy query-exclusion config below or skip tests/scripts from analysis.

**Default setup remains the authoritative scanner until activation.** With the repository Actions
variable `CODEQL_ADVANCED_ENABLED` unset, the new workflow runs on PRs and manual dispatches with
`upload: never`, retaining per-language SARIF artifacts for seven days. Pushes, merge groups and
weekly scans start uploading only after the variable is set to `true`. This allows the replacement
to be validated without the conflicting uploads GitHub rejects while default setup is enabled.

Activation after the PR is merged:

1. Check all six advanced analysis jobs and their SARIF artifacts on the PR. Compare extracted Swift
   files and the embedded JavaScript model-pack loading with the existing default-setup run.
2. In **Settings → Advanced Security → CodeQL analysis**, switch to advanced setup and disable
   default setup. Keep the committed workflow; do not generate a second workflow.
3. Set the repository **Actions variable** `CODEQL_ADVANCED_ENABLED` to the exact string `true`.
   Never enable this upload switch while default setup is configured.
4. Dispatch **CodeQL (advanced)** on `main`. Verify all six analyses upload and process successfully
   in **Security → Code scanning** before treating the migration as active. Its push, PR,
   `merge_group` and weekly triggers now maintain coverage. Required ruleset checks are unchanged.

Rollback: remove the variable first, then re-enable default setup with the same six languages,
extended query suite and remote threat model. Confirm its verification run succeeds. Enabling
default setup can disable an existing advanced workflow; re-enable **CodeQL (advanced)** in Actions
only if artifact-only PR/manual validation is still wanted. With the variable absent, those runs
cannot upload. A merged workflow alone does not activate the CodeQL speedup; changing the repository
settings is a separate operational step.

GitHub references:

- [Switching to advanced setup](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/configure-code-scanning/configuring-advanced-setup-for-code-scanning)
- [Default setup blocks advanced uploads](https://docs.github.com/en/code-security/reference/code-scanning/troubleshoot-analysis-errors/results-different-than-expected)
- [Manual Swift builds](https://docs.github.com/en/code-security/tutorials/customize-code-scanning/prepare-code-for-analysis)
- [Embedded model packs also work with advanced setup](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/manage-your-configuration/edit-default-setup)

## C# (`native/ai/windows`)

C# must run on `windows-latest` with `build-mode: autobuild`. `native/ai/windows/MeshAi.csproj`
targets `net8.0-windows10.0.22621.0` and references `Microsoft.WindowsAppSDK`, so an Ubuntu
analysis cannot restore WinRT / Windows App SDK reference assemblies. `build-mode: none` on
Ubuntu leaves call-target and typed-expression metrics below CodeQL's quality thresholds (the
"Low C# analysis quality" advisory). The project sets `<RuntimeIdentifier>win-x64</RuntimeIdentifier>`
so `WindowsAppSDKSelfContained` builds under CodeQL autobuild (plain `dotnet build` without `-r`)
are not AnyCPU; packaging still passes `-r win-x64` / `win-arm64` from
`scripts/build-ai-helper.mjs`. Default setup cannot fix the Ubuntu quality issue: it uses a
repo-wide runner and only a per-language build mode, with no way to give C# its own Windows
runner. That is one more reason the advanced workflow is the long-term configuration. Empty
`AiLafToken` / `AiLafAttestation` assembly metadata during the CodeQL build is expected;
extraction does not need those secrets (same as non-secret builds in `ai-helper.yaml`).

## Swift (`native/ai/apple`)

Swift keeps the existing default-setup autobuild through the root `Package.swift`, which points at
`native/ai/apple/main.swift`. Production packaging continues using its existing optimized
`swiftc` + `lipo` two-architecture build (`scripts/build-ai-helper.mjs`).

The autobuild log shows it resolving and compiling the MLX helper package `native/ai/mlx`
(mlx-swift-lm, swift-huggingface and swift-transformers, resolved fresh on each run because the
package has no `Package.resolved`). That build is most of the Swift job, so the Swift cell has a
60-minute limit and every other language keeps 30 (see the timing note below).

Only unrelated PRs skip Swift. The PR files API handles additions, deletions and renames; no PR
checkout or dependency installation is needed for scope detection. A successful explicit `false`
is required to skip. Missing file counts and responses reaching the API's 3,000-file limit also
force Swift analysis. All other languages always scan, and protected events scan every language.

The embedded sanitizer pack currently targets `codeql/javascript-all >=2.25.0`; CLI 2.27.3 bundles
[`javascript-all` 2.10.4](https://github.com/github/codeql/blob/codeql-cli/v2.27.3/javascript/ql/lib/qlpack.yml).
That inherited mismatch prevents those barriers from applying under either setup. This PR leaves
the pack unchanged and does not claim active sanitizer models; correcting the range needs separate
validation because it changes scan results.

## Rust (`reticulum-sidecar`)

The sidecar's Ratspeak crates are path dependencies under the gitignored `.rsstack/`, which only
`scripts/clone-ratspeak-stack.sh` creates. Default setup cannot run that script, so Cargo cannot
load the sidecar and its `serde_json::json!` and `tracing` macros fail to expand. On `main` at
`98342088`, 35 of 102 Rust files extracted with errors
([run](https://github.com/Colorado-Mesh/mesh-client/actions/runs/41086597091)), and the CodeQL
status page reports it.

The advanced workflow clones the stack before analyzing Rust, and `paths-ignore: [.rsstack]` keeps
the cloned upstream crates out of the results while they still resolve the sidecar. The warning
clears only after the activation steps above, because default setup keeps uploading until then.

## Timing audit (2026-10-25)

These are observed baselines, not predictions for the replacement:

| Workflow/job                                                                                            | Observed time                                          | Finding / decision                                                                                                    |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| [CodeQL PR run](https://github.com/Colorado-Mesh/mesh-client/actions/runs/40205510217) / Swift          | 14m 21s job; 12m 44s autobuild                         | Main bottleneck; scope unchanged Swift out of unrelated PRs, retain full protected-event scans.                       |
| Same run / other languages                                                                              | Actions 44s; C# 87s; JS/TS 158s; Python 50s; Rust 149s | Retain every language and the extended suite.                                                                         |
| [CI Build](https://github.com/Colorado-Mesh/mesh-client/actions/runs/40206966613) / ESLint              | 4m 13s job; 3m 42s lint                                | Retain full type-aware lint; file-only caches can miss cross-file type changes.                                       |
| Same run / quality, typecheck, app build                                                                | 96s, 91s, 35s                                          | Already parallel; dependency setup costs about 20–25s per lane.                                                       |
| [Tests](https://github.com/Colorado-Mesh/mesh-client/actions/runs/40206966604) / renderer UI            | 4m 27s–5m 14s jobs; 3m 56s–4m 42s tests                | Increase three shards to four; retain full/related selection and merged coverage thresholds.                          |
| Same run / coverage merge                                                                               | 66s                                                    | Keep global threshold enforcement.                                                                                    |
| [Reticulum sidecar](https://github.com/Colorado-Mesh/mesh-client/actions/runs/40197636095) / full stack | 4m 31s–6m 44s                                          | Existing dependency caches; retain native host tests and optimized linking.                                           |
| [Daily E2E](https://github.com/Colorado-Mesh/mesh-client/actions/runs/40198406662)                      | Release preflight 24m 26s; three Electron jobs failed  | Preflight runs the comprehensive release gate. E2E failures need separate diagnosis; no checks removed to shorten it. |

A same-commit experiment found that direct `swiftc` compilation with a fresh module cache was
slower under CodeQL than default Swift autobuild (default job 6m 56s), despite a 2.85s ordinary
local compile. The direct build was removed. Swift extraction can include SDK modules, so ordinary
compiler speed is not a proxy for scanner speed.

The first hosted four-shard run passed all tests and merged coverage. Renderer UI jobs ranged
from 2m 49s to 4m 5s, compared with the baseline 4m 27s to 5m 14s. Compare future hosted job/step
timings on equivalent scopes. The extra shard trades one runner setup for less wall time; it is
not a claim of reduced total runner minutes. SARIF upload processing remains unverified until activation.

Swift timing after `native/ai/mlx` joined the build (#1408): in pull request runs from 2026-11-07
until 06:00 UTC on 2026-11-18, the Swift job ended 68 times. 11 passed, in 14m 29s to 29m 38s; 22
were cancelled at the 30-minute limit, 20 during autobuild and 2 during analysis; 35 were cancelled
earlier. In the slowest pass, autobuild took 27m 42s (about 7 minutes with no output, then package
resolution, then a 1,217 s `native/ai/mlx` build) and analysis 73s
([run](https://github.com/Colorado-Mesh/mesh-client/actions/runs/44182081091)). Hence the
Swift-only 60-minute limit.

## `js/insecure-temporary-file` (tests and scripts)

CodeQL flags `writeFile` / `writeFileSync` / similar to a **predictable** path under the OS temp directory (e.g. `path.join(os.tmpdir(), 'fake-sidecar')`). This commonly appears in Vitest fixtures and repeatedly fails PR Code Scanning.

**Fix (required):** create a unique directory first, then write inside it:

```ts
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-fixture-'));
const file = path.join(dir, 'stub');
fs.writeFileSync(file, '');
```

Do **not** rely on dismissals for new findings. Local/pre-commit guard: `pnpm run check:insecure-temp-files` (see AGENTS.md §3).

## `js/file-system-race` (stat/access check then path read/open)

CodeQL flags a path metadata check (`statSync`, `lstatSync`, or `accessSync`) followed by
opening or reading the **same path expression** in the same scope. The path can be replaced
between the metadata check and the read. Open once and inspect/read from that descriptor:

```ts
const fd = openSync(filePath, 'r');
try {
  const stat = fstatSync(fd);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('invalid file');
  return readFileSync(fd, 'utf8');
} finally {
  closeSync(fd);
}
```

For an optional file, handle `ENOENT` from `openSync`/`readFileSync` directly instead of
checking with `existsSync` first. Local/pre-commit guard: `pnpm run check:codeql-extensions`.

## `js/http-to-file-access` and `codeql-config.yml`

[`js/http-to-file-access`](https://codeql.github.com/codeql-query-help/javascript/js-http-to-file-access/) is a path-problem query whose sink is the **data argument** to `appendFile` / `writeFileSync` (a narrow source span), not the whole statement. GitHub’s `// codeql[query-id]` suppression logic matches alerts whose location is a **whole line** (`startcolumn`/`endcolumn` zero); it does **not** suppress these argument-level sinks, so inline comments do not clear the alert.

[`codeql-config.yml`](./codeql-config.yml) **excludes** `js/http-to-file-access` because our disk writes are sanitized log lines to a fixed path, not arbitrary remote-to-file backdoors.

**Important:** The active scanner does not load this legacy config. The new workflow also leaves it unused to preserve query coverage; follow the activation instructions above without adding this config. Existing false positives require individual review and justification in the Security / PR UI.

## Legacy `codeql-config.yml`

The retained config excludes `js/http-to-file-access`. The advanced workflow deliberately does not
load it: this migration preserves the existing default scanner's query coverage. Adopting query
exclusions would be a separate security-policy change.

## Embedded model pack (`extensions/`)

[Default setup](https://docs.github.com/en/code-security/code-scanning/managing-your-code-scanning-configuration/editing-your-configuration-of-default-setup#extending-codeql-coverage-with-codeql-model-packs-in-default-setup) loads **CodeQL model packs** from `.github/codeql/extensions/`.

This repo ships **`mesh-client-models`**: data extensions that mark `sanitizeForLogSink`, `sanitizeLogMessage`, `sanitizeForConsoleEcho`, and `sanitizeLogPayloadForDisk` as **barriers** where applicable. Main-process **terminal echo** uses `sanitizeForConsoleEcho`, which applies CodeQL’s built-in newline sanitizer pattern (empty replacement) before whitespace normalization (see [Log injection query help](https://codeql.github.com/codeql-query-help/javascript/js-log-injection/)).

**Log injection (`js/log-injection`):** `barrierModel` rows with kind **`log-injection`** attach to that query because the library defines `SanitizerFromModel` via `ModelOutput::barrierNode(_, "log-injection")` (see [`LogInjectionQuery.qll`](https://github.com/github/codeql/blob/main/javascript/ql/lib/semmle/javascript/security/dataflow/LogInjectionQuery.qll) on `github/codeql`).

**Network → file (`js/http-to-file-access`):** MaD barrier kinds must be valid **sink** kinds (for example **`file-content-store`** for file-body writes), not the query id. More importantly, [`HttpToFileAccessQuery.qll`](https://github.com/github/codeql/blob/main/javascript/ql/lib/semmle/javascript/security/dataflow/HttpToFileAccessQuery.qll) currently wires barriers only through the abstract `Sanitizer` class and does **not** include a `SanitizerFromModel` for any MaD kind; so **`barrierModel` cannot clear this query until upstream adds that hook** (or you rely on [`codeql-config.yml`](./codeql-config.yml) query filters under **advanced** setup). We still model `sanitizeLogPayloadForDisk` as a **`file-content-store`** barrier for correctness and forward compatibility.

Each pack directory includes **`qlpack.yml`** and a duplicate **`codeql-pack.yml`** so default setup resolves metadata reliably; `extensionTargets` must use a real semver range (not `*`), or GitHub may skip loading the pack.

Layout is enforced locally by `pnpm run check:codeql-extensions`. If alerts persist after changing imports or package name, adjust the first column of the `barrierModel` rows in [`extensions/mesh-client-models/models/log-sanitizer-barriers.yml`](./extensions/mesh-client-models/models/log-sanitizer-barriers.yml) to match how CodeQL labels the module (often `package.json` `name` or the relative `src/main/...` path).
