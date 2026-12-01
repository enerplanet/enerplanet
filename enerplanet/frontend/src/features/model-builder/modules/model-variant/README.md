# `model-variant`

An **interactive step** that makes a **family copy** of the saved model and records it.

## What it does

- **Names the variant** — the sidebar collects a name (prefilled with the base model's name plus a variant id,
  e.g. `Wien — Variant 2`) in a module-level draft (`draft.ts`), which `run()` reads at the press. The name
  becomes the copy's title; a blank field falls back to the family's own versioned title.
- **Two actions, kept apart** — the module's own "create variant" button *makes* the copy; the frame's continue
  (rendered by the shell) only *leaves* the step, and is enabled once a variant exists.
- **Reads `modelId` (required) and writes `modelVariant`** — the copy's id, the family's root and the
  copy's title — **and, in the same transaction, `modelId` = the copy's id.** Committing `modelId`
  *is* the switch (this page is now on the variant), and every node that reads `modelId` goes
  `stale`, which is how the downstream run re-runs against the copy.
- **Gates on the record:** `validate()` reports an issue until a variant has been recorded, and the readiness
  channel keeps the frame's continue disabled until then.
- **Copies through a slot** — an injected gateway (`source.ts`, installed with
  `setModelVariantGateway`, no default). The copy follows the model dashboard's `duplicateModel` rule,
  copied not imported.
- **Never forks twice** — `run()` reads `modelVariant` first and uses the read as the guard, so a
  second press creates nothing.

**Regions:** `sidebar` and `bottom`.
