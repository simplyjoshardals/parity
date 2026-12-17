// A small seeded random number generator (mulberry32), so a run can be repeated with --seed.
// Only the picks repeat: how the processes interleave is up to the operating system and Postgres.

export type Rng = () => number;

/** Returns numbers in [0, 1). The same seed always gives the same sequence. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mixes small integers (seed, worker, round) into one 32-bit seed. */
export function deriveSeed(...parts: readonly number[]): number {
  let hash = 0x811c9dc5;
  for (const part of parts) {
    hash ^= part >>> 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export const MAX_SET_SIZE = 4;

/**
 * Picks 1 to MAX_SET_SIZE distinct ids, in random order (the order matters: the unordered control
 * locks in exactly this order). Never returns more ids than the pool has.
 */
export function pickRecordSet(ids: readonly string[], rng: Rng): string[] {
  const size = Math.min(1 + Math.floor(rng() * MAX_SET_SIZE), ids.length);
  const chosen = new Set<number>();
  while (chosen.size < size) chosen.add(Math.floor(rng() * ids.length));
  const picked: string[] = [];
  for (const index of chosen) {
    const id = ids[index];
    if (id !== undefined) picked.push(id);
  }
  // A Set keeps insertion order, which is already random.
  return picked;
}
