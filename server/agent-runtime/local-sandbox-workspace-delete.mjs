// Server-owned template executed only by the existing Device Sandbox/profile.
// Neither a caller-supplied script nor a host/Center path may enter this Tool.
function localWorkspaceDeleteCommand(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 1 ||
    typeof input.relativePath !== "string" || input.relativePath.length > 500 ||
    !/^(work|output)\//.test(input.relativePath) || /[\\\u0000-\u001f\u007f]/.test(input.relativePath) ||
    input.relativePath.split("/").some(segment => !segment || [".", ".."].includes(segment))) return "";
  // Use only the helper's fixed system toolchain, never the host PATH/Node.
  const script = `set -eu
relative=$1
case "$relative" in work/*|output/*) ;; *) exit 64 ;; esac
root=$(pwd -P)
target=$root
IFS=/
set -f
set -- $relative
for segment do
  case "$segment" in ''|.|..) exit 64 ;; esac
  target="$target/$segment"
  if [ -L "$target" ] || [ ! -e "$target" ]; then exit 64; fi
done
temporary=$(/usr/bin/mktemp -d "\${target%/*}/.delete.XXXXXXXX")
/bin/mv "$target" "$temporary/item"
/bin/rm -rf "$temporary"`;
  const quote = value => `'${value.replace(/'/g, "'\\''")}'`;
  return `/bin/sh -c ${quote(script)} local-task-delete ${quote(input.relativePath)}`;
}
export { localWorkspaceDeleteCommand };
