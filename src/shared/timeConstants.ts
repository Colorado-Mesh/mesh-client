/** Time duration constants in milliseconds (main + renderer). */
export const MS_PER_SECOND = 1_000;
export const MS_PER_MINUTE = 60 * MS_PER_SECOND;

/** GitHub Releases API fetch abort (matches other main-process AbortSignal.timeout usage). */
export const GITHUB_RELEASES_FETCH_TIMEOUT_MS = 10 * MS_PER_SECOND;

/** Signed update manifest/signature fetch timeout (same GitHub CDN path as updater downloads). */
export const UPDATE_MANIFEST_FETCH_TIMEOUT_MS = 15 * MS_PER_SECOND;

/** Portable release zip download: abort after this long with no received bytes. */
export const UPDATE_PORTABLE_DOWNLOAD_IDLE_TIMEOUT_MS = 1 * MS_PER_MINUTE;

/** Portable release zip download: hard overall ceiling across the whole transfer. */
export const UPDATE_PORTABLE_DOWNLOAD_MAX_DURATION_MS = 60 * MS_PER_MINUTE;

/** Tolerate small clock skew when checking a signed manifest's issuedAt timestamp. */
export const UPDATE_MANIFEST_CLOCK_SKEW_MS = 5 * MS_PER_MINUTE;

/**
 * Compact chat: merged consecutive bubbles from the same sender show a muted timestamp when the gap
 * from the previous message is at least this long (same calendar day; day separators still break groups).
 */
export const CHAT_COMPACT_CONTINUATION_TIME_GAP_MS = 5 * MS_PER_MINUTE;

export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
export const MS_PER_DAY = 24 * MS_PER_HOUR;

/** Ignore seeding the live receipt clock from stored values farther ahead than this (chat load). */
export const CHAT_RECEIPT_SEED_MAX_LEAD_MS = MS_PER_DAY;

/**
 * Main-process renderer memory auto sample cadence (runs whether or not the window is
 * backgrounded). 15 minutes captures pre-OOM ramps while 500 persisted rows retain >5 days.
 * Jittered ±20% by the sampler so machines do not align.
 */
export const RENDERER_MEMORY_AUTO_SAMPLE_INTERVAL_MS = 15 * MS_PER_MINUTE;

/**
 * Break Support sparkline segments when consecutive samples are farther apart than this.
 * Kept at 4 hours so historical 2-hour samples persisted by earlier releases still render
 * as continuous segments alongside the 15-minute auto-sampler.
 */
export const RENDERER_MEMORY_CHART_GAP_MS = 4 * MS_PER_HOUR;

/** Service announcements feed: fetch abort, first check after launch, and periodic re-check. */
export const SERVICE_ANNOUNCEMENT_FETCH_TIMEOUT_MS = 10 * MS_PER_SECOND;
export const SERVICE_ANNOUNCEMENT_STARTUP_DELAY_MS = 10 * MS_PER_SECOND;
export const SERVICE_ANNOUNCEMENT_CHECK_INTERVAL_MS = 6 * MS_PER_HOUR;

/** Non-leap year (365 days). Coarse duration only; not for calendar-accurate multi-year intervals. */
export const MS_PER_YEAR = 365 * MS_PER_DAY;
