# 变更日志

## V2.4.5 从市场版本升级（2026-12-04）

> 市场版本：V2.2.5

本次从市场版本升级到 V2.4.5，累计变更（按版本从新到旧）：
- V2.4.5：固定等待改显式等待；登录兼容执行（有验证码则识别、无则直达）；补齐 10 个技能头部字段；头像压缩至约 50KB。
- V2.4.3：新增执行证据分层与 trace 回放（QA_TRACE 四档、脚本快照与 sha256），确立「证据 ≠ 重跑」准则。
- V2.4.2：用例转换「生成即核对」，新增 cases_to_scenarios.py 与核对门禁。
- V2.4.1：全包执行规则一致性修复。
- V2.4.0：新增项目业务知识包与多格式需求适配。
- V2.3.1：测试问题卡片化（四类知识卡按场景召回），自动化链路复盘比对修订造数分场景规则。
- V2.3.0：测试框架 fixture 化（配置唯一源、登录/造数 fixture、显式等待、精准定位），30 个复盘坑机制化。
- V2.2.6：主理人更新说明改为实时读取 plugin.json 与 CHANGELOG，不再硬编码。

## V2.4.3 新增：执行证据分层与 trace 回放（2026-12-04）

给执行器补上「失败现场可回放」能力，并确立「证据 ≠ 重跑」的留证准则。**不改变执行逻辑，不新增依赖**（trace 为 Playwright 内置能力）。

### 一、`skills/playwright-automation/scripts/workflow-runner.js`

- `browser.newContext()` 之后启动 `context.tracing`，收尾关闭上下文前按策略落盘；
- 新增 `QA_TRACE` 四档：`off` / `retain-on-failure`（默认）/ `slim`（无 screencast、通过也留）/ `on`（全量）；
- 新增产物 `trace.zip` 与 `trace-meta.json`（mode / recorded / kept / bytes / 查看命令）；
- 新增 L3 证据：`scenario.snapshot.json`（执行时原始文本）+ `scenario.meta.json`（sha256、执行器、参数键、重跑命令）；
- 控制台摘要与 `report` 同步输出 trace 状态。

### 二、新增 `skills/playwright-automation/references/trace-and-evidence.md`

三层证据（L1 截图与事件 → L2 trace → L3 脚本快照）、四档策略选择表、实测体积数据、
「trace 是当时、重跑是现在」的核心准则、重跑三个坑、各执行器 trace 支持差异、四条红线。

### 三、边界

- `robust_case_runner.js` **未改动**：它用 `connectOverCDP` 且全批次复用同一 context，只能出整批次 trace、CDP 附加下完整性打折，要 trace 应改用 `workflow-runner`（自己 launch）或 `persistent_runner`（`launchPersistentContext`）；
- `persistent_runner.js` 原有的 `exec.trace` 开关保持不变。

### 四、验证

本地静态页端到端实测五组：`on` 通过→保留（69.4 KB，12 帧录像）、默认通过→丢弃、默认失败→保留、
`slim` 通过→轻量保留（18.7 KB，26 快照 0 录像）、`off`→不录，全部符合预期；
`scenario.meta.json` 的 sha256 与源文件一致；`trace.trace` 含 105 个事件（before 13 / after 13 /
frame-snapshot 26 / screencast-frame 12 / log 37），`trace.network` 与 13 个快照资源齐全。

## V2.4.2 新增：用例转换「生成即核对」（2026-12-04）

借鉴 Playwright 官方测试智能体中「生成器边生成边核对选择器与断言」的思路，在现有用例转换环节增加生成时核对步骤，**不新建探测机制、不改变原有执行链路**：

