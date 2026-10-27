import fs from "node:fs";
import { SYSTEM_IMPORT_COLLECTIONS } from "./system-import-state-store.mjs";

// Decode one field/asset at a time; the total legacy document never becomes one
// Node string. Individual values remain bounded; duplicate top-level keys/asset IDs fail closed.
export function* readSystemImportJsonRecords(filePath, { chunkSize = 64 * 1024, maxValueChars = 64 * 1024 * 1024 } = {}) {
  const fd = fs.openSync(filePath, "r");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const bytes = Buffer.alloc(chunkSize);
  let text = "", offset = 0, ended = false;
  function peek() {
    while (offset >= text.length && !ended) {
      const size = fs.readSync(fd, bytes, 0, bytes.length, null);
      ended = size === 0;
      text = size ? decoder.decode(bytes.subarray(0, size), { stream: true }) : decoder.decode();
      offset = 0;
    }
    return text[offset] || "";
  }
  function take() { const value = peek(); if (value) offset += 1; return value; }
  function white() { while ([" ", "\t", "\r", "\n"].includes(peek())) take(); }
  function expect(value) { white(); if (take() !== value) throw new Error("system_import_migration_json_invalid"); }
  function value() {
    white();
    let raw = "", quoted = false, escaped = false, depth = 0;
    const first = peek();
    if (!first) throw new Error("system_import_migration_json_invalid");
    while (peek()) {
      const char = peek();
      if (!quoted && depth === 0 && raw && ([",", "}"].includes(char) || [" ", "\t", "\r", "\n"].includes(char))) break;
      raw += take();
      if (raw.length > maxValueChars) throw new Error("system_import_migration_value_limit");
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') { quoted = false; if (depth === 0) break; }
      } else if (char === '"') quoted = true;
      else if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") { depth -= 1; if (depth === 0) break; }
    }
    return JSON.parse(raw);
  }
  function key() { const k = value(); if (typeof k !== "string") throw new Error("system_import_migration_key_invalid"); expect(":"); return k; }
  try {
    const known = new Set(SYSTEM_IMPORT_COLLECTIONS), fields = new Set();
    expect("{"); white();
    while (peek() !== "}") {
      const name = key();
      if (fields.has(name)) throw new Error("system_import_migration_duplicate_key");
      fields.add(name);
      if (known.has(name)) {
        expect("{"); yield { kind: "collection", name };
        const ids = new Set(); white();
        while (peek() !== "}") {
          const id = key();
          if (ids.has(id)) throw new Error("system_import_migration_duplicate_key");
          ids.add(id);
          yield { kind: "asset", collection: name, id, value: value() };
          white(); if (peek() === "}") break; expect(","); white();
          if (peek() === "}") throw new Error("system_import_migration_json_invalid");
        }
        expect("}");
      } else yield { kind: "field", name, value: value() };
      white(); if (peek() === "}") break; expect(","); white();
      if (peek() === "}") throw new Error("system_import_migration_json_invalid");
    }
    expect("}"); white();
    if (peek() || !SYSTEM_IMPORT_COLLECTIONS.some(name => fields.has(name))) throw new Error("system_import_migration_json_invalid");
  } catch (error) {
    if (String(error?.message || "").startsWith("system_import_migration_")) throw error;
    throw new Error("system_import_migration_json_invalid", { cause: error });
  } finally { fs.closeSync(fd); }
}
