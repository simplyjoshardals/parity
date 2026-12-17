// The messages between the harness (parent) and its worker processes, validated on arrival at both
// ends. They cross a process boundary as JSON, so a type alone proves nothing: a worker that
// receives a malformed message reports it and stops instead of guessing.
import { z } from "zod";
import { LEGS, STRATEGY_NAMES } from "./types.js";

const wholeNumber = z.number().int().min(0);

export const parentMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("init"),
    workerIndex: wholeNumber,
    strategy: z.enum(STRATEGY_NAMES),
    leg: z.enum(LEGS),
    seed: wholeNumber,
    maxRetries: wholeNumber.max(20),
  }),
  z.object({ type: z.literal("round"), round: wholeNumber, attempts: wholeNumber }),
  z.object({ type: z.literal("shutdown") }),
]);
export type ParentMessage = z.infer<typeof parentMessageSchema>;

const roundStatsSchema = z.object({
  attempts: wholeNumber,
  matched: wholeNumber,
  alreadyMatched: wholeNumber,
  recordNotFound: wholeNumber,
  failed: z.object({
    deadlock: wholeNumber,
    serialization_failure: wholeNumber,
    unique_violation: wholeNumber,
    transaction_timeout: wholeNumber,
    pool_timeout: wholeNumber,
    unknown: wholeNumber,
  }),
  retries: z.object({ deadlock: wholeNumber, serialization_failure: wholeNumber }),
  latenciesMs: z.array(z.number().min(0)),
  unknownErrorSample: z.string().nullable(),
});

export const childMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), records: wholeNumber }),
  z.object({ type: z.literal("round_done"), round: wholeNumber, stats: roundStatsSchema }),
  z.object({ type: z.literal("fatal"), message: z.string() }),
]);
export type ChildMessage = z.infer<typeof childMessageSchema>;
