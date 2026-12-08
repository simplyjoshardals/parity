/**
 * Whether the developer-only routes under app/(dev) may be served. An allow-list on purpose: a
 * production build, or a NODE_ENV nobody set, gets a 404. Takes the value, not process.env, so
 * Next can inline it and the test can pass any string.
 */
export function devRoutesEnabled(nodeEnv: string | undefined): boolean {
  return nodeEnv === "development" || nodeEnv === "test";
}
