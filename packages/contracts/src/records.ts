import { z } from "zod";
import { IdSchema } from "./ids.ts";
import { MoneySchema } from "./money.ts";

// The record list item of BACKEND_CONTRACT.md section 3.3 and the trail of section 4.
// Response shapes: unknown fields are stripped, so an older web build survives a newer API.

export const RECORD_KINDS = [
  "internal_payment",
  "internal_refund",
  "provider_payment",
  "provider_refund",
  "provider_settlement",
  "bank_credit",
  "bank_debit",
] as const;
export const RecordKindSchema = z.enum(RECORD_KINDS);
export type RecordKind = z.infer<typeof RecordKindSchema>;

export const MATCH_LEGS = [
  "internal_to_provider",
  "payments_to_settlement",
  "settlement_to_bank",
] as const;
export const MatchLegSchema = z.enum(MATCH_LEGS);
export type MatchLeg = z.infer<typeof MatchLegSchema>;

/** Section 4.2, in the order the rules are evaluated. */
export const LINK_STATES = ["disputed", "matched", "pending", "broken", "unreached", "na"] as const;
export const LinkStateSchema = z.enum(LINK_STATES);
export type LinkState = z.infer<typeof LinkStateSchema>;

export const TrailLinkSchema = z.object({
  leg: MatchLegSchema,
  state: LinkStateSchema,
  /** Present when the leg's match has a difference. */
  difference: MoneySchema.optional(),
  matchId: IdSchema.optional(),
  exceptionId: IdSchema.optional(),
});

export const TrailSchema = z.object({
  /** 1 Order, 2 Charge, 3 Settlement, 4 Bank. Null for a bank debit, which has no place on the trail. */
  ownStage: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).nullable(),
  /** One accessible sentence, built by the server. */
  summary: z.string().min(1),
  /** One link per leg. The UI draws three, so the API always sends three. */
  links: z.array(TrailLinkSchema).length(3),
});

/**
 * A record's facts, without its trail. GET /records answers with these until the trail is derived
 * (T2.1 and T2.2); then the list item below takes over.
 */
export const RecordRowSchema = z.object({
  id: IdSchema,
  kind: RecordKindSchema,
  accountId: IdSchema,
  accountName: z.string(),
  /** The merchant reference used for matching. Not every record has one. */
  reference: z.string().nullable(),
  externalId: z.string().min(1),
  amount: MoneySchema,
  net: MoneySchema,
  /** ISO 8601 in UTC with a trailing Z. The UI converts to WAT for display. */
  occurredAt: z.iso.datetime(),
  /** The settlement or bank value date, when there is one. */
  valueDate: z.iso.date().nullable(),
  voided: z.boolean(),
});

/** The full list item of BACKEND_CONTRACT.md section 3.3: the row plus its trail. */
export const RecordListItemSchema = RecordRowSchema.extend({ trail: TrailSchema });

export type TrailLink = z.infer<typeof TrailLinkSchema>;
export type Trail = z.infer<typeof TrailSchema>;
export type RecordRow = z.infer<typeof RecordRowSchema>;
export type RecordListItem = z.infer<typeof RecordListItemSchema>;