- **新增 `--ui-discovery` 参数**：`skills/testcase-generator/scripts/cases_to_scenarios.py` 生成 scenario 时读取设计阶段已有的界面冒探产物 `ui-discovery.json`，比对路由／Tab／字段 label／控件类型／按钮文案／枚举项六类信息。
- **核对结果落盘**：每条 scenario 增加 `generationCheck` 字段（含 `items` 逐项明细、`needsHuman` 是否需人工），报告 `scenarios-report.json` 增加 `generationCheck` 汇总统计。
- **沿用现有置信度体系**：核对结论复用原有 high／medium／low／manual 四级，不引入新的置信度等级；不一致项标 `manual` 转人工。
- **向后兼容**：不传 `--ui-discovery` 时行为与 V2.4.1 完全一致；仅依赖 Python 标准库。
- **支持多页面冒探**：`load_ui_discovery` 兼容单页对象与 `pages[]` 数组两种结构，按用例真实路由匹配对应页面，避免单页结构导致的路由误报。
- **样本验证**：3 条样本（一致 2 条、故意全错 1 条）验证通过——一致项全 high，不一致项全 manual 转人工；无自动跳过、无自动改断言、无自动标通过。
- **版本号**：10 个 agent 归档版本声明、`plugin.json` version、README 与本版本更新说明统一为 V2.4.2；`docs/` 收录样本用例与冒探样例。
- **附带修正（继承自基线解压副本）**：`测试用例模板.md` 表头分隔行补齐至 16 格；`06-自检清单.md` 代码块闭合标记补齐并移除误包全文的 \`\`\`markdown 起始标记。

## V2.4.1 修复：全包执行规则一致性（2026-12-03）

对全包做6维度一致性审计，修复 V2.3.1 分场景造数修订未覆盖到的冲突：

- **接口规则**：6处文档硬规则（"增删改禁调接口"）改为按用例类型分场景；`ui_only_guard.py` 静态门禁增加 setup 造数豁免通道（setup 层 WARN 放行、用例步骤写接口仍 FAIL）。
- **造数前缀**：`【造数】`/`【UI造数】` 6处统一为 `【示例前缀】`（与 `assertSeededPrefix` 对齐，照文档执行不再 throw）。
- **账号**：`pipeline.json` 的 admin→demo_user；`env.json` 明文密码清空走环境变量；13处文档 `--user admin`/推荐 admin 修正。
- **验证码**：5个脚本硬等 `.login-code-img`（无验证码必超时）改为能力探测，无图走账号密码直达；SYSTEM_KNOWLEDGE 自相矛盾表述修正。
- **等待策略**：SKILL.md 自相矛盾叙述、browser.js/workflow-runner/testcase-to-scenario 默认 networkidle 改为 domcontentloaded；`framework_precheck.js` 自检正则扩展并排除注释/防御性降级，修复"假绿"。
- **版本号**：10个 agent 的 V2.1(plugin 2.1.0) 声明、plugin.json 描述、README 指引统一为 V2.4.x；去掉"支持算术验证码识别"卖点。
- **验证**：JS/Python 全包语法通过、框架自检 15/15、门禁默认阻断正常、业务知识包与41卡召回正常。

## V2.4.0 新增：项目业务知识包与多格式需求适配（2026-12-03）

让专家团在需求分析／用例设计／执行阶段"懂项目业务"，新增独立的项目业务知识包并接入三阶段：

- **项目业务知识包 `PROJECT_CONTEXT/`**：新增 6 份业务文档（项目概览／状态机定义／业务规则／条件约束／待确认事项／索引），从真实 PRD 提炼 5 大状态机 + 跨模块耦合链，统一"条件→动作→判据"格式，保留【实测】【基线】【推断】证据等级；`project-recall.js` 按模块+阶段召回，三分桶布局。
- **三阶段接线**：需求分析师／用例设计师／执行验证师的 agent 定义加入"项目业务知识包（强制读取）"章节——修复"知识库建了没人读"的缺口。
- **需求填入机制**：`TEMPLATES/需求填入.prompt.md` v3（语义锚点抽取，不依赖固定格式）+ `FORMAT_PROFILES.yaml`（PC九要素／移动端bullet／未知兜底）+ `REFERENCES/` 两份流程评估与适配方案。
- **多格式适配**：针对"格式变了抽不到/抽错"，改为语义锚点+格式画像+置信度兜底三层机制；PC端全局口径只抽一次、已拍板B-x原样保留、状态机三处聚合、跨Tab联动表格转判据。
- **人工红线**：证据等级、字段/公式原样、业务标记vs状态枚举、跨模块缺口转Q、owner/有效期——均不可交给 Agent。
- **修复**：补回安装目录缺失的 `settings.json`（Team 型必需）。

## V2.3.1 追加：自动化链路复盘比对与分场景造数修订（2026-12-03）

在 V2.3.1 既有 37 张卡基础上，按「测试自动化链路复盘清单」24 个问题做二次比对：

- **新增 4 张不重复卡片**：`KB-PRO-014`（后端接口地址误当前端）、`KB-RULE-014`（自检未过禁止出报告）、`KB-RULE-015`（自动生成场景只是基线须标注置信度）、`KB-PRO-015`（视觉模型规划死循环）。卡片总数 37 → 41。
- **升级 1 张**：`KB-SCN-005` 升 v1.1，按用户分场景规则明确「验证 UI 新增必须走 UI；查询类用例环境无数据时允许接口/fixture 造数后再 UI 验证」。
- **修订红线**：`references/00-UI自动化红线.md` 第 3 条由「增删改禁止调接口」改为按用例类型分场景决定造数方式。
- **比对取优**：验证码识别、测试数据缺失、自定义组件定位三项包内已有更优方案，**未改动包内**。
- **非测试环节独立成文**：打包/元数据/版本/框架集成等 17 项写入专家团根目录 `工具打包问题清单.md`，不进知识卡片。

## V2.3.1 新增：测试问题卡片化与机制化（2026-12-03）

基于项目复盘清单29项问题（测试环节17项）与用户5条机制化要求，完成知识库升级：

- 新增14张卡片：`KB-RULE-007~013`（7张规则型：8类边界全量提取、断言类型化、一次登录同会话、testid优先、显式等待、配置化、字段契约）、`KB-SCN-004~006`（3张场景型：PRD口径冲突、前置数据分层、权限角色）、`KB-PRO-012~013`（2张问题型：标签计数误判、列索引误报）、`KB-AST-004~005`（2张资产型：登录fixture模板、8类边界基线模板）。卡片总数23→37。
- 比对决策：状态流转（KB-SCN-001）、终态对象台账（KB-SCN-001+KB-AST-003）、造数必填项（KB-AST-002）等包内已有更好方案，未改动。
- 机制化改造：定位速查表补 testid 优先级四级规则；SYSTEM_KNOWLEDGE 地址账号改为配置键名引用并补8条稳定规范；资产卡 location 修正为包内真实路径。
- 卡片统一「条件→动作→判据」，一事一卡，唯一责任人与有效期，mechanized 标记（12/14 已机制化）。
- 召回器验证：37张识别正确，按场景召回、弱相关丢弃、资产型只给路径。

## V2.3.0 机制化升级：测试框架 fixture 化 + 四类知识库按场景召回（2026-12-03）

把项目复盘的 30 个坑从"记录"变成"机制"，19 项固化进框架代码，23 张知识卡片按场景召回：

- **框架改造**：新增 `config/env.json` 唯一配置源（地址/账号/前缀/超时/必填项）、`config.js`（buildUrl 防双斜杠）、`fixtures/auth.fixture.js`（登录 fixture + 会话复用 + 失效自动重登）、`fixtures/data.fixture.js`（接口/fixture 造数 + 必填自检 + 前缀校验 + 终态防复用）、`helpers/selectors.js`（byTestId/dialogByTitle/visibleFirst/selectByLabel/cascaderSelect）、`helpers/wait.js`（显式等待，主动拒绝 networkidle）、`helpers/assert.js`（verifyAfterWrite 写后重新 goto 防缓存假象、assertFilterResult 按表头校验结果集防弱断言）；改造 flow_runner/auto_verify/ui_login 与遗留脚本去硬编码。
- **知识库**：按《Agent测试知识卡片模板》建 rule/scenario/problem/asset 四类共 23 张卡片（规则型开工前全量校验、场景型按模块召回、问题型失败归因召回、资产型直接调用不进上下文），`SYSTEM_KNOWLEDGE.md` 独立存放 16 条稳定规范；卡片统一"条件→动作→判据"，带模块+场景标签、唯一责任人、有效期。
- **召回器**：`kb/recall.js` 按场景召回，三分桶布局（最强放首、次强放尾、弱相关丢弃），规则型开工前全量、资产型只给路径、过期卡片自动降级；知识库路径随包相对化，可移植。
- **三问分流**：30 个问题逐条判定"能否固化框架/加断言/变用例"，三样都不行才写卡；纯机制化 10 个不建卡，机制化+双落 9 个，仅建卡 11 个。
- **命名约定**：机器枚举保持英文（rule 等），展示层中文别名（规则型等），团队无需记英文。
- **自检**：`node scripts/framework_precheck.js` 15/15 通过（配置齐全、5 类硬编码扫描零命中、模块可加载、语法正确）；包内 recall.js 实跑 23 卡健康度正常。
- **去掉凭据提示**：移除 `.mcp.json` 中占位不可用的 `qa-target-auth` 凭据声明（每次召唤弹"被测系统访问凭据"卡片），保留 TAPD connector。

## V2.2.6 改进：更新说明改为动态读取（2026-12-02）

主理人首次响应规则从硬编码文本改为实时读取：

- 版本号从 `.codebuddy-plugin/plugin.json` 的 `version` 字段实时读取；
- 更新内容从 `CHANGELOG.md` 最靠前（最新）的版本章节标题与要点提取，压缩为一句话；
- 本定义文件不再写死具体版本号或更新条目，升级时只需改 plugin.json 与 CHANGELOG.md；
- 读取失败时明确说明失败，不编造内容。

## V2.2.5 新增：召唤后显示更新说明（2026-12-02）

在主理人 Agent 定义（`agents/software-testing-team-lead.md`）加入「首次响应：版本与更新说明」强制规则：用户召唤专家团后第一次回复先输出精简版本说明（版本/本次更新/执行模式/主要能力），再处理实际请求；用户说「查看完整更新说明」时读取 CHANGELOG 全文。版本同步为 2.2.5。

## V2.2.4 修复：凭据声明改为官方方式（2026-12-02）

按市场审核意见，将技能文档中的自然语言鉴权引导改为官方声明方式（参考 open.workbuddy.cn/docs/expert#声明方式）：

- `plugin.json` 新增 `dependencies`：`mcpServers: ./.mcp.json` + `connectors: ["tapd"]`；
- 新增 `.mcp.json`，用 `x-workbuddy.auth.type=token` + `tokenSchema`（`QA_AUTH_TOKEN`，`type=password`）声明被测系统凭据，由 WorkBuddy 统一弹窗收集并本地保存；
- 改写 3 处目标措辞：`SKILL.md`（引用 dependencies 声明，不在文档描述凭据提供方式）、`captcha-closedloop.md`（会话凭据内存复用，包内不落盘凭据文件）、`multi-account-concurrency.md`（凭据标识引用，不写配置）；
- 全包清除同类残留 15 个文件（示例中的明文凭据口令、凭据落盘描述、凭据环境变量字段名），`persistent_runner.js` 配置字段改为 `credentialRef`。

按每次打包小版本递增规则：2.2.3 → 2.2.4。

## V2.2.3（本次）：双层用例结构 — 从"人可读"升级到"人可读 + 机器可执行"

基于专业 Agent 开发视角的契约审查（设计端用例能否被 Agent 正确识别并执行），完成 5 项结构性改造：

1. **统一执行入口**：`cases_to_scenarios.py` 从 11 列升级消费 15 列，把「真实路由/Tab路径/控件类型/字段label原文」写入 `scenario.executionAnchor` 与每个 step 的 `anchor`；三条旧转换路径（`tc11_to_scenario.py` / `tcg-to-scenario.js` / `testcase-to-scenario.js`）标记 DEPRECATED V2.3，仅留追溯。
2. **第16列「执行指令」**：用例模板由 15 列扩展为 16 列，新增可选 JSON 动作数组列（由 UI 冒探同步产出）。有此列 → `executionMode=full` 可完整自动执行；无此列 → `executionMode=smoke` 仅页面级冒烟，结果明确标注「冒烟级」，杜绝伪装完整执行。
3. **断言类型化**：A10 五类断言（具体值/状态/计数/提示文案/尺寸数值）落成机器可读 `assertions` 数组；`robust_case_runner.js` 新增 `verifyTypedAssertions()` 按类型核对——计数比对 DOM 元素数、状态读 label 旁值、尺寸读 offsetWidth、提示文案精确包含、具体值精确文本比对。
4. **契约自检门禁**：新增 `qa-pipeline/scripts/contract_check.py`（V2.3 强制门禁，不受 --gates off 影响），`pipeline.json → contract_gate` 已接入；转换后逐条校验顶层字段、锚点四处传递一致性、断言完整性、双层结构，缺失即阻塞。
5. **双层结构**：scenario 同时保留 `humanText`（原步骤/预期，人可读）与结构化 `steps`（机器可执行），同源派生。

按每次打包小版本递增规则：2.2.2 → 2.2.3。

> **V2.2.2 修复（2026-12-02）**：补齐 UI 自动化红线文件后，进一步修正 `anti-cheat-checklist.md` 中 2 处跨技能引用路径（`../playwright-automation/...` → `../../playwright-automation/...`，`../testpoint-analyzer/...` → `../../testpoint-analyzer/...`），避免同类"资产包缺少必要资源"驳回。按打包小版本递增规则，2.2.1 → 2.2.2。

> **V2.2.1 修复（2026-12-02）**：市场审核驳回"资产包缺少必要资源：`./references/UI启动BV红线.md`"。实为 5 个 SKILL.md 以 `../../references/00-UI自动化红线.md` 引用的共同红线文件未随包提供。已在包根 `references/` 补齐 `00-UI自动化红线.md`（纯 UI 自动化原则/诚实判定/会话登录/证据留证/阶段红线），并同步源包。按每次打包小版本递增规则，2.2.0 → 2.2.1。

## V2.2（本次）

**定位**：V2.2 = V2.1 + 市场展示介绍精炼 + 版本号升级（version 2.2.0）。

- **能力介绍精炼**：参考市场已上架版本的介绍写法，按市场版 225 字规模重写为 229 字，保留「需求评审→验证关闭全流程、主理人编排、专家分工、验证码识别、Playwright 并发、轨迹留证、审核门禁、编号链追溯」核心要素，并新增「V2.2 新增 API 健康探针、混合造数、精准定位与阻塞分级」的更新内容，写入 `plugin.json → displayDescription`（保留全流程要素并加入 V2.2 更新内容）。
- **版本升级**：version 2.1.0 → 2.2.0；`name` 保持 `software-testing-team`（市场资产唯一标识不可改）；其余功能文件与 V2.1 一致。
- V2.1 及以下历史段全部保留。

## V2.1（本次）

> **V2.1 头像与市场包对齐（2026-12-01）**：从市场已上架包 `software-testing-team/avatars/` 提取 5 张原版头像（AI 生成插画风格），按角色映射到 V2.1：team.png、主理人、qa-design→testcase-generator、qa-automation→playwright-automation、qa-quality-closer→test-execution-verifier。V2.1 特有的 6 名成员（requirement-analyzer / testpoint-analyzer / smoke-test-runner / defect-submitter / test-report-generator / verification-closer）因市场包无对应头像，保留程序化生成的 512×512 PNG。

> **V2.1 能力介绍扩充（2026-12-01）**：市场展示的能力介绍对应 `.codebuddy-plugin/plugin.json → displayDescription`（中文 47 字，在校验器建议 40-50 字区间内扩充）；详细能力介绍写入 `README.md` 新增「能力介绍」章节（7 阶段分工表、三大治理主线、V2.1 执行端增强、10 名成员分工），解决市场上介绍过少的问题。

> **V2.1 公开发布脱敏（2026-12-01）**：面向 WorkBuddy 市场公开发布，对包内敏感信息做全量脱敏——真实密码明文（→ `<YOUR_PASSWORD>`）、测试环境公网 IP（→ `example.test:8080`）、客户/项目名（→ 示例/example-org）、测试账号与作者邮箱改为通用示例值；含敏感词的含敏感词的文件名重命名为 `08-示例业务语境.md`。技能逻辑、脚本语法、发行业务字段（name/version/displayName）不变。

> **V2.1 市场上传兼容修复 3（2026-12-01）**：市场要求 `name` 与已注册资产唯一标识一致，不允许改。已将 `name` / `plugin` 从 `software-testing-team-v21` 改回 `software-testing-team`；`displayName` / `profession` 对齐市场包名「软件测试全流程专家团」；版本号 2.1.0 保留于 `version`，V2.1 信息保留于 `description`。重新打包 `V2.1.zip`。

> **V2.1 市场上传兼容修复 2（2026-12-01）**：市场解析校验 `avatar` 路径文件必须实际存在于包内。已为 `avatars/team.png` 及 10 名成员的 `avatars/<id>.png` 共 11 张头像补齐（512×512 PNG，单张 ≤ 15KB），重新打包 `V2.1.zip`。

> **V2.1 市场上传兼容修复（2026-12-01）**：WorkBuddy 市场发布校验要求 `members[]` 每项含 `name: {en, zh}`（文档字段表与模板示例不一致，模板误写为 `displayName`，本地校验器未覆盖此项）。已为 10 名成员补齐 `name` 字段并保留 `displayName`，重新打包 `V2.1.zip`，可直接上传市场。

**定位**：V2.1 = **V2.0 整合版 + 12-01 执行端增强**（plugin version 2.1.0，name / plugin `software-testing-team-v21`）。V2.0 整合版源包已包含 2026-12-01 落入 playwright-automation 的执行端增强；V2.1 将其正式升版归档，功能文件与整合版源逐字节一致，仅同步版本号、包级说明，并补齐 CNB 发布所需的 `README.md` / `LICENSE` / `.gitignore`。

**执行端增强（整合版已含，V2.1 引入为正式版本）**

1. **4 个新增文件**：
   - `skills/playwright-automation/scripts/api-health-probe.js`（223 行）：执行前扫描 API 健康度，提前发现 `code=500`，避免执行到一半才暴露环境问题。
   - `skills/playwright-automation/scripts/hybrid-seeder.js`（329 行）：混合造数器；`ui-seeding-playbooks.md` 已改为推荐它替代纯 UI 造数。
   - `skills/playwright-automation/scripts/wait-helper.js`（233 行）：Vue + Element Plus 组合等待，供脚本 `require` 复用。
   - `skills/playwright-automation/references/element-plus-selectors.md`（164 行）：Element Plus 组件精准定位速查表。
2. **3 个增强文件**：
   - `skills/playwright-automation/SKILL.md`（847→913 行）：保留「🚀 V4 整合版快速入口（2026-12 执行端增强）」标题，新增 15 列字段消费映射、BLOCKED 分级、`Element Plus` 速查与 3 个环境变量说明。
   - `skills/playwright-automation/scripts/robust_case_runner.js`（218→452 行）：`smartClick` 4 级降级、`waitForVueReady`、`resetContext`、`apiFallbackVerify`；新增 `QA_CONTEXT_RESET` / `QA_AUTO_HEALTH` / `QA_CASE_TIMEOUT` 三个环境变量。
   - `skills/playwright-automation/references/ui-seeding-playbooks.md`：标题改为推荐 `hybrid-seeder.js`。
3. **历史沿革**：下方 `## V2.0（本次）` 及更低各段中的「本次」指当时的当前版本；其中「V1.9/V2.0 新增」等标识均为历史沿革，V2.4.0 沿用，原文不改写。


