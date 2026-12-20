import { describe, expect, it } from "vitest";
import {
  PGBOSS_TABLE_GRANTS,
  PERMISSION_DENIED,
  buildGrantStatements,
  sqlStateOf,
} from "../src/privileges.js";

describe("buildGrantStatements", () => {
  const statements = buildGrantStatements();

  it("starts with USAGE on the schema, for both runtime roles", () => {
    expect(statements[0]).toBe("GRANT USAGE ON SCHEMA pgboss TO recon_api, recon_worker");
  });

  it("writes one statement per grant, plus the USAGE line", () => {
    expect(statements).toHaveLength(PGBOSS_TABLE_GRANTS.length + 1);
  });

  it("grants data privileges only: no CREATE, TRUNCATE, ALL, PUBLIC or grant option", () => {
    for (const statement of statements.slice(1)) {
      expect(statement).toMatch(
        /^GRANT (SELECT|INSERT|UPDATE|DELETE)(, (SELECT|INSERT|UPDATE|DELETE))* ON /,
      );
      expect(statement).not.toMatch(/PUBLIC|ALL|CREATE|TRUNCATE|GRANT OPTION/);
    }
    expect(statements[0]).not.toMatch(/CREATE/);
  });

  it("qualifies every table with the pgboss schema and names one runtime role", () => {
    for (const statement of statements.slice(1)) {
      const match = /^GRANT .+ ON (.+) TO (recon_api|recon_worker)$/.exec(statement);
      expect(match).not.toBeNull();
      for (const table of (match?.[1] ?? "").split(", "))
        expect(table).toMatch(/^pgboss\.[a-z_]+$/);
    }
  });

  it("gives the API no UPDATE or DELETE on the job tables (it only inserts)", () => {
    const api = PGBOSS_TABLE_GRANTS.filter((grant) => grant.role === "recon_api");
    for (const grant of api) {
      if (grant.tables.includes("job_common")) {
        expect(grant.privileges).not.toContain("UPDATE");
        expect(grant.privileges).not.toContain("DELETE");
      }
    }
  });
});

describe("sqlStateOf", () => {
  it("reads the SQLSTATE from a Prisma raw-query error", () => {
    const error = { code: "P2010", meta: { driverAdapterError: { cause: { code: "42501" } } } };
    expect(sqlStateOf(error)).toBe(PERMISSION_DENIED);
  });

  it("returns null for anything else", () => {
    expect(sqlStateOf(null)).toBeNull();
    expect(sqlStateOf("x")).toBeNull();
    expect(sqlStateOf(new Error("boom"))).toBeNull();
    expect(sqlStateOf({ meta: { driverAdapterError: {} } })).toBeNull();
    expect(sqlStateOf({ meta: { driverAdapterError: { cause: { code: 42501 } } } })).toBeNull();
  });
});
