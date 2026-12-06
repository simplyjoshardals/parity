import { z } from "zod";
import { ErrorCodeSchema } from "./errors.js";

// Problem details (RFC 9457), the shape of BACKEND_CONTRACT.md section 1.1.
// Human text lives in `detail`, but the UI branches on `code` only.

export const FieldErrorSchema = z.object({
  /** Where the problem is: `items[1].recordId`. */
  path: z.string(),
  code: z.string(),
  message: z.string(),
});

export const ProblemSchema = z.object({
  type: z.url(),
  title: z.string().min(1),
  status: z.number().int().min(400).max(599),
  code: ErrorCodeSchema,
  detail: z.string(),
  correlationId: z.string().min(1),
  /** Present for validation failures and other field-level problems. */
  errors: z.array(FieldErrorSchema).optional(),
  /** The latest copy of the resource, on VERSION_CONFLICT. Null or absent otherwise. */
  current: z.unknown().optional(),
});

export type FieldError = z.infer<typeof FieldErrorSchema>;
export type Problem = z.infer<typeof ProblemSchema>;
