/**
 * The `model-variant` module — make a family copy of the saved model, record it, and switch this page onto the
 * copy.
 *
 * An interactive step with two actions, deliberately kept apart: the module's own control MAKES the variant (it
 * names the copy), and the frame's continue only LEAVES the step once a variant exists. The name is collected in a
 * module-level draft (`draft.ts`, read by `run()`), the copy is made through an injected gateway (`source.ts`; there
 * is no default), and the record — `modelVariant`, plus `modelId` = the copy's id (the switch) — is committed in one
 * transaction. Regions: `sidebar`, `bottom`.
 */

import { useEffect, useRef } from "react";
import {
  clearContinueReady,
  defineModule,
  setContinueReady,
  type BuilderModule,
  type ModelData,
  type ModuleViewProps,
  type ValidationIssue,
} from "@model-builder/core";
import { useTranslation } from "@spatialhub/i18n";
import { hold, takeDraft, useDraft } from "./draft";
import { modelVariantGateway } from "./source";

/** The module's own surface, re-exported so a host installs a gateway through the module's entry point. */
export { setModelVariantGateway, type ModelVariantGateway } from "./source";

/**
 * The ` v<n>` version suffix the backend gives a family copy — the same shape `shell/modelVariantGateway.ts` reads.
 * Stripping it keeps a variant of a variant from compounding (`Wien v1` suggests `Wien — Variant 2`, not
 * `Wien v1 — Variant 1`).
 */
const VERSION_SUFFIX = / v(\d{1,5})$/;

/**
 * The name to prefill the field with: the base model's own name, its version (if it carried one) rolled one on, and
 * a `Variant <n>` id — e.g. a base called `Wien v1` suggests `Wien — Variant 2`, a bare `Wien` suggests
 * `Wien — Variant 1`. The id is derived from the base name alone, so it is stable and needs no family lookup.
 */
export function suggestVariantName(baseName: string): string {
  const base = baseName.trim() || "Model";
  const match = VERSION_SUFFIX.exec(base);
  if (match === null) return `${base} — Variant 1`;

  const stem = base.slice(0, match.index).trim();
  const version = Number.parseInt(match[1] ?? "1", 10) + 1;
  return `${stem} — Variant ${version}`;
}

/** What this module stands behind: a variant it made. */
export function issuesFor(projection: Readonly<ModelData>): ValidationIssue[] {
  if (projection.modelVariant === undefined) {
    return [{ port: "modelVariant", message: "No variant of this model has been made yet." }];
  }
  return [];
}

const module = defineModule({
  id: "model-variant",
  name: "Model variant",

  // `modelId` is required (the backend copies a saved model); it is read and, on a fork, rewritten. `modelVariant` is what this node records.
  params: [
    { port: "modelId", required: true },
    { port: "modelVariant" },
  ],
  produces: ["modelVariant", "modelId"],

  // The one edge: a different model is a different copy, so this record is invalidated with it.
  affect: { modelId: ["modelVariant"] },

  // The form and the result it made are a handful of lines in the sidebar; `bottom` names where the copy stands.
  layout: ["sidebar", "bottom"],

  run: async (ctx) => {
    const gateway = modelVariantGateway();
    if (gateway === null) {
      throw new Error(
        "model-variant has no variant gateway: a host installs one with setModelVariantGateway() (shell/modelVariantGateway.ts)",
      );
    }

    const modelId = ctx.read("modelId");
    if (modelId === undefined) {
      throw new Error("model-variant needs a saved model (modelId) before it can make a variant");
    }

    // Read before writing — and the read is the guard against a second copy.
    const existing = ctx.read("modelVariant");
    if (existing !== undefined) {
      ctx.commit({});
      return;
    }

    // The name the field collected (its prefill, or whatever the user typed), consumed by this run: it names the
    // copy. A blank or untouched field is left to the gateway's own versioned title.
    const typed = takeDraft();
    const name = typed === null || typed.trim().length === 0 ? undefined : typed.trim();

    // The record and the switch, in one transaction; `modelId` was read above, so the rewrite is legal and a self-edge.
    const variant = await gateway.createVariant(modelId, name);
    ctx.commit({ modelVariant: variant, modelId: variant.variantModelId });
  },

  validate: (ctx) => issuesFor(ctx.store),
});

