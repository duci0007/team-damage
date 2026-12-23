# team-damage 归档区

这里保存**当前运行期和测试都不读取**的历史资料。归档不是删除：需要追溯或恢复时可以原样移回。

## 归档内容

| 文件 | 原位置 | 归档原因 |
| --- | --- | --- |
| `data/char-kits.json` | `data/char-kits.json` | 早期 lunaris 原始角色快照，约 6.2 MB；当前代码没有读取，只保留做历史对照 |
| `data/skill-timing.json` | `data/skill-timing.json` | 旧技能时间轴快照；当前代码没有读取 |
| `docs/PROJECT-STATUS.md` | `docs/PROJECT-STATUS.md` | 2026-10 的项目进度记录，角色清单和数据路径已经过期 |
| `docs/marionette-team-status.md` | `docs/marionette-team-status.md` | 2026-10 的木偶队开发过程记录，属于历史日志 |

## 当前仍在使用的资料

- `docs/reference-sources.md`：当前数据源、版本、公式差异和外部计算器参考
- `docs/damage-model.md`：伤害乘区与元素附着基础公式
- `data/calc73/`：独立引擎的 7.3 角色 / 武器 / 公式数据
- `data/element-gauge.json`、`data/move-gauge.json`：元素附着和能量数据
- `data/gcsim-frames.json`、`data/gcsim-names.json`、`data/gcsim-supported.json`：gcsim 帧、名称、支持清单
- `data/char-mechanics.json`：角色机制候选来源（自动提取项未审计前不会直接进入伤害计算）
- `tools/extract-calc73.py`、`tools/parse-gcsim-frames.py`：开发期数据重建脚本，不由运行期加载
