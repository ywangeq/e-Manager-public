import crypto from "node:crypto";

function taskEventKeyDigest(parts) {
  return crypto.createHash("sha256").update(parts.map((part) => String(part)).join("\0")).digest("hex");
}

function rollbackIfActive(database) {
  try {
    database.exec("ROLLBACK");
  } catch {
    // The transaction may already have been rolled back by SQLite.
  }
}


export { taskEventKeyDigest, rollbackIfActive };
