/**
 * Limits `db:saveReticulumMessage` enforces. The handler refuses a row past any of them outright,
 * so inbound ingest reads the same numbers: mail the database can never store is confirmed to the
 * sidecar at once, instead of staying in its local propagation store waiting for a row.
 */

/** Longest `identity_id` or `sender_id` (string length) the handler stores. */
export const RETICULUM_MESSAGE_ID_MAX_CHARS = 128;

/** Longest `payload` (string length) the handler stores. */
export const RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS = 65_536;
