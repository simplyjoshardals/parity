import type { IconName } from "../../components/icons/Icon";
import type { RecordsFailure } from "./load";

// The words for a failed load (DESIGN.md section 8). Each says what is safe. A Retry is offered
// only when trying again can help.

export type FailureView = {
  readonly icon: IconName;
  readonly title: string;
  readonly body: string;
  readonly canRetry: boolean;
};

export function failureView(failure: RecordsFailure): FailureView {
  switch (failure.code) {
    case "UNAUTHENTICATED":
      return {
        icon: "locked",
        title: "You need to sign in to see records.",
        body: "Nothing was changed.",
        canRetry: false,
      };
    case "FORBIDDEN":
      return {
        icon: "locked",
        title: "You cannot view records.",
        body: "Ask an administrator for access.",
        canRetry: false,
      };
    case "ACCOUNT_DEACTIVATED":
      return {
        icon: "locked",
        title: "This account has been turned off.",
        body: "Ask an administrator.",
        canRetry: false,
      };
    default:
      break;
  }

  if (
    failure.kind === "network" ||
    failure.kind === "timeout" ||
    failure.code === "SERVICE_UNAVAILABLE"
  ) {
    return {
      icon: "error",
      title: "Records could not be loaded.",
      body: "The service did not answer. Nothing was changed.",
      canRetry: true,
    };
  }

  return {
    icon: "error",
    title: "Something went wrong on our side.",
    body: "Nothing was changed.",
    canRetry: true,
  };
}
