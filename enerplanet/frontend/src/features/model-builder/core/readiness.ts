/**
 * The continue-readiness channel — what a module says about whether a Continue would commit something.
 *
 * A step is ready to CONTINUE when its module has collected something valid to commit, and that question can only
 * be answered by the module, from the draft its UI is holding. The frame cannot derive it: the store is empty until
 * the press, which is exactly why a gate reading the store's verdict could never turn green.
 *
 * This is a plain module-level registry, not React state, for the same reason the modules' own drafts are: a
 * module renders once per region, so two instances must not each hold a copy, and the frame has to be able to read
 * the answer without being the one that computed it. `subscribe`/`version` are the pair the shell feeds to
 * `useSyncExternalStore`; a module publishes from an effect keyed on the values its answer depends on, so a
 * re-render cannot loop and the answer cannot go stale.
 *
 * Publishing nothing is a valid answer and means "ask me nothing" — the frame falls back to the placement's own
 * state, which is how a module that has not adopted the channel yet keeps behaving as it did.
 */

export interface ContinueReadiness {
  /** Whether pressing Continue would commit something. */
  ready: boolean;
  /** What it waits for, when it would not — the module's own words, shown under the disabled button. */
  waiting?: string;
}

const published = new Map<string, ContinueReadiness>();
const listeners = new Set<() => void>();
let version = 0;

function announce(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** Publish `nodeId`'s readiness. A repeat of the same answer is not a change, so nothing notifies. */
export function setContinueReady(nodeId: string, value: ContinueReadiness): void {
  const current = published.get(nodeId);
  if (current !== undefined && current.ready === value.ready && current.waiting === value.waiting) return;

  published.set(nodeId, value);
  announce();
}

/** Withdraw a node's answer — the module unmounting, or moving to another node. */
export function clearContinueReady(nodeId: string): void {
  if (!published.delete(nodeId)) return;
  announce();
}

/** What `nodeId` published, or `undefined` when it publishes nothing. */
export function continueReadyFor(nodeId: string): ContinueReadiness | undefined {
  return published.get(nodeId);
}

/** Subscribe to changes; returns the unsubscribe. */
export function subscribeContinueReady(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A change token for `useSyncExternalStore` — the snapshot that says "read `continueReadyFor` again". */
export function continueReadyVersion(): number {
  return version;
}
