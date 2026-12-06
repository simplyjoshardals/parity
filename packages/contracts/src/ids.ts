import { z } from "zod";

// Postgres accepts any 128-bit uuid. Zod's `z.uuid()` also demands the RFC version and variant bits,
// so it would reject a perfectly valid id that Postgres produced or that a seed script made up.
// `z.guid()` checks only the 8-4-4-4-12 hex shape, which is what the database guarantees.
export const IdSchema = z.guid();
