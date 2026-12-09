import type { ReactNode } from "react";
import { Icon, type IconName } from "../icons/Icon";

/** DESIGN.md section 5: a large thin icon, a Display line, a muted sentence, at most one action. */
export function EmptyState({
  icon,
  title,
  children,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-4 py-12 text-center text-muted md:py-16">
      <Icon name={icon} size={96} weight="thin" />
      <h2 className="mt-4 font-display text-h2 text-ink">{title}</h2>
      {children && <p className="mt-2 max-w-[45ch] text-pretty text-lead">{children}</p>}
    </div>
  );
}
