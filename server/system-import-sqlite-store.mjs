import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { assertGovernanceAssetsRetained } from "./system-import-asset-integrity.mjs";
import { SYSTEM_IMPORT_COLLECTIONS, normalizeSystemImportStoreState, systemImportSnapshot } from "./system-import-state-store.mjs";

const contract = "system-import-asset-store.v1";
const schema = `
  CREATE TABLE governance_store_meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1), contract TEXT NOT NULL, revision TEXT NOT NULL, source_digest TEXT, source_path_digest TEXT, collections_json TEXT NOT NULL);
  CREATE TABLE governance_asset_rows (collection TEXT NOT NULL, asset_id TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), PRIMARY KEY(collection,asset_id));
  CREATE TABLE governance_envelope_fields (field TEXT PRIMARY KEY NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)));
`;
const collections = new Set(SYSTEM_IMPORT_COLLECTIONS);

// Creation is an explicit offline operation. A runtime reader never creates,
// imports, falls back to JSON, or treats an invalid database as an empty store.
export function initializeSystemImportSqliteStore(storePath, { sourceDigest = null, sourcePathDigest = null, populate = null } = {}) {
  for (const value of [sourceDigest, sourcePathDigest]) if (value !== null && !/^[a-f0-9]{64}$/.test(value)) throw new Error("system_import_sqlite_source_invalid");
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    try { fs.lstatSync(storePath + suffix); throw new Error("system_import_sqlite_sidecar_exists"); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  const fd = fs.openSync(storePath, "wx", 0o600);
  const identity = fs.fstatSync(fd);
  fs.closeSync(fd);
  let database;
  try {
    database = new DatabaseSync(storePath);
    database.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;");
    database.exec(schema);
    const present = new Set(populate ? [] : SYSTEM_IMPORT_COLLECTIONS);
    database.prepare("INSERT INTO governance_store_meta VALUES(1,?,?,?,?,?)").run(contract, revision(), sourceDigest, sourcePathDigest, JSON.stringify([...present]));
    if (!populate) database.prepare("INSERT INTO governance_envelope_fields VALUES(?,?)").run("version", JSON.stringify("system-import-state.v1"));
    const putAsset = database.prepare("INSERT INTO governance_asset_rows VALUES(?,?,?)");
    const putField = database.prepare("INSERT OR REPLACE INTO governance_envelope_fields VALUES(?,?)");
    populate?.({
      collection: (name) => { if (!collections.has(name)) throw new Error("system_import_sqlite_collection_invalid"); present.add(name); },
      asset: (collection, id, value) => {
        if (!collections.has(collection)) throw new Error("system_import_sqlite_collection_invalid");
        present.add(collection);
        putAsset.run(collection, id, JSON.stringify(value));
      },
      field: (field, value) => {
        if (collections.has(field)) throw new Error("system_import_sqlite_envelope_invalid");
        putField.run(field, JSON.stringify(value));
      },
    });
    database.prepare("UPDATE governance_store_meta SET collections_json=? WHERE singleton=1").run(JSON.stringify([...present]));
    const envelope = Object.fromEntries(database.prepare("SELECT field,payload_json FROM governance_envelope_fields").all().map(row => [row.field, JSON.parse(row.payload_json)]));
    if ((envelope.version !== undefined && envelope.version !== "system-import-state.v1") || !present.size) throw new Error("system_import_sqlite_envelope_invalid");
    database.exec("COMMIT");
    database.close();
  } catch (error) {
    if (database?.isOpen) database.close();
    const current = fs.existsSync(storePath) ? fs.lstatSync(storePath) : null;
    if (current?.dev === identity.dev && current.ino === identity.ino) {
      for (const suffix of ["-journal", "-wal", "-shm"]) fs.rmSync(storePath + suffix, { force: true });
      fs.unlinkSync(storePath);
    }
    throw error;
  }
}

export function createSystemImportSqliteStore({ storePath, beforeCommit = null, readOnly = false } = {}) {
  if (!storePath || !fs.lstatSync(storePath).isFile()) throw new Error("system_import_sqlite_store_missing");
  const database = new DatabaseSync(storePath, { readOnly });
  try {
    database.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;");
    const check = database.prepare("PRAGMA quick_check").all();
    if (check.length !== 1 || check[0].quick_check !== "ok") throw new Error("system_import_sqlite_integrity_invalid");
    metadata();
    for (const statement of schema.split(";").map(sql => sql.trim()).filter(Boolean)) {
      const name = statement.match(/^CREATE TABLE ([a-z_]+)/)[1];
      const actual = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)?.sql;
      const normalize = sql => String(sql || "").replace(/\s+/g, " ").trim();
      if (normalize(actual) !== normalize(statement)) throw new Error("system_import_sqlite_schema_invalid");
    }
    const present = JSON.parse(metadata().collections_json);
    if (database.prepare("SELECT 1 FROM governance_asset_rows WHERE collection NOT IN (" + present.map(() => "?").join(",") + ") LIMIT 1").get(...present)) {
      throw new Error("system_import_sqlite_collection_invalid");
    }
    const envelope = envelopeFields();
    if ((envelope.version !== undefined && envelope.version !== "system-import-state.v1") || SYSTEM_IMPORT_COLLECTIONS.some(name => Object.hasOwn(envelope, name))) throw new Error("system_import_sqlite_envelope_invalid");
  } catch (error) { database.close(); throw error; }

  function metadata() {
    const rows = database.prepare("SELECT * FROM governance_store_meta").all();
    const row = rows[0];
    if (rows.length !== 1 || row.singleton !== 1 || row.contract !== contract || !/^[a-f0-9]{64}$/.test(row.revision)) throw new Error("system_import_sqlite_schema_invalid");
    for (const value of [row.source_digest, row.source_path_digest]) if (value !== null && !/^[a-f0-9]{64}$/.test(value)) throw new Error("system_import_sqlite_source_invalid");
    const present = JSON.parse(row.collections_json);
    if (!Array.isArray(present) || !present.length || present.some(name => !collections.has(name)) || new Set(present).size !== present.length) throw new Error("system_import_sqlite_collections_invalid");
    return row;
  }
  function envelopeFields() {
    return Object.fromEntries(database.prepare("SELECT field,payload_json FROM governance_envelope_fields ORDER BY field").all().map(row => [row.field, JSON.parse(row.payload_json)]));
  }
  function rawSnapshot() {
    const result = { ...envelopeFields(), ...Object.fromEntries(JSON.parse(metadata().collections_json).map(name => [name, Object.create(null)])) };
    for (const row of database.prepare("SELECT collection,asset_id,payload_json FROM governance_asset_rows ORDER BY collection,asset_id").iterate()) {
      if (!Object.hasOwn(result, row.collection)) throw new Error("system_import_sqlite_collection_invalid");
      Object.defineProperty(result[row.collection], row.asset_id, { value: JSON.parse(row.payload_json), enumerable: true, writable: true, configurable: true });
    }
    return result;
  }
  function load() {
    database.exec("BEGIN");
    try {
      const meta = metadata();
      const state = normalizeSystemImportStoreState(rawSnapshot());
      Object.defineProperty(state, "storeRevision", { value: meta.revision });
      database.exec("COMMIT");
      return state;
    } catch (error) { rollback(); throw error; }
  }
  function persist(value) {
    if (readOnly) throw new Error("system_import_persistence_read_only");
    let commitAttempted = false;
    try {
      database.exec("BEGIN IMMEDIATE");
      const meta = metadata();
      if (value.expectedRevision === undefined) throw new Error("system_import_store_revision_required");
      if (meta.revision !== value.expectedRevision) throw new Error("system_import_store_stale_writer");
      const next = systemImportSnapshot(value);
      const oldIds = Object.fromEntries(SYSTEM_IMPORT_COLLECTIONS.map(name => [name, Object.create(null)]));
      for (const row of database.prepare("SELECT collection,asset_id FROM governance_asset_rows").iterate()) oldIds[row.collection][row.asset_id] = true;
      assertGovernanceAssetsRetained(oldIds, next);
      const read = database.prepare("SELECT payload_json FROM governance_asset_rows WHERE collection=? AND asset_id=?");
      const write = database.prepare("INSERT INTO governance_asset_rows VALUES(?,?,?) ON CONFLICT(collection,asset_id) DO UPDATE SET payload_json=excluded.payload_json");
      const remove = database.prepare("DELETE FROM governance_asset_rows WHERE collection=? AND asset_id=?");
      for (const name of SYSTEM_IMPORT_COLLECTIONS) {
        for (const [id, asset] of Object.entries(next[name])) {
          const json = JSON.stringify(asset);
          if (json === undefined) throw new Error("system_import_sqlite_asset_invalid");
          if (read.get(name, id)?.payload_json !== json) write.run(name, id, json);
        }
        for (const id of Object.keys(oldIds[name])) if (!Object.hasOwn(next[name], id)) remove.run(name, id);
      }
      const nextRevision = revision();
      database.prepare("INSERT OR REPLACE INTO governance_envelope_fields VALUES('updatedAt',?)").run(JSON.stringify(new Date().toISOString()));
      database.prepare("UPDATE governance_store_meta SET revision=?,collections_json=? WHERE singleton=1 AND revision=?").run(nextRevision, JSON.stringify(SYSTEM_IMPORT_COLLECTIONS), meta.revision);
      database.prepare("INSERT OR REPLACE INTO governance_envelope_fields VALUES('version',?)").run(JSON.stringify("system-import-state.v1"));
      beforeCommit?.();
      // Prepare success before COMMIT. No fallible read, close or callback follows
      // a successful commit; callers must never restore pre-commit memory then.
      const result = { ok: true, storeRevision: nextRevision };
      commitAttempted = true;
      database.exec("COMMIT");
      return result;
    } catch (error) {
      if (commitAttempted && !database.isTransaction) {
        console.error("system_import_store_committed_durability_uncertain");
        process.exit(70);
      }
      rollback();
      return { ok: false, error: value.cleanText(error?.message || error) };
    }
  }
  function rollback() { if (database.isTransaction) database.exec("ROLLBACK"); }
  function exportRecords(visitor) {
    database.exec("BEGIN");
    try {
      const meta = metadata();
      for (const row of database.prepare("SELECT field,payload_json FROM governance_envelope_fields ORDER BY field").iterate()) visitor.field(row.field, row.payload_json);
      for (const name of JSON.parse(meta.collections_json)) {
        visitor.collection(name);
        for (const row of database.prepare("SELECT asset_id,payload_json FROM governance_asset_rows WHERE collection=? ORDER BY asset_id").iterate(name)) visitor.asset(row.asset_id, row.payload_json);
        visitor.endCollection();
      }
      database.exec("COMMIT");
      return meta;
    } catch (error) { rollback(); throw error; }
  }
  return Object.freeze({ load, persist, rawSnapshot, metadata, exportRecords, close: () => database.close() });
}
function revision() { return randomBytes(32).toString("hex"); }
