# 随包 gcsim

**直接使用插件即可，不需要另行安装、下载或编译引擎。** 保留本目录和上一级的 `wasm_exec.js`。`auto` 在计算开始前优先选择匹配的本地原生程序，否则使用本地 WASM；`exe`、`wasm` 只使用指定后端。插件不传 `-update`，gcsim 的自更新默认关闭。

## 程序与对应源码

- `gcsim-win32-x64.exe`、`gcsim-linux-x64`、`main.wasm` 分别对应 `windows/amd64`、`linux/amd64`、`js/wasm`。三者均来自同一份补丁源码，非官方发行二进制。
- 上游：[genshinsim/gcsim](https://github.com/genshinsim/gcsim/tree/cc504297b85e86172a4744a94ef55522bed2644f)。补丁按 [tools/gcsim-patches](../../tools/gcsim-patches/) 中的文件编号依次应用：`0001–0014` 来自 nukvah，`0015` 修正安娜丝塔夏六命和达妮卡二命，`0016` 补充银昼、春潮、炎烈狮牙、肇史之遗及遥天奉翠华引两件套，`0017` 分开结算安娜丝塔夏的荣耀解封、分段裁灭与六命额外裁灭。0018 修正喜多院/桂木扣能延迟与有乐前台岩伤触发。0019 修正菲林斯强化重击天赋、常规爆发冷却和雷暴云判定，菈乌玛双暴窗口、精通增伤与四命回能，以及哥伦比娅一命月兆、四命多段结算和六命同元素暴伤。0020 选择性移植上游 [#3322](https://github.com/genshinsim/gcsim/commit/dab75e6fabc6f6d266e8c26b97503f9705c4b865) 纳塔两项：玛薇卡驰轮车普攻读战技天赋，伊安珊雷霆飞缒读普攻天赋。0021 补齐艾尔海森Q精通项、白术E治疗与希格雯Q的天赋等级来源，风主Q倍率、草主14级Q小数位，以及夜兰/闲云实例状态隔离、烟绯离场、魈下落前提、菲林斯/法尔伽动作帧数的上游修复。0022 修正两条伤害路径的减防符号与 90% 上限，保留独立的 100% 无视防御上限；不导入 7.3.52 角色改动。当前归档源码的本地提交为 `c01c214493525cce1daebdf6baf077b6c8ae08c4`，不是上游提交号。
- [gcsim-source.zip](./gcsim-source.zip) 是上述提交中两个构建目标所需的源码，**已含全部补丁**。包含 `go.mod`、`go.sum`、`doc.go`、`pkg`、`cmd/{gcsim,wasm}`、`internal/{artifacts,characters,frames,template,weapons}`、两份许可证及 WASM 的 `default.pgo`。省略前端、服务和编译产物；仅对 PGO 中的开发者目录作等长脱敏，已验证不改变同条件编译结果。
- 构建使用 Go 1.27.0、`CGO_ENABLED=0`、`-mod=readonly -trimpath -ldflags '-s -w'`。发布与归档重编均使用 `-buildvcs=false` 并显式写入版本标识。荣耀解封和帧数来源见 [KQM-git/kqmsim 的安娜丝塔夏实现](https://github.com/KQM-git/kqmsim/tree/90b17ee563aa92dede844a9ed1486760f68241d2/internal/characters/anastasya)；慈爱解封仍按原引擎近似。

## 仅维护者重编

在插件根目录使用 Bash、Node.js、unzip 和 Go 1.27.0；需备好 `go.mod` 所列依赖，已缓存时可设置 `GOPROXY=off` 离线构建。

```bash
bash tools/build-gcsim-patched.sh --bundled
```

此命令校验配套源码，重编三端、同步 `../wasm_exec.js` 和 `sha256.json`。不带参数时只向 `bin/` 写出本机版（Windows 为 `gcsim.exe`，其他系统为 `gcsim`）、WASM 及引导文件，不替换优先使用的内置程序。也可传入干净的上游源码目录和独立输出目录，由脚本在临时副本中应用 22 个补丁；Git 源目录须含指定的上游提交。

手动更换内置文件时，同步更新 `sha256.json` 对应的 SHA-256（小写十六进制）。修改引擎源码时还要更新源码包、版本标识、校验清单和说明，并保留 Linux 程序的执行权限。

## 第三方许可

- gcsim 及修改版：[AGPL-3.0-or-later](./LICENSE-gcsim)，保留早期贡献的 [MIT 声明](./LICENSE-gcsim-MIT)；对应源码见上。
- Go 运行时和 `../wasm_exec.js`：Go 1.27.0 工具链（`lib/wasm/wasm_exec.js`），[BSD-3-Clause](./LICENSE-Go)。
- `msgpack.cjs`：`@msgpack/msgpack@3.1.3` 的 `dist.umd/msgpack.min.js`，仅更名，[ISC](./LICENSE-msgpack)。

## 0018 武器时序修复

- 喜多院十文字、桂木斩长正：命中后默认延迟 23 个实际经过帧扣除 3 点能量，近似 KQM TCL 记录的约 22–24 帧且受延迟影响的实测区间；不是精确网络模型。冷却、三次回能与技能增伤保持原实现。角色收招不同，不能保证任意角色 EQ 均成功。
- 武器可用 +params=[drain_delay=22] 或 24 做敏感性测试；默认 23，范围 0–120；0 是旧版立即扣能对照。
- 有乐御簾切：只有当前前台角色造成岩伤才触发/刷新 15 秒翻倍增伤；后台岩伤不刷新。持有者可在后台。
- 机制回归包含原生 40 项断言与 WASM 7 组逐事件对照；三端从随附归档重编的文件与发布候选逐字节一致。Linux 仅交叉编译，当前 Windows 主机未执行 Linux 程序。
- 测量来源：[KQM TCL 武器实测](https://library.keqingmains.com/evidence/equipment/weapons)（Kitain Spear / Katsuragikiri Nagamasa Energy Drain Delay，2021-08-28）；补丁对实测区间取中值，不声称覆盖真实网络差异。
