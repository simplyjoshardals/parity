"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

// The one interactive part of Money. It wraps the figure the server already drew, so the figure
// costs no JavaScript and only this button does.
//
// Until the receipt strip exists (slice S1) the confirmation is a small label beside the figure for
// 1.5 seconds, announced through a status region. The label is absolutely positioned, so showing
// and hiding it never moves anything. When the strip arrives it replaces this (DESIGN.md 4.1).

type CopyState = "idle" | "copied" | "failed";

const FEEDBACK_MS = 1500;
// A normal clipboard write takes milliseconds. One that has not answered after this long is treated
// as failed, so a clipboard that never settles cannot leave the button looking dead.
const CLIPBOARD_DEADLINE_MS = 2000;

async function writeToClipboard(text: string): Promise<void> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    deadline = setTimeout(
      () => reject(new Error("The clipboard did not answer in time.")),
      CLIPBOARD_DEADLINE_MS,
    );
  });
  try {
    await Promise.race([navigator.clipboard.writeText(text), timedOut]);
  } finally {
    clearTimeout(deadline);
  }
}

type MoneyCopyProps = {
  /** Exactly what is displayed, brackets and symbol included. */
  text: string;
  /** The spoken form, used in the button's name and in the announcement. */
  spoken: string;
  /** The integer minor units, shown as the native tooltip. */
  title: string;
  children: ReactNode;
};

export function MoneyCopy({ text, spoken, title, children }: MoneyCopyProps) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (timer.current !== undefined) clearTimeout(timer.current);
    };
  }, []);

  async function copy() {
    let next: CopyState;
    try {
      // A missing clipboard (an insecure page, an old browser) throws here, a refused permission
      // rejects, and one that never answers times out. All end up as "Copy failed": nothing fails
      // silently.
      await writeToClipboard(text);
      next = "copied";
    } catch {
      next = "failed";
    }
    setState(next);
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), FEEDBACK_MS);
  }

  return (
    <span className="relative inline-block">
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={`Copy ${spoken}`}
        title={title}
        // 24px high everywhere, 44px on a touch screen. The negative margin cancels the padding so
        // the figure keeps its alignment in a right-aligned cell.
        className="-mx-1 inline-flex min-h-6 cursor-pointer items-center rounded-control px-1 hover:bg-sunk pointer-coarse:min-h-11"
      >
        {children}
      </button>
      {state !== "idle" && (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 right-full mr-2 flex items-center whitespace-nowrap bg-ink px-2 text-small text-paper"
        >
          {state === "copied" ? "Copied" : "Copy failed"}
        </span>
      )}
      {/* Always in the page, so the announcement is made when its text changes. */}
      <span role="status" className="sr-only">
        {state === "copied"
          ? `Copied ${spoken}`
          : state === "failed"
            ? `Copy failed for ${spoken}`
            : ""}
      </span>
    </span>
  );
}
