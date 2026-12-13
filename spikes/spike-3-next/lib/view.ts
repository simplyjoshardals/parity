// Spike 3D (T0b.4): one sentence and a few data attributes per state, so the page has no logic of its
// own and every state of `MeState` is drawn. The stack test (spike-3-fastify, test/stack-client.ts,
// `readPageState`) reads the same `data-*` names: change them in both places.
import type { MeState } from "./me";

export type View = {
  /** A plain sentence for a person looking at the page. */
  readonly text: string;
  readonly status?: number;
  readonly code?: string;
  readonly name?: string;
  readonly email?: string;
  readonly role?: string;
  readonly reason?: string;
};

function assertNever(value: never): never {
  throw new Error(`Unhandled state: ${JSON.stringify(value)}`);
}

export function viewOf(state: MeState): View {
  switch (state.kind) {
    case "signed_in":
      return {
        text: `Signed in as ${state.user.name} (${state.user.email}), role ${state.user.role}.`,
        name: state.user.name,
        email: state.user.email,
        role: state.user.role,
      };
    case "rejected":
      return {
        text: `The API rejected this request: ${state.status} ${state.code ?? "(no code in the body)"}.`,
        status: state.status,
        ...(state.code !== null && { code: state.code }),
      };
    case "unexpected_redirect":
      return {
        text: `The API answered with a redirect (${state.status}). It should answer 401 itself.`,
        status: state.status,
      };
    case "unexpected_status":
      return {
        text: `The API answered ${state.status}, which this page does not expect.`,
        status: state.status,
      };
    case "invalid_response":
      return {
        text:
          state.reason === "not_json"
            ? `The API answered ${state.status} with a body that is not JSON.`
            : `The API answered ${state.status} with a body that is not the expected user.`,
        status: state.status,
        reason: state.reason,
      };
    case "unreachable":
      return {
        text:
          state.reason === "timeout"
            ? "The API did not answer in time."
            : "The API could not be reached.",
        reason: state.reason,
      };
    case "misconfigured":
      return { text: state.message };
    default:
      return assertNever(state);
  }
}
