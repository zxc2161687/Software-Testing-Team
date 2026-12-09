# data-testid 命名规范与降级策略

> 目的：把「元素定位」从脚本里的裸 selector 变成稳定契约（机制化 R-005 / R-006 / R-010）。
> 唯一入口：`helpers/selectors.js`，用例只写语义 id，不写 CSS。

## 1. 命名规范（建议开发侧配合）

格式：`<页面或模块>-<对象>-<动作或属性>`，全小写、连字符分隔，不使用中文与随机类名。

| 场景 | data-testid 示例 |
|---|---|
| 登录用户名 | `login-username-input` |
| 项目新增按钮 | `project-create-button` |
| 项目名称输入 | `project-name-input` |
| 表格容器 | `project-table` |
| 表格行 | `project-row` |
| 行内查看按钮 | `project-view-button` |
| 弹窗容器 | `project-dialog` |
| 弹窗确定按钮 | `project-confirm-button` |
| 筛选下拉 | `project-filter-select` |
| 级联交付地点 | `purchase-delivery-cascader` |

规则：
1. 同一语义在多个页面出现时，用模块前缀区分，避免全局重名。
2. 列表行内元素用「行定位 + 语义按钮」两段式，不用 nth-child 长链。
3. 弹窗必须带标题型 testid 或可匹配的标题文本，禁止依赖 DOM 顺序。

## 2. 过渡期降级链（被测系统暂未支持 data-testid）

`byTestId(page, id)` 按顺序探测，命中第一个可见元素即返回：

1. `[data-testid="<id>"]`
2. `[data-test="<id>"]`
3. `[data-id="<id>"]`
4. `#<id>`
5. `[name="<id>"]`

降级链可通过 `opts.fallback` 或 `config/env.json` 的 `testid_fallback` 覆盖。
若全部未命中，返回 `[data-testid="<id>"]` 定位器并由 Playwright 自动等待报错——
**不得静默改用文本模糊匹配**，否则重新引入弱断言风险。

> 迁移策略：先在场景 JSON 中用语义 id 书写 → 由 helper 降级运行 → 推动开发补齐 data-testid 后无需改用例。

## 3. 无 testid 时的控件专用范式（历史坑固化）

| 控件 / 坑 | 正确做法 | 禁止做法 | helper |
|---|---|---|---|
| Element Plus 下拉文案差异（R-005） | `.el-select` 按 label 文本定位，选项用 `.el-select-dropdown__item` | 依赖 placeholder 必须叫「请选择XX」 | `selectByLabel(page, label, value)` |
| 表格行按钮多实例（R-005） | 先限定行，再 `filter({visible:true}).first()` | 全局 `locator('button:has-text("查看")').first()` | `rowButton(row, text)` / `visibleFirst(sel)` |
| 三级级联（R-006） | 全局 `.el-cascader-panel`，按 `.el-cascader-menu` 的 nth(0/1/2) 逐级点 | `.el-cascader-node:visible` 全局找 | `cascaderSelect(page, values[])` |
| 常驻隐藏 dialog（R-010） | 遍历可见 dialog，按标题文本匹配 | `document.querySelector('[role=dialog]')` | `dialogByTitle(page, title)` |
| 确认按钮文案不统一（R-008） | 候选文案数组依次尝试（确认/确定/提交/确认生成） | 只找「确定」 | `confirmDialog(page, candidates)` |
| 隐藏 file input 上传（R-007） | `setInputFiles` 不加 `:visible` | `input[type=file]:visible` | 场景 `upload` 步骤 |
| `.visible()` 语法（R-005） | `filter({ visible: true })` | `locator(...).visible()` | `visibleFirst` |

## 4. 评审检查点

- 场景中出现裸 `div:nth-child(...)`、`querySelector('[role=dialog]')`、`.visible()`、`:visible` + file input → 必须改造。
- 筛选类用例必须走 `assertFilterResult`，禁止「页面文本包含」弱断言（R-001）。
- 写操作必须走 `verifyAfterWrite`（重新 goto），禁止读当前页面（R-023）。
