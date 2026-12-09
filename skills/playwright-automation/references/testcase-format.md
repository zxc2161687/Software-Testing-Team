# Test case input format

`scripts/testcase-to-scenario.js` converts structured test cases into scenario JSON that
`workflow-runner.js` executes directly. Three input formats are supported: JSON (recommended),
CSV, and XLSX. All formats describe the same logical model: a list of cases, each with an id,
a name, and an ordered list of steps.

## 1. JSON format (recommended)

Top level is either an array of cases, or an object with a `cases` array. Optional top-level
fields such as `baseUrl` apply to every case.

```json
{
  "baseUrl": "https://staging.example.com",
  "cases": [
    {
      "id": "TC001",
      "name": "Login with valid credentials",
      "description": "Verify a registered user can sign in",
      "steps": [
        { "action": "打开", "url": "/login" },
        { "action": "填写", "locator": "label:邮箱", "value": "{{username}}" },
        { "action": "填写", "locator": "label:密码", "value": "{{password}}" },
        { "action": "点击", "locator": "role:button|登录",
          "assertion": { "type": "url", "contains": "/dashboard" } },
        { "action": "验证", "assertion": { "type": "text", "contains": "欢迎回来" } }
      ]
    }
  ]
}
```

Case fields:

| Field | Required | Meaning |
|-------|----------|---------|
| `id` | no | Case id; used as the generated scenario filename. Auto-generated if absent. |
| `name` | no | Human-readable case title. |
| `description` | no | Written into the generated scenario description. |
| `steps` | yes | Ordered array of step objects. |
| `storageState` | no | Path to a saved session JSON for this case. |

Step fields depend on `action`. Common ones: `action`, `locator`, `value`, `url`, `option`,
`key`, `condition`, `assertion`, `timeout`.

## 2. CSV / XLSX format

One row per step. Rows sharing the same case id are grouped into one case, ordered by the
step-number column. The first row is the header. Both English and Chinese column names are
accepted (see alias table below). Export an `.xlsx` workbook to `.csv` if the `xlsx` package
is not installed.

```csv
用例ID,用例名称,步骤序号,操作,定位,值,断言类型,断言预期
TC001,Valid login,1,打开,/login,,,
TC001,Valid login,2,填写,label:邮箱,{{username}},,
TC001,Valid login,3,填写,label:密码,{{password}},,
TC001,Valid login,4,点击,role:button|登录,,url,/dashboard
TC001,Valid login,5,验证,,,text,欢迎回来
```

## 3. Column / step aliases

Header names are normalized (spaces, underscores, hyphens removed, lowercased) before
matching, so `Case ID`, `case_id`, `用例ID` all map to `id`.

| Canonical | Accepted aliases (partial) |
|-----------|----------------------------|
| `id` | caseId, 用例编号, 编号 |
| `name` | caseName, title, 用例名称, 标题 |
| `description` | desc, 描述, 说明 |
| `stepNo` | step, 序号, 步骤序号 |
| `action` | operation, 操作, 操作类型, 步骤 |
| `locator` | selector, target, 定位方式, 元素定位 |
| `value` | input, 输入值, 填写内容 |
| `option` | 选项, 下拉选项 |
| `condition` | 等待条件, 条件 |
| `assertionType` | assert_type, 断言类型, 验证类型 |
| `assertionTarget` | assert_target, 断言目标, 断言元素 |
| `assertionExpected` | 预期结果, 预期值, 预期 |

Action aliases (normalized, then substring match):

| Generated `type` | Accepted words |
|------------------|----------------|
| `goto` | goto, open, navigate, 打开, 访问, 跳转 |
| `click` | click, tap, 点击, 单击 (含"双击" -> double click) |
| `fill` | fill, input, 填写, 输入, 填入 |
| `type` | type, 逐字输入, 模拟输入 |
| `press` | press, 按键, 按下 |
| `select` | select, dropdown, 选择, 下拉 |
| `hover` | hover, 悬停 |
| `scroll` | scroll, 滚动 |
| `wait` | wait, 等待 |
| `screenshot` | screenshot, 截图 |
| `eval` | eval, 执行脚本 |
| `extract` | extract, 提取 |
| `assert-only` | assert, verify, check, 断言, 验证, 检查, 确认 |

Assertion type aliases: visible/显示/存在, hidden/隐藏, text/文本/包含文本, url/网址,
title/标题, count/数量, value/值, extracted/提取值.

## 4. Locator syntax

The `locator` column is passed straight through to `workflow-runner.js`'s `resolveLocator()`.
Use these prefixes for stable, semantic locators:

| Prefix | Example | Playwright call |
|--------|---------|-----------------|
| `role:` | `role:button\|登录` | `getByRole('button', { name: '登录' })` |
| `text:` | `text:提交` | `getByText('提交')` |
| `label:` | `label:邮箱` | `getByLabel('邮箱')` |
| `placeholder:` | `placeholder:请输入密码` | `getByPlaceholder(...)` |
| `testid:` | `testid:submit-btn` | `getByTestId(...)` |
| _(none)_ | `#login .btn` | `page.locator('#login .btn')` (CSS/XPath) |

> Prefer `role:` / `label:` over CSS classes — they survive UI restyling. Discover the real
> locator first with `node scripts/browser.js goto <url> snapshot`.

## 4.5 V1.9 可执行性字段（建议 1/8）

testcase-generator 的 15 列用例中，后 4 列（真实路由 / Tab-抽屉路径 / 控件类型 / 字段 label 原文）
在转换时映射为 locator 的四级锚点，禁止丢掉容器信息：

```
locator = "route:/pm/project/detail > tab:物料与成本 > label:状态 > combobox"
```

用例声明的前置与依赖在 case 顶层写入：

| 字段 | 说明 | 示例 |
|---|---|---|
| `data_required` | 前置数据描述（不可抽象） | `suppliers[0] 已存在且状态=启用` |
| `baseline_ref` | 基线文件/ID 或 `N/A（无基线依赖）` | `PRD-L1492; 边界基线.csv#L123` |
| `locator_anchor` | 四级锚点串 | `/pm/project/detail > 物料与成本Tab > 状态 > combobox` |
| `data_dependency` | data_pool.json 键路径，执行器按依赖拓扑排序 | `["suppliers[0]", "projects[1]"]` |

依赖未满足的用例直接判 `BLOCKED_NO_DATA`，不得在用例执行中临时造数；造数协议见
`ui-seeding-playbooks.md`，判定见 `execution-anti-blockage.md` 第 6 节。

## 5. Variables

Use `{{key}}` in any string value. Pass real values at run time with `--param key=value`.
Never write real passwords, cookies or tokens into the case file.

```bash
node testcase-to-scenario.js cases.json -o ./generated \
  --run --param baseUrl=https://staging.example.com --param username=qa@test.com
```

`baseUrl` passed via `--param` is also used to resolve relative URLs in `goto` steps.

## 6. Output

For each case the converter writes `<output>/<case-id>.json` (a ready-to-run scenario) and an
`index.json` manifest. With `--run`, results go to `<output>/runs/<case-id>/`.
