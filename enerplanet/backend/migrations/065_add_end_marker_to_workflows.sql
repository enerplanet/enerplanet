-- Migration: the workflow's end marking.
-- Created: 2026-11
-- Description: `isEnd` is declared by the document and mirrored into a column, the same rule `label`,
-- `version` and `is_subflow` already follow: the definition is what a session references, so what it
-- says about itself must travel with it, while the column is what a list or a lookup can read it from.
--
-- The end flow is the tail a resolved model always runs (save -> run Calliope -> run PyPSA -> result);
-- the builder appends it once invalidation resolves. At most one row carries the mark, enforced by a
-- partial unique index exactly as `is_default` is.
--
-- Idempotent on purpose: `cmd/migrate` keeps no applied-migrations table and re-executes every .sql in
-- this directory on every run, so a non-idempotent statement is re-run too (see 032/035/054 for what
-- that costs). `ALTER TABLE IF EXISTS` plus `ADD COLUMN IF NOT EXISTS` makes a second application a
-- no-op, the NOT NULL DEFAULT keeps every pre-existing row valid as the column appears, and
-- `CREATE UNIQUE INDEX IF NOT EXISTS` is safe to repeat.
ALTER TABLE IF EXISTS workflows ADD COLUMN IF NOT EXISTS is_end BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN workflows.is_end IS 'TRUE when the document is the end block a resolved model runs; at most one row, enforced by a partial unique index';

CREATE UNIQUE INDEX IF NOT EXISTS uq_workflows_one_end ON workflows (is_end) WHERE is_end;
