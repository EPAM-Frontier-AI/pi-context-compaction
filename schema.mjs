// Every session entry this plugin writes carries `schemaVersion`, so a reader can tell which shape it is looking at.
// Bump it when an entry's meaning or fields change incompatibly.
export const SCHEMA_VERSION = 1;
export const stamp = (data = {}) => ({ schemaVersion: SCHEMA_VERSION, ...data });
