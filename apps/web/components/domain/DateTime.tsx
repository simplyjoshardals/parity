import { formatWat, formatWatLong, WAT_LABEL } from "../../lib/format/date";

/** DESIGN.md section 4.2: the date in ink, the time and zone muted, always WAT. */
export function DateTime({
  value,
  stacked = false,
  muted = false,
}: {
  value: string;
  stacked?: boolean;
  /** For a line that is secondary as a whole, such as a card's: the date is muted as well. */
  muted?: boolean;
}) {
  const parts = formatWat(value);
  if (!parts) {
    return (
      <span title="This is not a valid date and time." className="text-muted">
        Invalid date
      </span>
    );
  }

  const line = stacked ? "block" : "";
  return (
    <time dateTime={value} title={formatWatLong(value) ?? undefined}>
      <span className={`${line} ${muted ? "text-muted" : "text-ink"}`}>{parts.date}</span>{" "}
      <span className={`${line} text-muted`}>
        {parts.time} {WAT_LABEL}
      </span>
    </time>
  );
}
