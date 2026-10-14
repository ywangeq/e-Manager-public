import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import contract from '../shared/lark-cli-build.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2), pin = contract.LARK_CLI_BUILD;
if (args.length !== 4 || args[0] !== '--source-archive' || args[2] !== '--go' || !path.isAbsolute(args[1]) || !path.isAbsolute(args[3])) throw new Error('usage: --source-archive ABS --go ABS');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
if (sha(fs.readFileSync(args[1])) !== pin.archiveDigest) throw new Error('lark_cli_archive_mismatch');
const compiler = execFileSync(args[3], ['version'], { encoding:'utf8' }).trim();
if (!compiler.startsWith(`go version ${pin.compilerVersion} `)) throw new Error('lark_cli_compiler_mismatch');
const output = path.join(root, 'data/local/lark-cli', `${process.platform}-${process.arch}`);
fs.mkdirSync(output, {recursive:true});
const workspace = fs.mkdtempSync(path.join(output, 'build-'));
try {
 execFileSync('tar', ['-xzf', args[1], '--strip-components=1', '-C', workspace]);
 const plugin = fs.readFileSync(path.join(root, 'desktop-channel-mvp/native/lark-cli/group_governance.go'));
 fs.writeFileSync(path.join(workspace, 'group_governance.go'), plugin);
 const mainPath=path.join(workspace,'main.go'), mainOriginal=fs.readFileSync(mainPath,'utf8');
 if (!mainOriginal.includes('os.Exit(cmd.Execute())') || !mainOriginal.includes('"github.com/larksuite/cli/cmd"')) throw new Error('lark_cli_entry_patch_target_changed');
 const mainPatched=mainOriginal.replace('os.Exit(cmd.Execute())','os.Exit(groupExecute())').replace('"github.com/larksuite/cli/cmd"','');
 fs.writeFileSync(mainPath,mainPatched);
 fs.copyFileSync(path.join(root,'desktop-channel-mvp/native/lark-cli/group_governance_test.go'),path.join(workspace,'group_governance_test.go'));
 const keychainPath = path.join(workspace, 'internal/keychain/keychain.go');
 const original = fs.readFileSync(keychainPath, 'utf8');
 if (!original.includes('LarkCliService = "lark-cli"')) throw new Error('lark_cli_namespace_patch_target_changed');
 const patched = original.replace('"fmt"', '"fmt"\n "os"\n "regexp"').replace('const (\n\t// LarkCliService', 'var (\n\t// LarkCliService').replace('LarkCliService = "lark-cli"', `LarkCliService = groupCredentialService()`);
 fs.writeFileSync(keychainPath, patched + `\nfunc groupCredentialService() string {\n namespace := os.Getenv("LARKSUITE_CLI_KEYCHAIN_NAMESPACE")\n if namespace == "" { return "lark-cli" }\n if !regexp.MustCompile("^[a-f0-9]{64}$").MatchString(namespace) { panic("invalid credential namespace") }\n return "lark-cli." + namespace\n}\n`);
 const fileBoundaryPath = path.join(workspace,'internal/vfs/localfileio/path.go');
 const fileBoundaryOriginal = fs.readFileSync(fileBoundaryPath,'utf8');
 const fileBoundary = fileBoundaryOriginal.replace('func safePath(raw, flagName string) (string, error) {',
  'func safePath(raw, flagName string) (string, error) {\n if os.Getenv("GROUP_CLI_MODE") == "execute" || os.Getenv("GROUP_CLI_MODE") == "inspect" { return "", fmt.Errorf("group_cli_local_files_not_connected") }').replace('func LocalInputPath(path string) (string, error) {',
  'func LocalInputPath(path string) (string, error) {\n if os.Getenv("GROUP_CLI_MODE") == "execute" || os.Getenv("GROUP_CLI_MODE") == "inspect" { return SafeInputPath(path) }');
 if (fileBoundary === fileBoundaryOriginal) throw new Error('lark_cli_file_boundary_patch_target_changed');
 fs.writeFileSync(fileBoundaryPath,fileBoundary);
 const clipboardPath=path.join(workspace,'shortcuts/doc/clipboard.go'),clipboardOriginal=fs.readFileSync(clipboardPath,'utf8');
 if (!clipboardOriginal.includes('func readClipboardImageBytes() ([]byte, error) {')) throw new Error('lark_cli_clipboard_patch_target_changed');
 const clipboardPatched=clipboardOriginal.replace('"os/exec"','"os/exec"\n "os"').replace('func readClipboardImageBytes() ([]byte, error) {',
  'func readClipboardImageBytes() ([]byte, error) {\n if os.Getenv("GROUP_CLI_MODE") == "execute" || os.Getenv("GROUP_CLI_MODE") == "inspect" { return nil, errs.NewValidationError(errs.SubtypeFailedPrecondition,"group_cli_clipboard_not_connected") }');
 fs.writeFileSync(clipboardPath,clipboardPatched);
 const goOS = {darwin:'darwin',win32:'windows',linux:'linux'}[process.platform], goArch = {arm64:'arm64',x64:'amd64'}[process.arch];
 if (!goOS || !goArch) throw new Error('lark_cli_build_platform_unsupported');
 const binary = path.join(workspace, `group-lark-cli${process.platform === 'win32' ? '.exe' : ''}`);
 const env = {...process.env, GOTOOLCHAIN:'local', CGO_ENABLED:'0', GOOS:goOS, GOARCH:goArch};
 execFileSync(args[3], ['test','-run','^TestGroupOutput','-count=1','.'], {cwd:workspace,env,stdio:'inherit'});
 execFileSync(args[3], ['build','-trimpath','-buildvcs=false',`-ldflags=-buildid= -X github.com/larksuite/cli/internal/build.Version=${pin.upstreamVersion} -X github.com/larksuite/cli/internal/build.Date=2026-10-10`,'-o',binary,'.'], {cwd:workspace,env,stdio:'inherit'});
 if (process.platform === 'darwin') { execFileSync('codesign',['--force','--sign','-','--timestamp=none',binary]); execFileSync('codesign',['--verify','--strict',binary]); }
 const binaryBytes = fs.readFileSync(binary), binaryDigest = sha(binaryBytes), binaryFilename = `${binaryDigest}-${path.basename(binary)}`;
 // Replace only this adapter's generated resources after a successful build.
 for (const entry of fs.readdirSync(output)) if (entry !== path.basename(workspace)) fs.rmSync(path.join(output,entry),{recursive:true,force:true});
 fs.writeFileSync(path.join(output,binaryFilename), binaryBytes, {mode:0o555});
 fs.copyFileSync(path.join(workspace,'LICENSE'),path.join(output,'LICENSE'));
 for (const [source,target] of [['skills','skills'],['internal/registry/catalog','catalog']]) fs.cpSync(path.join(workspace,source),path.join(output,target),{recursive:true});
 const resources = {};
 function index(directory, prefix='') { for (const entry of fs.readdirSync(directory,{withFileTypes:true})) { const relative = `${prefix}${entry.name}`, target = path.join(directory,entry.name); if (entry.isDirectory()) index(target,`${relative}/`); else if (entry.isFile()) resources[relative]=sha(fs.readFileSync(target)); else throw new Error('lark_cli_resource_symlink'); } }
 resources[binaryFilename]=binaryDigest; resources.LICENSE=sha(fs.readFileSync(path.join(output,'LICENSE')));
 index(path.join(output,'skills'),'skills/'); index(path.join(output,'catalog'),'catalog/');
 fs.writeFileSync(path.join(output,'manifest.json'), JSON.stringify({...pin,platform:process.platform,arch:process.arch,compiler,binaryFilename,binaryDigest,pluginDigest:sha(plugin),entryPatchDigest:sha(Buffer.from(mainPatched)),clipboardPatchDigest:sha(Buffer.from(clipboardPatched)),keychainPatchDigest:sha(fs.readFileSync(keychainPath)),fileBoundaryPatchDigest:sha(Buffer.from(fileBoundary)),resources},null,2)+'\n');
 contract.assertLarkCliBuild(root);
 console.log(`Complete official Lark CLI ${pin.upstreamVersion} built and sealed; ${Object.keys(resources).length} resources.`);
} finally { fs.rmSync(workspace,{recursive:true,force:true}); }
