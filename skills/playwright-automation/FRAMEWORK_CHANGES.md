# playwright-automation 框架机制化改造说明

> 改造目标：把「脚本堆」改造成「机制化框架」，把项目复盘中的坑固化进代码，避免同类问题反复出现。
> 原则：新框架与旧脚本共存，`auto_verify.js` / `flow_runner.js` 主流程保持可用；严守 UI 红线（接口仅 setup 层造数；清理走 UI（需接口清理时须人工确认），验证必须真实 UI）；严禁 admin 账号。

## 一、新增文件

| 文件 | 职责 |
|---|---|
| `config/env.json` | **环境配置唯一来源**：base_url、账号、密码环境变量名、造数前缀、auth 路径、超时、选择器、必填项清单、造数接口配置 |
| `config.js` | `getConfig()` 统一入口；`normalizeUrl()` / `buildUrl()` 防双斜杠；`resolvePath()`；`getRequiredFields()`；`getPrefix()` |
| `fixtures/auth.fixture.js` | `getAuthContext(browser, opts)` / `getAuthState()`：storageState 校验复用、失效自动登录、验证码能力探测与外部兜底、回写 storageState、中途过期 `refreshSession()` |
| `helpers/selectors.js` | `byTestId` / `dialogByTitle` / `visibleFirst` / `selectByLabel` / `cascaderSelect` / `rowButton` / `confirmDialog` / `tableColumnIndex` / `formFieldByLabel` / `collectFormErrors` |
| `helpers/wait.js` | `waitReady` / `gotoReady` / `waitForText` / `waitForTableData` / `waitForDialogsClosed` / `waitForWriteSettled`；主动拒绝 `networkidle` |
| `helpers/assert.js` | `verifyAfterWrite` / `assertResultText` / `assertFilterResult` / `assertFormReady` |
| `fixtures/data.fixture.js` | `seedSupplier` / `seedProject` / `seedPurchaseRequest` 等；`apiSeed()` 接口造数、UI 模板降级、必填自检、台账、前缀校验、终态防复用 |
| `references/testid-convention.md` | data-testid 命名规范、降级链、无 testid 时的控件范式 |
| `scripts/framework_precheck.js` | 开工前自检：配置、硬编码扫描、模块可加载、语法、可选登录态连通性；报告落盘 `out/framework-precheck.json` |

## 二、改造文件

| 文件 | 改造内容 |
|---|---|
| `auto_verify.config.json` | 降级为兼容文件，不再重复定义环境值；环境值唯一来源改为 `config/env.json` |
| `auto_verify.js` | `DEFAULT_CFG` 改为从 `getConfig()` 注入；`goto` 增加 URL 规范化并禁用 networkidle |
| `flow_runner.js` | 配置化；每条用例独立 context 但复用同一已验证 storageState（不重复登录）；新增 `select` / `cascader` / `row_click` / `dialog_click` / `table_ready` / `filter_check` / `verify_write` / `assert_text` 步骤；会话过期自动刷新；`--append` 保留批次结果 |
| `ui_login.js` | 地址/账号/密码/文件路径全部改读配置；验证码能力探测（无图跳过） |
| `references/wait-strategies.md` | 删除「networkidle 是最佳默认」的错误建议，全面改为 domcontentloaded + 显式等待 |
| `references/selectors.md` | 增加 `testid-convention.md` 与 helper 入口指引 |
| 28 个遗留脚本（`exec_action*.js`、`explore.js`、`probe_*.js`、`run_verification*.js`、`_supplement*.js`、`_supply*.js`、`verify_*.js`、`scripts/browser.js` 等） | 批量替换硬编码地址/账号/密码/造数前缀/auth 文件名为 `__CFG` 配置引用，全部通过 `node --check` |

## 三、复盘问题如何被机制化（19 项）