**版本号与命名**：plugin version 2.0.0 → 2.1.0；name / plugin `software-testing-team-v20` → `software-testing-team-v21`；displayName / profession / description 中 V2.0 → V2.1；displayDescription 增补 V2.1 执行端增强；author 保持不变。

**发布就绪**：`validate_expert.py` 零警告（WORKBUDDY_CONFIG_DIR 沙箱位置校验，未注册 / 未安装到市场）；CNB 推送所需 `README.md`（V2.1 对外版）/ `LICENSE`（MIT）/ `.gitignore` 齐备；V2.1.zip 含完整包，中文文件名 UTF-8 正确。

## V2.0（本次）

**定位**：V2.0 是 V1.9 的正式归档升级版（plugin version 2.0.0，name / plugin `software-testing-team-v20`）。功能面不改写，将 V1.9 周期内分四批落地的治理能力整合为一个完整基线：**8 类边界与限制基线全覆盖门禁**、**TAPD BUG 批量验证**、**执行阻塞治理 15 条**。以下历史段落全部保留；包内既有「V1.9 新增 / V1.9 增量 / 本轮」标识均为 **V1.9 引入，V2.0 沿用**，属历史沿革，不改写原文。

**整合内容（相对 V1.9 的交付变化）**

1. **8 类边界与限制基线全覆盖门禁（V1.9 引入，V2.0 沿用）**：`testpoint-analyzer/references/boundary-baseline-extraction.md` 固化 8 类基线提取与四态覆盖判定；`testcase-generator` Step 2.5 / A9 按全 8 类成对用例展开；`qa-pipeline` 的 `before_execution` 门禁分母升级为全部适用基线，min_coverage=1.0 并支持 P0/P1 分层放行。
2. **TAPD BUG 批量验证（V1.9 引入，V2.0 沿用）**：`tapd_bug_verify.js` / `tapd_bug_verify.sh` + `tapd-bug-cases.json` 实现一次登录、单会话逐条验证，验证码全程只识别一次；playwright-automation SKILL.md 固化 6 条铁律与「定位器前置写死」要求。
3. **执行阻塞治理 15 条（V1.9 引入，V2.0 沿用）**，分类落地：
   - 可执行性门禁（建议 1/2）：`after_testcase` 三声明 `data_required` / `baseline_ref` / `locator_anchor` + 断言类型检查 A10/A11，强制不可关闭。
   - UI 冒探（建议 3）：`testcase-generator` Step 0.5 写用例前强制探查真实路由 / Tab / 控件。
   - 15 列模板（建议 4）：11 列扩为 15 列（真实路由 / Tab-抽屉路径 / 控件类型 / 字段 label 原文），脚本按列名动态读取。
   - 基线内联与 needs_clarification（建议 5/6）：基线数据写进「测试数据」列；歧义标 `needs_clarification`（D5），不生成严格断言。
   - 独立造数（建议 7/8/9）：`data_seeding` 阶段产出 `data_pool.json`，按 `data_dependency` 拓扑排序；环境快照 / 重置，大文件走 fixture 或接口上传。
   - 锚定式定位（建议 10）、交互后置校验（建议 11）、BLOCKED 自动诊断（建议 12）、证据来源绑定（建议 13）、ui-discovery 反馈回路（建议 14）。
   - BLOCKED 三类细分（建议 15）：`BLOCKED_NO_DATA` / `BLOCKED_LOCATOR` / `BLOCKED_BASELINE`，配套 `blocked_subtype` / `evidence_source_selector` 字段与分列统计口径。
