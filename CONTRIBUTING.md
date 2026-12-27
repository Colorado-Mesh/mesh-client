# Contributing to Mesh Client

Thank you for your interest in contributing.

| Topic                                                       | Document                                                                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| First-run setup (humans and AIs), then full env docs        | [First run](docs/development-environment.md#first-run-humans-and-ais) · [development-environment.md](docs/development-environment.md) |
| Code style, testing, architecture, security (AI assistants) | [AGENTS.md](AGENTS.md) (includes Fresh clone checklist)                                                                               |
| Protocol additions (RF mesh only)                           | [Protocol scope](#protocol-scope)                                                                                                     |
| PR flow and contribution expectations                       | [CONTRIBUTING.md](CONTRIBUTING.md#pr-process)                                                                                         |

## Code style & standards

- **Prettier:** Semi always, single quotes, trailing commas, print width 100, tab 2, LF.
- **TypeScript:** Strict; avoid `any`; prefer `unknown` + guards; export types; prefer interfaces over type aliases.
- **React:** Function components only; `exhaustive-deps` is errors; `?.` in JSX; **every interactive control needs `aria-label`**.
- **Colors:** Use Tailwind CSS utility classes (e.g., `text-green-400`, `bg-ink-800`; neutrals are the ink scale, see [`docs/style-guide.md`](docs/style-guide.md)). Custom theme colors via CSS custom properties from `styles.css` (`--color-brand-green`, `--color-deep-black`, etc.). Avoid inline hex colors in JSX. End users can also customize theme tokens (including message action colors) under **App → Appearance → Colors**.
- **Zustand:** Module-level defaults for stable refs; prefer `useStore(s => s.field)` over broad subscriptions; avoid subscribing to whole Maps when one id suffices; `persist` for localStorage, IPC from an effect for SQLite; extract time constants to `src/renderer/lib/timeConstants.ts` (e.g. `MS_PER_SECOND`).
- **Performance:** No hot-path O(n); lazy cleanup when collections grow large.

## Testing protocols

See [Test harness setup and local quality checks](docs/development-environment.md#4-test-harness-setup-and-local-quality-checks) for Vitest projects, pre-PR commands, and browser dev stub behavior.

- Renderer: jsdom (`src/renderer/**/*.test.{ts,tsx}`). Main (node project): `src/main/**/*.test.ts`, plus `src/shared/**`, `src/preload/**`, `src/architecture/**`, `scripts/**/*.test.mjs`, and `vitest.harness.test.ts` (see `vitest.config.mts`).
- **Reticulum sidecar (Rust):** when editing `reticulum-sidecar/**`, run `pnpm run reticulum:sidecar:clippy:full` before PR; CI enforces line coverage in `tests.yaml` when sidecar paths change (see [docs/development-environment.md](docs/development-environment.md#lint-and-coverage-sidecar)).
- Mock console before spying logged errors (e.g. `vi.spyOn(console, 'warn').mockImplementation(() => {})`; use `beforeEach` when shared).
- Update `src/main/index.contract.test.ts` when CSP, build config, IPC limits, or log filters change.
- Accessibility: vitest-axe in component tests; see **Accessibility / axe** in [AGENTS.md](AGENTS.md#5-testing).

## Testing expectations

Behavioral changes must ship with tests, and bug fixes should include a regression test that fails before the fix. Add tests to the matching Vitest project (or sidecar Cargo tests for Rust) and document new user-visible behavior as described in the PR process below. Run the relevant commands from [Test harness setup and local quality checks](docs/development-environment.md#4-test-harness-setup-and-local-quality-checks) before requesting review; CI runs the merge-base-related tests and the full coverage suite on protected branches.

Our automated checks include ESLint (zero warnings), strict TypeScript, Prettier, CodeQL security-extended, Semgrep (local pre-commit), ast-grep rules, Clippy, actionlint, yamllint, Vitest with coverage thresholds, and property-based parser fuzz tests using `fast-check` (`*.fuzz.test.ts`).

## Protocol scope

Mesh-Client focuses on **RF mesh** networking (LoRa and related radio meshes). Additional protocols are in scope when they support that kind of RF mesh path. Internet-only messaging is out of scope. Ham protocols are welcome under the same RF-mesh criteria; Mesh-Client is for everyone, everywhere, and is not gated or targeted specifically at people with a ham radio license. Protocols that already ship may still use internet transports _alongside_ RF. Product framing: [README — Why](README.md#why).

## PR process

1. Describe your changes and what you tested
2. Update docs if needed. **New user-facing pages** need all three: a README feature bullet (when the change is user-visible), a section or link in the matching top-level user guide under `docs/`, and a `mkdocs.yml` nav entry (plus `src/shared/docsSite.ts` when in-app doc links apply). Prefer editing an existing guide over adding a new top-level page. Developer notes go under `docs/development/` with a matching row in [`docs/development/index.md`](docs/development/index.md) (AGENTS.md §8 points agents there — do not duplicate the full table in AGENTS).
3. Run the checks you need before review — at minimum the [local quality checks](docs/development-environment.md#4-test-harness-setup-and-local-quality-checks) and what the [pre-commit hook](docs/development-environment.md#6-git-hooks-and-pre-commit-behavior) runs
4. Keep PR scope tight
5. Open the PR as a **draft** while you are still working, and mark it **Ready for review** when it is done. [`.github/CODEOWNERS`](.github/CODEOWNERS) then requests a review from the maintainers team, so marking it ready is the signal that it needs a look. A PR opened as ready requests them straight away.
6. A maintainer will review scope, correctness, tests, documentation, security impact, and repository conventions. Address feedback and keep required checks green before merge; maintainers merge changes through the protected `main` ruleset. See [GOVERNANCE.md](GOVERNANCE.md) for roles and decision-making, and [ROADMAP.md](ROADMAP.md) for project direction.

## Community & support

Discord is the primary community channel for help and development chat: https://discord.com/invite/McChKR5NpS. Use [GitHub Issues](https://github.com/Colorado-Mesh/mesh-client/issues) for actionable bug reports and feature requests (templates are provided), and [GitHub Discussions](https://github.com/Colorado-Mesh/mesh-client/discussions) for searchable, longer-form questions and proposals. Security reports must use the private channels in [SECURITY.md](SECURITY.md), never a public issue.

## AI-assisted contributions

Follow [AGENTS.md](AGENTS.md) for mesh-specific and security expectations, and this file for code style and testing conventions. Review every line of AI-generated code before merging. Do not accept AI-generated IPC or preload changes without understanding them (Electron IPC is a common weak spot). You may note briefly in the PR if you used an AI tool.

Do **not** duplicate AGENTS.md in always-on IDE rule files (`.cursor/rules`, Claude/Gemini project rules, User Rules). AGENTS.md is the single portable contract; IDE ignore files (`.cursorignore` / `.claudeignore` / `.geminiignore`) only wrap the globs in AGENTS §9.

---

By contributing, you agree to license your contributions under the [GPL-3.0-or-later License](LICENSE). Please sign off commits (`git commit -s`) to certify the [Developer Certificate of Origin](https://developercertificate.org/). CI checks every contributed non-merge commit and fails the PR if it lacks a valid `Signed-off-by` line; fix with `git commit --amend -s` or `git rebase --signoff <base>`. Automation must sign off too; bot-like author metadata is not an exemption.

Thank you for helping improve Mesh-Client!
