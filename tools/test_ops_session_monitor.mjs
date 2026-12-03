import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createOpsSessionMonitorReader } from "../server/agent-runtime/ops-session-monitor-reader.mjs";

const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE execution_tasks (enqueue_seq INTEGER PRIMARY KEY, tenant_scope, task_id, session_id, employee_id,
    channel_id, execution_input_kind, created_at, updated_at, started_at, finished_at, status, last_error_code, attempt_count, events_pruned_through_seq);
  CREATE TABLE execution_operation_receipts (tenant_scope, task_id, tool_call_id, status);
  CREATE TABLE execution_task_events (tenant_scope, task_id, progress_stage);
  CREATE TABLE execution_task_runtime_evidence (tenant_scope, task_id, provider, model, request_count, input_tokens,
    output_tokens, total_tokens, PRIMARY KEY (tenant_scope, task_id));
`);
const insert = db.prepare("INSERT INTO execution_tasks VALUES (NULL,?,?,?,?,?,?,?,?,?,NULL,?,?,?,?)");
const before = "2026-11-01T05:00:00.000Z", after = "2026-12-03T06:00:00.000Z";
function task(id, { tenant = "a", session = "internal-session", employee = "e1", channel = "desktop",
  kind = "transcript_entry", created = before, status = "completed", error = null, attempts = 1, pruned = 0 } = {}) {
  insert.run(tenant, id, session, employee, channel, kind, created, after, attempts ? before : null, status, error, attempts, pruned);
}
task("private-failed", { status: "failed" });
task("private-done", { created: after });
task("private-unmetered", { session: "second", status: "waiting" });
task("private-unknown-provider", { channel: "feishu", status: "queued" });
task("private-foreign", { tenant: "b" });
task("private-other-employee", { employee: "e2", status: "running" });
task("private-unbound", { session: null });
task("private-non-chat", { kind: "incident_diagnosis" });
const evidence = db.prepare("INSERT INTO execution_task_runtime_evidence VALUES (?,?,?,'model',1,?,?,?)");
evidence.run("a", "private-failed", "p", 3, 4, 7);
evidence.run("a", "private-done", "p", 0, 0, 0);
evidence.run("a", "private-unknown-provider", "", null, null, null);
const reader = createOpsSessionMonitorReader(db);
const reference = (parts) => createHmac("sha256", "test").update(JSON.stringify(parts)).digest("hex").slice(0, 20);
const read = (filters = {}) => reader({ tenantScope: "a", until: after, provider: null, offset: 0, limit: 50,
  reference, ...filters });
const result = read();
assert.deepEqual(result.counts, { matched: 4, tasks: 5, running: 1, waiting: 2, withFailures: 1 });
const group = result.sessions.find((row) => row.taskCount === 2);
assert.equal(group.latestStatus, "completed");
assert.equal(group.totalTokens, 7);
assert.equal(group.reportedTasks, 2);
assert.equal(group.requestCount, 2);
assert.equal(result.sessions.filter((row) => row.totalTokens === null).length, 3);
assert.equal(read({ since: after, basis: "submitted" }).sessions[0].totalTokens, 0);
assert.equal(read({ since: after, basis: "activity" }).counts.matched, 4);
assert.equal(read({ provider: "" }).counts.matched, 1);
assert.equal(read({ provider: "p" }).counts.matched, 1);
assert.equal(read({ employeeId: "e2" }).counts.matched, 1);
assert.deepEqual([...read({ limit: 2 }).sessions, ...read({ limit: 2, offset: 2 }).sessions], result.sessions);
const scope = { sessionRef: group.sessionRef, employeeId: "e1", channelId: "desktop" };
const page = read({ ...scope, limit: 1 });
assert.equal(page.hasMore, true);
assert.equal(page.tasks[0].totalTokens, 0);
assert.equal(read({ ...scope, offset: 1 }).tasks[0].totalTokens, 7);
assert.equal(read({ ...scope, provider: "" }), null);
assert.equal(read({ ...scope, employeeId: "e2" }), null);
assert.equal(read({ ...scope, channelId: "feishu" }), null);
assert.equal(read({ ...scope, tenantScope: "b" }), null);
assert.doesNotMatch(JSON.stringify([result, page]), /private-|internal-session/);
// Isolate the evidence cases from the pagination fixture above.
const labelScope = { tenant: "labels", channel: "feishu" };
function labelTask(id, session, facts) { task(id, { ...labelScope, session, ...facts }); }
labelTask("gate", "no-call", { status: "failed", error: "execution_task_identity_revalidation_failed" });
labelTask("card", "no-call", {});
labelTask("queued", "no-call", { status: "queued", attempts: 0 });
labelTask("timeout", "unreported", { status: "timed_out", error: "provider_connect_timeout" });
labelTask("partial", "unreported", {});
labelTask("old", "uncertain", {});
labelTask("retry", "uncertain", { status: "failed", error: "execution_task_identity_revalidation_failed", attempts: 2 });
labelTask("other-tenant-receipt", "uncertain", {});
labelTask("card-with-provider-stage", "uncertain", {});
labelTask("pruned-card", "uncertain", { pruned: 1 });
labelTask("never-started", "uncertain", { status: "queued", attempts: 0 });
labelTask("known-call", "mixed", { status: "failed", error: "execution_task_identity_revalidation_failed" });
labelTask("old-turn", "mixed", {});
const receipt = db.prepare("INSERT INTO execution_operation_receipts VALUES (?,?,'confirmation:example','succeeded')");
for (const id of ["card", "card-with-provider-stage", "pruned-card"]) receipt.run("labels", id);
receipt.run("other", "other-tenant-receipt");
db.prepare("INSERT INTO execution_task_events VALUES ('labels',?,'provider')").run("card-with-provider-stage");
evidence.run("labels", "partial", "p", 0, null, null);
evidence.run("labels", "known-call", "p", null, null, null);
const labels = { tenantScope: "labels", employeeId: "e1", channelId: "feishu" };
const sessionRef = (name) => reference(["session", "labels", "e1", "feishu", name]);
for (const [session, summary, taskStates] of [
  ["no-call", "not_requested", ["not_requested", "not_requested", "not_requested"]],
  ["unreported", "requested", ["requested", "requested"]],
  ["uncertain", "unknown", ["not_requested", "unknown", "unknown", "unknown", "unknown", "unknown"]],
  ["mixed", "unknown", ["requested", "unknown"]],
]) {
  const ref = sessionRef(session);
  const row = read(labels).sessions.find((s) => s.sessionRef === ref);
  assert.equal(row.modelCallState, summary);
  assert.equal(row.totalTokens, null);
  const { tasks } = read({ ...labels, sessionRef: ref });
  assert.deepEqual(tasks.map((t) => t.modelCallState).sort(), taskStates);
}
assert.equal(read({ ...labels, sessionRef: sessionRef("unreported"), provider: "p" }).tasks[0].inputTokens, 0);
assert.equal(page.tasks[0].modelCallState, "requested");
const overview = read({ view: "overview", limit: 1, offset: 2 });
assert.deepEqual(overview.daily.map((row) => ({ ...row })), [{ day: "2026-12-03", sessions: 4, tasks: 5, failed: 1,
  reported: 2, not_requested: 0, unreported: 1, unknown: 2,
  failedCoverage: { reported: 1, not_requested: 0, unreported: 0, unknown: 0 } }]);
const classes = ["reported", "not_requested", "unreported", "unknown"];
for (const row of read({ ...labels, view: "overview" }).daily) {
  assert.equal(classes.reduce((n, key) => n + row[key], 0), row.tasks);
  for (const coverage of classes) {
    const filters = { ...labels, coverage, day: row.day };
    const list = read(filters);
    assert.equal(list.sessions.reduce((n, s) => n + s.taskCount, 0), row[coverage]);
    for (const session of list.sessions) {
      const detail = read({ ...filters, sessionRef: session.sessionRef });
      assert.equal(detail.tasks.length, session.taskCount);
      for (const t of detail.tasks) {
        const expected = t.totalTokens != null ? "reported" : t.modelCallState === "requested" ? "unreported" : t.modelCallState;
        assert.equal(expected, coverage);
      }
    }
  }
}
assert.equal(read({ ...scope, coverage: "unknown" }), null);
task("private-midnight", { created: "2026-11-01T16:00:00.000Z" });
const submitted = read({ basis: "submitted", view: "overview" }).daily;
assert.deepEqual(submitted.map((row) => row.day), ["2026-11-01", "2026-11-02", "2026-12-03"]);
assert.equal(read({ basis: "submitted", day: "2026-11-02" }).sessions[0].taskCount, 1);
assert.equal(read({ view: "overview", employeeId: "e1", provider: "p" }).daily[0].tasks, 2);
assert.equal(read({ view: "overview", provider: "" }).daily[0].unreported, 1);
assert.equal(read({ view: "overview", channelId: "absent" }).daily.length, 0);
// A later success in the same conversation must not hide the earlier failure.
const faultScope = { outcome: "failed", employeeId: "e1", channelId: "desktop", day: "2026-12-03" };
assert.equal(read(faultScope).sessions[0].latestStatus, "failed");
assert.equal(read(faultScope).counts.tasks, 1);
assert.equal(read({ ...faultScope, sessionRef: group.sessionRef }).tasks[0].totalTokens, 7);
assert.equal(read({ ...faultScope, basis: "submitted" }).sessions.length, 0);
assert.equal(read({ ...faultScope, provider: "" }).sessions.length, 0);
for (const status of ["lost", "timed_out", "blocked", "canceled", "rejected"]) {
  task("check-" + status, { status, session: status });
}
const dayOverview = read({ ...faultScope, outcome: "", view: "overview" }).daily[0];
assert.equal(dayOverview.failed, 3);
assert.deepEqual(dayOverview.failedCoverage, { reported: 1, not_requested: 0, unreported: 0, unknown: 2 });
const byPage = read({ ...faultScope, limit: 1 });
assert.equal(byPage.counts.tasks, dayOverview.failed);
assert.equal(byPage.hasMore, true);
for (const coverage of classes) {
  const list = read({ ...faultScope, coverage });
  assert.equal(list.counts?.tasks ?? 0, dayOverview.failedCoverage[coverage]);
  for (const session of list.sessions) {
    const detail = read({ ...faultScope, coverage, sessionRef: session.sessionRef });
    assert.equal(detail.tasks.length, session.taskCount);
    assert.ok(detail.tasks.every(t => ["failed", "timed_out", "lost"].includes(t.status)));
  }
}
// Group across all matching sessions before limiting the employee page.
const employees = read({ view: "employees" });
assert.equal(employees.employeeCount, 2);
assert.deepEqual(employees.counts, read().counts);
const firstGroupPage = read({ view: "employees", limit: 1 });
assert.equal(firstGroupPage.hasMore, true);
assert.deepEqual([...firstGroupPage.employees, ...read({ view: "employees", limit: 1, offset: 1 }).employees], employees.employees);
for (const filter of [{}, { day: "2026-12-03", outcome: "failed" }, { provider: "" },
  { basis: "submitted", day: "2026-11-01", channelId: "desktop" }, { coverage: "unreported" }, { coverage: "unknown" }]) {
  const groups = read({ ...filter, view: "employees" });
  for (const group of groups.employees) {
    const childFilter = { ...filter, employeeId: group.employeeId };
    assert.equal(group.sessionCount, read(childFilter).counts.matched);
    assert.equal(group.taskCount, read(childFilter).counts.tasks);
    for (const [key, field] of [["unreported", "unreportedTasks"], ["unknown", "unknownTasks"]]) {
      const expected = filter.coverage && filter.coverage !== key ? 0 : (read({ ...childFilter, coverage: key }).counts?.tasks ?? 0);
      assert.equal(group[field], expected);
    }
    const measured = read(childFilter).sessions.filter(s => s.totalTokens != null);
    assert.equal(group.totalTokens, measured.length ? measured.reduce((n,s) => n+s.totalTokens,0) : null);
  }
}
assert.equal(read({ view: "employees", employeeId: "e1", provider: "p" }).employees[0].sessionCount, 1);
assert.equal(read({ view: "employees", tenantScope: "absent" }).employees.length, 0);
assert.doesNotMatch(JSON.stringify(employees), /internal-session|private-|sessionRef/);
// Standalone work can have an internal session id without being a chat.
const employee = "event-worker";
for (const [id, status] of [["approval-one", "failed"], ["approval-two", "failed"], ["approval-three", "completed"]]) {
  task(id, { employee, channel: "trigger", kind: "artifact_ref", session: "internal-link", status });
}
evidence.run("a", "approval-three", "p", 4, 3, 7);
task("scheduled", { employee, channel: "schedule", kind: "artifact_ref", session: null, status: "waiting" });
task("chat", { employee });
task("foreign-approval", { employee, channel: "trigger", kind: "artifact_ref", tenant: "b" });
const all = { scope: "allTasks", employeeId: employee };
const activity = read(all);
assert.deepEqual(activity.counts, { matched: 1, tasks: 5, running: 0, waiting: 1, withFailures: 2 });
assert.equal(activity.activities.length, 3);
assert.equal(read({ employeeId: employee }).counts.tasks, 1);
const totals = read({ ...all, view: "employees" }).employees[0];
assert.equal(totals.standaloneTasks, 4);
assert.equal(totals.sessionCount, 1);
assert.equal(totals.totalTokens, 7);
const daily = read({ ...all, view: "overview" }).daily[0];
assert.deepEqual([daily.tasks, daily.sessions, daily.failed], [5, 1, 2]);
const isolated = { ...all, channelId: "trigger", day: "2026-12-03", outcome: "failed" };
assert.equal(read(isolated).counts.matched, 0);
const first = read({ ...isolated, view: "standalone", limit: 1 });
assert.ok(first.hasMore);
const next = read({ ...isolated, view: "standalone", limit: 1, offset: 1 });
assert.equal(next.hasMore, false);
assert.notEqual(first.tasks[0].taskRef, next.tasks[0].taskRef);
assert.ok([first, next].every(p => p.tasks[0].status === "failed"));
assert.doesNotMatch(JSON.stringify([activity, first, next]), /approval-one|internal-link/);
const tokenDetail = read({ ...all, channelId: "trigger", provider: "p", coverage: "reported", view: "standalone" });
assert.deepEqual(tokenDetail.tasks.map(t => t.totalTokens), [7]);
assert.equal(read({ ...all, channelId: "desktop", view: "standalone" }).tasks.length, 0);
const expected = db.prepare("SELECT count(*) AS n FROM execution_tasks WHERE tenant_scope = 'a'").get().n;
assert.equal(read({ scope: "allTasks", view: "employees" }).counts.tasks, expected);
db.close();
console.log("Ops session grouping, usage coverage, scoped drilldown and pagination passed");
