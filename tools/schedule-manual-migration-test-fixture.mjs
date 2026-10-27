// Restore the actual pre-manual table shape when older migration fixtures lower
// their schema version. This touches only the fixture connection supplied by tests.
export function restorePreManualScheduleTables(database) {
  for (const table of ["schedule_run_intents", "schedule_triggers"]) {
    const row = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (!row || !database.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === "manual_request_digest")) continue;
    if (database.prepare(`SELECT count(*) AS n FROM ${table} WHERE manual_request_digest IS NOT NULL`).get().n) throw new Error("cannot downgrade fixture with manual runs");
    const columns = database.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name).filter(c => c !== "manual_request_digest").join(",");
    const indexes = database.prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table)
      .filter(i => !i.sql.includes("manual_request_digest"));
    let sql = row.sql.replace(/manual_request_digest TEXT, CHECK \(\(manual_request_digest IS NULL AND scanner_fencing_token IS NOT NULL\) OR \(manual_request_digest IS NOT NULL AND scanner_fencing_token IS NULL\)\)/,
      "UNIQUE (tenant_scope, employee_id, schedule_id, scheduled_for)")
      .replace("scanner_fencing_token INTEGER CHECK (scanner_fencing_token > 0)", "scanner_fencing_token INTEGER NOT NULL CHECK (scanner_fencing_token > 0)");
    if (table === "schedule_triggers") sql = sql.replace("manual_request_digest TEXT", "UNIQUE (tenant_scope, employee_id, schedule_id, scheduled_for)");
    database.exec(`ALTER TABLE ${table} RENAME TO ${table}_manual_fixture`);
    database.exec(sql);
    database.exec(`INSERT INTO ${table} (${columns}) SELECT ${columns} FROM ${table}_manual_fixture`);
    database.exec(`DROP TABLE ${table}_manual_fixture`);
    for (const index of indexes) database.exec(index.sql);
  }
}
