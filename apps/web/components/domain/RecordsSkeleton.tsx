import { SkeletonBar } from "../ui/Skeleton";
import {
  CELL,
  RECORD_COLUMNS,
  RecordsColGroup,
  RecordsTableHead,
  TABLE_CLASS,
  WIDE_ONLY,
  columnClass,
} from "./RecordsTable";

// The loading state: the real headers and the same row and card heights, with hairlines where the
// text will be, so nothing above the rows moves when they arrive (DESIGN.md 6.1).

const ROWS = 8;
const BARS = [
  "w-24", // date
  "w-24", // kind
  "w-32", // reference
  "w-28", // account
  "w-20", // amount
  "w-20", // net
];

export function RecordsSkeleton() {
  const rows = Array.from({ length: ROWS }, (_, index) => index);

  return (
    <div role="status">
      <span className="sr-only">Loading records.</span>
      <p aria-hidden="true" className="text-small">
        <SkeletonBar className="w-20" />
      </p>
      <div aria-hidden="true" className="mt-4">
        <ul className="grid gap-2 md:hidden">
          {rows.map((row) => (
            <li key={row} className="border border-rule bg-sheet p-4">
              <p className="text-body font-semibold">
                <SkeletonBar className="w-28" />
              </p>
              <p className="mt-1 font-mono text-small">
                <SkeletonBar className="w-40" />
              </p>
              <p className="mt-1 text-small">
                <SkeletonBar className="w-48" />
              </p>
            </li>
          ))}
        </ul>
        <table className={TABLE_CLASS}>
          <RecordsColGroup />
          <RecordsTableHead />
          <tbody>
            {rows.map((row) => (
              <tr key={row}>
                {RECORD_COLUMNS.map((column, index) => (
                  <td
                    key={column.label}
                    className={`${CELL} ${column.wideOnly ? WIDE_ONLY : ""} ${columnClass(column)}`}
                  >
                    <SkeletonBar className={BARS[index]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
