/**
 * The readiness channel — a module publishes whether a Continue would commit something, the frame reads it, and
 * only a real change wakes anyone.
 *
 * The registry is module-level, so the tests put back what they take out. The point of the "repeat is not a change"
 * case is the loop guard: a module publishes from an effect, so a publish that notified on an identical answer
 * would re-render and publish again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearContinueReady,
  continueReadyFor,
  continueReadyVersion,
  setContinueReady,
  subscribeContinueReady,
} from "./readiness";

afterEach(() => {
  clearContinueReady("node");
  clearContinueReady("other");
});

describe("the continue-readiness channel", () => {
  it("answers nothing for a node that has published nothing", () => {
    expect(continueReadyFor("node")).toBeUndefined();
  });

  it("remembers what a node published, and clears it", () => {
    setContinueReady("node", { ready: false, waiting: "Pick a quarter." });
    expect(continueReadyFor("node")).toEqual({ ready: false, waiting: "Pick a quarter." });

    clearContinueReady("node");
    expect(continueReadyFor("node")).toBeUndefined();
  });

  it("wakes subscribers on a real change, and not on a repeat of the same answer", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeContinueReady(listener);
    const before = continueReadyVersion();

    setContinueReady("node", { ready: true });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(continueReadyVersion()).toBeGreaterThan(before);

    // The same answer again — a re-render publishing what it already published — is not a change.
    setContinueReady("node", { ready: true });
    expect(listener).toHaveBeenCalledTimes(1);

    setContinueReady("node", { ready: false, waiting: "Not yet." });
    expect(listener).toHaveBeenCalledTimes(2);

    // Clearing a node that published nothing is not a change either.
    clearContinueReady("other");
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    setContinueReady("other", { ready: true });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keys answers per node, so one step's readiness is not another's", () => {
    setContinueReady("node", { ready: true });
    setContinueReady("other", { ready: false });

    expect(continueReadyFor("node")).toEqual({ ready: true });
    expect(continueReadyFor("other")).toEqual({ ready: false });
  });
});