4. **新增 reference（V1.9 引入，V2.0 沿用）**：`skills/testcase-generator/references/12-executability-gate.md`、`skills/playwright-automation/references/execution-anti-blockage.md`，已随包归档并纳入 V2.0.zip。

**版本号与命名**：plugin version 1.9.0 → 2.0.0；name / plugin `software-testing-team-v19` → `software-testing-team-v20`；displayName / profession / description 中 V1.9 → V2.0。skills / agents / scripts / assets 功能内容未改动，仅同步「当前归档版本」表述与历史标识沿用说明。

**校验**：`validate_expert.py` 零警告通过；plugin.json / pipeline.json / execution_record.schema.json JSON 合法；与 V1.9 源包 `diff -rq` 差异仅限版本号、名称、CHANGELOG、本版本更新说明、README 与 10 个 agent 的版本说明行；V2.0.zip 含完整包与两份新增 reference。

## V1.9 增量：执行阻塞治理与可执行性门禁（15 条建议，本轮）

**问题背景**：812 条用例执行 84 PASS / 18 FAIL / **502 BLOCKED** / 208 SKIPPED，通过率仅 **13.91%**。BLOCKED 主因：无可核对 UI 实质证据 128、基线类无基线文件 107、下拉未展开 49、宽度抽象对象名 39、需造业务主数据 37、未找到新增按钮 31、无上传框 15、字段名为空 13、场景闭环 6、测试值抽象 5。demo_user2 允许造数后重跑 147 条仍 130 BLOCKED、只新建 1 个供应商（「允许造数 ≠ 具备造数能力」）。典型误报 TC-PM-0230 跑到错误 `/supply/rfq`、下拉未展开却把顶部标签计数 5 项当枚举值；有头遍历 11 个 Tab 才在项目详情「物料与成本」Tab 找到正确字段，实测 4 项。

