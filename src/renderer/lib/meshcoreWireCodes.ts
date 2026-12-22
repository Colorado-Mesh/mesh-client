/** meshcore.js ResponseCodes */
export const MC_RESP_OK = 0;
export const MC_RESP_ERR = 1;
export const MC_RESP_SENT = 6;
export const MC_RESP_NO_MORE_MESSAGES = 10;
/** Companion v11+: persisted default flood scope reply (name + key, or empty). */
export const MC_RESP_DEFAULT_FLOOD_SCOPE = 28;
/** Companion v14+: reply to {@link MC_CMD_RUN_CLI_COMMAND} (not decoded by meshcore.js). */
export const MC_RESP_CLI_REPLY = 29;

/** meshcore.js PushCodes */
export const MC_PUSH_LOGIN_SUCCESS = 0x85;
export const MC_PUSH_LOGIN_FAIL = 0x86;
export const MC_PUSH_STATUS_RESPONSE = 0x87;
export const MC_PUSH_TELEMETRY_RESPONSE = 0x8b;
export const MC_PUSH_BINARY_RESPONSE = 0x8c;
/** Companion: contact removed from radio (e.g. overwrite-oldest). */
export const MC_PUSH_CONTACT_DELETED = 0x8f;
/** Companion: on-device contact storage is full. */
export const MC_PUSH_CONTACTS_FULL = 0x90;

/** meshcore.js CommandCodes */
export const MC_CMD_SEND_TXT_MSG = 2;
export const MC_CMD_SEND_LOGIN = 26;
export const MC_CMD_SEND_STATUS_REQ = 27;
export const MC_CMD_LOGOUT = 29;
export const MC_CMD_SEND_TELEMETRY_REQ = 39;
export const MC_CMD_SEND_BINARY_REQ = 50;
/** Companion: anonymous RF request to a contact pubkey (regions / owner / basic). */
export const MC_CMD_SEND_ANON_REQ = 57;
/** Companion v11+: get/set the radio's persisted default flood scope (used by flood adverts). */
export const MC_CMD_SET_DEFAULT_FLOOD_SCOPE = 63;
export const MC_CMD_GET_DEFAULT_FLOOD_SCOPE = 64;
/** Companion v14+: run a local companion CLI command. */
export const MC_CMD_RUN_CLI_COMMAND = 66;

/** ANON_REQ subtypes for {@link MC_CMD_SEND_ANON_REQ} (repeater firmware). */
export const MC_ANON_REQ_TYPE_REGIONS = 0x01;
export const MC_ANON_REQ_TYPE_OWNER = 0x02;
/** Remote clock + feature flags (bridge / forwarding disabled). */
export const MC_ANON_REQ_TYPE_BASIC = 0x03;