| R 编号 | 坑 | 机制化落点 |
|---|---|---|
| R-001 | 弱断言导致假阳性 | `assertFilterResult()` 按表头文字定位列索引（`tableColumnIndex`），逐行校验结果集内容；写操作用 `verifyAfterWrite` 双重证据。禁止「页面含某文本」作为筛选结论 |
| R-004 | URL 双斜杠静默阻塞 | `config.js` 规定 base_url 不带尾斜杠、路径带前导斜杠；`normalizeUrl()` 压缩协议后连续斜杠；`auto_verify.js` 与 `flow_runner.js` 的 `goto` 均调用规范化；自检脚本扫描 `//` 风险配置 |
| R-005 | Element Plus 定位系列坑 | `visibleFirst()` 统一 `filter({visible:true}).first()`；`selectByLabel()` 按 label 匹配下拉并兼容「全部XX/请选择XX」；`rowButton()` 限定行内按钮；速查表禁止 `.visible()` 与 `text=XX` 嵌入 CSS |
| R-006 | 级联选错级别 | `cascaderSelect(values[])` 按全局 `.el-cascader-panel` 的 `.el-cascader-menu` nth(0/1/2) 逐级点击并等待下一级展开 |
| R-007 | 隐藏 file input 加 `:visible` | `flow_runner` 的 `upload` 步骤统一 `setInputFiles` 不加 `:visible`，速查表固化 |
| R-008 | 弹窗按钮文案/容器不统一 | `confirmDialog(page, candidates)` 支持候选文案数组（确认/确定/提交/确认生成）并遍历可见 dialog/drawer；失败时输出弹窗内容快照 |
| R-009 | networkidle 卡死 | `helpers/wait.js` 的 `assertNoNetworkIdle()` 遇到 networkidle 直接抛错；`wait-strategies.md` 纠正错误建议；执行器统一 domcontentloaded + 显式等待 |
| R-010 | 常驻隐藏 dialog 命中错误节点 | `dialogByTitle()` 遍历可见 dialog 按标题文本匹配，禁止裸 `querySelector`，未命中抛错而非静默取第一个 |
| R-011 | 残留弹窗干扰 | `flow_runner` 每条用例开头调用 `waitForDialogsClosed()`（Escape + 等弹窗隐藏） |
| R-013 | 登录机制变更（验证码取消） | `auth.fixture.js` 做能力探测：有验证码图走 `captchaSolver` 或外部 answer 文件，无图直接账号密码；失败打印页面结构快照 |
| R-014 | auth 中途过期 | `getAuthState()` 进程内缓存已验证 storageState，不重复登录；每条用例 `isSessionExpired()` 检测，`refreshSession()` 重新登录并注入 cookie/localStorage；auth 文件记录 mtime 超阈值主动刷新 |
| R-015 | 有头/无头 storageState 不通用 | fixture 统一「先探测登录态，失效则显式登录并回写」，不假设跨模式通用 |
| R-018 | 等待不足数据全 0 | `waitForTableData()` 以「出现真实数据行且非暂无数据」为退出条件；`waitForText()` 显式等待文本；固定 sleep 只能作轮询间隔 |
| R-019 | 造数对象已到终态 | `data.fixture.js` 台账记录状态，`pickReusable()` 拒绝终态对象，`markFinal()` 标记不可复用；一对象一流转 |
| R-021 | 必填项漏填静默失败 | `config/env.json` 的 `required_fields` 清单；`assertFormReady()` 提交前逐项自检；`collectFormErrors()` 失败时采集 `.el-form-item__error` |
| R-022 | 造数前缀与清理 | 所有造数强制 `data_prefix`；`assertSeededPrefix()` 写操作前校验；台账落盘；`cleanup()` 需显式 `confirm:true`，默认保留 |
| R-023 | 缓存假象误判 | `verifyAfterWrite()` 强制重新 goto（带时间戳破缓存）后再断言，禁止读当前页；支持状态+关联对象双重证据检查 |
| R-024 | result.json 被覆盖 | `flow_runner --append` 合并批次结果并按用例 ID 去重 |
| R-026 | admin 硬编码 | 配置唯一来源 `config/env.json`；`getConfig()` 拒绝 username=admin；自检脚本扫描地址/账号/密码/前缀/admin 四类字面量；28 个遗留脚本已迁移 |

## 四、如何验证

1. **静态自检**（不联网）：
   ```bash
   cd ./skills/playwright-automation
   node scripts/framework_precheck.js
   ```
   当前结果：**15/15 通过**，报告见 `out/framework-precheck.json`。覆盖配置存在、5 类硬编码扫描、6 个模块可加载、50 个 `.js` 语法检查。

2. **语法校验**：`node --check` 全量脚本通过（50 个文件）。

3. **配置行为烟雾测试**：
   ```bash
   node -e "const c=require('./config').getConfig(); console.log(c.url('/login'));"
   ```
   期望输出 `http://<配置地址>/login`（单斜杠），证明 R-004 规范化生效。

4. **登录态连通性**（需联网，按需执行）：
   ```bash
   node scripts/framework_precheck.js --auth-check
   ```
   会调用 auth fixture 验证 storageState 可取得登录态。

5. **回归执行**：
   ```bash
   node flow_runner.js --scenario scenarios/auto_verify_workflow.json --out flow-out --append
   ```
   旧场景 JSON 的 `goto/click/fill/upload/confirm/eval/wait/screenshot` 步骤保持兼容，新增语义步骤按需启用。

## 五、UI 红线声明

- `apiSeed()` 仅用于造数与清理，不得用于任何业务功能验证。
- 所有验证步骤必须经真实 UI（`page.goto` / 点击 / 填写 / DOM 读取）。
- `eval` 步骤仅允许读取 DOM；`flow_runner` 对含 fetch/XHR 写调用的 eval 直接拦截。
- 账号只用配置中的 `demo_user`，禁止 admin。