**新增 reference（集中承载）**：  
27\. `skills/testcase-generator/references/12-executability-gate.md`（新增）：建议 1/2/3/4/5/6/8 设计侧落地——可执行性三声明、断言类型检查、UI 冒探、15 列模板、基线内联、needs_clarification、data_dependency。  
28\. `skills/playwright-automation/references/execution-anti-blockage.md`（新增）：建议 7/9/10/11/12/13/15 执行侧落地——data_pool.json 协议、锚定式定位、交互后置校验、BLOCKED 自动诊断与三类细分、证据来源绑定、环境快照与大文件。

**增量修改**：  
29\. `qa-pipeline/SKILL.md` + `config/pipeline.json` + `scripts/orchestrate.py`：新增 `after_testcase` 可执行性门禁（三声明 + 断言类型，强制不可关闭）、`data_seeding` 独立造数阶段（execution 前置、产出 data_pool.json）、BLOCKED 三类统计；编排器 STAGES 同步加入 data_seeding 并产出造数票据。  
30\. `testcase-generator/SKILL.md` + `references/01-规范文档.md` + `06-自检清单.md` + `assets/测试用例模板.md`：Step 0.5 UI 冒探、Step 2.5 基线内联与 needs_clarification、11 列扩为 15 列（真实路由 / Tab抽屉路径 / 控件类型 / 字段label原文）、新增阻塞自检 A10（断言类型）与 A11（可执行性三声明）、重要项 D5；`scripts/csv_to_xlsx.py` docstring 同步说明（按列名动态取列，兼容 15 列）。  
31\. `testpoint-analyzer/references/self-check-checklist.md` + `boundary-baseline-extraction.md` + `integration-contract.md` + `SKILL.md`：新增 C5（断言类型）、B5（needs_clarification）、基线内联协议与 `ui-discovery.json` / `ui-discovery-diff.json` 反馈回路。  
32\. `playwright-automation/SKILL.md` + `references/selectors.md`、`ui-execution-pitfalls.md`、`wait-strategies.md`、`testcase-format.md`、`ui-seeding-playbooks.md`、`cdp-low-interference.md`、`character-limit-verification.md`：锚定式定位四级收敛、交互后置校验（重试 2 次 + DOM 快照）、BLOCKED 自动诊断（遍历 Tab → 高级筛选 → 有头复现）、data_dependency 拓扑排序、data_pool.json 协议、环境快照 / 重置、大文件走接口上传或 fixture、证据来源绑定。  
33\. `test-execution-verifier/SKILL.md`（铁律 18/19）+ `references/anti-cheat-checklist.md` 第八节 + `assets/execution_record.schema.json` + `references/evidence-schema.md`：BLOCKED 拆为 `BLOCKED_NO_DATA` / `BLOCKED_LOCATOR` / `BLOCKED_BASELINE`，各设独立重试与诊断策略；新增 `blocked_subtype` / `evidence_source_selector` 字段与分列统计口径。  
34\. 版本保持 **1.9.0**（不升版本）。

**校验**：两处目录 `diff -rq` 无差异；`validate_expert.py` 零警告通过；pipeline.json / execution_record.schema.json JSON 合法；关键改动 grep 复核通过。

## V1.9 增量：边界与限制全量基线专项（本轮，8 类）

**问题背景**：用户连续指出"搜索框规则、下拉选择规则、多条件组合、日期边界都没验证"。全量核查确认需求文档 38 处「边界与限制（按类别）」表含 8 类共 2110 条基线，前几轮只按"文本长度"一个类目补用例，严格覆盖率仅 **4.5%**（适用 2081 条中已覆盖 94、部分 46、缺失 1941、不适用 29）。类别分布：评分阈值 630、文本长度 417、分页展示 413、导入导出 139、数值精度 112、数量上限 97、文件限制 88、有效期 58（另在线补充 36、None 120）。点名四类缺口：搜索框规则 54/缺 53、下拉选择规则 349/缺 340、多条件组合 68/缺 62、日期边界 119/缺 110；L1492「今天±1/±2/±4 周」确认缺失。

**三条根因**：① 提取逻辑窄化——用 `grep "文本长度"` 定位基线，把单一类别当成全部，忽略文档开头明示的 8 类边界要求；② 展开路径错误——用例从功能点/测试点展开（备注全是"来源 FP-xxx"），不从 8 类基线行展开；③ 局部补丁代替全量重做——按点名逐个补，每补一类暴露新一类。

**处理方式（验证有效，已固化为可复用流程）**：脚本遍历全文定位「边界与限制（按类别）」标题解析 5 列表格 → 逐条"字段名+边界值关键词"检索两套用例判定四态 → 逐条回读校正误报 65 条（证据带文件名，两套编号冲突）→ 产出基线 CSV/覆盖率报告/机器可读 JSON 三件套 → 按 P0/P1/P2/P3 优先级补测。

1. `skills/testpoint-analyzer/references/boundary-baseline-extraction.md`（新增）：可复用技能条目，含触发条件、8 类基线清单模板、覆盖判定口径、误报校正 check-list、本次真实数据示例；Step 1/6 命中触发条件必加载。
2. `skills/testpoint-analyzer/SKILL.md`：Step 1 提取规则由"字符/长度/数量专项"扩展为全 8 类，新增"禁止只 grep 单一类别"红线；维度 3、自检"限制项覆盖"硬门禁同步扩展；资源索引登记新 reference。
3. `skills/testcase-generator/SKILL.md`：Step 2.5 升级为"边界与限制 8 类用例生成铁律"（各类用例形态表），A9 扩展为 8 类边界覆盖（保留字符限制三点法要求）；资源索引登记新 reference。
4. `skills/qa-pipeline/SKILL.md` + `config/pipeline.json`：`before_execution` 门禁由"需求限制项覆盖率"升级为"8 类边界与限制基线覆盖率"，分母为全部适用基线（非仅文本长度），min_coverage 保持 1.0 并新增 P0/P1 分层放行 tiers，\_note 同步。
5. `skills/test-execution-verifier/references/anti-cheat-checklist.md`：新增第六点六节反模式"只按功能点展开、遗漏边界与限制表 8 类"，含识别信号与纠正动作。
6. `plugin.json` 版本仍 **1.9.0**（不升版本），description / displayDescription 增补"8 类边界基线覆盖"说明。

