import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Icon } from "../components/icons/Icon";

// Rendered on the server path with no IconContext, which is how Server Components use it.

describe("Icon", () => {
  it("draws an svg at the size and weight it is given", () => {
    const html = renderToStaticMarkup(<Icon name="theme-dark" size={24} weight="bold" />);
    expect(html).toContain("<svg");
    expect(html).toContain('width="24"');
    expect(html).toContain('height="24"');
  });

  it("is hidden from assistive technology unless it has a label", () => {
    expect(renderToStaticMarkup(<Icon name="theme-light" />)).toContain('aria-hidden="true"');

    const labelled = renderToStaticMarkup(<Icon name="theme-system" label="Follows the system" />);
    expect(labelled).toContain('role="img"');
    expect(labelled).toContain('aria-label="Follows the system"');
    expect(labelled).not.toContain("aria-hidden");
  });

  it("draws a different shape for each name", () => {
    const shapes = (["theme-light", "theme-dark", "theme-system"] as const).map((name) =>
      renderToStaticMarkup(<Icon name={name} />),
    );
    expect(new Set(shapes).size).toBe(3);
  });
});
