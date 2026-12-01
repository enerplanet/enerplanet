/**
 * Whether the frame may run a placement now — one rule, read by the walker and by the frame's continue button.
 *
 * A placement's state has three inputs (the log, the store, and the module's own verdict), and a step is runnable
 * only when none of them objects. The walker used to check two of them inline and the button would have needed
 * the same two, so the rule lives here once: `autoRunFor` reads it to decide whether an auto node runs itself,
 * and the frame's continue reads it to decide whether it may be pressed and, when it may not, what to say.
 */

import type { Flow, ModuleRegistry } from "../core/flow";
import { positionReport } from "../core/position";
import type { Store } from "../core/store";

export interface RunGate {
  /** Whether the frame may run this placement now. */
  ready: boolean;
  /** What it is waiting for when it may not — the module's own words, when it has any to give. */
  waiting?: string;
}

/**
 * The gate for the placement at `index` in `flow`, or `{ ready: true }` when there is no such placement (a module
 * previewed in test mode is not a placement at all).
 */
export function runGate(flow: Flow, registry: ModuleRegistry, store: Store, index: number): RunGate {
  const report = positionReport(flow, registry, store)[index];
  // A required port can only ever be an ABSENT one; the module's verdict is what speaks for a port that is
  // present and not ready. Either way it waits rather than erroring.
  if (report !== undefined && report.blocked.length > 0) {
    return { ready: false };
  }

  const node = flow[index];
  const module = node === undefined ? undefined : registry[node.moduleId];
  if (module === undefined) return { ready: true };

  // A complaint about a port this module does NOT produce is "not yet": it is waiting on someone else's work. A
  // complaint about a port it DOES produce is the opposite — "I have not made my thing yet" is the reason to run,
  // and reading that as a wait would deadlock the one node that can clear it.
  const notYet = (module.validate?.({ store: store.data }) ?? []).filter(
    (issue) => issue.port !== undefined && !module.produces.includes(issue.port),
  );
  if (notYet.length > 0) return { ready: false, waiting: notYet[0]?.message };

  return { ready: true };
}
