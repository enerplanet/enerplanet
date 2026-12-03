/**
 * The frame's continue — it offers the step's action when the step may run, and says what it waits for when it
 * may not. That is the whole contract: a disabled button that cannot be pressed, carrying a reason.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@spatialhub/i18n", () => ({
  useTranslation: () => ({
    // The real signature: the options object is the THIRD argument, and `{{token}}` substitutes from it.
    t: (key: string, fallback?: string, vars?: Record<string, unknown>) => {
      const template = fallback ?? key;
      if (vars === undefined) return template;
      return Object.entries(vars).reduce(
        (text, [name, value]) => text.split(`{{${name}}}`).join(String(value)),
        template,
      );
    },
  }),
}));

import { ContinueButton } from "./ContinueButton";

function render(props: { ready: boolean; waiting?: string }): string {
  return renderToStaticMarkup(
    <ContinueButton
      ready={props.ready}
      onContinue={() => {}}
      {...(props.waiting === undefined ? {} : { waiting: props.waiting })}
    />,
  );
}

describe("the frame's continue button", () => {
  it("offers the step's action, enabled, when the gate lets it run", () => {
    const html = render({ ready: true });

    // Assert on the ATTRIBUTE, not the word: the button's class names carry the `disabled:` variants, so a bare
    // `not.toContain("disabled")` fails on an enabled button.
    expect(html).not.toContain('disabled=""');
    expect(html).toContain("modelBuilder.frame.continue");
    expect(html).not.toContain("modelBuilder.frame.waiting");
  });

  it("says what it waits for, in the module's own words, when the gate holds it back", () => {
    const html = render({ ready: false, waiting: "The run has not completed yet." });

    expect(html).toContain('disabled=""');
    expect(html).toContain("The run has not completed yet.");
    // The module had something to say, so the frame's generic line is not shown.
    expect(html).not.toContain("modelBuilder.frame.waiting");
  });

  it("falls back to its own line when the store is what objects and has no sentence for it", () => {
    const html = render({ ready: false });

    expect(html).toContain('disabled=""');
    expect(html).toContain("modelBuilder.frame.waiting");
  });
});
