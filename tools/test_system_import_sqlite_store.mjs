import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createSystemImportPersistence } from "../server/system-import-persistence.mjs";
import { createSystemImportSqliteStore, initializeSystemImportSqliteStore } from "../server/system-import-sqlite-store.mjs";
import { createSystemImportGovernanceRepository } from "../server/system-import-governance-repository.mjs";
import { SYSTEM_IMPORT_COLLECTIONS } from "../server/system-import-state-store.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "governance-assets-"));
const file = path.join(dir, "assets.sqlite");
const options = { cleanText: String, cleanList: value => value, draftId: () => "fixture", getPreReviewWorkers: () => [], initialSkills: [{ id: "seed" }] };
let store, second;
try {
  assert.throws(() => createSystemImportPersistence({ storePath: file, mode: "sqlite" }));
  assert.equal(fs.existsSync(file), false, "runtime must not initialize absent storage");
  assert.throws(() => createSystemImportPersistence({ storePath: file, mode: "guessed" }));
  initializeSystemImportSqliteStore(file);
  store = createSystemImportPersistence({ storePath: file, mode: "sqlite" });
  assert.equal(store.descriptor.kind, "sqlite-asset-store");
  assert.equal(store.descriptor.path, "");
  const repo = createSystemImportGovernanceRepository({ ...options, persistence: store });
  const refs = SYSTEM_IMPORT_COLLECTIONS.slice(0, 8).map(name => [name, repo[name]]);
  for (const [name, map] of refs) {
    map.set("asset-a", { id: "asset-a", unknown: { future: name }, version: "v1" });
    map.set("asset-b", { id: "asset-b", unknown: { retained: true } });
  }
  assert.equal(repo.persist().ok, true);
  const snapshot = repo.snapshot();
  repo.publishedBusinessSkills.clear(); repo.restore(snapshot);
  for (const [name, ref] of refs) assert.equal(repo[name], ref);
  assert.deepEqual(repo.snapshot(), snapshot);
  second = createSystemImportPersistence({ storePath: file, mode: "sqlite" });
  const stale = createSystemImportGovernanceRepository({ ...options, persistence: second });
  const inspect = new DatabaseSync(file);
  inspect.exec("CREATE TABLE future_table (opaque TEXT); INSERT INTO future_table VALUES('retained'); CREATE TABLE write_audit (collection TEXT, asset_id TEXT); CREATE TRIGGER asset_update_audit AFTER UPDATE ON governance_asset_rows BEGIN INSERT INTO write_audit VALUES(NEW.collection,NEW.asset_id); END;");
  repo.publishedBusinessSkills.set("asset-a", { ...repo.publishedBusinessSkills.get("asset-a"), version: "v2" });
  assert.equal(repo.persist().ok, true);
  assert.deepEqual(inspect.prepare("SELECT * FROM write_audit").all().map(row => ({ ...row })), [{ collection: "publishedBusinessSkills", asset_id: "asset-a" }], "one-asset change must not rewrite other rows");
  const committed = store.rawSnapshot();
  assert.match(stale.persist().error, /stale_writer/);
  assert.deepEqual(store.rawSnapshot(), committed);
  for (const name of ["digitalEmployeeReviews", "mvpDigitalEmployeeStates", "mvpSkillPublications", "publishedBusinessSkills", "runtimeSkillProjections", "catalogSkillReviewStates"]) {
    const saved = repo.snapshot(); repo[name].clear();
    assert.match(repo.persist().error, /asset_removal_not_supported/);
    assert.deepEqual(store.rawSnapshot(), committed); repo.restore(saved);
  }
  inspect.exec("CREATE TRIGGER abort_asset_update BEFORE UPDATE ON governance_asset_rows WHEN NEW.collection='publishedBusinessSkills' BEGIN SELECT RAISE(ABORT,'fixture_atomic_failure'); END;");
  const saved = repo.snapshot();
  repo.importJobs.set("new-job", { id: "new-job" });
  repo.publishedBusinessSkills.set("asset-a", { version: "rejected" });
  assert.equal(repo.persist().ok, false);
  assert.deepEqual(store.rawSnapshot(), committed, "mid-transaction failure cannot partially save another collection");
  repo.restore(saved); inspect.exec("DROP TRIGGER abort_asset_update;");
  repo.importJobs.delete("asset-a"); assert.equal(repo.persist().ok, true);
  assert.equal(Object.hasOwn(store.load().importJobs, "asset-a"), false, "non-durable history removal follows original contract");
  assert.equal(inspect.prepare("SELECT opaque FROM future_table").get().opaque, "retained");
  inspect.close(); second.close(); second = null; store.close();
  store = createSystemImportPersistence({ storePath: file, mode: "sqlite" });
  assert.equal(store.load().publishedBusinessSkills["asset-a"].version, "v2");
  const reopened = createSystemImportGovernanceRepository({ ...options, persistence: store });
  assert.equal(reopened.governedSkillById.get("asset-a").version, "v2");
  store.close(); store = null;

  // A driver exception after actual COMMIT cannot return ordinary failure and
  // make a caller restore old memory. It exits; the committed asset survives.
  const moduleUrl = new URL("../server/system-import-sqlite-store.mjs", import.meta.url).href;
  const stateUrl = new URL("../server/system-import-state-store.mjs", import.meta.url).href;
  const script = `import {DatabaseSync} from 'node:sqlite'; import {createSystemImportSqliteStore} from ${JSON.stringify(moduleUrl)}; import {SYSTEM_IMPORT_COLLECTIONS} from ${JSON.stringify(stateUrl)};
    const store=createSystemImportSqliteStore({storePath:process.argv[1]}); const loaded=store.load(); const maps=Object.fromEntries(SYSTEM_IMPORT_COLLECTIONS.slice(0,8).map(n=>[n,new Map(Object.entries(loaded[n]))])); maps.importJobs.set('postcommit',{id:'postcommit'});
    const original=DatabaseSync.prototype.exec; DatabaseSync.prototype.exec=function(sql){const result=original.call(this,sql);if(sql==='COMMIT')throw new Error('fixture_after_commit');return result;};
    store.persist({...maps,expectedRevision:loaded.storeRevision,skillAgentPreReview:{snapshot:()=>({executions:loaded.agentPreReviewExecutions,qualityEvents:loaded.agentPreReviewQualityEvents})},cleanText:String}); process.exit(99);`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, file], { encoding: "utf8" });
  assert.equal(child.status, 70, child.stderr);
  assert.match(child.stderr, /committed_durability_uncertain/);
  store = createSystemImportSqliteStore({ storePath: file }); assert.equal(store.load().importJobs.postcommit.id, "postcommit"); store.close(); store = null;

  const corrupt = path.join(dir, "corrupt.sqlite"); fs.writeFileSync(corrupt, "invalid");
  assert.throws(() => createSystemImportSqliteStore({ storePath: corrupt }));
  const forged = path.join(dir, "forged.sqlite"); initializeSystemImportSqliteStore(forged);
  const db = new DatabaseSync(forged);
  db.exec("ALTER TABLE governance_asset_rows RENAME TO old_assets; CREATE TABLE governance_asset_rows(collection TEXT,asset_id TEXT,payload_json TEXT);"); db.close();
  assert.throws(() => createSystemImportSqliteStore({ storePath: forged }), /schema_invalid/);
  const mismatched = path.join(dir, "mismatch.sqlite"); initializeSystemImportSqliteStore(mismatched);
  const bad = new DatabaseSync(mismatched);
  bad.prepare("INSERT INTO governance_asset_rows VALUES(?,?,?)").run("publishedBusinessSkills", "unknown", "{}");
  bad.prepare("UPDATE governance_store_meta SET collections_json=?").run('["importJobs"]'); bad.close();
  assert.throws(() => createSystemImportSqliteStore({ storePath: mismatched }), /collection_invalid/);
  const replacement = path.join(dir, "replacement.sqlite");
  assert.throws(() => initializeSystemImportSqliteStore(replacement, { populate: () => { fs.renameSync(replacement, replacement + ".owned"); fs.writeFileSync(replacement, "foreign replacement"); throw new Error("fixture"); } }));
  assert.equal(fs.readFileSync(replacement, "utf8"), "foreign replacement", "failure cleanup cannot delete a replacement owned by another writer");
  console.log("SQLite governance assets: per-row updates, CAS, retention, atomic failure, reopen, fail-stop and schema/ownership gates passed");
} finally { store?.close(); second?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
