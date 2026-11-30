-- Migration: store a Model Builder session beside its model (the T18 artefact).
-- Created: 2026-11
-- Description: One row per model, the same shape as model_meme_runs. The row *is* the artefact the
-- core already produces: the workflow reference, the projection and the base it was replayed from,
-- the applied log and a fingerprint of the projection. The placed `flow` column is added by 064.
--
-- `discarded` and `cursor` lived here until 064 replaced the pair with the placed `flow`; they are not
-- created any more, and 064's `DROP COLUMN IF EXISTS` is what converges a database that predates it.
-- Keeping this file to the current shape matters because `cmd/migrate` re-runs every .sql on every run
-- (no applied-migrations table): a statement here that names a column 064 drops fails forever after.
--
-- Loading adopts the stored projection as-is — no replay — and checks it against `fingerprint`;
-- replay stays the recovery path, not the load path. The transaction log lives in JSONB on purpose:
-- its shape belongs to the client that writes it, so a new transaction field costs a client change
-- and no migration.
CREATE TABLE IF NOT EXISTS model_sessions (
    model_id INTEGER PRIMARY KEY,
    workflow_id VARCHAR(255) NOT NULL,
    workflow_version INTEGER NOT NULL,
    initial JSONB NOT NULL,
    projection JSONB NOT NULL,
    log JSONB NOT NULL,
    fingerprint VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_model_sessions_model FOREIGN KEY (model_id) REFERENCES models(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_model_sessions_workflow ON model_sessions(workflow_id);

COMMENT ON TABLE model_sessions IS 'The Model Builder session for a model: the artefact (projection, log, placed flow)';
COMMENT ON COLUMN model_sessions.initial IS 'The projection the session started from — the base replay needs';
COMMENT ON COLUMN model_sessions.projection IS 'The projection at cursor — adopted on load without replay';
COMMENT ON COLUMN model_sessions.log IS 'The applied prefix of transactions (revisions 1..cursor)';
COMMENT ON COLUMN model_sessions.fingerprint IS 'Fingerprint of projection; a mismatch makes the loader replay the log instead';
