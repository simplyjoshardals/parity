import { Icon, type IconName } from "../icons/Icon";

/**
 * DESIGN.md section 5: an icon, what is safe, the reference (the correlation id) and Retry. Retry
 * is a plain link that loads the page again, so it needs no JavaScript.
 */
export function ErrorState({
  icon,
  title,
  body,
  reference,
  retryHref,
}: {
  icon: IconName;
  title: string;
  body: string;
  reference: string | null;
  /** Leave out when trying again cannot help. */
  retryHref?: string;
}) {
  return (
    <div className="flex flex-col items-center px-4 py-12 text-center text-muted md:py-16">
      <Icon name={icon} size={48} weight="duotone" />
      <h2 className="mt-4 text-h3 text-ink">{title}</h2>
      <p className="mt-1 max-w-[45ch] text-pretty text-body">{body}</p>
      {reference && (
        <p className="mt-2 text-small">
          Reference <span className="font-mono text-ink">{reference}</span>
        </p>
      )}
      {retryHref && (
        <a
          href={retryHref}
          className="mt-4 inline-flex h-11 items-center rounded-control border border-rule-strong bg-sheet px-4 text-body text-ink hover:bg-sunk"
        >
          Try again
        </a>
      )}
    </div>
  );
}
