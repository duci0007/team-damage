# 随包 gcsim

**直接使用插件即可，不需要另行安装、下载或编译引擎。** 保留本目录和上一级的 `wasm_exec.js`。`auto` 在计算开始前优先选择匹配的本地原生程序，否则使用本地 WASM；`exe`、`wasm` 只使用指定后端。插件不传 `-update`，gcsim 的自更新默认关闭。

## 程序与对应源码

- `gcsim-win32-x64.exe`、`gcsim-linux-x64`、`main.wasm` 分别对应 `windows/amd64`、`linux/amd64`、`js/wasm`。三者均来自同一份补丁源码，非官方发行二进制。
- 上游：[genshinsim/gcsim](https://github.com/genshinsim/gcsim/tree/cc504297b85e86172a4744a94ef55522bed2644f)。补丁按 [tools/gcsim-patches](../../tools/gcsim-patches/) 中的文件编号依次应用：`0001–0014` 来自 nukvah，`0015` 修正安娜丝塔夏六命和达妮卡二命，`0016` 补充银昼、春潮、炎烈狮牙、肇史之遗及遥天奉翠华引两件套，`0017` 分开结算安娜丝塔夏的荣耀解封、分段裁灭与六命额外裁灭。应用后本地源码提交为 `8c0837cf7a148e958ee03c4fff707f32856fec7f`，不是上游提交号。
- [gcsim-source.zip](./gcsim-source.zip) 是上述提交中两个构建目标所需的源码，**已含全部补丁**。包含 `go.mod`、`go.sum`、`doc.go`、`pkg`、`cmd/{gcsim,wasm}`、`internal/{artifacts,characters,frames,template,weapons}`、两份许可证及 WASM 的 `default.pgo`。省略前端、服务和编译产物；仅对 PGO 中的开发者目录作等长脱敏，已验证不改变同条件编译结果。
- 构建使用 Go 1.27.0、`CGO_ENABLED=0`、`-mod=readonly -trimpath -ldflags '-s -w'`。发布与归档重编均使用 `-buildvcs=false` 并显式写入版本标识。荣耀解封和帧数来源见 [KQM-git/kqmsim 的安娜丝塔夏实现](https://github.com/KQM-git/kqmsim/tree/90b17ee563aa92dede844a9ed1486760f68241d2/internal/characters/anastasya)；慈爱解封仍按原引擎近似。

## 仅维护者重编

在插件根目录使用 Bash、Node.js、unzip 和 Go 1.27.0；需备好 `go.mod` 所列依赖，已缓存时可设置 `GOPROXY=off` 离线构建。

```bash
bash tools/build-gcsim-patched.sh --bundled
```

此命令校验配套源码，重编三端、同步 `../wasm_exec.js` 和 `sha256.json`。不带参数时只向 `bin/` 写出本机版（Windows 为 `gcsim.exe`，其他系统为 `gcsim`）、WASM 及引导文件，不替换优先使用的内置程序。也可传入干净的上游源码目录和独立输出目录，由脚本在临时副本中应用 17 个补丁；Git 源目录须含指定的上游提交。

手动更换内置文件时，同步更新 `sha256.json` 对应的 SHA-256（小写十六进制）。修改引擎源码时还要更新源码包、版本标识、校验清单和说明，并保留 Linux 程序的执行权限。

## 第三方许可

- gcsim 及修改版：[AGPL-3.0-or-later](./LICENSE-gcsim)，保留早期贡献的 [MIT 声明](./LICENSE-gcsim-MIT)；对应源码见上。
- Go 运行时和 `../wasm_exec.js`：Go 1.27.0 工具链（`lib/wasm/wasm_exec.js`），[BSD-3-Clause](./LICENSE-Go)。
- `msgpack.cjs`：`@msgpack/msgpack@3.1.3` 的 `dist.umd/msgpack.min.js`，仅更名，[ISC](./LICENSE-msgpack)。
