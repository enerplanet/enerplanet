/**
 * The frame's continue — one button, in one place, for every step.
 *
 * A step's module used to render it, so thirteen panels each invented the same button, the same disabled state,
 * and the same reason text — while the action itself was always the frame's (`run`). It belongs here: the module
 * keeps the gestures that are its own (picking a region, a period, a technology), and the frame offers the step's
 * forward action at the foot of the module column.
 *
 * It is NOT given a ready/false flag by the module. Readiness is `runGate`'s answer — the same rule the walker
 * runs on — derived from the placement, the store and the module's own verdict. A flag a module has to remember to
 * set is a second source of truth that goes stale the moment the store moves, and a reloaded session has no module
 * instance that ever set it.
 */

import type React from "react";
import { useTranslation } from "@spatialhub/i18n";

export interface ContinueButtonProps {
  /** Whether the step may be run now — `runGate`'s answer for the placement on screen. */
  ready: boolean;
  /** What it waits for when it may not, in the module's own words. */
  waiting?: string;
  /** The step's forward action: the frame's own run, the same one a module's button always called. */
  onContinue: () => void;
}

export const ContinueButton: React.FC<ContinueButtonProps> = ({ ready, waiting, onContinue }) => {
  const { t } = useTranslation();

  return (
    <div className="shrink-0">
      <button
        type="button"
        onClick={onContinue}
        disabled={!ready}
        className="w-full shrink-0 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {t("modelBuilder.frame.continue")}
      </button>

      {/* A disabled button says what it waits for. When the module's verdict has something to say that is its own
          message; the frame only supplies the generic case, a step whose inputs are not there yet at all. */}
      {!ready && (
        <p className="mt-2 text-sm text-muted-foreground">
          {waiting ?? t("modelBuilder.frame.waiting")}
        </p>
      )}
    </div>
  );
};
