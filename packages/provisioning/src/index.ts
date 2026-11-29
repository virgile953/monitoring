/**
 * Reserved for shared provisioning contracts. The privileged provisioning worker lives in
 * apps/server/src/provisioner.ts so it can reuse the server's persistence layer without
 * creating a second copy of the database schema.
 */
export const PROVISIONING_PROTOCOL_VERSION = 1
