/** `model-variant`'s view: the sidebar form and the state after the switch, rendered to a string. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModelData } from "@model-builder/core";

vi.mock("@spatialhub/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import modelVariant, { suggestVariantName } from "./index";

const TITLE = "modelBuilder.model-variant.title";
const NAME_LABEL = "modelBuilder.model-variant.nameLabel";
const CREATE = "modelBuilder.model-variant.create";
const SWITCHED_TO = "modelBuilder.model-variant.switchedTo";
const ROOT_LABEL = "modelBuilder.model-variant.rootLabel";
const BOTTOM_NOT_SET = "modelBuilder.model-variant.bottom.notSet";
const BOTTOM_READY = "modelBuilder.model-variant.bottom.ready";

/** Render one region with the given projection. */
function render(region: "sidebar" | "bottom", data: ModelData): string {
  return renderToStaticMarkup(
    <modelVariant.Component
      nodeId="model-variant"
      region={region}
      data={data}
      run={async () => {}}
    />,
  );
}

describe("model-variant's sidebar", () => {
  it("offers the field and the action that creates the variant when none exists yet", () => {
    const html = render("sidebar", { modelId: 1, modelName: "Wien" });

    expect(html).toContain(TITLE);
    expect(html).toContain(NAME_LABEL);
    expect(html).toContain(CREATE);
    // Nothing has been made, so there is no result panel.
    expect(html).not.toContain(SWITCHED_TO);
    expect(html).not.toContain(ROOT_LABEL);
  });

  it("prefills the name with the base name plus a variant id", () => {
    // A bare base name is the first of its family.
    expect(render("sidebar", { modelId: 1, modelName: "Wien" })).toContain("Wien — Variant 1");
    // A base that already carries the backend's version suffix rolls one on, rather than compounding.
    expect(render("sidebar", { modelId: 1, modelName: "Wien v1" })).toContain("Wien — Variant 2");
  });

  it("states that this page is now on the copy, and names the root the comparison will use", () => {
    const html = render("sidebar", {
      modelId: 42,
      modelName: "Wien",
      modelVariant: { variantModelId: 42, rootModelId: 91, title: "Base v1" },
    });

    expect(html).toContain(SWITCHED_TO);
    expect(html).toContain("Base v1");
    // The copy's own id, and the family's root — the id the comparison reads as its baseline.
    expect(html).toContain("42");
    expect(html).toContain(ROOT_LABEL);
    expect(html).toContain("91");
    // The page is not navigated away from: no anchor to another builder load.
    expect(html).not.toContain("<a ");
    // The module's own gesture is gone once the variant exists — the frame's continue is the only way to leave.
    expect(html).not.toContain(CREATE);
    expect(html).not.toContain(NAME_LABEL);
  });
});

describe("model-variant's status strip", () => {
  it("names the node and says no variant has been made", () => {
    const html = render("bottom", { modelId: 1 });

    expect(html).toContain("model-variant");
    expect(html).toContain(BOTTOM_NOT_SET);
  });

  it("reports the variant once one has been made", () => {
    const html = render("bottom", {
      modelId: 11,
      modelVariant: { variantModelId: 11, rootModelId: 1 },
    });

    expect(html).toContain(BOTTOM_READY);
  });
});

describe("suggestVariantName", () => {
  it("names a first variant from a bare base name", () => {
    expect(suggestVariantName("Wien")).toBe("Wien — Variant 1");
  });

  it("rolls the base's own version one on, so a variant of a variant does not compound", () => {
    expect(suggestVariantName("Wien v1")).toBe("Wien — Variant 2");
    expect(suggestVariantName("Wien v7")).toBe("Wien — Variant 8");
  });

  it("falls back to a placeholder when the model has no name", () => {
    expect(suggestVariantName("   ")).toBe("Model — Variant 1");
  });
});
