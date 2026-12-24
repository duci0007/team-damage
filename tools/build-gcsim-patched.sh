#!/bin/bash
# 重编 team-damage 用的 gcsim（cc50429 + nukvah 14 补丁 + 0015 C6/C2 补丁）
#
# 前置：
#   - Go 1.27.x（PATH 里有 go）
#   - gcsim 源码（commit cc504297b85e86172a4744a94ef55522bed2644f）
#
# 用法：
#   bash tools/build-gcsim-patched.sh <gcsim-src-dir> [out-dir]
#   默认 out-dir = ./bin
set -euo pipefail
SRC="${1:?usage: build-gcsim-patched.sh <gcsim-src-dir> [out-dir]}"
OUT="${2:-$(cd "$(dirname "$0")/.." && pwd)/bin}"
PATCHES="$(cd "$(dirname "$0")" && pwd)/gcsim-patches"

cd "$SRC"
# 非 git 目录 git apply 会静默 Skipped → 必须先 init
[ -d .git ] || { git init -q; git add -A; git -c user.email=a@b -c user.name=a commit -qm base; }
for p in "$PATCHES"/*.patch; do
  echo "apply $(basename "$p")"
  git apply --whitespace=nowarn "$p"
done
export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
go mod download
go build -o "$OUT/gcsim.exe" ./cmd/gcsim 2>/dev/null || go build -o "$OUT/gcsim" ./cmd/gcsim
GOOS=js GOARCH=wasm go build -trimpath -o "$OUT/main.wasm" ./cmd/wasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$OUT/wasm_exec.js"
echo "done → $OUT"
