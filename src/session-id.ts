// ABOUTME: Validates the v2 Session wire ID in the dependency-free server and browser SDKs.
// A TypeID encodes a UUID MSB first. Characters 11 and 14 contain the UUIDv7 and RFC variant bits.
const sessionId =
  /^s_[0-7][0-9a-hjkmnp-tv-z]{9}[ef][0-9a-hjkmnp-tv-z]{2}[89abrstv][0-9a-hjkmnp-tv-z]{12}$/;

export function isNativeSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length === 28 && sessionId.test(value);
}
