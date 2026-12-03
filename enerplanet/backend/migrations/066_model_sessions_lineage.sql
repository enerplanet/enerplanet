-- The session outlives its model, and carries its own lineage.
--
-- 1. NO FOREIGN KEY, deliberately. A checkpoint lives ON the session row, so deleting a model must not take the
--    session with it — the row recording a completed model is exactly what a restore reads. "Missing" is the
--    model row being absent, checked at read time; a marker column could go stale if an id were ever reused,
--    and this cannot.
-- 2. `family_id` — the family key, STORED rather than joined, for the same reason: the model it came from may
--    be gone. For an original it is its own id, which is what `model_family`'s
--    `COALESCE(group_id, parent_model_id, id)` yields for one.
-- 3. `lineage` — `{ forkedAt, checkpoints }`: where this session branched from, and every completion recorded
--    on it. Embedded rather than its own table: it is read with the session and never queried across sessions.
--
-- Every statement is re-runnable: `cmd/migrate` re-applies every file on every run, so an unguarded one is a
-- migration that works once and then fails forever.
ALTER TABLE IF EXISTS model_sessions DROP CONSTRAINT IF EXISTS fk_model_sessions_model;

ALTER TABLE IF EXISTS model_sessions ADD COLUMN IF NOT EXISTS family_id INTEGER;
ALTER TABLE IF EXISTS model_sessions
    ADD COLUMN IF NOT EXISTS lineage JSONB NOT NULL DEFAULT '{"forkedAt": null, "checkpoints": []}'::jsonb;

-- Existing rows predate families: an original's family key is its own model id.
UPDATE model_sessions SET family_id = model_id WHERE family_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_model_sessions_family ON model_sessions(family_id);

COMMENT ON TABLE model_sessions IS 'The Model Builder session — the artefact, the placed flow, and its lineage. Outlives its model so a completed model can be restored.';
COMMENT ON COLUMN model_sessions.family_id IS 'The family key this session belongs to, stored not joined: the model it came from may be gone';
COMMENT ON COLUMN model_sessions.lineage IS 'JSONB {forkedAt, checkpoints}: the revision this session branched from, and every completion recorded on it';