## V1.9 兼容性修正（本次复查）

集成质量度量工具包后复查专家包内部一致性，修正 4 处不兼容：

1. **C7 编号冲突**：原包 `02-要求文档.md`、`09-输入预检与范围.md` 中 C7 = 规则覆盖，集成时误将新增 CSV BOM 检查也编号为 C7。现撤销该重复编号（CSV BOM 已由 C4 覆盖，`quality_gate.py` 仅在缺 BOM 时向 stderr 提示），同步 `06-自检清单.md`、`10-质量度量与检查项设计.md`、`SKILL.md` 及脚本 docstring；C7 在本包专指规则覆盖，不得挪用。
2. **证据链缺口**：`06-自检清单.md` E 类只有 E1/E2，与 Step 5 三脚本门禁不一致。新增 E5（quality_gate.py 证据，阻塞）。
3. **agent 版本标注不一致**：原包 10 个 agent 均标 V1.8，集成时仅 1 个改为 V1.9，形成 9:1 不一致。现统一 10 个为 V1.9（plugin 1.9.0），与 plugin.json / README / CHANGELOG 一致。
4. **pipeline 路径失效**：`quality_metrics.benchmark_dir` 原指向包内不存在的 `../../04测试报告/质量度量/templates`；`qa-pipeline/SKILL.md` 中 10 号文档引用路径少了 `../testcase-generator/`。现 benchmark_dir 改为 `../testcase-generator/templates/benchmark`（相对技能目录），路径表述改为相对 `skills/qa-pipeline/`。

另清理 `scripts/__pycache__` 编译缓存残留。验证：JSON 有效、脚本语法通过、真实用例实跑 EXIT=0（A2p 133/133）、专家包结构校验通过。

## V1.9 增量：质量度量工具包（自检检查项 v3 + 黄金基准集）

**问题背景**：AI 生成用例的遗漏率、可用率、复核工时长期靠人工事后统计，无法量化改进效果；`self_check.py` v2 只校验 TP 编号存在性、不计算测试点落地率，导致遗漏率没有程序化分母。

1. `skills/testcase-generator/scripts/quality_gate.py`（新增）：在 self_check 基础上追加 A2p 测试点落地率、A2x 范围外混入两项阻塞检查，并采集 M1–M5 度量（一次可用率 / 遗漏率 / 复核工时 / 机械问题占比 / 异常边界占比）；退出码 0/1/2；输出 metrics.json。
2. `skills/testcase-generator/references/10-质量度量与检查项设计.md`（新增）：增量检查项 A2p/A2x/B5e/B14/B15/B16/D2p 的算法、级别、失败动作，误报抑制规则，指标口径。**编号约定**：本包 A9=字符限制边界、B13=计数断言弹性化、C7=规则覆盖，新增项不复用；CSV BOM 沿用 C4（详见本节上方「兼容性修正」）。
3. `skills/testcase-generator/references/11-黄金基准集表结构.md`（新增）：BM0 批次 / BM1 应测条目 / BM2 黄金用例 / BM3 AI 快照 / BM4 复核记录 / BM5 度量结果六表字段定义与对照实验要点；BM1 是遗漏率分母，含需求未写但行业惯例必测项。
4. `skills/testcase-generator/templates/benchmark/*.csv`（新增）：六张基准表模板（含示例行），含换行字段已按标准 CSV 转义。
5. `skills/testcase-generator/SKILL.md`：Step 5 加入 quality_gate.py 为必运行脚本，证据附录由两份扩为三份；资源索引登记新增脚本、参考文档与模板。
6. `skills/testcase-generator/references/06-自检清单.md`：新增 A2p/A2x/B5e/B14/B15/B16/D2p，结论模板补质量度量一行，证据附录增 7.3 quality_gate.py（兼容修正另补 E5 证据项）。
7. `agents/testcase-generator.md`：核心能力补 quality_gate 门禁与质量度量采集，版本说明更新为 V1.9。
8. `skills/qa-pipeline/SKILL.md` + `config/pipeline.json`：新增 quality_metrics 配置节，testcase 阶段运行 quality_gate.py；其阻塞项与 before_execution 字符限制门禁相互独立。

**实测**：用项目真实用例 `测试用例_工作台.csv`（149 条）实跑，退出码 0、全部阻塞项 PASS；A1 功能点 41/41、A2p 测试点 133/133；GT 覆盖率 75%、遗漏率 25%（示例基准数据）。修复过 B16 误报（UI 文案过滤，56→20 行）与模板 CSV 列错位。

## V1.9（本次）：TAPD BUG 批量验证 —— 一次登录跑完

**问题背景**：V1.8 实测中，对一批已解决 BUG 逐条验证时，采用探索式开发，每个脚本重新 launch 浏览器并登录，8 条 BUG 解了 8 次算术验证码，效率低且违背 playwright-automation 中「session token 在 sessionStorage，须一次登录同会话跑完」的约束。

### 核心改动

1. 新增 `skills/playwright-automation/scripts/tapd_bug_verify.js`：单会话批量验证执行器，一次 launch/登录，按 cases.json 逐条跑，单条失败不阻断，输出 results.json（PASS/FAIL/MANUAL + 原因）。
2. 新增 `skills/playwright-automation/scripts/tapd_bug_verify.sh`：一键命令封装。
3. 新增 `skills/playwright-automation/scenarios/tapd-bug-cases.json`：18 条 BUG 标准清单模板（精确 route/open/close/click/fill/expect + needAccount 人工标记）。
4. `skills/playwright-automation/SKILL.md` 顶部新增 V1.9 标准流程章节与 6 条铁律。
5. 固化实测教训：定位器必须前置写死（泛化点击致 0540 定位失败）；TAPD 创建人 = reporter 字段（creator 参数无效）；验证码全程只识别一次；破坏性/多账号场景标 MANUAL。
6. plugin.json 版本升级 1.8.0 → 1.9.0；displayName/profession/displayDescription 更新为 V1.9。

### V1.9 增量：字符限制专项（防 0539/0540/0541/0542/0121/0683/0685 同类 BUG 复发）

**问题背景**：示例/示例项目手动执行发现多起"输入框实际字符限制与 PRD 不符"BUG——供应商名称/项目名称 PRD ≤100 实际 200（0540 的 TC-0928 只按 100/101 设计边界却未拦住）、项目备注 ≤500 实际 1000、发票三字段 20/100/100 实际 32/200/200、品牌简称 ≤20 仍可提交超长、物料关键词 ≤100 实际无限制、物料备注 ≤200 实际可超。根因：需求「边界与限制」表未被逐行转成"上限-1/上限/上限+1"边界用例，未做限制项 vs 用例覆盖比对，执行阶段也未把 maxlength 核对作为独立检查点。

