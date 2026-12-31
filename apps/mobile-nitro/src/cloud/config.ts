// Not Codex runs no relay or sign-in service. The reserved `.invalid` domain never resolves, so a
// build stays offline until these name real services. The key encodes the host `clerk.invalid`.
export const CLERK_PUBLISHABLE_KEY = "pk_live_Y2xlcmsuaW52YWxpZCQ=";
export const CLERK_RELAY_JWT_TEMPLATE = "notcodex-relay";
export const RELAY_URL = "https://relay.invalid";
