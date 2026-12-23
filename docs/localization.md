# Localization & Languages

Mesh-Client is designed to be accessible to mesh users worldwide. The application currently supports **16 languages** and uses static translation bundles to ensure full functionality even when offline.

---

## Supported Languages

The following languages are currently supported:

- **English** (Source of Truth)
- **Spanish** (Español)
- **Ukrainian** (Українська)
- **German** (Deutsch)
- **Chinese (Simplified)** (中文)
- **Portuguese (Brazilian)** (Português do Brasil)
- **French** (Français)
- **Italian** (Italiano)
- **Polish** (Polski)
- **Czech** (Čeština)
- **Japanese** (日本語)
- **Russian** (Русский)
- **Dutch** (Nederlands)
- **Korean** (한국어)
- **Turkish** (Türkçe)
- **Indonesian** (Bahasa Indonesia)

---

## Changing Languages

To change the interface language:

1. Locate the **globe icon** in the application header.
2. Click the icon to open the language selection dropdown.
3. Select your preferred language.

The application will immediately update the UI strings. Your language preference is saved to your local settings and will persist across app restarts.

A stored locale that is a supported code, or a regional/variant tag that maps to one (for example `es-MX` resolves to `es`, `pt-PT` to `pt-BR`, and `zh-CN` to `zh`), is used as that supported language in memory without rewriting the stored value. If the stored value is missing or cannot be normalized to a supported language, the app resolves and rewrites it at boot: an existing profile falls back to **English**, while a fresh database detects the system/browser language (from `navigator.languages`, falling back to English). At boot the resolved locale is written to local storage immediately and an asynchronous SQLite app-settings write is attempted to persist it; if that SQLite write fails, the error is logged (`mcL1615`) and the unrecognized value may remain in SQLite while the resolved locale still applies for the current session.

---

## Contributing Translations

