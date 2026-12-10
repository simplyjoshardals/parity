/**
 * The id this process uses in worker_heartbeat: the host name plus a short random suffix, new on
 * every start. A process id alone would not do: inside a container it is always 1, so every restart
 * would reuse the old row and keep a wrong `started_at`.
 * The database refuses a blank id, so a blank host name falls back to "worker".
 */
export function makeWorkerId(hostname: string, suffix: string): string {
  const host = hostname.trim() || "worker";
  return `${host}-${suffix}`;
}
