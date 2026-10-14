const path = require("node:path");

// Resolve the actual archive layout, including literal lazy imports. Source
// checkout imports can succeed while the same paths escape an installed ASAR.
function verifyPackagedModuleClosure(read, entry = "electron/main.mjs") {
  const visited = new Set();
  const walk = file => {
    if (visited.has(file)) return;
    visited.add(file);
    const source = read(file).toString();
    const imports = /(?:\b(?:import|export)\s+(?:[^;]*?\s+from\s*)?|\b(?:import|require)\s*\(\s*)["']([^"']+)["']/g;
    for (const match of source.matchAll(imports)) {
      const specifier = match[1];
      if (!specifier.startsWith(".")) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
      if (target.startsWith("../") || path.posix.isAbsolute(target)) throw new Error(`packaged_module_escapes_archive:${file}`);
      walk(target);
    }
  };
  walk(entry);
  return visited.size;
}

module.exports = { verifyPackagedModuleClosure };
