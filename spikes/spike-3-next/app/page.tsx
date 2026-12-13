import { headers } from "next/headers";
import { loadMe } from "../lib/me";
import { viewOf } from "../lib/view";

// Spike 3D (T0b.4), scenario 5: a server component forwards the browser's `cookie` header to
// `GET /api/v1/me` and draws the answer. It never redirects and never decides anything: if the page says
// "rejected", the API said it. `headers()` already makes the page dynamic; the export says so out loud.
export const dynamic = "force-dynamic";

export default async function Page() {
  const incoming = await headers();
  // The raw header, not `cookies().toString()`, which re-encodes values (apps/web does the same, ADR 0011).
  const state = await loadMe(process.env["API_INTERNAL_URL"], incoming.get("cookie"));
  const view = viewOf(state);

  return (
    <main>
      <h1>Spike 3D: one origin, Next forwards the cookie</h1>
      <section
        id="me-result"
        data-kind={state.kind}
        data-status={view.status}
        data-code={view.code}
        data-name={view.name}
        data-email={view.email}
        data-role={view.role}
        data-reason={view.reason}
        aria-live="polite"
      >
        <p>{view.text}</p>
      </section>
      <p>
        This page never redirects. What it shows is the API&apos;s own answer to{" "}
        <code>/api/v1/me</code>, asked with the cookie your browser sent.
      </p>
    </main>
  );
}
