import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { terminateManagedProcessTree } from './managed-sandbox-supervisor.mjs';
import build from '../shared/lark-cli-build.cjs';
import { effectiveCliArgv, normalizeCliInput, CLI_CATALOG_DIGEST } from '../shared/cli-execution-contract.mjs';

// Main-only owning adapter: executable, environment and credential identity are
// resolved here. Neither model, renderer nor Center may supply these authorities.
export function createManagedLarkCli({ resourcesPath, userDataPath, centerOrigin, actorContext, isExpectedActor,
  spawnProcess = spawn, verifyResources = build.verifyLarkCliResources } = {}) {
  const pending = new Map();
  let authorizationBusy = false;
  const resourceIdentity = resourceRoot => {
    try { return verifyResources(resourceRoot); }
    catch (error) {
      const code = ["lark_cli_build_identity_invalid","lark_cli_binary_identity_invalid","lark_cli_resource_path_invalid","lark_cli_resource_integrity_invalid","lark_cli_resources_incomplete"].includes(error?.message)
        ? "cli_resources_invalid" : "cli_resources_unavailable";
      throw Object.assign(new Error(code),{code});
    }
  };
  const context = (verifyExecutable = true) => {
    const actor = actorContext();
    if (!actor?.key || !isExpectedActor(actor.key, actor.version)) throw Object.assign(new Error('cli_not_connected'), {code:'cli_not_connected'});
    const namespace = crypto.createHash('sha256').update(JSON.stringify([centerOrigin(), actor.key])).digest('hex');
    const configDirectory = path.join(userDataPath(), 'lark-cli', 'actors', namespace);
    if (verifyExecutable) fs.mkdirSync(configDirectory, {recursive:true, mode:0o700});
    const resourceRoot = path.join(resourcesPath(), 'lark-cli');
    const verified = verifyExecutable ? resourceIdentity(resourceRoot) : null;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:LARKSUITE_CLI_|GROUP_CLI_|OPENCLAW|HERMES|LARK_CHANNEL)/i.test(key)));
    Object.assign(env, {LARKSUITE_CLI_CONFIG_DIR:configDirectory, LARKSUITE_CLI_KEYCHAIN_NAMESPACE:namespace,
      LARKSUITE_CLI_NO_UPDATE_NOTIFIER:'1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER:'1'});
    return {actor:{...actor}, executable:verified?.binaryPath, resourceRoot, env};
  };
  function clear() { for (const controller of pending.keys()) controller.abort(); }
  function clearBusiness() { for (const [controller, mode] of pending) if (mode !== 'manage') controller.abort(); }
  async function run(args, { signal, timeout = 30000, mode = 'manage', expected = null, cwd,
    onStderr = null, maxBytes = 1024 * 1024, outputMode = 'json', secretStdin = null } = {}) {
    return runCaptured(args, null, {signal, timeout, mode, expected, cwd, onStderr, maxBytes, outputMode, secretStdin});
  }
  async function runCaptured(args, captured, { signal, timeout = 30000, mode = 'manage', expected = null, cwd,
    onStderr = null, maxBytes = 1024 * 1024, outputMode = 'json', secretStdin = null } = {}, retiredLogout = false) {
    if (!Array.isArray(args) || !args.every(value => typeof value === 'string' && !value.includes('\0'))) throw new Error('cli_arguments_invalid');
    if (secretStdin !== null && (mode !== 'manage' || args[0] !== 'config' || args[1] !== 'init'
      || !args.includes('--app-secret-stdin') || typeof secretStdin !== 'string'
      || !secretStdin.trim() || secretStdin.length > 4096 || /[\r\n\0]/.test(secretStdin))) throw new Error('cli_arguments_invalid');
    if (mode !== 'manage' && authorizationBusy) throw Object.assign(new Error('cli_authorization_in_progress'), {code:'cli_authorization_in_progress'});
    captured ??= context();
    if (retiredLogout) fs.mkdirSync(captured.env.LARKSUITE_CLI_CONFIG_DIR, {recursive:true, mode:0o700});
    const executable = captured.executable || resourceIdentity(captured.resourceRoot).binaryPath;
    const controller = new AbortController();
    pending.set(controller, mode);
    signal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const env = {...captured.env, GROUP_CLI_MODE:mode, ...(expected ? {GROUP_CLI_EXPECTED_OPERATION:JSON.stringify(expected)} : {})};
    try {
      return await new Promise((resolve, reject) => {
        let stdout = '', stderr = '', bytes = 0, settled = false;
        const child = spawnProcess(executable, args, {cwd,env,windowsHide:true,
          detached:process.platform !== 'win32', stdio:[secretStdin === null ? 'ignore' : 'pipe','pipe','pipe']});
        const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener('abort', cancel); error ? reject(error) : resolve(value); };
        const fail = code => { terminateManagedProcessTree(child); finish(Object.assign(new Error(code), {code})); };
        const cancel = () => fail('cli_canceled');
        const timer = setTimeout(() => fail('cli_timeout'), timeout); timer.unref?.();
        signal.addEventListener('abort', cancel, {once:true});
        if (signal.aborted) { cancel(); return; }
        child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
        child.stdout.on('data', chunk => { bytes += Buffer.byteLength(chunk); if (bytes > maxBytes) fail('cli_output_too_large'); else stdout += chunk; });
        child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); onStderr?.(chunk); });
        child.once('error', () => fail('cli_unavailable'));
        if (secretStdin !== null) {
          child.stdin.on('error', () => fail('cli_configuration_input_failed'));
          child.stdin.end(`${secretStdin}\n`);
          secretStdin = null;
        }
        child.once('close', exitCode => {
          if (!retiredLogout && !isExpectedActor(captured.actor.key, captured.actor.version)) { fail('cli_actor_changed'); return; }
          if (outputMode !== 'json') { finish(null, {value:outputMode === 'text' ? stdout : {ok:exitCode === 0},failed:exitCode !== 0,exitCode}); return; }
          try { const value = JSON.parse(exitCode !== 0 && stderr.trim().startsWith('{') ? stderr : stdout || stderr); finish(null, {value,failed:exitCode !== 0,exitCode}); }
          catch { finish(Object.assign(new Error('cli_query_failed'), {code:'cli_query_failed'})); }
        });
      });
    } finally { pending.delete(controller); }
  }
  return Object.freeze({run, clear, clearBusiness,
    prepareCurrentUserLogout() {
      const captured = context(false);
      // Main-only, fixed credential cleanup. General calls cannot supply a
      // captured identity or bypass the current-actor result fence.
      return () => runCaptured(['auth','logout','--json'], captured, {}, true);
    },
    setAuthorizationBusy(value) { authorizationBusy = Boolean(value); if (authorizationBusy) clearBusiness(); },
    async help(argv, options = {}) { return run(effectiveCliArgv(argv,'help'),{...options,mode:'inspect',outputMode:'text'}); },
    async inspect(argv, options = {}) { return run(effectiveCliArgv(argv), {...options,mode:'inspect'}); },
    async readCommands(commands, options = {}) {
      const captured = context(), results = [];
      async function readOne(argv) {
        if (options.signal?.aborted) throw Object.assign(Error('cli_canceled'), {code:'cli_canceled'});
        if (!isExpectedActor(captured.actor.key, captured.actor.version)) throw Object.assign(Error('cli_actor_changed'), {code:'cli_actor_changed'});
        const args = effectiveCliArgv(argv);
        const inspected = await runCaptured(args, captured, {...options,mode:'inspect'});
        if (inspected.failed || inspected.value?.ok === false) return inspected;
        if (inspected.value?.ok !== true) return {failed:true,value:{ok:false,error:{type:'execution',code:'cli_result_invalid'}}};
        const operation = inspected.value.data;
        // The official inspector, never the model, supplies the exact metadata.
        normalizeCliInput({executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'execute',argv,operation});
        if (operation.risk !== 'read') {
          return {failed:true,value:{ok:false,error:{type:'policy',code:'cli_read_only_required'}}};
        }
        if (options.signal?.aborted) throw Object.assign(Error('cli_canceled'), {code:'cli_canceled'});
        return runCaptured(args, captured, {...options,mode:'execute',expected:operation});
      }
      for (const argv of commands) {
        let response;
        try { response=await readOne(argv); }
        catch(error) {
          // Definitive per-command failures keep earlier reads. Identity,
          // cancellation and association failures still invalidate the batch.
          const code=error?.code || error?.message;
          const safeCode=['cli_timeout','cli_output_too_large','cli_unavailable','cli_query_failed'].includes(code) ? code
            : code==='cli_operation_metadata_invalid' ? 'cli_result_invalid' : null;
          if (!safeCode) throw error;
          response={failed:true,value:{ok:false,error:{type:'execution',code:safeCode}}};
        }
        results.push(response);
        if (response.failed || response.value?.ok === false) break;
      }
      return results;
    },
    async execute(argv, expected, options = {}) { return run(effectiveCliArgv(argv), {...options,mode:'execute',expected}); },
  });
}
