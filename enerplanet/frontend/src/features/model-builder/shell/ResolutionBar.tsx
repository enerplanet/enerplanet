/**
 * The resolution bar — what the frame is holding back, and why it cannot simply carry on.
 *
 * Resolution only ever appends (`Plan-v6` invariant 4), so there are exactly two things worth saying: the flow is
 * about to get longer, and here is what is being added; or nothing can make a port the flow needs, so it cannot
 * finish from where it stands at all. Both are the resolver's own answer, shown beside the ledger bar as the
 * frame's news rather than a module's.
 */

import React from "react";
import { useTranslation } from "@spatialhub/i18n";
import type { FlowNode } from "../core/flow";
import type { PortKey } from "../core/ports";

export interface ResolutionBarProps {
  /** The placements that would be added, in order. */
  adding: readonly FlowNode[];
  /** Ports nothing can make. Non-empty means the flow cannot finish, whatever the user answers. */
  unresolved: readonly PortKey[];
  onApply: () => void;
  onDismiss: () => void;
}

/** A placement's name: its own label, or the module it places when the definition gave it none. */
const nameOf = (node: FlowNode): string => node.label ?? node.moduleId;

export const ResolutionBar: React.FC<ResolutionBarProps> = ({ adding, unresolved, onApply, onDismiss }) => {
  const { t } = useTranslation();

  // Nothing can make the port, so there is nothing to apply — the bar reports, and offers only to get out of
  // the way. Pretending otherwise would be the same mistake as applying an unresolvable flow.
  if (unresolved.length > 0) {
    return (
      <div
        role="status"
        className="flex shrink-0 items-center gap-3 border-t border-amber-500/40 bg-amber-500/10 px-6 py-2 text-xs text-amber-700"
      >
        <span>
          {t(
            "modelBuilder.resolution.blocked",
            "Nothing available can provide {{ports}}, so the flow cannot finish here.",
            { ports: unresolved.join(", ") },
          )}
        </span>
        <button type="button" className="ml-auto shrink-0 underline" onClick={onDismiss}>
          {t("modelBuilder.resolution.dismiss", "Not now")}
        </button>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-3 border-t border-border bg-card px-6 py-2 text-xs"
    >
      <span className="shrink-0 text-muted-foreground">
        {t("modelBuilder.resolution.adding", "The flow cannot finish until these run:")}
      </span>

      <span className="flex min-w-0 flex-wrap gap-1">
        {adding.map((node) => (
          <span key={node.id} className="rounded border border-border bg-muted px-1.5 py-0.5">
            {nameOf(node)}
          </span>
        ))}
      </span>

      <button
        type="button"
        className="ml-auto shrink-0 rounded border border-border px-2 py-0.5"
        onClick={onApply}
      >
        {t("modelBuilder.resolution.apply", "Add them")}
      </button>
      <button type="button" className="shrink-0 underline" onClick={onDismiss}>
        {t("modelBuilder.resolution.dismiss", "Not now")}
      </button>
    </div>
  );
};
