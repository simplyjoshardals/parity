// Named schema changes for the drift experiments (docs/prisma-drift.md). Each is applied to the
// scratch database only, by `pnpm db:suite --mutate <name>`, so nobody has to fight shell quoting.
// `probe` is a string that must appear in the db-kit SQL: a test uses it to notice when an object
// is renamed and the mutation would silently stop doing anything.

export type Mutation = {
  readonly description: string;
  readonly sql: string;
  readonly probe: string;
};

export const MUTATIONS: Readonly<Record<string, Mutation>> = {
  "drop-check": {
    description: "drop the CHECK constraint on user.role (0003)",
    sql: 'ALTER TABLE "user" DROP CONSTRAINT user_role_valid',
    probe: "user_role_valid",
  },
  "drop-partial-index": {
    description: "drop the partial unique index that allows one open exception per key (0008)",
    sql: "DROP INDEX exception_one_open_per_key",
    probe: "exception_one_open_per_key",
  },
  "drop-trigger": {
    description: "drop the trigger that makes audit_log append-only (0010)",
    sql: "DROP TRIGGER audit_log_no_update_delete ON audit_log",
    probe: "audit_log_no_update_delete",
  },
  "drop-generated-expression": {
    description: "turn match.difference_minor from a generated column into a plain column (0007)",
    sql: "ALTER TABLE match ALTER COLUMN difference_minor DROP EXPRESSION",
    probe: "difference_minor",
  },
  "drop-policy": {
    description: "drop the row level security policy that lets roles read source_record (0012)",
    sql: "DROP POLICY source_record_read ON source_record",
    probe: "source_record_read",
  },
  "disable-rls": {
    description: "switch row level security off on source_record (0012)",
    sql: "ALTER TABLE source_record DISABLE ROW LEVEL SECURITY",
    probe: "source_record ENABLE ROW LEVEL SECURITY",
  },
  "grant-extra": {
    description:
      "give the API login read access to import_batch_file, which must be write-only (0012)",
    sql: "GRANT SELECT ON import_batch_file TO recon_api",
    probe: "import_batch_file",
  },
  "revoke-grant": {
    description: "take away the API login's INSERT on import_batch_file (0012)",
    sql: "REVOKE INSERT ON import_batch_file FROM recon_api",
    probe: "import_batch_file",
  },
  "add-column": {
    description: "CONTROL: add an ordinary column, which Prisma should see",
    sql: "ALTER TABLE exception ADD COLUMN drift_probe text",
    probe: "CREATE TABLE exception",
  },
  "add-index": {
    description: "CONTROL: add an ordinary index, which Prisma should see",
    sql: "CREATE INDEX drift_probe_idx ON exception (priority)",
    probe: "priority",
  },
};
