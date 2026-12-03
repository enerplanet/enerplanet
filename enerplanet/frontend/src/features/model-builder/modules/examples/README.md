# Example modules — the templates

Two **teaching templates** a new module is copied from: `interactive/` — a step the user fills in and
submits — and `auto/` — a step that runs on arrival.

They are **not live modules**: neither is registered in the shell's catalogue, placed in the dev
flow, or imported by the app. They are also **not workspaces** and **not installable in place** —
each carries the `package.json` a *copy* needs, and its two `file:` dependencies are depth-relative,
correct from where a copy **lands** (`modules/<id>/`), not from where the template sits here. Do not
run `npm install` in the template directory.

## Copying one

```bash
cp -r src/features/model-builder/modules/examples/interactive \
      src/features/model-builder/modules/tariff-settings
```

Then change the id, the `name` and the `modelBuilder.<id>.` i18n prefix; register it in
`../shell/moduleRegistry.ts`; and make its test say something true about *it* rather than about the
example. `../README.md`'s "Adding a module" has the full walkthrough.

| template | what it is |
|---|---|
| `interactive/` | a step with a forward action: the user collects values and commits them. Declares **all four regions** on purpose — the demonstration of the frame. |
| `auto/` | a step with **no forward action**: it runs on arrival and advances by itself. Declares `overlay` (its run state) and `bottom`. |

For the full contract — the regions and their conventions, the map service, `seal`, the store rules,
`testSupport` and the slot conventions — read `../README.md`.

## The map: `layers`, `interactive` and `draw`

A module's map work is a **declaration**, not an imperative sequence. It names the layers it draws on, which of
them takes clicks, and a pure `draw` that puts its geometry on them — the frame calls `draw` whenever the store
moves, so the map stays a **projection of the store** rather than a record of its own.

The **catalogue** (`core/layers.ts`'s `LAYERS`) is the names geometry goes on, bottom to top: `availability`,
`area`, `buildings`, `cables`, `mvCables`, `transformers`. It exists so two modules never disagree about what a
layer is called or where it sits — use a catalogue name and its place in the stack comes for free.

```ts
layers: [{ id: LAYERS.buildings }, { id: LAYERS.cables }],   // catalogue names need nothing more
interactive: LAYERS.buildings,                                // the one layer that takes clicks while focused
draw: (map, data) => setFeatures(map, LAYERS.buildings, buildingsFrom(data)),
```

A **name of your own** is allowed, but only with an `above`: without one, nothing decides where it sits and two
modules could fight over the stack. `interactive` must name a layer the module actually claims, and a `draw()`
must have a layer to draw on — `contractIssues` rejects a claim that breaks either rule. `interactive/` is the
worked example: it brings `example-area` and puts it above the catalogue's area.

```ts
layers: [{ id: "example-area", above: LAYERS.area }],   // our own name, directly above the area
interactive: "example-area",
draw: (map) => setFeatures(map, "example-area", ringCollection(getDraft())),
```

**`setFeatures` is the one call a redraw makes**: it creates the layer (idempotently), **empties it**, then adds —
so drawing on every store change replaces the geometry instead of accumulating it. A module never sets the layer
*order*; it declares its layers and the frame places them.

A `draw` is **pure** — no React, no effects, no `nodeId`. A module that shows something the store does not hold
yet (the `interactive/` template's ring, drawn before it is committed) keeps it in a module-level draft read by
`draw` (`useSyncExternalStore`), never in a render's state, so the same call works whether or not the module is
mounted.
