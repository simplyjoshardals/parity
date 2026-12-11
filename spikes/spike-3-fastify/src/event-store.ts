// Spike 3A (scenario 2): a stand-in for the `provider_event` table. The real one arrives with
// Spike 2 and T8.3, where the dedupe key becomes a unique index and `insertIfNew` becomes
// `INSERT ... ON CONFLICT DO NOTHING` inside the transaction that also enqueues the job.

export type StoredWebhookEvent = {
  readonly dedupeKey: string;
  readonly rawBody: Buffer;
  readonly receivedAt: Date;
};

export type InsertResult = "inserted" | "duplicate";

export type WebhookEventStore = {
  insertIfNew(event: StoredWebhookEvent): Promise<InsertResult>;
};

export type InMemoryEventStore = WebhookEventStore & {
  readonly events: () => readonly StoredWebhookEvent[];
};

export function createInMemoryEventStore(): InMemoryEventStore {
  const byKey = new Map<string, StoredWebhookEvent>();
  return {
    // No `await` between the check and the insert, so two deliveries handled at the same moment
    // cannot both pass the check. A database needs a unique index to give the same guarantee.
    insertIfNew: async (event) => {
      if (byKey.has(event.dedupeKey)) return "duplicate";
      byKey.set(event.dedupeKey, event);
      return "inserted";
    },
    events: () => [...byKey.values()],
  };
}
