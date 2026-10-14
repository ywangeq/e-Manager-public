export async function inspectFeishuSetup(run) {
  try {
    const result = await run(["profile", "list"]);
    if (result.failed || !Array.isArray(result.value)) return { cli: "installed", app: "unknown" };
    return { cli: "installed", app: result.value.length ? "configured" : "missing" };
  } catch (error) { return { cli: error.code === "feishu_cli_missing" ? "missing" : "installed", app: "unknown" }; }
}
