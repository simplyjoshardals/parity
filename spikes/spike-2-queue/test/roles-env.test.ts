import { describe, expect, it } from "vitest";
import {
  describeRoleUrlsError,
  parseRoleUrls,
  withSessionRole,
  type RoleUrlsError,
} from "../src/roles-env.js";

const base = "127.0.0.1:5432/recon_spike2";
const good = {
  SPIKE_2_OWNER_DATABASE_URL: `postgresql://recon_owner_login:secret-o@${base}`,
  SPIKE_2_API_DATABASE_URL: `postgresql://recon_api_login:secret-a@${base}`,
  SPIKE_2_WORKER_DATABASE_URL: `postgresql://recon_worker_login:secret-w@${base}`,
};

function failure(env: Record<string, string | undefined>): RoleUrlsError {
  const result = parseRoleUrls(env);
  if (result.ok) throw new Error("expected a failure");
  return result.error;
}

describe("parseRoleUrls", () => {
  it("accepts the three logins", () => {
    const result = parseRoleUrls(good);
    expect(result).toEqual({
      ok: true,
      value: {
        owner: good.SPIKE_2_OWNER_DATABASE_URL,
        api: good.SPIKE_2_API_DATABASE_URL,
        worker: good.SPIKE_2_WORKER_DATABASE_URL,
      },
    });
  });

  it("names the first missing role", () => {
    expect(failure({})).toEqual({ kind: "missing", role: "owner" });
    expect(failure({ ...good, SPIKE_2_API_DATABASE_URL: "  " })).toEqual({
      kind: "missing",
      role: "api",
    });
    expect(failure({ ...good, SPIKE_2_WORKER_DATABASE_URL: undefined })).toEqual({
      kind: "missing",
      role: "worker",
    });
  });

  it("refuses a database that is not recon_spike2", () => {
    const error = failure({
      ...good,
      SPIKE_2_API_DATABASE_URL: "postgresql://recon_api_login:x@127.0.0.1:5432/recon",
    });
    expect(error.kind).toBe("database_url");
    expect(error.role).toBe("api");
  });

  it("refuses a URL that is not a URL", () => {
    expect(failure({ ...good, SPIKE_2_OWNER_DATABASE_URL: "nope" }).kind).toBe("database_url");
  });

  it("refuses a variable that logs in as the wrong role (a superuser in the API slot)", () => {
    const error = failure({
      ...good,
      SPIKE_2_API_DATABASE_URL: `postgresql://postgres:x@${base}`,
    });
    expect(error).toEqual({ kind: "wrong_login", role: "api", found: "postgres" });
  });

  it("refuses the worker login in the owner slot", () => {
    const error = failure({
      ...good,
      SPIKE_2_OWNER_DATABASE_URL: `postgresql://recon_worker_login:x@${base}`,
    });
    expect(error.kind).toBe("wrong_login");
  });

  it("never puts a URL or a password in a message", () => {
    const errors = [
      failure({}),
      failure({ ...good, SPIKE_2_OWNER_DATABASE_URL: "nope" }),
      failure({ ...good, SPIKE_2_API_DATABASE_URL: `postgresql://postgres:secret-a@${base}` }),
    ];
    for (const error of errors) {
      const text = describeRoleUrlsError(error);
      expect(text).not.toMatch(/secret|postgresql:\/\//);
    }
  });
});

describe("withSessionRole", () => {
  it("adds an options parameter that sets the role on connect", () => {
    const url = withSessionRole(good.SPIKE_2_OWNER_DATABASE_URL, "recon_owner");
    expect(new URL(url).searchParams.get("options")).toBe("-c role=recon_owner");
    expect(new URL(url).username).toBe("recon_owner_login");
  });

  it("refuses a role name that is not a plain identifier", () => {
    expect(() => withSessionRole(good.SPIKE_2_OWNER_DATABASE_URL, "x; DROP")).toThrow();
    expect(() => withSessionRole(good.SPIKE_2_OWNER_DATABASE_URL, "")).toThrow();
    expect(() => withSessionRole(good.SPIKE_2_OWNER_DATABASE_URL, "Recon")).toThrow();
  });
});
