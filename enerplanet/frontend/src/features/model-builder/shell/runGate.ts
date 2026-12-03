/**
 * The two run gates — deliberately two rules, because the walker and the frame's continue ask different questions.
 *
 * A placement's state has three inputs: the log, the store, and the module's own verdict. Both gates read the
 * first two the same way, and they part company on the third:
 *
 * - **`mayRun` asks "may I run this now?"** — for the walker. A complaint about a port the module DOES produce
 *   ("I have not made my thing yet") is the reason to RUN it, so it is not a wait: reading it as one would
 *   deadlock the very node that clears it, which is what `run-meme-calliope` does with a missing `memeRun`.
 *
 * - **`continueGate` asks "is this step finished, so the flow may go on?"** — for the frame's continue button.
 *   Here the module's verdict is taken whole, the way the button each module used to render took it
 *   (`disabled={!ready}`): a step is not ready to LEAVE while it still has anything to say. That is what makes
 *   the button disabled on an unnamed `model-start` and enabled on a `compare-variant` whose verdict is clean.
 *
 * Sharing one rule between them looked like de-duplication and was a bug: the button stayed enabled on every step
 * whose work had not been made yet, because to the walker that is precisely "run me".
 */

import type { Flow, ModuleRegistry } from "../core/flow";
import type { ValidationIssue } from "../core/module";
import { positionReport } from "../core/position";
import type { ContinueReadiness } from "../core/readiness";
import type { Store } from "../core/store";

export interface RunGate {
  /** Whether the frame's continue may take the flow past this step. */
  ready: boolean;
  /** What it waits for when it may not — the module's own words, when it has any to give. */
  waiting?: string;
}

/** The module's whole verdict for a placement, or nothing when there is no such placement or module. */
function verdictOf(
  flow: Flow,
  registry: ModuleRegistry,
  store: Store,
  index: number,
): readonly ValidationIssue[] {
  const node = flow[index];
  const module = node === undefined ? undefined : registry[node.moduleId];
  return module?.validate?.({ store: store.data }) ?? [];
}

/** Whether a required input is absent at this position — the store's own objection, which has no sentence. */
function blockedAt(flow: Flow, registry: ModuleRegistry, store: Store, index: number): boolean {
  const report = positionReport(flow, registry, store)[index];
  return report !== undefined && report.blocked.length > 0;
}

/**
 * Whether the WALKER may run the placement at `index` now.
 *
 * Absent required inputs and a complaint about someone else's port hold it back; a complaint about its OWN port
 * does not, because making that port is what running it is for.
 */
export function mayRun(flow: Flow, registry: ModuleRegistry, store: Store, index: number): boolean {
  if (blockedAt(flow, registry, store, index)) return false;

  const node = flow[index];
  const module = node === undefined ? undefined : registry[node.moduleId];
  if (module === undefined) return true;

  return verdictOf(flow, registry, store, index).every(
    (issue) => issue.port === undefined || module.produces.includes(issue.port),
  );
}

/**
 * Whether the frame's continue may take the flow past the placement at `index`, and what it waits for when it may
 * not.
 *
 * `published` is the module's own answer from the readiness channel (`core/readiness.ts`) — the only thing that can
 * be right here, because the store holds nothing until the press, so a verdict over it can never turn green. A
 * module that publishes nothing has not adopted the channel; the placement's own state answers for it, exactly as
 * it did before the channel existed.
 */
export function continueGate(
  flow: Flow,
  registry: ModuleRegistry,
  store: Store,
  index: number,
  published?: ContinueReadiness,
): RunGate {
  // The store's objection first: it has no sentence of its own, so the frame supplies the generic line.
  if (blockedAt(flow, registry, store, index)) return { ready: false };

  if (published !== undefined) {
    return published.ready
      ? { ready: true }
      : { ready: false, ...(published.waiting === undefined ? {} : { waiting: published.waiting }) };
  }

  const first = verdictOf(flow, registry, store, index)[0];
  if (first !== undefined) return { ready: false, waiting: first.message };

  return { ready: true };
}
