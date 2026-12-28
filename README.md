# 软件测试全流程专家团（Software Testing Team）V2.4.5

面向 AI Agent 的测试全流程专家团配置包，覆盖**需求分析 → 测试点 → 用例设计 → UI 自动化执行 → 缺陷提交 → 报告 → 验证关闭**完整流水线，并内置多项强制质量门禁。可作为 WorkBuddy 专家包安装，也可直接作为 Git 仓库推送到 CNB。

## 下载安装（不想 clone 的话）

- 直接下载 V2.4.5 压缩包：[software-testing-team-v2.4.5.zip](https://github.com/zxc2161687/Software-Testing-Team/releases/download/v2.4.5/software-testing-team-v2.4.5.zip)
- 全部版本：[Releases](https://github.com/zxc2161687/Software-Testing-Team/releases/latest)

解压后得到 `Software-Testing-Team-V2.4.5/` 目录，将其放入 WorkBuddy 专家目录（见下方「安装」）即可使用。

## 能力介绍

> 官方简介：软件测试全流程专家团，覆盖需求评审、测试点分析、用例设计、自动化执行、缺陷提交、测试报告到验证关闭全流程。主理人统一编排，测试设计、自动化执行、质量闭环专家分工协作。支持验证码兼容执行（有则识别、无则直达）、Playwright多账号隔离并发、trace与视频轨迹留证、内置需求、用例、执行三个可配置人工审核门禁，编号链R到FP到TP到TC到BUG到TAPD全程可追溯，支持按阶段裁剪执行。V2.4.1新增项目业务知识包与多格式需求适配；V2.3.0新增API健康探针、混合造数、精准定位与阻塞分级，适用于角色多、链路长的行业测试。

本专家团把一次完整测试活动拆成 7 个阶段，由 1 名主理人 + 9 名专业成员协作完成，并用强制门禁保证各阶段产物可执行、可追溯。

### 覆盖的测试阶段

| 阶段 | 负责成员 | 核心产出 |
|------|----------|----------|
| 需求分析 | 需求分析师 | R 编号需求基线、业务对象与角色数据范围 |
| 测试点分析 | 测试点分析师 | 六维度测试点、R→FP→TP 追溯矩阵、8 类边界基线清单 |
| 用例设计 | 用例设计师 | 15 列用例（含真实路由/Tab路径/控件类型/字段原文）、可执行性三声明、自检报告 |
| 冒烟固化 | 冒烟测试执行智能体 | 计划固化 JSON、场景脚本 |
| 自动化执行 | Playwright 自动化工程师 | 一次登录单会话执行、逐用例截图/轨迹/视频留证 |
| 执行验证 | 测试执行验证器 | 证据校验、BLOCKED 分级（数据/定位/基线/环境/永久）、审计与回放 |
| 缺陷与报告 | 缺陷提交员 / 测试报告生成师 | TAPD 缺陷单、测试报告、准出判定 |
| 验证关闭 | 验证关闭专员 | 回归验证清单、关闭记录 |

### 三大治理主线

1. **8 类边界与限制基线全覆盖门禁**：从需求文档「边界与限制（按类别）」表全量提取基线（评分阈值/文本长度/分页展示/导入导出/数值精度/数量上限/文件限制/有效期），`before_execution` 门禁以全部适用基线为分母要求 100% 覆盖，支持 P0/P1 分层放行。
2. **TAPD BUG 批量验证**：一次登录单会话跑完多条 BUG，算术验证码全程只识别一次，密码走环境变量不落盘，每条独立留证。
3. **执行阻塞治理 15 条**：设计侧可执行性三声明门禁（`data_required`/`baseline_ref`/`locator_anchor`）、五类断言类型检查、UI 冒探（`ui-discovery.json` 反馈回路）、15 列用例模板、基线内联、`needs_clarification`；执行侧独立造数阶段（`data_pool.json`）、`data_dependency` 拓扑排序、锚定式四级定位、交互后置校验、BLOCKED 自动诊断、证据来源绑定、BLOCKED 细分。

### V2.1 执行端增强

- **API 健康探针**：执行前扫描核心 API，提前发现 HTTP 200 但 body 内 `code=500` 的故障。
- **混合造数**：UI 填表 + 前端校验 + 接口落库，比纯 UI 造数快 5~10 倍。
- **组合等待**：Vue + Element Plus 多重就绪判断，解决抽屉动画中元素不可交互、定位器失效、loading 遮挡。
- **Element Plus 精准定位**：9 类组件定位速查表与稳定性分级。
- **主力执行器增强**：消费 15 列新增字段、`smartClick` 4 级降级、`waitForVueReady`、`resetContext`、`apiFallbackVerify`、BLOCKED 分级与 3 个环境变量。

## 版本

**V2.4.5**（plugin `software-testing-team`，version `2.4.5`）

V2.4.5 在 V2.4.3 基线上将 Vue 异步数据等待从固定 2800ms 改为显式等待（数据行/空占位），并修正登录兼容执行逻辑。

V2.4.3 在 V2.4.2 基线上新增**执行证据分层**：`workflow-runner.js` 接入 `context.tracing`，按 `QA_TRACE` 四档策略（`off`／`retain-on-failure`／`slim`／`on`）产出 `trace.zip` 现场录像，同时每次执行写入 `scenario.snapshot.json` 与 `scenario.meta.json`（sha256），证明「当时跑的是哪一份脚本」并可原样重跑。新增 `references/trace-and-evidence.md` 规定三层证据与「trace 不等于复现」的重跑准则。详见 [V2.4.3-trace证据分层-改动说明.md](V2.4.3-trace证据分层-改动说明.md)。

V2.3.0 = **V2.1 + 市场介绍精炼 + 版本升级**。基线能力不变，新增 / 增强集中在 `skills/playwright-automation`（**V2.1 引入**）：

1. **API 健康探针**：`scripts/api-health-probe.js` —— 正式执行前先扫一遍 API，提前发现 `code=500`。
2. **混合造数**：`scripts/hybrid-seeder.js` —— 替代纯 UI 造数，`ui-seeding-playbooks.md` 已改为推荐它。
3. **组合等待**：`scripts/wait-helper.js` —— Vue + Element Plus 组合等待，脚本 `require` 即用。
4. **精准定位**：`references/element-plus-selectors.md` —— Element Plus 组件定位速查表。
5. **主力执行器增强**：`scripts/robust_case_runner.js` —— 消费 15 列新增字段（真实路由 / Tab 路径 / 控件类型 / 字段 label 原文）、`smartClick` 4 级降级、`waitForVueReady`、`resetContext`、`apiFallbackVerify`、BLOCKED 分级；新增 `QA_CONTEXT_RESET` / `QA_AUTO_HEALTH` / `QA_CASE_TIMEOUT` 三个环境变量。

继承 V2.0 基线能力：

1. **8 类边界与限制基线全覆盖门禁**：从需求文档「边界与限制（按类别）」表全量提取基线，`before_execution` 门禁以全部适用基线为分母要求 100% 覆盖，支持 P0/P1 分层放行。
2. **TAPD BUG 批量验证**：一次登录单会话跑完多条 BUG，算术验证码只识别一次，密码不落盘。
3. **执行阻塞治理 15 条**：设计侧可执行性三声明门禁（`data_required` / `baseline_ref` / `locator_anchor`）、断言类型检查、UI 冒探、15 列用例模板、基线内联、`needs_clarification`；执行侧独立造数阶段（`data_pool.json`）、`data_dependency` 拓扑排序、锚定式四级定位、交互后置校验、BLOCKED 自动诊断、证据来源绑定、BLOCKED 细分。

> 历史「V1.9/V2.0 新增」标识均为历史沿革，V2.4.3 沿用。详细变更见 [CHANGELOG.md](CHANGELOG.md) 与 [本版本更新说明.md](本版本更新说明.md)。

## 目录结构

```
.
├── .codebuddy-plugin/plugin.json    # 专家团元数据（expertType: team，10 名成员）
├── settings.json                    # 主理人指向 software-testing-team-lead
├── agents/                          # 1 主理人 + 9 团员定义
├── skills/                          # 10 个子技能
│   ├── qa-pipeline/                 # 流程编排与门禁
│   ├── requirement-analyzer/        # 需求拆解
│   ├── testpoint-analyzer/          # 测试点分析
│   ├── testcase-generator/          # 用例设计与自检
│   ├── smoke-test-runner/           # 冒烟计划固化
│   ├── playwright-automation/       # 浏览器自动化（V2.1 执行端增强所在）
│   ├── test-execution-verifier/     # 执行验证与证据校验
│   ├── defect-submitter/            # 缺陷提单
│   ├── test-report-generator/       # 测试报告
│   └── verification-closer/         # 验证关闭
├── avatars/                         # 头像占位
├── CHANGELOG.md                     # 变更日志
├── 本版本更新说明.md                # 版本说明
├── README.md                        # 本文件
├── LICENSE                          # MIT
└── .gitignore                       # 凭据 / 运行产物排除
```

## 安装

### WorkBuddy 专家中心

将本目录放到 WorkBuddy 专家目录：

```
~/.workbuddy/plugins/marketplaces/my-experts/plugins/software-testing-team-v21/
```

或在 WorkBuddy 专家中心通过本地导入方式加载。加载后在左侧「专家」入口选择「软件测试全流程专家团 V2.4.5」即可使用。

### CNB 仓库

本目录可直接作为 Git 仓库根目录推送到 `qingzhu.com-2026/software-testing-team`（基线包记录当前线上为 V2.3.1，实际线上版本号请以仓库为准；推送即完成 V2.4.5 升级）。`README.md` / `LICENSE` / `.gitignore` 已齐备，凭据与运行产物已被 `.gitignore` 排除。

## 使用

### 执行端快速入口（V2.1 引入）

```bash
cd skills/playwright-automation

# Step 0: API 健康探针（提前发现环境问题）
node scripts/api-health-probe.js \
  --url http://host:port --user xxx --out ./probe-out --answer-file ./probe-out/answer.txt
# 看到 captcha.png 后把答案写入 ./probe-out/answer.txt，结果见 report.json

# Step 1: 执行（消费 15 列新增字段：真实路由 / Tab 路径 / 控件类型 / 字段 label 原文）
node scripts/robust_case_runner.js cases.json ./evidence 0 50

# 环境变量（可选）
# QA_CONTEXT_RESET=1   — 每条用例自动关抽屉/弹窗/重置筛选（默认开启）
# QA_AUTO_HEALTH=2      — 连续 2 条 blocked 自动触发 API 兜底检查
# QA_CASE_TIMEOUT=12000 — 单用例硬超时
```

完整定位表见 [element-plus-selectors.md](skills/playwright-automation/references/element-plus-selectors.md)，设计端字段映射见 `skills/playwright-automation/SKILL.md` 的「🚀 V4 整合版快速入口」。

### 全流程编排

```bash
# 全流程编排（人工门禁关闭）
python skills/qa-pipeline/scripts/orchestrate.py --run-dir runs/full

# 开启人工审核卡点
python skills/qa-pipeline/scripts/orchestrate.py --run-dir runs/audit --gates on

# 只执行指定阶段
python skills/qa-pipeline/scripts/orchestrate.py --run-dir runs/audit --stage testcase

# 人工门禁审批
python skills/qa-pipeline/scripts/gate.py approve --run-dir runs/audit --gate after_testcase --reviewer <姓名>
```

### TAPD BUG 批量验证

```bash
bash skills/playwright-automation/scripts/tapd_bug_verify.sh \
  --url http://host:port --user demo_user \
  --cases skills/playwright-automation/scenarios/tapd-bug-cases.json --out ./tapd-bug-out
# 看到 captcha.png 后写入答案到 ./tapd-bug-out/answer.txt（全程仅一次）
# 结果见 ./tapd-bug-out/results.json
```

## 质量门禁

| 门禁 | 位置 | 作用 |
|---|---|---|
| after_testpoint | 测试点后 | 人工审核测试点（可配置） |
| after_testcase | 用例后 | 人工审核 + 可执行性门禁（三声明 + 断言类型） |
| before_execution | 执行前 | 8 类边界基线覆盖率必须 100%（强制） |
| after_execution | 执行后 | 人工审核轨迹（可配置） |

## 许可

本包采用 **GNU Affero General Public License v3.0（AGPL-3.0）**：允许任何人免费使用、修改、分发（含商用），但修改版/衍生作品及基于本包的网络服务必须以 AGPL-3.0 开源并提供源码。完整条款见 [LICENSE](LICENSE)。这是强 copyleft 许可，与 MIT/Apache 不同——不限制商用收费，但要求衍生作品保持开源。

## 免责声明

本配置包中的业务规则、PRD 行号、枚举示例来自特定项目实践，仅作为方法论参考。使用时请按自身项目需求文档替换基线数据。测试环境中的账号、地址等均为演示用途。
