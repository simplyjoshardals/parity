import type { RecordRow } from "@parity/contracts";
import { RECORD_KIND_LABEL } from "../../lib/format/record-kind";
import { Icon } from "../icons/Icon";
import { DateTime } from "./DateTime";
import { Money } from "./Money";

// Records as a table from 768px and as statement cards below it (DESIGN.md 3.4). Both come from
// the same rows. CSS shows one and removes the other from the accessibility tree, so a screen
// reader meets each record once. There is no trail column and no row link yet: the trail arrives
// with T2.x and the record page with S2 (ADR 0008, ADR 0012).

export type RecordColumn = {
  readonly label: string;
  readonly align: "left" | "right";
  /** Lower-priority columns leave between 768 and 1239px. */
  readonly wideOnly?: boolean;
  /** The column's share of the table: first from 768px, then from 1240px. Each set adds up to 100. */
  readonly width: string;
};

export const RECORD_COLUMNS: readonly RecordColumn[] = [
  { label: "Date", align: "left", width: "w-[20%] min-[1240px]:w-[12%]" },
  { label: "Kind", align: "left", width: "w-[24%] min-[1240px]:w-[15%]" },
  { label: "Reference", align: "left", width: "w-[30%] min-[1240px]:w-[22%]" },
  { label: "Account", align: "left", wideOnly: true, width: "w-[17%]" },
  { label: "Amount", align: "right", width: "w-[26%] min-[1240px]:w-[17%]" },
  { label: "Net", align: "right", wideOnly: true, width: "w-[17%]" },
];

// Fixed widths, shared by the table and its skeleton, so the columns do not move when the rows
// arrive (DESIGN.md 5: the table skeleton uses real column widths).
export const TABLE_CLASS =
  "hidden w-full table-fixed border-separate border-spacing-0 text-table md:table";

export function RecordsColGroup() {
  return (
    <colgroup>
      {RECORD_COLUMNS.map((column) => (
        <col
          key={column.label}
          className={`${column.width} ${column.wideOnly ? "hidden min-[1240px]:table-column" : ""}`}
        />
      ))}
    </colgroup>
  );
}

// The closing bracket of a figure hangs, and a figure without one reserves its width (Money). A
// money column's header reserves it too, so the header ends where the decimals end. The bracket is
// one mono advance: 0.6em of Source Code Pro at text-table, 0.875rem, which is 0.525rem.
const BRACKET_RESERVE = "pr-[0.525rem]";

export const WIDE_ONLY = "hidden min-[1240px]:table-cell";
export const CELL = "h-11 border-b border-rule px-3 align-middle first:pl-0 last:pr-0";

export function columnClass(column: RecordColumn): string {
  return [column.align === "right" ? "text-right" : "text-left", column.wideOnly && WIDE_ONLY]
    .filter(Boolean)
    .join(" ");
}

export function RecordsTableHead() {
  return (
    <thead>
      <tr>
        {RECORD_COLUMNS.map((column) => (
          <th
            key={column.label}
            scope="col"
            className={`sticky top-0 z-10 h-10 border-b border-rule-strong bg-sheet px-3 text-caption uppercase text-muted first:pl-0 last:pr-0 ${columnClass(column)}`}
          >
            <span className={`inline-block ${column.align === "right" ? BRACKET_RESERVE : ""}`}>
              {column.label}
            </span>
          </th>
        ))}
      </tr>
    </thead>
  );
}

function VoidedMark() {
  return (
    <span className="flex items-center gap-1 text-small text-muted">
      <Icon name="void" size={16} weight="fill" />
      Voided
    </span>
  );
}

const struck = (voided: boolean) => (voided ? "line-through" : undefined);

function TableRow({ row }: { row: RecordRow }) {
  return (
    <tr>
      <td className={`${CELL} whitespace-nowrap font-mono`}>
        <DateTime value={row.occurredAt} stacked />
      </td>
      <td className={`${CELL} whitespace-nowrap`}>
        {RECORD_KIND_LABEL[row.kind]}
        {row.voided && <VoidedMark />}
      </td>
      <th scope="row" className={`${CELL} [overflow-wrap:anywhere] text-left font-normal`}>
        <span className={`block font-mono ${struck(row.voided) ?? ""}`}>
          {row.reference ?? row.externalId}
        </span>
        {/* Only when it adds something: an internal payment's id is often its reference. */}
        {row.reference && row.reference !== row.externalId && (
          <span className="block font-mono text-small text-muted">{row.externalId}</span>
        )}
      </th>
      <td className={`${CELL} ${WIDE_ONLY} [overflow-wrap:anywhere]`}>{row.accountName}</td>
      <td className={`${CELL} text-right`}>
        <span className={struck(row.voided)}>
          <Money value={row.amount} />
        </span>
      </td>
      <td className={`${CELL} text-right ${WIDE_ONLY}`}>
        <span className={struck(row.voided)}>
          <Money value={row.net} />
        </span>
      </td>
    </tr>
  );
}

function Card({ row }: { row: RecordRow }) {
  const netDiffers = row.net.minor !== row.amount.minor || row.net.currency !== row.amount.currency;
  return (
    <li className="border border-rule bg-sheet p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-body font-semibold">{RECORD_KIND_LABEL[row.kind]}</p>
          {row.voided && <VoidedMark />}
        </div>
        <span className={`shrink-0 ${struck(row.voided) ?? ""}`}>
          <Money value={row.amount} size="figure" />
        </span>
      </div>
      <p
        className={`mt-1 font-mono text-small [overflow-wrap:anywhere] ${struck(row.voided) ?? ""}`}
      >
        {row.reference ?? row.externalId}
      </p>
      <p className="mt-1 text-small text-muted">
        {row.accountName} · <DateTime value={row.occurredAt} muted />
      </p>
      {netDiffers && (
        <p className="mt-1 text-small text-muted">
          Net <Money value={row.net} />
        </p>
      )}
    </li>
  );
}

export function RecordsTable({ items }: { items: readonly RecordRow[] }) {
  return (
    <>
      <ul aria-label="Records" className="grid gap-2 md:hidden">
        {items.map((row) => (
          <Card key={row.id} row={row} />
        ))}
      </ul>
      <table className={TABLE_CLASS}>
        <caption className="sr-only">Records, newest first</caption>
        <RecordsColGroup />
        <RecordsTableHead />
        <tbody>
          {items.map((row) => (
            <TableRow key={row.id} row={row} />
          ))}
        </tbody>
      </table>
    </>
  );
}
