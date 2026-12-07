# `grid-editor`

Adjust the grid `grid-generation` made — the second, optional pass over it. Scaffolded from the
`interactive` example with `scripts/new-module.mjs grid-editor interactive "Grid editor"`.

## What it does

Reads the grid ports (`buildings`, `transformers`) and writes them back with the user's adjustments applied:

- **reconnect** a building to a different transformer (its `grid_result_id` — what the power-flow topology reads),
- **move** a transformer,
- **add** a transformer,
- **remove** a transformer.

Client-side only: the edits are pure GeoJSON/topology changes to the store, so a whole adjustment is **one
transaction** the frame's Continue commits (undoable, unlike the legacy configurator). The pure logic lives in
`applyDraft`, exported and pinned by the module's tests with no browser.

## Scope limits (deliberate)

- **No cable re-routing.** The low-voltage cable polylines are left as generated; a reconnect changes the
  building's `grid_result_id`, not the cable geometry. A client cannot road-route cables the way pylovo does.
- **It reads and writes the same ports as `grid-generation`** — a *transformer* step, not an independent
  re-maker. The frame draws every placed module in flow order, so placed after the generator this module's
  `draw` wins. (This is the shape `core/hasLaterProducer` accounts for: a later producer that *requires* the port
  it makes must not excuse the earlier producer's loss.)

## Interactions

Pick a mode in the sidebar, then act on the map. While a mode is armed the `map` region swaps which catalogue
layer takes the click and floats a small card naming the mode:

- **Connect** — the buildings layer takes the click; click buildings to select them, choose the target transformer
  in the sidebar, then connect. The choice layer highlights the selection.
- **Move** — the transformers layer takes the click; click a transformer, then click where it goes (the map's own
  `requestPoint`).
- **Add** — `requestPoint` captures one point; a transformer is collected there at the size chosen in the sidebar.
- **Remove** — click a transformer to mark it (click again to keep it); marked ones show on the choice layer.

The frame's **Continue** commits the whole collected draft as one transaction; **Discard** drops it.

## Structure

- `index.tsx` — the contract (`defineModule`), the pure edit logic (`applyDraft`, `hasEdits`, …) and the UI.
- `index.test.ts` — the declaration, the pure logic, and a run through the real engine.

The map interactions (the modes and the click/`requestPoint` gestures) live in the `map` region; the store is
the only state, and the frame's Continue is the one commit.
