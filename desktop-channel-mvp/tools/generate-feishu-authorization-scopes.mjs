import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import contract from '../shared/lark-cli-build.cjs';
import {FEISHU_PERMISSIONS} from '../shared/feishu-authorization-scopes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2), pin = contract.LARK_CLI_BUILD;
if (args.length !== 4 || args[0] !== '--source-archive' || args[2] !== '--go' || !path.isAbsolute(args[1]) || !path.isAbsolute(args[3])) throw new Error('usage: --source-archive ABS --go ABS');
const digest = crypto.createHash('sha256').update(fs.readFileSync(args[1])).digest('hex');
if (digest !== pin.archiveDigest) throw new Error('lark_cli_archive_mismatch');
if (!execFileSync(args[3], ['version'], {encoding:'utf8'}).startsWith(`go version ${pin.compilerVersion} `)) throw new Error('lark_cli_compiler_mismatch');
const parent = path.join(root, 'data/local/lark-scope-catalog');
fs.mkdirSync(parent, {recursive:true, mode:0o700});
const temporary = fs.mkdtempSync(path.join(parent, 'generate-'));
try {
  execFileSync('tar', ['-xzf', args[1], '--strip-components=1', '-C', temporary]);
  const directory = path.join(temporary, 'cmd/group-scope-catalog');
  fs.mkdirSync(directory);
  fs.copyFileSync(path.join(root, 'desktop-channel-mvp/native/lark-cli/user_scope_catalog.go'), path.join(directory, 'main.go'));
  const scopes = JSON.parse(execFileSync(args[3], ['run', './cmd/group-scope-catalog'], {
    cwd:temporary, env:{...process.env, GOTOOLCHAIN:'local', CGO_ENABLED:'0'}, encoding:'utf8', maxBuffer:8*1024*1024,
  }));
  const login = fs.readFileSync(path.join(temporary,'cmd/auth/login.go'),'utf8');
  const block = login.match(/var batchExcludedScopes = map\[string\]bool\{([^}]+)\}/)?.[1];
  if (!block || block.replace(/"[a-zA-Z0-9_:.-]+"\s*:\s*true\s*,?/g,'').trim()) throw new Error('lark_cli_batch_scope_contract_changed');
  const excluded = [...block.matchAll(/"([a-zA-Z0-9_:.-]+)"\s*:\s*true/g)].map(match=>match[1]).sort();
  const labels = new Map(FEISHU_PERMISSIONS.map(item => [item.id, item.label]));
  for (const [id,label] of [['application','应用命令'],['apps','应用搭建'],['base','多维表格'],['docs','文档'],['markdown','Markdown 文件'],['note','会议笔记']]) labels.set(id,label);
  const result = scopes.map(item => ({id:item.id, label:labels.get(item.id) || item.id, scopes:item.scopes}));
  const header = `// Generated from official Lark CLI ${pin.upstreamVersion} auth user-domain resolver.\n// Source SHA-256: ${pin.archiveDigest}\n// Includes API and user-supported shortcut conditional scopes; not a bulk consent request.\n// OAuth consent and target-system RBAC remain authoritative.\n`;
  fs.writeFileSync(path.join(root, 'desktop-channel-mvp/shared/feishu-authorization-scopes.mjs'), `${header}export const FEISHU_PERMISSIONS = Object.freeze(${JSON.stringify(result,null,2)});\nexport const FEISHU_BATCH_EXCLUDED_SCOPES = Object.freeze(${JSON.stringify(excluded)});\n`);
} finally { fs.rmSync(temporary, {recursive:true, force:true}); }
