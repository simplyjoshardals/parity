import { Icon } from "../components/icons/Icon";
import { ThemeToggle } from "../components/islands/ThemeToggle";
import { getThemePreference } from "../lib/theme/server";

// Placeholder for the skeleton (T0.9). It exists to show the tokens, the three typefaces, the icon
// wrapper and the theme control in both themes. T0.12 and S1 replace it with the real shell.

const swatches = [
  { name: "paper", className: "bg-paper" },
  { name: "sheet", className: "bg-sheet" },
  { name: "sunk", className: "bg-sunk" },
  { name: "ink", className: "bg-ink" },
  { name: "muted", className: "bg-muted" },
  { name: "rule", className: "bg-rule" },
  { name: "rule-strong", className: "bg-rule-strong" },
  { name: "accent", className: "bg-accent" },
  { name: "accent-soft", className: "bg-accent-soft" },
  { name: "danger", className: "bg-danger" },
  { name: "danger-soft", className: "bg-danger-soft" },
  { name: "warning", className: "bg-warning" },
  { name: "warning-soft", className: "bg-warning-soft" },
  { name: "positive", className: "bg-positive" },
] as const;

export default async function Home() {
  const preference = await getThemePreference();

  return (
    <main className="mx-auto max-w-[1240px] p-4 md:p-6">
      <div className="rounded-control border border-rule bg-sheet p-4 md:p-6">
        <p className="font-mono text-small text-muted">Foundations › Skeleton</p>
        <h1 className="mt-1 font-display text-h1">Parity</h1>
        <p className="mt-2 max-w-[65ch] text-pretty text-lead text-muted">
          Three sources that agree are in parity. This page shows where the foundations stand.
        </p>
        <hr className="my-6 border-rule" />

        <section aria-labelledby="type-heading">
          <h2 id="type-heading" className="text-h3">
            Typefaces
          </h2>
          <div className="mt-2 grid gap-2 lg:grid-cols-3 lg:items-baseline lg:gap-4">
            <p className="font-display text-h2">Display, for titles</p>
            <p className="text-body">Source Sans 3, for all interface text.</p>
            <p className="font-mono text-figure">Source Code Pro 0123456789</p>
          </div>
        </section>

        <section aria-labelledby="icon-heading" className="mt-8">
          <h2 id="icon-heading" className="text-h3">
            Icons
          </h2>
          <p className="mt-2 flex items-center gap-2 text-body">
            <Icon name="theme-dark" size={24} weight="regular" />
            One Phosphor icon, drawn through the wrapper.
          </p>
        </section>

        <section aria-labelledby="colour-heading" className="mt-8">
          <h2 id="colour-heading" className="text-h3">
            Colour
          </h2>
          <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            {swatches.map((swatch) => (
              <li key={swatch.name} className="border border-rule">
                <div className={`h-8 ${swatch.className}`} />
                <p className="px-2 py-1 font-mono text-small">{swatch.name}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8">
          <ThemeToggle initial={preference} />
        </section>
      </div>
    </main>
  );
}
