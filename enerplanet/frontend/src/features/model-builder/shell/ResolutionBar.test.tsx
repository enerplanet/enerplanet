/**
 * The resolution bar — what it says, and what it refuses to offer.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@spatialhub/i18n", () => ({
  useTranslation: () => ({
    // The bar's whole point in the blocked branch is naming the ports, so the mock substitutes like the real
    // `t` does — a mock that swallowed `{{ports}}` would make that assertion vacuous.
    t: (key: string, fallback?: string, vars?: Record<string, unknown>) => {
      if (vars === undefined) return key;
      const template = fallback ?? key;
      return Object.entries(vars).reduce(
        (text, [name, value]) => text.split(`{{${name}}}`).join(String(value)),
        template,
      );
    },
  }),
}));

import { ResolutionBar } from "./ResolutionBar";
import type { FlowNode } from "../core/flow";
import type { PortKey } from "../core/ports";

const save: FlowNode = { id: "save", moduleId: "model-save", label: "Save the model" };
const run: FlowNode = { id: "run", moduleId: "run-meme-calliope" };

function render(
  overrides: { adding?: readonly FlowNode[]; unresolved?: readonly PortKey[] } = {},
): string {
  return renderToStaticMarkup(
    <ResolutionBar
      adding={overrides.adding ?? [save, run]}
      unresolved={overrides.unresolved ?? []}
      onApply={() => {}}
      onDismiss={() => {}}
    />,
  );
}

describe("the resolution bar", () => {
  it("names what would be added — by label, and by module id where the definition gave none", () => {
    const html = render();

    expect(html).toContain("Save the model");
    expect(html).toContain("run-meme-calliope");
    expect(html).toContain("modelBuilder.resolution.adding");
  });

  it("offers both answers while the flow can still be finished", () => {
    const html = render();

    expect(html).toContain("modelBuilder.resolution.apply");
    expect(html).toContain("modelBuilder.resolution.dismiss");
  });

  it("reports a port nothing can make, and offers no way to apply it", () => {
    const html = render({ adding: [], unresolved: ["buildings"] });

    // The mock substitutes `{{ports}}`, so the sentence is what renders — check the sentence, and the port.
    expect(html).toContain("so the flow cannot finish here");
    expect(html).toContain("buildings");
    expect(html).not.toContain("modelBuilder.resolution.apply");
  });
});
