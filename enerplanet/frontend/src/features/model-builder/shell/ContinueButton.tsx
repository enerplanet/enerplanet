/**
 * The frame's continue — one button, in one place, for every step.
 *
 * A step's module used to render it, so thirteen panels each invented the same button, the same disabled state,
 * and the same reason text — while the action itself was always the frame's (`run`). It belongs here: the module
 * keeps the gestures that are its own (picking a region, a period, a technology), and the frame offers the step's
 * forward action at the foot of the module column.
 *
 * Readiness is `continueGate`'s answer, and it comes from the MODULE. That is not a flag it has to remember to
 * unset: it publishes its answer on the readiness channel (`core/readiness.ts`) from an effect keyed on the values
 * the answer depends on, so it cannot go stale, and a module that publishes nothing keeps the behaviour it had —
 * judged by the placement's own state, the log and the store. The store alone can never answer this: it holds
 * nothing until the press, so a gate over it would leave the button disabled on the very step that waits for it.
 */

import type React from "react";
import { useTranslation } from "@spatialhub/i18n";

export interface ContinueButtonProps {
  /** Whether the step may be run now — `continueGate`'s answer for the placement on screen. */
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
