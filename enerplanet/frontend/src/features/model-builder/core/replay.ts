/**
 * Replay — rebuild a projection from the log, and read a placement's own commit.
 *
 * The log is self-contained materialized diffs, so replaying it needs no module and no backend:
 * it is the artefact's recovery path, and a pure way to inspect the model at any revision.
 */

import { applyDiffs, type Transaction } from "./diff";
import type { ModelData } from "./ports";

/** Initial projection plus the first `revisions` commits, applied in order. */
export function replay(
  initial: ModelData,
  log: readonly Transaction[],
  revisions: number,
): ModelData {
  const upto = Math.max(0, Math.min(revisions, log.length));
  let data = initial;

  for (let index = 0; index < upto; index += 1) {
    const transaction = log[index];
    data = applyDiffs(data, transaction.primary);
    if (transaction.cascade.length > 0) data = applyDiffs(data, transaction.cascade);
  }

  return data;
}

/** The projection as it stood immediately before `revision` was sealed (1-based). */
export function replayBefore(initial: ModelData, log: readonly Transaction[], revision: number): ModelData {
  return replay(initial, log, revision - 1);
}

/**
 * The placement that wrote a port most recently, or `undefined` when no commit ever wrote it (the value came with
 * the seed).
 *
 * A port can be SHARED by two placements of one flow — the variant block re-runs the same modules against the model
 * it forked, so `memeRun` is written by the original block and again by the variant's — and a complaint about a
 * port whose current value is someone else's is not this placement's to answer.
 */
export function lastWriterOf(log: readonly Transaction[], port: string): string | undefined {
  for (let index = log.length - 1; index >= 0; index -= 1) {
    const wrote = log[index].primary.some((op) => op.path.split("/").filter(Boolean)[0] === port);
    if (wrote) return log[index].node?.id;
  }
  return undefined;
}

/**
 * The value this placement last wrote to a port — what it left there, whoever holds the port now.
 *
 * The other half of `lastWriterOf`. When the port's current value belongs to a later placement, this placement is
 * held to what IT left rather than to the newer value: its own finished work is still finished work.
 */
export function lastValueWrittenBy(
  log: readonly Transaction[],
  nodeId: string,
  port: string,
): unknown {
  for (let index = log.length - 1; index >= 0; index -= 1) {
    const transaction = log[index];
    if (transaction.node?.id !== nodeId) continue;
    for (const op of transaction.primary) {
      if (op.path.split("/").filter(Boolean)[0] === port) return "next" in op ? op.next : undefined;
    }
  }
  return undefined;
}

/** The placement's own newest commit, or `undefined` when it has none yet. */
export function lastActionOf(
  log: readonly Transaction[],
  nodeId: string,
): Transaction | undefined {
  // Newest first: a re-run appends a successor for the same placement, and the successor is the state the
  // placement stands behind. Reading the first match would report the ports it wrote once, not now.
  for (let index = log.length - 1; index >= 0; index -= 1) {
    if (log[index].node?.id === nodeId) return log[index];
  }
  return undefined;
}

/**
 * Every port the placement has ever written, across all its commits, in first-written order.
 *
 * A re-run appends a successor commit, and that successor need not rewrite everything the placement made —
 * a cascade-only commit writes nothing at all. What the placement *contributed* is therefore cumulative:
 * reading a single commit would either miss a port a successor added, or forget one an earlier commit wrote.
 */
export function writtenPortsOf(log: readonly Transaction[], nodeId: string): string[] {
  const ports: string[] = [];

  for (const transaction of log) {
    if (transaction.node?.id !== nodeId) continue;
    for (const op of transaction.primary) {
      const [port] = op.path.split("/").filter(Boolean);
      if (port !== undefined && !ports.includes(port)) ports.push(port);
    }
  }

  return ports;
}