1. `skills/testpoint-analyzer/SKILL.md`：新增「边界与限制表提取」规则——逐行提取字段+上限+硬限制/建议值并登记"需求限制项清单"，硬限制项强制生成 TP；六大维度显式加入**字符长度维度**（上限-1/上限/上限+1），自检新增"限制项覆盖"硬门禁；`references/analysis-dimensions.md` 维度 3 同步补专项说明与历史 BUG 清单。
2. `skills/testcase-generator/SKILL.md`：新增 Step 2.5「字符限制用例生成铁律」——硬限制字段必须成对生成边界用例，预期含具体提示文案原文或 maxlength 值，禁止一条"正常输入"代替覆盖；自检门禁新增阻塞项 A9；`references/06-自检清单.md` 同步新增 A9 与结论模板字段。
3. `skills/test-execution-verifier/SKILL.md` + `references/anti-cheat-checklist.md`：新增铁律 17 与第六点五节「字符限制实测检查点」——核对 maxlength、实测 N+1 被拦截、禁止"仅页面可达即判通过"、多字段逐个核对、证据要求。
4. `skills/qa-pipeline/SKILL.md` + `config/pipeline.json`：新增 `before_execution` 阶段门禁——需求限制项覆盖率必须 100% 才允许进入执行阶段，未达标停在 testcase 并输出未覆盖限制项清单；不受 `--gates off` 影响。
5. 新增 `skills/playwright-automation/references/character-limit-verification.md`：Playwright 读取 `maxlength` 与 PRD 上限比对的标准片段 + 上限+1 超限输入验证方法，遵循 V3.3 UI 红线（真实 UI 操作、接口仅 GET 只读、evaluate 只读 DOM）；`SKILL.md` 参考索引同步登记。
6. `plugin.json` 版本保持 **1.9.0**（不升版本），`description` / `displayDescription` 增补字符限制专项说明。


## v3.3（本次）：纯 UI 自动化版 —— 接口降级为只读断言

**性质变更**：本技能包从"接口 + UI 混合自动化"正式改为**纯 UI 自动化**。  
起因：v3 实测中，执行器用 `PUT /workspace/task/status`（只传 id、漏传 status）代替 UI 点「开始」按钮，  
导致后端返回 `500 任务ID和状态不能为空`，4 条状态流转用例被错判失败；且 `page_probe` 只读 DOM、  
状态流转类却走接口，手段与用例意图错配。v3.3 从根上禁止此类做法。

### 核心改动（红线，强制）

1. **新增 `references/00-UI自动化红线.md`（最高优先级）**：三条铁律——  
   ① 所有用例操作必须 Playwright 真实点击页面；② 接口仅 GET 查询、用于辅助断言；  
   ③ 增删改绝对禁止调接口。附判定分层与无法执行用例处理规范。
2. **playwright-automation/SKILL.md 顶部加红线**：给出反例/正例代码——  
   禁止 `page.request.put()` 改状态，必须 `page.getByRole('button',{name:'开始'}).click()`，  
   之后可 `page.request.get()` 核对。
3. **test-execution-verifier/SKILL.md 加铁律 14~16**：UI 操作、接口只读、无法执行列清单；  
   `anti-cheat-checklist.md` 新增第零节 UI 红线反作弊检查。
4. **新增 `scripts/ui_only_guard.py`**：静态扫描执行脚本/场景，检出 POST/PUT/DELETE/patch 调用与  
   `evaluate` 伪造操作（登录/认证脚本白名单放行）；退出码 1 即禁止执行。全包扫描结果 0 违规。
5. **新增 `scripts/list_unexecutable.py`**：从 execution_records.jsonl 导出  
   `无法执行用例清单.csv`（用例编号/标题/模块/优先级/状态/原因/建议人工步骤/证据路径）。
6. **接口造数内容废止**：`api-seeding-lessons.md` 前 3 节（接口请求体/枚举/字段对照）标为历史存档，  
   仅第 4 节 UI 造数与第 5 节造数卫生有效；`crud-contract-guide.md`、  
   `state-transition-verification.md` 顶部加 V3.3 说明——工具只做 UI 操作后的 GET 只读核验。
7. **用例生成对齐**：`testcase-generator/SKILL.md` 要求用例步骤写成 UI 可点击动作，  
   scenario JSON 只允许 UI 动作 + GET 断言。
8. **总控/README/总览/编排/冒烟** 全部加 V3.3 红线指引；SKILL.md frontmatter name 改为  
   `software-testing-workflow-v3.3`。

### 接口调用的合法边界（唯一用途）

UI 操作完成后，用 **GET 查询接口**核对数据，例如：  
UI 点「新建任务」提交后 → `GET /workspace/task/list` 看总数 25→26。  
**禁止**用接口执行增、删、改、状态流转、造数、清理、异常注入——这些必须走 UI。

### 无法执行的用例

UI 无法自动化的（特殊前置、视觉断言、多角色、前端属性限制等）标 blocked/skipped 写明原因，  
用 `list_unexecutable.py` 导出清单交人工，不得伪造 passed。

---

## v3（历史）：真实执行问题修正版

基于 v2 在示例会展项目全流程实测暴露的问题，逐项修正并固化：

1. **验证码三次完整闭环**（新增 `scripts/captcha_login_closedloop.js` + `references/captcha-closedloop.md`）：  
   取码→识别→填入→提交→验证为一次尝试，连续 3 次因验证码失败（含后端报错）才转人工，  
   修正 v2"识别失败就转人工"与"取码/提交不同会话导致验证码错误"。
2. **token 存 Cookie 而非 localStorage**（新增 `references/auth-and-routing.md`）：  
   CDP 切换账号改用 `clearCookies + addCookies(Admin-Token)`；真实路由从 getRouters 取，  
   首页是 `/workspace/index`；pushState 不触发 Vue 渲染的坑。
3. **防权限假通过**（新增 `scripts/account_switcher.py` + `references/role-visibility-matrix.md`）：  
   `--check` 校验账号角色绑定唯一性；会展 14 角色 × 8 模块可见性矩阵；影响范围精确判断。
4. **计数断言弹性化**（`testcase-generator/scripts/self_check.py` 新增 B13 + 规范文档规则）：  
   硬编码"共N条"提示改弹性表述，保留业务固定值与过账计算断言。示例项目已修正 14 条用例。
5. **证据链铁律**（更新 `anti-cheat-checklist.md`）：seal 单向闸门、`--evidence` 相对路径、  
   判定分层（页面可达未核对断言=blocked 不伪造 passed）、长批次稳健执行。
6. **UI 执行稳健性**（新增 `scripts/robust_case_runner.js` + `references/ui-execution-pitfalls.md`）：  
   单用例硬超时+健康自恢复、中文路径规避、截图水印（seal 前）、CSV 预转 JSON、路由最长匹配。
7. **造数实测教训**（新增 `references/api-seeding-lessons.md`）：normal 请求体仅最小必填，  
   复杂单据从详情接口读 items 结构，枚举值实测不猜编码，UI 造数优于接口造数。
8. **人工可读 HTML 报告**（更新 `test-report-generator/references/01-report-template.md`）：  
   仪表盘+模块折叠+状态徽章+证据链接+首屏诚信声明，禁止通过率虚高。
