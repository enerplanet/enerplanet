package models

import (
	"time"

	"gorm.io/datatypes"
)

// ModelSession is the modular (Model Builder) session stored beside a model: the artefact the
// builder writes and reads — workflow reference, projection, flow, log, fingerprint — plus the
// lineage it belongs to.
//
// One row per model, like ModelMemeRun. The row *is* the artefact: a loader adopts Projection as-is
// and verifies it against Fingerprint, while replaying Log is the recovery path, not the load path.
// Flow and Log are JSONB on purpose — their shape belongs to the client that writes them, so a
// new field costs a client change and no migration.
//
// The row OUTLIVES its model: there is deliberately no foreign key on model_id (migration 066), because
// Lineage carries the checkpoints, and a checkpoint is the record of a model that COMPLETED — the very thing a
// restore reads. A session whose model is gone is not an orphan to be cleaned up; it is the history, and
// "missing" is the model row being absent rather than a flag that could go stale.
//
// Deliberately app-owned and isolated: legacy models simply have no row here, nothing in the legacy
// model path reads this table, and `PUT/GET /api/models/:id/session` is the only way in or out.
type ModelSession struct {
	ModelID uint `gorm:"primaryKey;column:model_id" json:"model_id"`

	// FamilyID is the family key this session belongs to, stored rather than joined for the same reason: the
	// model it came from may be gone. An original's is its own ModelID, which is what a family listing derives.
	FamilyID *uint `gorm:"column:family_id;index" json:"family_id,omitempty"`

	WorkflowID      string `gorm:"size:255;not null;column:workflow_id" json:"workflow_id"`
	WorkflowVersion int    `gorm:"not null;column:workflow_version" json:"workflow_version"`

	// Initial is the projection the session started from — the base replay needs.
	Initial datatypes.JSON `gorm:"type:jsonb;not null" json:"initial"`
	// Projection is the state the session was replayed to.
	Projection datatypes.JSON `gorm:"type:jsonb;not null" json:"projection"`
	// Log is the applied prefix of transactions.
	Log datatypes.JSON `gorm:"type:jsonb;not null;column:log" json:"log"`
	// Flow is the placed flow: the nodes the builder has laid out, the ones still to run included.
	Flow datatypes.JSON `gorm:"type:jsonb;not null" json:"flow"`

	// Fingerprint covers Projection only; a mismatch makes a loader replay Log instead.
	Fingerprint string `gorm:"size:255;not null" json:"fingerprint"`

	// Lineage is where this session branched from and what has been completed on it:
	// `{ forkedAt, checkpoints }`. JSONB for the same reason as Flow — the shape belongs to the client — and
	// embedded rather than its own table because it is read WITH the session, never queried across sessions.
	Lineage datatypes.JSON `gorm:"type:jsonb;not null;column:lineage" json:"lineage"`

	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func (ModelSession) TableName() string {
	return "model_sessions"
}

// ModelStatusIncomplete is the status the modular builder creates a model with, until its flow is
// complete and the save node promotes it to `draft`. The run paths refuse it (prepareModelRun), so
// an unfinished model can never be run against a configuration that does not exist yet.
//
// Declared here, not with the shared status constants: those live in the `infrastructure` submodule
// (`common/pkg/models`, re-exported from `common/pkg/contracts`), and nothing in this repo can add
// to them without a submodule edit and a pointer bump. The real authority for what the column
// accepts is the DB's `chk_model_status` CHECK — extended by migration 060 to include this value.
const ModelStatusIncomplete = "incomplete"
