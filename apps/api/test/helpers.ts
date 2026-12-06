import { Writable } from "node:stream";

export type LogLine = Record<string, unknown>;

/** A log destination that keeps every JSON line Pino writes, so a test can read them back. */
export function captureLogs(): { readonly stream: Writable; readonly lines: () => LogLine[] } {
  const raw: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      raw.push(chunk.toString());
      done();
    },
  });
  return {
    stream,
    lines: () =>
      raw
        .join("")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as LogLine),
  };
}
