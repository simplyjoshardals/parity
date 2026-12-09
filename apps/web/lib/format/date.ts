// DESIGN.md section 4.2: every time is shown in WAT (Africa/Lagos) with the zone named. The label
// is a constant because Intl may name the zone "GMT+1".

export const WAT_LABEL = "WAT";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Numeric parts, with the month names written out above: en-GB spells September "Sept".
const wat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export type WatParts = { readonly date: string; readonly time: string };

/** `03 Nov 2026` and `14:20` for an ISO instant, or null when it is not a real instant. */
export function formatWat(iso: string): WatParts | null {
  const instant = Date.parse(iso);
  if (Number.isNaN(instant)) return null;

  // Date.parse accepts 30 February and returns 2 March, so the calendar day is checked on its own.
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) ?? [];
  if (!y || !m || !d) return null;
  if (Number(d) > new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate()) return null;

  const parts = wat.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  const month = MONTHS[Number(part("month")) - 1];
  const [day, year, hour, minute] = [part("day"), part("year"), part("hour"), part("minute")];
  if (!month || !day || !year || !hour || !minute) return null;

  return { date: `${day} ${month} ${year}`, time: `${hour}:${minute}` };
}

/** `03 Nov 2026, 14:20 WAT`, or null. */
export function formatWatLong(iso: string): string | null {
  const parts = formatWat(iso);
  return parts && `${parts.date}, ${parts.time} ${WAT_LABEL}`;
}
