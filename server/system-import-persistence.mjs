import { loadSystemImportStore, persistSystemImportStore } from "./system-import-state-store.mjs";
import { createSystemImportSqliteStore } from "./system-import-sqlite-store.mjs";

// One explicit backend. Legacy JSON is retained only for existing installations
// and rollback; selection never imports, double-writes or falls back on failure.
export function createSystemImportPersistence({ storePath = "", mode = "json", readOnly = false } = {}) {
  if (!["json", "sqlite"].includes(mode)) throw new Error("system_import_persistence_mode_invalid");
  if (mode === "sqlite") {
    const store = createSystemImportSqliteStore({ storePath, readOnly });
    return Object.freeze({ ...store, descriptor: Object.freeze({
      kind: "sqlite-asset-store", productionReady: false, path: "",
      note: "治理资产使用逐项事务存储；生产激活仍须完成独立发布、迁移与业务验收。",
    }) });
  }
  return Object.freeze({
    load: () => loadSystemImportStore(storePath),
    persist: value => { if (readOnly) throw new Error("system_import_persistence_read_only"); return persistSystemImportStore({ ...value, storePath }); },
    close: () => {},
    descriptor: Object.freeze({
      kind: storePath ? "mvp-file-store" : "mvp-process-memory", productionReady: false,
      path: storePath ? "data/local/system-import-state.json" : "",
      note: storePath
        ? "当前 MVP 用 ignored data/local 文件保存系统接入草案、Agent 预审摘要和 Skill 评审状态，可跨服务重启保留。"
        : "当前 MVP 用后端进程内存保存安装草案；重启服务会清空列表。",
    }),
  });
}

// A fresh read-only connection observes the current durable publication head.
export function readSystemImportPublicationHead({ storePath, mode = "json", requireExisting = false }) {
  let store;
  try {
    store = createSystemImportPersistence({ storePath, mode, readOnly: true });
    const state = store.load();
    if (requireExisting && !state.storeRevision) throw new Error("publication_authority_missing");
    return Object.values(state.publishedBusinessSkills || {});
  } catch { throw new Error("skill_publication_head_unavailable"); }
  finally { store?.close(); }
}