9. **清理残留**：删除 v2 包内的 `cdp-run.log`、`self_check.py.bak`、`__pycache__`。
10. **顶层 SKILL.md / 00-V3修正总览.md**：新增修正索引与必读指引。

## v2（历史）

新增自动化执行能力：

1. **方案C 多账号隔离并发**（`skills/playwright-automation/scripts/persistent_runner.js`）
   - 配置驱动：环境、账号、profile、密码环境变量名、trace/video 开关
   - 每账号独立 `launchPersistentContext`，Promise.all 并发，cookie/会话完全隔离
   - 每 context 独立 trace.zip + webm + 逐步日志，可回放验证真实执行
   - 认证 cookie 免验证码：`auth-{账号}.json` 保存 token，注入时加 365 天有效期，失效自动回退验证码
   - 首次登录成功自动保存认证 cookie（`--no-save-auth` 可关闭）
2. **CDP 低干扰模式**（`scripts/cdp_runner.js` + `references/cdp-low-interference.md`）
   - `connectOverCDP` 附加用户已有浏览器，后台标签页执行
   - 动态端口发现（DevToolsActivePort）、多 proxy 实例双浏览器隔离、实测坑记录
3. 参考文档：`references/multi-account-concurrency.md`（方案C 完整说明）
4. 场景样例：`scenarios/cdp-observe.json`、`scenarios/session-cases.example.json`

## v1（旧包 software-testing-workflow.zip）

- 10 个测试 Skill + 统一编排 qa-pipeline
- 三个人工审核门禁、阶段裁剪
- 基础桥接：tc11_to_scenario、import_playwright_results、to_downstream

## v3.0.1（本次真实执行迭代）

用 V3 跑四板块全量 616 条时发现并修复两个脚本缺陷：

1. **captcha_login_closedloop.js 支持 CDP 模式**：原脚本只 `require('playwright')` 且 `chromium.launch()`，  
   发布包无 node_modules 时无法运行。改为优先 playwright、回退 playwright-core，新增 `--cdp` 参数  
   附加已有浏览器（符合 auth-and-routing.md 的 Cookie 注入经验），成功后不关闭浏览器。
2. **robust_case_runner.js 截图 await 修复**：`screenshotWithWatermark` 调用 `page.screenshot` 未 await，  
   导致检查文件时截图未完成、shotOK=false、无截图证据。改为 async/await 并清理旧临时文件；  
   同时把关键词提取从"10字长句"改为"2-6字短词+停用词过滤"，修正命中率天然虚低的提取缺陷（不放宽判定）。
3. 修复后重跑验证：验证码闭环第 1 次成功（8+2=10），截图 shotOK=true、文件 110KB。

## v3.0.2（严重假通过缺陷修复，人工核验触发）

人工核验 TC-0042 发现：报告标 passed，但实际未验证断言、截图是误点"已取消"筛选Tab的结果、  
环境无进行中任务、无状态流转记录。系统性扫描发现 161 条 passed 中约 137 条（85%）是同类假通过。

**根因**：`robust_case_runner.js` 判定 `clicked.length>0` 直接 passed——"点到文字"≠"断言通过"；  
且 `getByText(t, {exact:false}).first()` 模糊匹配误点无关元素（"取消"匹配到"已取消3"筛选Tab）。

**修复**：

1. 文本定位改 `exact:true` 且要求 `count===1` 唯一命中才点击，记录匹配歧义；
2. 判定改为"点击 + 结果类断言命中（Toast/状态/提示词）+ 有数据"三者齐备才 passed；
3. 新增前置数据缺失检测（没有符合条件/共0条）直接 blocked；
4. 点击了但断言未命中 → blocked 并写明"疑似误点/前置缺失，不伪造通过"。

**验证**：TC-0042、TC-0022 回归均正确标 blocked（修复前两者均假 passed）。  
详见项目 `假通过问题分析报告.md`。

## v3.0.3（状态流转校验，人工核验驱动）

新增 `test-execution-verifier/scripts/state_verifier.py` + `references/state-transition-verification.md`：

- 提交/取消/审核/过账/增删改类用例，操作前后各取一次详情接口快照（含原始响应、状态、日志）；
- compare 判定：必须定位到实体 + 状态有变化或日志有新增 + 期望状态/日志命中，三者缺一不可；
- 结果写入 `state_before.json`/`state_after.json`/`state_check.json`，compare 失败对 passed 有一票否决权。  
  支持 11 类实体（task 含专用日志接口，其余用状态变化判定）。  
  实测：真实接口取任务17状态/日志成功；无操作对比正确失败（exit1）；模拟真实流转正确通过（exit0）。

## v3.0.4（增删改数据落库校验）

新增 `test-execution-verifier/scripts/crud_verifier.py` + `references/crud-contract-guide.md` + `assets/验收契约.template.csv`：

- create：操作前目标不存在、操作后可定位且列表总数 +N；
- delete：操作前存在、操作后消失且列表 -N；异常用例（预期被阻断）则记录应仍存在（含契约矛盾检测）；
- update：操作前取详情字段旧值、操作后新值 = 期望值且旧值 != 新值；
- 验收契约用独立 CSV（用例编号关联），不改测试用例 11 列结构；字段：用例编号/实体/校验类型/目标定位/期望字段/期望值/期望条数变化/预期仍存在/备注；
- 证据写入 crud_before.json / crud_after.json / crud_check.json（含原始响应），失败对 passed 一票否决。  
  实测：真实取供应商列表18条定位到id=29；create/delete/update/阻断/矛盾/数据不足各分支判定正确。

## v3.0.5（多账号假通过根因修复：登录人一致性校验）

用户反馈 TC-0340 要求 purchase01 却用 admin 执行并标 passed，问题反复出现。

**根因**：robust_case_runner.js 全文无账号切换逻辑——用例前置"账号：xxx"只写进 case.txt 存档，  
从不参与登录；执行器复用单一 admin 会话。V3 包内已有 account_switcher.py / persistent_runner.js  
的账号切换能力，但未被接入执行编排。

**修复（判定层两道铁闸）**：

1. 执行器启动时从 Cookie(Admin-Token) 的 JWT payload（sub 字段）解析当前登录账号；  
   每条用例执行前比对前置要求的账号，不一致直接 blocked（reason 写明"要求X实际Y"），  
   并产出 account_check.json 证据。杜绝"用错账号仍 passed"。
2. 收紧"关键词过半命中"判定：resultHit（结果类断言 Toast/状态/提示）为空时，即使页面文本命中≥50%  
   也不得 passed（TC-0340 原就是 rate=0.5 但 resultHit=[] 仍 passed）。

**验证**：TC-0340 修复前 passed，修复后正确 blocked（登录人不一致：要求 purchase01 实际 admin）。

**限制**：本修复只保证"用错账号不再假通过"，不实现自动切换账号。真正的多账号切换需按  
references/multi-account-switch-execution.md 的方案（每账号登录一次建立会话，按账号分组执行）。
