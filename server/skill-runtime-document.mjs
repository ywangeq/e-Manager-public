import { saveSkillResource, readSkillResource } from "./skill-harness-artifact-store.mjs";

// Immutable documents carry metadata through review, publication and frozen tasks.
// Bodies are read only by the governed document Tool. No package code runs here.
export function createRuntimeDocument({ kind, content, path, source, sectionHeadings = [] }) {
  const bytes = Buffer.from(content, "utf8");
  const contentRef = saveSkillResource(bytes);
  return { contractVersion: `skill-runtime-${kind}.v2`, source,
    ...(path ? { path } : {}), contentRef, contentHash: contentRef.digest,
    sourceHash: contentRef.digest, characterCount: content.length,
    sectionHeadings, truncated: false };
}

export function safeRuntimeDocument(value, kind) {
  if (value?.contractVersion !== `skill-runtime-${kind}.v2`) return null;
  const ref = value.contentRef;
  if (ref?.contractVersion !== "skill-resource-ref.v1" || !/^sha256:[a-f0-9]{64}$/.test(ref.digest || "") ||
    !Number.isSafeInteger(ref.bytes) || ref.bytes < 0 || ref.bytes > 32 * 1024 * 1024 ||
    value.contentHash !== ref.digest || value.sourceHash !== ref.digest ||
    !Number.isSafeInteger(value.characterCount) || value.characterCount < 0 || (kind === "instructions" && value.characterCount === 0)) return null;
  let resourceManifest;
  if (value.resourceManifest !== undefined) {
    if (!Array.isArray(value.resourceManifest)) return null;
    resourceManifest = [];
    const paths = new Set();
    for (const entry of value.resourceManifest) {
      const ref = entry?.contentRef, path = entry?.path;
      if (typeof path !== "string" || !path || path.startsWith("/") || /[\\\x00-\x1f]/.test(path) ||
        path.split("/").some(part => !part || part === "." || part === "..") || paths.has(path) ||
        ref?.contractVersion !== "skill-resource-ref.v1" || !/^sha256:[a-f0-9]{64}$/.test(ref.digest || "") ||
        !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > 32 * 1024 * 1024 ||
        entry.bytes !== ref.bytes || entry.sha256 !== ref.digest) return null;
      paths.add(path);
      resourceManifest.push({ path, bytes: entry.bytes, sha256: entry.sha256,
        contentRef: { contractVersion: ref.contractVersion, digest: ref.digest, bytes: ref.bytes } });
    }
  }
  return { contractVersion: value.contractVersion, source: String(value.source || ""),
    ...(kind === "reference" ? { path: String(value.path || "") } : {}),
    contentRef: { contractVersion: ref.contractVersion, digest: ref.digest, bytes: ref.bytes },
    contentHash: ref.digest, sourceHash: ref.digest, characterCount: value.characterCount,
    sectionHeadings: (value.sectionHeadings || []).filter(v => typeof v === "string").slice(0, 16),
    truncated: value.truncated === true,
    ...(resourceManifest ? { resourceManifest } : {}) };
}

export function verifyRuntimeDocumentResources(skill) {
  if (skill.runtimeInstructions?.contractVersion !== "skill-runtime-instructions.v2") return;
  const instructions = safeRuntimeDocument(skill.runtimeInstructions, "instructions");
  if (!instructions || instructions.truncated || !instructions.resourceManifest?.length) throw new Error("skill_document_integrity_failed");
  for (const entry of instructions.resourceManifest) readSkillResource(entry.contentRef);
  readRuntimeDocument(instructions);
  for (const reference of skill.runtimeReferences || []) readRuntimeDocument(reference);
}

export function readRuntimeDocument(value) {
  if (value?.contentRef) {
    const kind = value.contractVersion === "skill-runtime-instructions.v2" ? "instructions" : "reference";
    const descriptor = safeRuntimeDocument(value, kind);
    if (!descriptor || descriptor.truncated) throw new Error("skill_document_integrity_failed");
    const bytes = readSkillResource(descriptor.contentRef);
    const text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes) || text.length !== descriptor.characterCount) throw new Error("skill_document_integrity_failed");
    return text;
  }
  return value?.content || "";
}
