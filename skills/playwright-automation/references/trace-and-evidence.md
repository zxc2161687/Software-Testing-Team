# 证据分层与重跑准则（V2.4.3 新增）

执行结果除了「通过/失败」，还必须留下可复查的证据。「证据」和「重跑」是两件事，不能互相替代——
本文件规定证据分几层、每层回答什么问题、以及重跑时必须避开哪些坑。

## 一、三层证据

| 层 | 内容 | 保留策略 | 体积 | 回答什么问题 |
| --- | --- | --- | --- | --- |
| **L1 过程留痕** | 每步截图（`screenshots/`）、`browser-events.json`（console / pageerror / requestfailed）、`report.json` 里的断言实际值 | 一律保留 | 小 | 它当时**做了什么**、断言拿到了什么值 |
| **L2 现场录像** | `trace.zip`（动作时间线 + DOM 快照 + 网络 + console） | 按 `QA_TRACE` 策略 | 中 | 它**为什么**失败，那一步 DOM 和接口到底长什么样 |
| **L3 脚本快照** | `scenario.snapshot.json`（原始文本）、`scenario.meta.json`（sha256 + 执行器 + 参数键） | 一律保留 | 极小 | 当时跑的**是哪一份脚本**，能否原样重跑 |

关键认知：**L3 是重跑的唯一依据**。trace 不能事后补录，执行时没开就永远没有；但只要留了 L3，
任何时候都能把当时那份脚本原样拿出来重跑。

## 二、trace 四档策略（`QA_TRACE`）

| 取值 | 是否录 | 通过用例是否保留 | 适用 |
| --- | --- | --- | --- |
| `off` | 否 | — | 大批量冒烟、机器性能紧张 |
| `retain-on-failure` | 是 | 否（通过即丢） | **默认**。日常回归，只关心失败现场 |
| `slim` | 是，但不录 screencast | 是 | 需要连通过用例也能回看 DOM，但不能接受体积 |
| `on` | 是，全量 | 是 | P0 用例、验收留证、问题复现期 |

实测（4 步交互、简单页面）：`on` 69.4 KB（26 个 DOM 快照 + 12 帧录像），`slim` 18.7 KB（26 个 DOM 快照、
0 帧录像），省 73%。真实业务页面 DOM 更复杂，快照占比上升，`slim` 的节省比例会低于此值。

选择建议：
- 默认用 `retain-on-failure`，**不需要**为了「成功的也要能查」而全量开 `on`——L1 截图 + L3 脚本快照已能回答
  「它做了什么」和「当时跑的哪份脚本」；
- 只有在「通过用例也要回放 DOM」的场合（如验收审计）才用 `slim`；
- `retain-on-failure` 的实现是「全都录、通过即删」，所以磁盘**峰值**等于全量，稳态才等于失败数。

## 三、trace ≠ 复现（必须遵守）

trace 记录的是**当时**的现场；重跑得到的是**现在**的轨迹。环境版本、测试数据、登录态、前序用例留下的
脏数据都可能已变。因此：

1. **失败/blocked 用例优先看 trace，不要急着重跑。** 重跑会引入新变量，容易把稳定缺陷误判成「偶现」。
2. **通过用例不需要复现，需要审计。** 用 L1 截图 + L3 脚本快照回答「它做了什么、跑的是哪份脚本」。
3. **重跑结果必须单独标注为「重跑轨迹」**，不得覆盖原记录，也不得用重跑结果推翻原始结论。

## 四、重跑的三个坑

**坑一：换执行器。** `workflow-runner` 与 `robust_case_runner` 行为不同（后者有 4 级定位降级、context reset、
只读 API 兜底）。用 workflow-runner 重跑一个 robust 跑过的用例，轨迹必然不一致，会被误读成「复现不了」。
重跑必须用**同一个执行器**，并在记录里写明用的是哪个。

**坑二：脚本被改过。** scenario 是生成产物，跑完可能又被修改。所以 L3 存的是**执行时的原始文本 + sha256**，
不是生成时的对象。重跑前先核对 `scenario.meta.json` 的哈希。

**坑三：登录态与占位参数丢失。** scenario 里可能有 `{{username}}` 等占位，重跑要传 `--param`；
未登录会直接落在登录页。`scenario.meta.json` 的 `paramKeys` 列出了当时用到哪些参数键。

## 五、各执行器的 trace 支持差异

| 执行器 | 浏览器生命周期 | trace 支持 | 粒度 |
| --- | --- | --- | --- |
| `workflow-runner.js` | 自己 `launch` + `newContext` | **支持**，四档策略 | 单个 scenario 一个 trace |
| `persistent_runner.js` | `launchPersistentContext`，每账号独立 userDataDir | **支持**（`exec.trace` 开关） | 每账号一个 trace |
| `robust_case_runner.js` | `connectOverCDP`，全批次复用同一 context | **不建议** | 只能整批次，且 CDP 附加下完整性打折 |

要 trace 就用前两个（自己启动浏览器）；CDP 附加模式保持 L1 轻量取证即可。

## 六、产物结构

```
workflow-output/<scenario>-<ts>/
├── report.json              # L1 断言实际值
├── report.html
├── browser-events.json      # L1 console / pageerror / requestfailed
├── screenshots/             # L1 每步截图
├── trace.zip                # L2 现场录像（按策略）
├── trace-meta.json          # L2 元信息：mode / recorded / kept / bytes / view 命令
├── scenario.snapshot.json   # L3 执行时脚本原文
└── scenario.meta.json       # L3 sha256 + 执行器 + 参数键 + 重跑命令
```

查看 trace：

```bash
npx playwright show-trace "<output>/trace.zip"
```

## 七、红线

- 不得用重跑结果覆盖或替换原始执行记录；
- 不得在 trace 未开启时声称「已留存现场证据」；
- 不得把「通过用例的轻量留痕」当成「已做完整回放验证」；
- 重跑得到的通过，不得用来推翻首次执行的失败结论，两者须并列记录并说明差异。