Most translations in Mesh-Client are initially machine-generated offline with [Mozilla's Firefox Translations (Bergamot)](https://github.com/mozilla/firefox-translations-models) models. We rely on community contributions to improve translation quality and accuracy.

### Reporting an Error

If you find a mistranslation or an awkward phrasing:

1. Go to the [Mesh-Client Issues](https://github.com/Colorado-Mesh/mesh-client/issues) page.
2. Open a new [Translation Error](https://github.com/Colorado-Mesh/mesh-client/issues/new?assignees=&labels=translation&template=translation-error.md&title=Translation+Error) issue.
3. Provide the current text and your suggested correction.

### Adding a New Language

If you would like to help us add support for a new language:

1. Check existing issues to see if someone is already working on it.
2. Open a [Feature Request](https://github.com/Colorado-Mesh/mesh-client/issues/new?template=feature_request.md) specifically for the new language.
3. We will help you set up the initial locale files and guide you through the translation process.

---

## Offline Support

Translations are bundled as static JSON files within the application. Unlike many web apps, Mesh-Client **does not make network calls** to fetch translations at runtime. This ensures that the interface remains in your preferred language even when you are operating off-grid or in environments with no internet access.

---

## Maintainer workflow

For contributors changing UI text. English (`src/renderer/locales/en/translation.json`) is the source of truth; every other locale is filled from it. Always-on agent rules (no hardcoded UI English, `t()` / `i18n.t()`, exceptions, `check:i18n`) live in [`AGENTS.md` §4 — UI copy (i18n)](../AGENTS.md#ui-copy-i18n); this section is the detailed maintainer workflow.

### Adding strings

Add the key to `en/translation.json` and use `t('your.key')` in components. Then run `pnpm run generate:i18n-resources` so `t()` stays typed against the English key union. `pnpm run check:i18n` enforces that every call site resolves to an English key, that the generated key union is current, and **fails on unused English keys** (a key with no static `t()` call, registered dynamic prefix, quoted literal in `src/`, or `tabs.*` entry from `TAB_SLOT_IDS`). Runtime-composed keys still go through `tDynamic` / `asAppTranslationKey` in `src/renderer/lib/i18nKeys.ts`.

### Removing strings

Delete the key from `en/translation.json`, then run `pnpm run i18n:prune-unused -- --write` to drop it from every locale (or remove it by hand). `check:i18n` blocks orphaned English keys.

### Auto-translate

`pnpm run i18n:auto-translate` translates offline with Mozilla's Bergamot (Firefox Translations) WASM engine: no network calls at translate time, no API keys, and no rate limits. Existing translations are never overwritten.

**One-time setup:** `pnpm run setup:translation-packs` downloads the engine and the 15 `en→X` model packs (~400 MB, sha256-verified from the pinned manifest in `src/main/translation/translationManifest.ts`) into `.cache/translation-packs`. `pnpm run setup:dev` runs it, `pnpm run check:environment` reports whether the packs are present (optional check; a missing cache only warns), and the pre-commit `i18n:auto-translate` downloads anything missing on first use. Set `MESH_TRANSLATION_PACK_DIR` (absolute path) to keep the cache elsewhere. Packs need Node 24.15+ (zstd). `pnpm run clean:build:full` removes the packs and re-downloads them; `clean:build` only removes the small runtime bundle in `.cache/translation-runtime`.

| Mode                   | How to run                                                     | What it fills                                                                                                   |
| ---------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Default (pre-commit)   | `pnpm run i18n:auto-translate`                                 | Keys that are **new in English vs `HEAD`** and still missing from a locale                                      |
| Backfill               | `pnpm run i18n:auto-translate --all` or `I18N_TRANSLATE_ALL=1` | Every key missing from a locale                                                                                 |
| Audit                  | add `--audit` or `I18N_AUDIT=1`                                | Also retranslates keys whose locale value is still identical to English                                         |
| Limit to a key subtree | add `--prefix a.b,c.d` (or `--prefix=a.b`)                     | Only keys equal to, or nested under, a prefix (`modulePanel` matches `modulePanel.foo`, not `modulePanelExtra`) |
| Parallelism            | add `--jobs N` or `I18N_TRANSLATE_JOBS=N`                      | Locales translated in parallel (default `min(4, cpus − 1)`); each worker thread owns one WASM runtime           |

`--audit` skips values that are legitimately identical (brands / protocol loanwords via `hasTranslatableContent`), technical samples (MACs, hex digests, path/URI placeholders — not token pairs like `WiFi/HTTP`), and keep-English prefixes (radio region/modem/OLED codes, theme palette names, MeshCore network presets, routing-port identifiers). Locale JSON is written by a subprocess that stages beside the target file then renames, so a partial write cannot truncate an existing locale.

**Protected terms and the quality gate.** Brands, protocol tokens, and `Flood` / `Advert` terms are shielded from the engine (it would otherwise render `Flood Advert` as water-related advertising). Every output is then checked with the same rules `check:i18n` enforces (locale quality rules, `{{placeholder}}` parity, protected brands, whitespace / newline parity, and the hops and verbatim-key rules). These are per-value checks only: the gate never compares one key against another, so cross-key rules (for example `stopAutoLogin` must not duplicate `badgeAutoLogin`) are not applied, and you should run `pnpm run check:i18n` to validate them. An output that fails is **withheld, not written**: the run prints the key and reason and still exits 0, because `check:i18n` only warns about a missing key (English at runtime) but errors on a bad string. A withheld key is left as it was: missing (English at runtime), or, under `--audit`, still identical to English. Fill withheld keys by hand or with a coding agent, or retry them with the engine: `--all --prefix <key>` for a key left missing, `--audit --prefix <key>` for one left identical to English (plain `--prefix` only retries keys new in English vs `HEAD`). A key whose path cannot be written (invalid or unsafe) is reported and skipped without stopping the rest of the locale, and the run exits 1. Engine errors exit 1; a locale is saved as soon as it finishes and in-flight locales are checkpointed on Ctrl-C.

**Finding newer Mozilla models.** The pinned manifest does not update itself. `pnpm run check:translation-upstream` (also run by `pnpm run update`) compares each pin with the newest stable record set in Mozilla Remote Settings and lists packs that are behind (it ignores pre-release versions such as `3.0a1`). `-- --emit-manifest` prints candidate manifest entries for review; it never edits files. After updating the manifest run `pnpm run setup:translation-packs` to download and verify the new packs.

### Key and quality check

`pnpm run check:i18n` hard-fails on missing or unused English keys. It warns (but does not fail) on incomplete locale coverage, so translation rate limits don't block commits. `pnpm run check:i18n:branch` skips the unused-key pass and only checks keys new or changed vs `HEAD`.

CI does **not** run `check:i18n` as a standalone workflow step. Quality rules run via **pre-commit** and indirectly in CI through Vitest (`locale-quality.test.ts` runs it as a subprocess).

### Quality checks (selected categories)

`scripts/check-i18n-quality.mjs` enforces more than missing keys. Notable rule families:

- **Mojibake** — garbled encodings are rejected.
- **Dash placeholders** — any English value that is a single dash (such as `common.emDash` or `signalMeter.noData`) must match exactly.
- **Boot-sequence transport labels** and **RRC slash-command tokens** — kept verbatim; RRC room wording must avoid false friends.
- **Reticulum hub/stack** (`connectionPanel.reticulumInterfaces.*`, `reticulumStack*`, `reticulumPeers.*`) — “hub”, “stack”, “peer”, and “host” must not become unrelated words (pressure, colleague, chimney stack, etc.).
- **TX/RX Texas** — radio `TX`/`RX` must not become the US state (Teksas, Техас, 德克萨斯) on any key.
- **URI / token spacing** — `tcp://`, `Wi-Fi`, and `I2P` must stay contiguous (no CAT `tcp ://` / `Wi - Fi` / `I 2 P`).
- **Flood / advert / room / backbone** — gated by English meaning, not a handful of leaf names (routing Flood, mesh advert, MeshCore/RRC room, network backbone — not water, ads, hotels, or spines).
- **Routing-port identifiers** — `NodeInfo`, `Telemetry`, `NeighborInfo`, `DiscoveryFlood`, `RoomAdvert` must match English verbatim (matched on the English value, not camelCase leaf names).
- **gamesPanel** — resign is forfeit (not quitting a job); draw is a tie (not a sketch/lottery); challenge/threefold are chess terms.
- **Repeaters CLI danger confirm** (`repeatersPanel.cliDangerConfirmAction`) — confirm button must be translated and must not read like “delete” or other false friends.
- **`repeatersPanel.cliMultiHopHint`** — must describe **multi-hop** CLI and automatic **Ping** before the first command, not multi-tab UI wording.

Full rule set: `scripts/check-i18n-quality.mjs` and `scripts/check-i18n-quality.test.mjs`.

### Implementation notes

- **Framework:** i18next + react-i18next; static JSON bundles loaded at startup; `fallbackLng: 'en'`.
- **Locale files:** `src/renderer/locales/{en,es,uk,de,zh,pt-BR,fr,it,pl,cs,ja,ru,nl,ko,tr,id}/translation.json` — English is source of truth (`pnpm run check:i18n` reports key count).
- **Locale persistence:** `locale` key in `app_settings` SQLite table (canonical) and `mesh-client:appSettings` localStorage (fast startup read); restored in `main.tsx` (`finishRendererStorage`) and reconciled from SQLite on `LanguageSelector` mount.
- **Validation:** stored/DB locale values are validated against `SUPPORTED_LANGUAGES`; regional/variant tags are normalized to a supported code in memory without rewriting the stored value (`es-MX` → `es`, `pt-PT` → `pt-BR`, `zh-CN` → `zh`). A missing or unrecognized value cannot be normalized and is rewritten at boot — **English** on an existing database, or the detected OS/browser language (`navigator.languages`, English fallback) on a fresh database — with the resolved locale written to local storage and an asynchronous SQLite write attempted (a failed write is logged and may leave the unrecognized value in SQLite). A `locale` present only in the SQLite `app_settings` row while the hydrated renderer preference map omits `locale` (for example `ko-KR`) is not restored at boot, so boot treats locale as missing and writes the fallback; the language selector's SQLite reconcile accepts only exact supported codes and does not normalize such regional tags.
- **Reduce motion / 24-hour time:** `reduceMotion` and `use24HourTime` share the same `app_settings` / localStorage bundle (**App → Appearance**, [`AppPanel.tsx`](../src/renderer/components/AppPanel.tsx); `timeFormatStore`, `formatDisplayTime`). Behavior is documented in [accessibility-checklist.md](accessibility-checklist.md).
- **Unused keys:** `scripts/i18n-unused-keys.mjs` implements unused-key detection.
- **Language selector:** `src/renderer/components/LanguageSelector.tsx` — globe-icon dropdown in the header; calls `i18n.changeLanguage()` + `mergeAppSetting('locale', ...)` + `electronAPI.appSettings.set('locale', ...)`.
