import { normalizeScheduleBusinessOwnerAcceptanceRevisionV2 } from "./schedule-business-owner-acceptance.mjs";
import { normalizeIdentity } from "./schedule-control-sqlite-operation-support.mjs";
import { nonNegativeInteger, controlError, digest, transaction, deepFreeze, boundedInteger, positiveInteger } from "./schedule-control-sqlite-helpers.mjs";
import { rowToBusinessOwnerAcceptance } from "./schedule-control-sqlite-acceptance-codecs.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteAcceptance({ database }) {

  function recordBusinessOwnerAcceptanceV2({
    revision,
    expectedAcceptanceVersion,
    expectedPreviousRevisionDigest,
  } = {}) {
    const acceptance = normalizeScheduleBusinessOwnerAcceptanceRevisionV2(revision);
    const identity = normalizeIdentity(acceptance.candidate);
    const expectedVersion = nonNegativeInteger(expectedAcceptanceVersion, "expectedAcceptanceVersion");
    if (acceptance.acceptanceVersion !== expectedVersion + 1 ||
      acceptance.previousAcceptanceVersion !== expectedVersion) {
      throw controlError("schedule_control_owner_acceptance_version_conflict");
    }
    let expectedPreviousDigest = null;
    if (expectedVersion === 0) {
      if (expectedPreviousRevisionDigest !== null) {
        throw controlError("schedule_control_owner_acceptance_previous_digest_invalid");
      }
    } else {
      expectedPreviousDigest = digest(expectedPreviousRevisionDigest, "expectedPreviousRevisionDigest");
    }

    return transaction(database, () => {
      const head = readBusinessOwnerAcceptanceHeadRow(identity);
      const existingRevisionRow = readBusinessOwnerAcceptanceRevisionRow(identity, acceptance.acceptanceVersion);
      if (existingRevisionRow) {
        const existing = rowToBusinessOwnerAcceptance(existingRevisionRow);
        if (existing.revisionDigest !== acceptance.revisionDigest) {
          throw controlError("schedule_control_owner_acceptance_revision_conflict");
        }
        if (existingRevisionRow.previous_revision_digest !== expectedPreviousDigest) {
          throw controlError("schedule_control_owner_acceptance_previous_digest_conflict");
        }
        if (!head || head.acceptance_version !== existing.acceptanceVersion ||
          head.revision_digest !== existing.revisionDigest) {
          throw controlError("schedule_control_owner_acceptance_version_conflict");
        }
        return deepFreeze({ created: false, acceptance: existing });
      }

      const currentVersion = Number(head?.acceptance_version || 0);
      if (currentVersion !== expectedVersion) {
        throw controlError("schedule_control_owner_acceptance_version_conflict");
      }
      if (expectedVersion > 0 && (!head || head.revision_digest !== expectedPreviousDigest)) {
        throw controlError("schedule_control_owner_acceptance_previous_digest_conflict");
      }
      const currentAcceptance = head ? requireBusinessOwnerAcceptanceHeadRevision(identity, head) : null;
      if (acceptance.decision === "revoked") {
        if (!currentAcceptance || currentAcceptance.decision !== "accepted" ||
          currentAcceptance.candidate.candidateDigest !== acceptance.candidate.candidateDigest) {
          throw controlError("schedule_control_owner_acceptance_revoke_transition_invalid");
        }
      } else if (currentAcceptance?.decision === "accepted" &&
        currentAcceptance.candidate.candidateDigest === acceptance.candidate.candidateDigest) {
        throw controlError("schedule_control_owner_acceptance_refresh_not_allowed");
      }

      const serialized = JSON.stringify(acceptance);
      database.prepare(`
        INSERT INTO schedule_business_owner_acceptance_revisions (
          tenant_scope, employee_id, schedule_id, acceptance_version,
          revision_digest, previous_revision_digest, decision, candidate_digest,
          revision_json, decided_at, acceptance_contract_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        acceptance.acceptanceVersion,
        acceptance.revisionDigest,
        expectedPreviousDigest,
        acceptance.decision,
        acceptance.candidate.candidateDigest,
        serialized,
        acceptance.decidedAt,
        acceptance.contractVersion,
      );
      database.prepare(`
        INSERT INTO schedule_business_owner_acceptance_heads (
          tenant_scope, employee_id, schedule_id, acceptance_version, revision_digest, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_scope, employee_id, schedule_id) DO UPDATE SET
          acceptance_version = excluded.acceptance_version,
          revision_digest = excluded.revision_digest,
          updated_at = excluded.updated_at
      `).run(
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        acceptance.acceptanceVersion,
        acceptance.revisionDigest,
        acceptance.decidedAt,
      );
      return deepFreeze({ created: true, acceptance });
    });
  }

  function getBusinessOwnerAcceptance(value = {}) {
    const identity = normalizeIdentity(value);
    const joined = readBusinessOwnerAcceptanceHeadRevisionRow(identity);
    if (joined) return requireBusinessOwnerAcceptanceJoinedRevision(joined);
    if (hasBusinessOwnerAcceptanceRevision(identity)) {
      throw controlError("schedule_control_owner_acceptance_head_invalid");
    }
    return null;
  }

  function listBusinessOwnerAcceptanceHistory(value = {}, { limit = 50, beforeVersion = null } = {}) {
    const identity = normalizeIdentity(value);
    const safeLimit = boundedInteger(limit, 1, 100, "limit");
    const before = beforeVersion === null ? null : positiveInteger(beforeVersion, "beforeVersion");
    const rows = database.prepare(`
      SELECT * FROM schedule_business_owner_acceptance_revisions
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND (? IS NULL OR acceptance_version < ?)
      ORDER BY acceptance_version DESC
      LIMIT ?
    `).all(
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      before,
      before,
      safeLimit + 1,
    );
    const head = readBusinessOwnerAcceptanceHeadRow(identity);
    if (!head) {
      if (rows.length > 0 || hasBusinessOwnerAcceptanceRevision(identity)) {
        throw controlError("schedule_control_owner_acceptance_head_invalid");
      }
      return [];
    }
    requireBusinessOwnerAcceptanceHeadRevision(identity, head);
    for (let index = 0; index + 1 < rows.length; index += 1) {
      requireBusinessOwnerAcceptanceHistoryLink(rows[index], rows[index + 1]);
    }
    if (rows.length > 0) {
      if (before === null) {
        if (rows[0].acceptance_version !== head.acceptance_version ||
          rows[0].revision_digest !== head.revision_digest) {
          throw controlError("schedule_control_owner_acceptance_history_invalid");
        }
      } else {
        const upperAnchor = database.prepare(`
          SELECT * FROM schedule_business_owner_acceptance_revisions
          WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND acceptance_version >= ?
          ORDER BY acceptance_version ASC
          LIMIT 1
        `).get(identity.tenantScope, identity.employeeId, identity.scheduleId, before) || null;
        if (upperAnchor) {
          requireBusinessOwnerAcceptanceHistoryLink(upperAnchor, rows[0]);
        } else if (rows[0].acceptance_version !== head.acceptance_version ||
          rows[0].revision_digest !== head.revision_digest) {
          throw controlError("schedule_control_owner_acceptance_history_invalid");
        }
      }
      if (rows.length <= safeLimit) {
        const oldest = rows.at(-1);
        if (oldest.acceptance_version !== 1 || oldest.previous_revision_digest !== null) {
          throw controlError("schedule_control_owner_acceptance_history_invalid");
        }
      }
    }
    return rows.slice(0, safeLimit).map(rowToBusinessOwnerAcceptance);
  }

  function readBusinessOwnerAcceptanceHeadRow(identity) {
    return database.prepare(`
      SELECT * FROM schedule_business_owner_acceptance_heads
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId) || null;
  }

  function readBusinessOwnerAcceptanceRevisionRow(identity, acceptanceVersion) {
    return database.prepare(`
      SELECT * FROM schedule_business_owner_acceptance_revisions
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ? AND acceptance_version = ?
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId, acceptanceVersion) || null;
  }

  function hasBusinessOwnerAcceptanceRevision(identity) {
    return Boolean(database.prepare(`
      SELECT 1 FROM schedule_business_owner_acceptance_revisions
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
      LIMIT 1
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId));
  }

  function readBusinessOwnerAcceptanceHeadRevisionRow(identity) {
    return database.prepare(`
      SELECT
        head.acceptance_version AS head_acceptance_version,
        head.revision_digest AS head_revision_digest,
        revision.*
      FROM schedule_business_owner_acceptance_heads AS head
      LEFT JOIN schedule_business_owner_acceptance_revisions AS revision
        ON revision.tenant_scope = head.tenant_scope
        AND revision.employee_id = head.employee_id
        AND revision.schedule_id = head.schedule_id
        AND revision.acceptance_version = head.acceptance_version
      WHERE head.tenant_scope = ? AND head.employee_id = ? AND head.schedule_id = ?
    `).get(identity.tenantScope, identity.employeeId, identity.scheduleId) || null;
  }

  function requireBusinessOwnerAcceptanceHeadRevision(identity, head) {
    const joined = readBusinessOwnerAcceptanceHeadRevisionRow(identity);
    if (!joined || joined.head_acceptance_version !== head.acceptance_version ||
      joined.head_revision_digest !== head.revision_digest) {
      throw controlError("schedule_control_owner_acceptance_head_invalid");
    }
    return requireBusinessOwnerAcceptanceJoinedRevision(joined);
  }

  function requireBusinessOwnerAcceptanceJoinedRevision(row) {
    if (!row.revision_digest || row.head_acceptance_version !== row.acceptance_version ||
      row.head_revision_digest !== row.revision_digest) {
      throw controlError("schedule_control_owner_acceptance_head_invalid");
    }
    return rowToBusinessOwnerAcceptance(row);
  }

  function requireBusinessOwnerAcceptanceHistoryLink(newer, older) {
    rowToBusinessOwnerAcceptance(newer);
    rowToBusinessOwnerAcceptance(older);
    if (newer.acceptance_version !== older.acceptance_version + 1 ||
      newer.previous_revision_digest !== older.revision_digest) {
      throw controlError("schedule_control_owner_acceptance_history_invalid");
    }
  }

  return { recordBusinessOwnerAcceptanceV2, getBusinessOwnerAcceptance, listBusinessOwnerAcceptanceHistory, readBusinessOwnerAcceptanceHeadRow, readBusinessOwnerAcceptanceRevisionRow, hasBusinessOwnerAcceptanceRevision, readBusinessOwnerAcceptanceHeadRevisionRow, requireBusinessOwnerAcceptanceHeadRevision, requireBusinessOwnerAcceptanceJoinedRevision, requireBusinessOwnerAcceptanceHistoryLink };
}