/** The `bottom` region: a status strip naming the node and whether it has made a variant. */
const StatusStrip: React.FC<ModuleViewProps> = ({ data, nodeId }) => {
  const { t } = useTranslation();
  const variant = data.modelVariant;
  const status =
    variant === undefined ? (
      <span className="text-amber-600 dark:text-amber-400">
        {t("modelBuilder.model-variant.bottom.notSet")}
      </span>
    ) : (
      <span className="text-emerald-600 dark:text-emerald-400">
        {t("modelBuilder.model-variant.bottom.ready", "{{id}}", { id: variant.variantModelId })}
      </span>
    );

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <span className="font-medium">{nodeId}</span>
      <span className="flex items-baseline gap-1.5">
        <span className="font-mono text-xs text-muted-foreground">modelVariant</span>
        {status}
      </span>
    </div>
  );
};

/** The `sidebar` region: name the variant, make it, then step aside for the frame's continue. */
const Sidebar: React.FC<ModuleViewProps> = ({ region, data, nodeId, run }) => {
  const { t } = useTranslation();
  const variant = data.modelVariant;

  // The name the field collects, held outside React so `run()` — this module's own press, and the frame's continue
  // — can read it. `null` until collected, so the field shows the suggestion until then.
  const draft = useDraft();
  const suggestion = suggestVariantName(String(data.modelName ?? ""));

  // Seed the draft with the suggested name, once per node: a name collected on one node must not reach another, and
  // a later edit by the user must not be clobbered by a re-render.
  const seededFor = useRef<string | null>(null);
  useEffect(() => {
    if (region !== "sidebar" || seededFor.current === nodeId) return;
    seededFor.current = nodeId;
    hold(nodeId, suggestion);
  }, [region, nodeId, suggestion]);

  // The frame's continue is enabled ONLY once a variant exists; until then the module says, in its own words, what
  // the step waits for. Published from the sidebar instance only, keyed on primitives so a re-render cannot loop.
  const ready = variant !== undefined;
  const waiting = t("modelBuilder.model-variant.waiting", "Create the variant to continue.");
  useEffect(() => {
    if (region !== "sidebar") return undefined;
    setContinueReady(nodeId, ready ? { ready: true } : { ready: false, waiting });
    return () => clearContinueReady(nodeId);
  }, [region, nodeId, ready, waiting]);

  return (
    <div className="flex h-full flex-col gap-4 overflow-auto">
      <div className="shrink-0">
        <h3 className="text-base font-semibold">{t("modelBuilder.model-variant.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("modelBuilder.model-variant.description")}
        </p>
      </div>

      {variant === undefined && (
        <div className="shrink-0 space-y-2">
          <label className="text-sm text-muted-foreground" htmlFor="model-variant-name">
            {t("modelBuilder.model-variant.nameLabel", "Variant name")}
          </label>
          <input
            id="model-variant-name"
            // The draft wins once collected; until then the field shows the suggested name.
            value={draft ?? suggestion}
            onChange={(event) => hold(nodeId, event.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          />
        </div>
      )}

      {variant !== undefined && (
        <div className="shrink-0 space-y-3">
          <p className="text-sm font-medium text-emerald-600 dark:text-emerald-400">
            {t("modelBuilder.model-variant.switchedTo")}
          </p>
          <dl className="space-y-1 text-sm">
            <div className="flex items-baseline justify-between gap-4 border-b border-border/60 pb-1">
              <dt className="text-muted-foreground">{t("modelBuilder.model-variant.titleLabel")}</dt>
              <dd className="whitespace-nowrap text-foreground">{variant.title ?? "—"}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 border-b border-border/60 pb-1">
              <dt className="text-muted-foreground">{t("modelBuilder.model-variant.idLabel")}</dt>
              <dd className="whitespace-nowrap tabular-nums text-foreground">{variant.variantModelId}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 border-b border-border/60 pb-1">
              <dt className="text-muted-foreground">{t("modelBuilder.model-variant.rootLabel")}</dt>
              <dd className="whitespace-nowrap tabular-nums text-foreground">{variant.rootModelId}</dd>
            </div>
          </dl>
        </div>
      )}

      {/* The module's own gesture: it MAKES the variant. The frame's continue is separate, and only leaves the step
          once this has landed — so there is no continue button of this module's own. */}
      {variant === undefined && (
        <button
          type="button"
          onClick={() => void run()}
          className="mt-auto w-full shrink-0 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground hover:opacity-90"
        >
          {t("modelBuilder.model-variant.create")}
        </button>
      )}
    </div>
  );
};

/** One component, one region: the frame renders this once per declared region. */
const Component: React.FC<ModuleViewProps> = (props) =>
  props.region === "bottom" ? <StatusStrip {...props} /> : <Sidebar {...props} />;

const builderModule: BuilderModule = {
  module,
  Component,
  // The test data: the input the node cannot run without — a saved model, and a name to suggest from.
  mock: {
    modelId: 1,
    modelName: "Wien",
  },
};

export default builderModule;
