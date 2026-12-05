/** First-page node rows loaded from SQLite on cold identity hydrate (newest `last_heard` first). */
export const IDENTITY_HYDRATION_INITIAL_NODE_LIMIT = 2000;

/** Upper bound for optional `nodeLimit` on identity hydration IPC (matches renderer `MAX_MESH_ENTITY_CAP`). */
export const IDENTITY_HYDRATION_NODE_LIMIT_MAX = 100_000;
