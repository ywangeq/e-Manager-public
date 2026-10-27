import { normalizeIdentity, rowToScannerLease, normalizeLeaseIdentity, requireCurrentScannerLease } from "./schedule-control-sqlite-operation-support.mjs";
import { digest, canonicalTimestamp, boundedInteger, transaction, controlError } from "./schedule-control-sqlite-helpers.mjs";
import crypto from "node:crypto";
import { rowToControl } from "./schedule-control-sqlite-control-codecs.mjs";

// One injected connection; original transaction and fencing bodies are retained.
export function createScheduleControlSqliteScanner({ database, requireControl, requireActiveSnapshotRow, readControlRow, prepareIntentInTransaction }) {

  function claimScannerLease({ tenantScope, employeeId, scheduleId, ownerDigest, leaseDurationMs = 30_000, now = new Date() } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const safeOwnerDigest = digest(ownerDigest, "ownerDigest");
    const safeNow = canonicalTimestamp(now, "now");
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const expiresAt = new Date(Date.parse(safeNow) + duration).toISOString();
    return transaction(database, () => {
      const current = requireControl(identity);
      if (current.activation_state !== "active" || current.emergency_stop_active) return null;
      requireActiveSnapshotRow(current);
      if (current.scanner_lease_expires_at && current.scanner_lease_expires_at > safeNow) return null;
      const leaseId = `schedule-scan-lease-${crypto.randomUUID()}`;
      database.prepare(`
        UPDATE schedule_controls
        SET scanner_fencing_token = scanner_fencing_token + 1,
            scanner_lease_id = ?, scanner_owner_digest = ?, scanner_lease_expires_at = ?, updated_at = ?
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
          AND activation_state = 'active' AND emergency_stop_active = 0
          AND activation_snapshot_id IS NOT NULL AND activation_snapshot_digest IS NOT NULL
          AND (scanner_lease_expires_at IS NULL OR scanner_lease_expires_at <= ?)
      `).run(
        leaseId,
        safeOwnerDigest,
        expiresAt,
        safeNow,
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        safeNow,
      );
      const claimed = readControlRow(identity);
      if (claimed.scanner_lease_id !== leaseId) return null;
      return rowToScannerLease(claimed);
    });
  }

  function renewScannerLease({ tenantScope, employeeId, scheduleId, leaseId, ownerDigest, fencingToken, leaseDurationMs = 30_000, now = new Date() } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const lease = normalizeLeaseIdentity({ leaseId, ownerDigest, fencingToken });
    const safeNow = canonicalTimestamp(now, "now");
    const duration = boundedInteger(leaseDurationMs, 1, 86_400_000, "leaseDurationMs");
    const expiresAt = new Date(Date.parse(safeNow) + duration).toISOString();
    const result = database.prepare(`
      UPDATE schedule_controls
      SET scanner_lease_expires_at = ?, updated_at = ?
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND activation_state = 'active' AND emergency_stop_active = 0
        AND activation_snapshot_id IS NOT NULL AND activation_snapshot_digest IS NOT NULL
        AND scanner_lease_id = ? AND scanner_owner_digest = ? AND scanner_fencing_token = ?
        AND scanner_lease_expires_at > ?
    `).run(
      expiresAt,
      safeNow,
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      lease.leaseId,
      lease.ownerDigest,
      lease.fencingToken,
      safeNow,
    );
    return result.changes === 1 ? rowToScannerLease(readControlRow(identity)) : null;
  }

  function releaseScannerLease({ tenantScope, employeeId, scheduleId, leaseId, ownerDigest, fencingToken, releasedAt } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const lease = normalizeLeaseIdentity({ leaseId, ownerDigest, fencingToken });
    const now = canonicalTimestamp(releasedAt, "releasedAt");
    const result = database.prepare(`
      UPDATE schedule_controls
      SET scanner_lease_id = NULL, scanner_owner_digest = NULL, scanner_lease_expires_at = NULL, updated_at = ?
      WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
        AND scanner_lease_id = ? AND scanner_owner_digest = ? AND scanner_fencing_token = ?
    `).run(
      now,
      identity.tenantScope,
      identity.employeeId,
      identity.scheduleId,
      lease.leaseId,
      lease.ownerDigest,
      lease.fencingToken,
    );
    return result.changes === 1;
  }

  function commitCursorAndPrepareIntent({
    tenantScope,
    employeeId,
    scheduleId,
    leaseId,
    ownerDigest,
    fencingToken,
    expectedCursorAfter,
    throughInclusive,
    scheduledFor = null,
    committedAt,
  } = {}) {
    const identity = normalizeIdentity({ tenantScope, employeeId, scheduleId });
    const lease = normalizeLeaseIdentity({ leaseId, ownerDigest, fencingToken });
    const expectedCursor = canonicalTimestamp(expectedCursorAfter, "expectedCursorAfter");
    const through = canonicalTimestamp(throughInclusive, "throughInclusive");
    const now = canonicalTimestamp(committedAt, "committedAt");
    if (through < expectedCursor) throw controlError("schedule_control_cursor_not_monotonic");
    if (through > now) throw controlError("schedule_control_cursor_in_future");
    const slot = scheduledFor === null ? null : canonicalTimestamp(scheduledFor, "scheduledFor");
    if (slot && (slot <= expectedCursor || slot > through)) throw controlError("schedule_control_slot_outside_cursor_window");
    return transaction(database, () => {
      const current = requireControl(identity);
      requireCurrentScannerLease(current, lease, now);
      requireActiveSnapshotRow(current);
      if (current.cursor_after !== expectedCursor) throw controlError("schedule_control_cursor_conflict");
      let intent = null;
      if (slot) {
        intent = prepareIntentInTransaction({
          control: current,
          identity,
          scheduledFor: slot,
          scannerFencingToken: lease.fencingToken,
          now,
        });
      }
      const updated = database.prepare(`
        UPDATE schedule_controls
        SET cursor_after = ?, updated_at = ?
        WHERE tenant_scope = ? AND employee_id = ? AND schedule_id = ?
          AND cursor_after = ?
          AND activation_state = 'active' AND emergency_stop_active = 0
          AND scanner_lease_id = ? AND scanner_owner_digest = ? AND scanner_fencing_token = ?
          AND scanner_lease_expires_at > ?
      `).run(
        through,
        now,
        identity.tenantScope,
        identity.employeeId,
        identity.scheduleId,
        expectedCursor,
        lease.leaseId,
        lease.ownerDigest,
        lease.fencingToken,
        now,
      );
      if (updated.changes !== 1) throw controlError("schedule_control_scanner_fenced");
      return Object.freeze({ control: rowToControl(readControlRow(identity)), intent });
    });
  }

  return { claimScannerLease, renewScannerLease, releaseScannerLease, commitCursorAndPrepareIntent };
}
