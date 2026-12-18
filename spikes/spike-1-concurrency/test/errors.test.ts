import { describe, expect, it } from "vitest";
import {
  OptimisticConflictError,
  classifyAttemptError,
  describeError,
  isRetryable,
  redactSecrets,
} from "../src/errors.js";

/** The shape Prisma 7 + adapter-pg gives a failed raw query (see packages/db/src/database-env.ts). */
const rawFailure = (originalCode: string): object => ({
  code: "P2010",
  meta: { driverAdapterError: { cause: { kind: "postgres", originalCode } } },
});

describe("classifyAttemptError", () => {
  it.each([
    ["a deadlock from a raw query", rawFailure("40P01"), "deadlock"],
    ["a bare Postgres deadlock code", { code: "40P01" }, "deadlock"],
    ["a serialization failure", rawFailure("40001"), "serialization_failure"],
    ["Prisma's write conflict or deadlock code", { code: "P2034" }, "serialization_failure"],
    ["a unique violation from a raw query", rawFailure("23505"), "unique_violation"],
    ["a unique violation from a model query", { code: "P2002" }, "unique_violation"],
    ["a closed or timed out transaction", { code: "P2028" }, "transaction_timeout"],
    ["a pool timeout", { code: "P2024" }, "pool_timeout"],
    ["an unrelated Postgres error", rawFailure("23503"), "unknown"],
  ])("%s", (_label, error, kind) => {
    expect(classifyAttemptError(error)).toBe(kind);
  });

  it("reads the code of a bare DriverAdapterError, the shape of a failure raised at COMMIT", () => {
    // Copied from a real SERIALIZABLE abort on Prisma 7.10.1 (own properties: stack, message, name,
    // cause). There is no `code` and no `meta`; everything is on `cause`.
    const atCommit = Object.assign(new Error("TransactionWriteConflict"), {
      name: "DriverAdapterError",
      cause: {
        originalCode: "40001",
        originalMessage:
          "could not serialize access due to read/write dependencies among transactions",
        kind: "TransactionWriteConflict",
      },
    });
    expect(classifyAttemptError(atCommit)).toBe("serialization_failure");
    const deadlockAtCommit = Object.assign(new Error("x"), {
      name: "DriverAdapterError",
      cause: { originalCode: "40P01", kind: "postgres" },
    });
    expect(classifyAttemptError(deadlockAtCommit)).toBe("deadlock");
  });

  it("treats strategy 2's version conflict as a serialization failure, which is retried", () => {
    const error = new OptimisticConflictError();
    expect(classifyAttemptError(error)).toBe("serialization_failure");
    expect(isRetryable(classifyAttemptError(error))).toBe(true);
  });

  it("lets a precise Postgres code win over Prisma's catch-all P2034", () => {
    expect(classifyAttemptError({ code: "P2034", meta: { code: "40P01" } })).toBe("deadlock");
  });

  it("reads the code from a wrapped cause", () => {
    expect(classifyAttemptError(new Error("outer", { cause: { code: "40P01" } }))).toBe("deadlock");
  });

  it.each([null, undefined, 42, "boom", new Error("plain"), {}, []])(
    "never throws and says unknown for %j",
    (error) => {
      expect(classifyAttemptError(error)).toBe("unknown");
    },
  );

  it("survives a cause that points back at itself", () => {
    const loop: { cause?: unknown } = {};
    loop.cause = loop;
    expect(classifyAttemptError(loop)).toBe("unknown");
  });
});

describe("isRetryable", () => {
  it("retries only what a second try can fix", () => {
    expect(isRetryable("deadlock")).toBe(true);
    expect(isRetryable("serialization_failure")).toBe(true);
    for (const kind of [
      "unique_violation",
      "transaction_timeout",
      "pool_timeout",
      "unknown",
    ] as const) {
      expect(isRetryable(kind)).toBe(false);
    }
  });
});

describe("redaction", () => {
  it("masks a password inside a connection string", () => {
    expect(redactSecrets("failed: postgresql://u:hunter2@host:5432/db")).toBe(
      "failed: postgresql://u:***@host:5432/db",
    );
  });

  it("describeError gives one short line without credentials", () => {
    const line = describeError(new Error("bad\n  postgresql://u:hunter2@h/db\n  thing"));
    expect(line).not.toContain("hunter2");
    expect(line).not.toContain("\n");
    expect(describeError(7)).toBe("no message");
  });
});
