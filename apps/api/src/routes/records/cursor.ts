import type { RecordPosition } from "@parity/db";

// The cursor is opaque to the client: base64url of a small JSON object. It is NOT signed. A
// position grants no authority (it only says where to resume reading), and every value in it ends
// up as a bound SQL parameter. What matters is that a forged or damaged cursor is refused cleanly,
// so decoding validates every part instead of trusting it.

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/;
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function encodeCursor(position: RecordPosition): string {
  const json = JSON.stringify({ t: position.occurredAt, i: position.id });
  return Buffer.from(json, "utf8").toString("base64url");
}

/** A real calendar date and time, not just the right shape: 2026-02-30 and 25:00 are refused. */
function isRealTimestamp(text: string): boolean {
  if (!TIMESTAMP.test(text)) return false;
  const milliseconds = text.slice(0, 23) + "Z";
  const parsed = new Date(milliseconds);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === milliseconds;
}

/** The position inside a cursor, or null when the cursor is not one this API issued. */
export function decodeCursor(cursor: string): RecordPosition | null {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { t, i, ...extra } = value as Record<string, unknown>;
  if (Object.keys(extra).length > 0) return null;
  if (typeof t !== "string" || typeof i !== "string") return null;
  if (!isRealTimestamp(t) || !GUID.test(i)) return null;

  const position: RecordPosition = { occurredAt: t, id: i.toLowerCase() };
  // Only the exact text this API produces is accepted: a different base64 spelling of the same
  // position, extra whitespace or a changed case is refused.
  return encodeCursor(position) === cursor ? position : null;
}
