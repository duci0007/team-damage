#!/usr/bin/env bash
# 无参数：从配套源码编译本机版和 WASM；--bundled：更新插件的三个内置程序。
# 兼容旧用法：bash tools/build-gcsim-patched.sh <未打补丁的上游源码> [输出目录]
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
bundle="$root/bin/bundled"
base=cc504297b85e86172a4744a94ef55522bed2644f
release=1986a528e996f527a3a26dcc77135bff508b609a
source_dir=${1:-}
if (( $# > 2 )) || [[ "$source_dir" == --bundled && $# != 1 ]]; then
  echo '用法: build-gcsim-patched.sh [--bundled | 上游源码目录 [输出目录]]' >&2
  exit 2
fi
export CGO_ENABLED=0 GOTOOLCHAIN=local GOWORK=off
[[ $(go env GOVERSION) == go1.27.0 ]] || { echo '请使用 Go 1.27.0' >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/team-damage-gcsim.XXXXXXXX")
trap '[[ -n "$work" && ${work##*/} == team-damage-gcsim.???????? ]] && rm -rf -- "$work"' EXIT
src="$work/gcsim"
if [[ -z "$source_dir" || "$source_dir" == --bundled ]]; then
  # 归档已含 16 个补丁，不能重复应用。先对照随包清单校验。
  node -e 'const fs=require("node:fs"), p=process.argv[1]+"/", f="gcsim-source.zip";
    const d=require("node:crypto").createHash("sha256").update(fs.readFileSync(p+f)).digest("hex");
    if(d!==JSON.parse(fs.readFileSync(p+"sha256.json"))[f]) throw Error("源码包校验失败")' "$bundle"
  unzip -q "$bundle/gcsim-source.zip" -d "$work"
else
  # 只改临时副本；不在用户的源目录 git init、提交或应用补丁。
  mkdir "$src"
  if [[ -e "$source_dir/.git" ]]; then
    git -C "$source_dir" archive "$base" | tar -x -C "$src"
  else
    cp -R "$source_dir/." "$src/"
    release=local-patches-16
  fi
  git -C "$src" init -q
  for patch in "$root"/tools/gcsim-patches/*.patch; do
    git -C "$src" apply --whitespace=nowarn "$patch"
  done
fi
mkdir "$work/out"
build() {
  (cd "$src" && GOOS="$1" GOARCH="$2" go build -mod=readonly -buildvcs=false -trimpath \
    -ldflags "-s -w -X github.com/genshinsim/gcsim/pkg/simulator.sha1ver=$release" \
    -o "$work/out/$3" "./cmd/$4")
}
build js wasm main.wasm wasm
loader="$(go env GOROOT)/lib/wasm/wasm_exec.js"
if [[ "$source_dir" == --bundled ]]; then
  build windows amd64 gcsim-win32-x64.exe gcsim
  build linux amd64 gcsim-linux-x64 gcsim
  out="$bundle"
  targets=(gcsim-win32-x64.exe gcsim-linux-x64)
else
  out=${2:-"$root/bin"}
  mkdir -p "$out"
  [[ $(cd "$out" && pwd -P) != "$bundle" ]] || { echo '更新内置程序请使用 --bundled' >&2; exit 2; }
  exe=gcsim
  if [[ $(go env GOOS) == windows ]]; then exe=gcsim.exe; fi
  build "$(go env GOOS)" "$(go env GOARCH)" "$exe" gcsim
  targets=("$exe")
fi
node - "$work/out" "$out" "$loader" "${targets[@]}" main.wasm <<'NODE'
const fs = require('node:fs'), crypto = require('node:crypto')
const [work, dest, loader, ...names] = process.argv.slice(2)
const manifest = dest + '/sha256.json'
const hashes = names.includes('gcsim-linux-x64') ? JSON.parse(fs.readFileSync(manifest)) : null
function replace(file, bytes, mode = 0o644) {
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, bytes, { mode, flag: 'wx' })
  fs.renameSync(tmp, file)
}
for (const name of names) {
  const bytes = fs.readFileSync(work + '/' + name)
  replace(dest + '/' + name, bytes, name.endsWith('.wasm') ? 0o644 : 0o755)
  if (hashes) hashes[name] = crypto.createHash('sha256').update(bytes).digest('hex')
}
replace(dest + (hashes ? '/../' : '/') + 'wasm_exec.js', fs.readFileSync(loader))
if (hashes) replace(manifest, JSON.stringify(hashes, null, 2) + String.fromCharCode(10))
console.log('已生成：', dest, names.join(', '), hashes ? '（已同步 sha256.json）' : '（未替换内置程序）')
NODE
