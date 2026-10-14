const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const LARK_CLI_BUILD = Object.freeze({ contractVersion: 'group-lark-cli.v1', upstreamVersion: '1.0.97',
 upstreamCommit: '72579c80027c863ca51d5f9affda72a70ab0d8a6',
 archiveDigest: '849c531dd9bd4ec0397ce166a1aadff2ac4ba9913816dd0879f5321a0a2ec7e9', compilerVersion: 'go1.27.2' });
function verifyLarkCliResources(directory, platform = process.platform, arch = process.arch) {
 const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
 for (const [key, value] of Object.entries(LARK_CLI_BUILD)) if (manifest[key] !== value) throw new Error('lark_cli_build_identity_invalid');
 if (manifest.platform !== platform || manifest.arch !== arch || !/^[a-f0-9]{64}$/.test(manifest.binaryDigest || '') ||
  manifest.binaryFilename !== `${manifest.binaryDigest}-group-lark-cli${platform === 'win32' ? '.exe' : ''}`) throw new Error('lark_cli_binary_identity_invalid');
 for (const [relativePath, digest] of Object.entries(manifest.resources || {})) {
  if (!relativePath || relativePath.split(/[\\/]/).includes('..') || path.isAbsolute(relativePath)) throw new Error('lark_cli_resource_path_invalid');
  let ancestor = directory;
  for (const segment of relativePath.split(/[\\/]/).slice(0,-1)) { ancestor = path.join(ancestor,segment); if (fs.lstatSync(ancestor).isSymbolicLink()) throw new Error('lark_cli_resource_path_invalid'); }
  const target = path.join(directory, relativePath), stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.isSymbolicLink() || sha(fs.readFileSync(target)) !== digest) throw new Error('lark_cli_resource_integrity_invalid');
 }
 if (manifest.resources?.[manifest.binaryFilename] !== manifest.binaryDigest || !manifest.resources?.LICENSE ||
  !Object.keys(manifest.resources).some(key => key.startsWith('skills/')) || !Object.keys(manifest.resources).some(key => key.startsWith('catalog/'))) throw new Error('lark_cli_resources_incomplete');
 return Object.freeze({ binaryPath: path.join(directory, manifest.binaryFilename), manifest,
  resources: [{ from: directory, to: 'lark-cli' }] });
}
function assertLarkCliBuild(root, platform = process.platform, arch = process.arch) {
 const result = verifyLarkCliResources(path.join(root, 'data/local/lark-cli', `${platform}-${arch}`), platform, arch);
 if (result.manifest.pluginDigest !== sha(fs.readFileSync(path.join(root, 'desktop-channel-mvp/native/lark-cli/group_governance.go')))) throw new Error('lark_cli_plugin_changed');
 return result;
}
module.exports = { LARK_CLI_BUILD, verifyLarkCliResources, assertLarkCliBuild };
