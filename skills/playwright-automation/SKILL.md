---
name: playwright-automation
description: Browser automation with Playwright for login, page navigation, element interaction, form filling, and automated testing. Use when the user asks to automate browser tasks, run end-to-end tests, perform login flows, fill forms, click elements, scrape pages, replace manual testing with scripts, or convert test cases from Excel/CSV/JSON into executable automated test steps. Do not use for simple HTTP requests or API calls without a browser.
---

# Playwright Automation

Create and run Playwright scripts to automate browser interactions. Handles login flows, page navigation, element discovery, form filling, complex multi-step user journeys, and conversion of structured test cases (Excel/CSV/JSON) into executable automated test flows.

## Prerequisites

Node.js and Playwright must be installed. Verify before starting:

```bash
node --version
npx playwright --version
```

If Playwright is not installed, run:

```bash
npm install -D @playwright/test
npx playwright install chromium
```

## 机制化框架入口（必读）

本项目已把复盘中的坑固化进框架，新脚本不要重复造轮子：

```bash
node scripts/framework_precheck.js        # 开工前自检；--auth-check 可联网验证登录态
```

- **配置唯一来源**：`config/env.json`（地址/账号/前缀/超时/必填项），统一 `require('./config').getConfig()`；脚本内禁止硬编码地址/账号/前缀。
- **登录会话**：`fixtures/auth.fixture.js` 的 `getAuthContext(browser, opts)` 复用已验证 storageState，失效自动登录并回写，不重复登录。
- **定位与等待**：`helpers/selectors.js`、`helpers/wait.js`（禁用 networkidle，显式等待数据出现）。
- **造数与验证**：`fixtures/data.fixture.js`（接口仅 setup 层造数；清理走 UI（需接口清理时须人工确认））、`helpers/assert.js`（写操作后重新 goto 验证、筛选用结果集断言）。
- 详见 `FRAMEWORK_CHANGES.md` 与 `references/testid-convention.md`。

## Core Workflow

Every automation task follows this pattern:

```
1. Analyze     Understand the target URL, required actions, and expected results
2. Discover    Navigate to the page and identify elements (selectors, roles, text)
3. Script      Write or run scripts/browser.js with the discovered selectors
4. Execute     Run the script and capture results (screenshots, console logs, errors)
5. Validate   Check outputs; retry with improved selectors if needed
```

## Quick Start — Direct Execution

The `scripts/browser.js` CLI covers 90% of use cases. Run it with flags for each action:

```bash
node scripts/browser.js goto https://example.com
node scripts/browser.js click "#login-button"
node scripts/browser.js fill "#username" "user@example.com"
node scripts/browser.js fill "#password" "secret123"
node scripts/browser.js screenshot result.png
```

### Full CLI Reference

| Command | Arguments | What it does |
|---------|-----------|--------------|
| `goto <url>` | URL | Navigate to a page, wait for networkidle |
| `click <selector>` | CSS or semantic selector | Click an element, auto-wait for visible |
| `fill <selector> <value>` | Selector + text | Clear and type into input field |
| `type <selector> <value>` | Selector + text | Character-by-character human-like typing |
| `press <selector> <key>` | Selector + key | Trigger keyboard event (Enter, Escape, Tab...) |
| `select <selector> <option>` | Selector + option | Choose from dropdown |
| `hover <selector>` | Selector | Hover over element to reveal tooltips/menus |
| `scroll <direction> <pixels>` | up/down/left/right + number | Scroll the page or a container |
| `check <selector>` | Selector | Toggle checkbox or radio |
| `wait <condition>` | networkidle, load, visible:<sel> | Wait for page state or element |
| `screenshot [path]` | Optional file path | Capture current viewport |
| `snapshot` | _(none)_ | Print page accessibility tree for element discovery |
| `text <selector>` | Selector | Extract text content from element |
| `eval <js-expression>` | JS string | Run JavaScript in page context, print result |
| `cookie <name>` | Cookie name | Read a cookie value |
| `session save <path>` | File path | Save auth state for reuse |
| `session load <path>` | File path | Restore saved browser state |
| `on <event>` | console, request, response | Listen for browser events and log them |
| `close` | _(none)_ | Shutdown browser and cleanup |

### Global Flags

All commands accept these prefix flags:

```bash
node scripts/browser.js --headless goto https://example.com      # No visible window (default)
node scripts/browser.js --headed goto https://example.com        # Show browser window
node scripts/browser.js --browser firefox goto https://example.com  # Use firefox/webkit
node scripts/browser.js --viewport 1920x1080 goto https://example.com
node scripts/browser.js --timeout 30000 goto https://example.com  # Override default timeout
node scripts/browser.js --storage state.json goto https://example.com  # Load saved session
```

### Chaining Actions

Multiple commands run sequentially in one browser instance:

```bash
node scripts/browser.js goto https://example.com ^
  fill "#user" "demo_user" ^
  fill "#pass" "secret" ^
  click "text=Sign in" ^
  wait domcontentloaded ^
  screenshot dashboard.png
```

Use `^` (PowerShell) or `\` (bash) for line continuation.

## Login Flows

Authentication is the most common complex scenario. Three strategies:

### 1. Direct Credential Fill

Standard username + password form:

```bash
node scripts/browser.js goto https://app.example.com/login ^
  fill "input[name='email']" "user@example.com" ^
  fill "input[name='password']" "password123" ^
  click "button[type='submit']" ^
  wait domcontentloaded ^
  session save auth.json
```

### 2. Discover-then-Execute

When selectors are unknown, discover first:

```bash
node scripts/browser.js goto https://app.example.com/login snapshot
```

The `snapshot` command outputs the accessibility tree. Look for role and label attributes, then run:

```bash
node scripts/browser.js goto https://app.example.com/login ^
  fill "getByRole('textbox', { name: 'Email' })" "user@example.com" ^
  fill "getByRole('textbox', { name: 'Password' })" "secret" ^
  click "getByRole('button', { name: 'Sign in' })"
```

### 3. Session Reuse

After a successful login, save and reuse:

```bash
# First run: login and save state
node scripts/browser.js goto https://app.example.com/login ^
  fill "#user" "me@example.com" ^
  fill "#pass" "passw0rd" ^
  click "button:has-text('Login')" ^
  session save saved-session.json

# Subsequent runs: skip login
node scripts/browser.js --storage saved-session.json goto https://app.example.com/dashboard
```

## Element Discovery

Before scripting, you often need to find the right selector. Three methods:

### Method 1: Snapshot Tree

```bash
node scripts/browser.js goto https://example.com snapshot
```

Output includes `role`, `name`, `selector`, and `ref` for every interactive element. Copy the `ref` or build a semantic selector.

### Method 2: Text Search

```bash
node scripts/browser.js goto https://example.js eval "document.body.innerText.includes('Submit')"
```

### Method 3: Aria / Role Queries in Scripts

When writing standalone scripts, prefer semantic locators over CSS selectors. See [references/selectors.md](references/selectors.md) for the full selector guide.

## Writing Standalone Scripts

For complex flows, write a dedicated script. Template:

```javascript
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // Navigate and wait
    await page.goto('https://app.example.com', { waitUntil: 'domcontentloaded' });

    // Login
    await page.getByRole('textbox', { name: 'Username' }).fill('demo_user');
    await page.getByRole('textbox', { name: 'Password' }).fill('secret');
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Navigate to feature
    await page.goto('https://app.example.com/settings', { waitUntil: 'domcontentloaded' });

    // Fill a form
    await page.getByLabel('Display name').fill('Jane Doe');
    await page.getByRole('button', { name: 'Save' }).click();

    // Assert result
    await expect(page.getByText('Settings saved')).toBeVisible();

    console.log('Test passed');
  } catch (error) {
    console.error('Test failed:', error.message);
    await page.screenshot({ path: 'error.png' });
  } finally {
    await browser.close();
  }
})();
```

Run with:

```bash
node my-test.js
```

## Waiting Strategies

Do **not** use hardcoded `sleep` delays. Playwright auto-waits most actions. For manual waits, use:

```bash
# Wait for network to settle
node scripts/browser.js wait domcontentloaded

# Wait for specific element to appear
node scripts/browser.js wait visible:"button.save"

# Wait for element to contain text
node scripts/browser.js eval "await page.waitForSelector('.toast-success')"
```

Read [references/wait-strategies.md](references/wait-strategies.md) for details on when each wait is appropriate.

## Handling Difficult Scenarios

### Shadow DOM / Iframes

```javascript
const frame = page.frameLocator('#iframe-id');
await frame.getByRole('button', { name: 'Submit' }).click();
```

### File Upload

```bash
node scripts/browser.js eval "await page.setInputFiles('input[type=file]', 'path/to/file.pdf')"
```

### Download Files

```javascript
const downloadPromise = page.waitForEvent('download');
await page.getByRole('link', { name: 'Download' }).click();
const download = await downloadPromise;
await download.saveAs('./output.pdf');
```

### OTP / Email Verification

Pause execution and ask the user:

```bash
# Trigger OTP send
node scripts/browser.js click "text=Send code"

# User provides the code
# Then continue
node scripts/browser.js fill "#otp-input" "123456" ^
  click "text=Verify"
```

### Dialogs and Popups

```bash
# Accept confirm/alert
node scripts/browser.js eval "page.on('dialog', async d => { await d.accept(); })"
node scripts/browser.js click "button.danger"

# Handle new tab
node scripts/browser.js eval "const [newPage] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'Open' }).click()])"
```

## Multi-Step Test Templates

### Login + Feature Test

```bash
# Step 1: Login and save state
node scripts/browser.js goto https://app.example.com/login ^
  fill "input[type=email]" "qa@test.com" ^
  fill "input[type=password]" "Test@123" ^
  click "button[type=submit]" ^
  wait domcontentloaded ^
  session save qa-session.json ^
  screenshot login-success.png

# Step 2: Run feature test with saved session
node scripts/browser.js --storage qa-session.json goto https://app.example.com/dashboard ^
  click "text=Create Report" ^
  fill "input[name=title]" "Automated Test Report" ^
  fill "textarea[name=description]" "This report was created via Playwright automation" ^
  click "button:has-text('Submit')" ^
  wait domcontentloaded ^
  screenshot report-created.png ^
  snapshot
```

### Data-Driven Form Fill

```bash
# Fill multiple rows from a template
node scripts/browser.js goto https://app.example.com/import ^
  click "button:has-text('Add Row')" ^
  fill ".row:nth-child(1) input.name" "Alice" ^
  fill ".row:nth-child(1) input.email" "alice@test.com" ^
  click "button:has-text('Add Row')" ^
  fill ".row:nth-child(2) input.name" "Bob" ^
  fill ".row:nth-child(2) input.email" "bob@test.com" ^
  click "button:has-text('Import')" ^
  wait domcontentloaded ^
  screenshot import-result.png
```

## From Test Cases to Automated Execution

When test cases are provided as a spreadsheet (Excel/CSV) or JSON file, use
`scripts/testcase-to-scenario.js` to convert them into scenario JSON that the workflow runner
executes directly. This turns "run these test cases" into a one-command operation.

### Convert and run in one command

```bash
node scripts/testcase-to-scenario.js cases.xlsx -o ./generated --run \
  --param baseUrl=https://staging.example.com \
  --param username=qa@test.com \
  --param password=Test@123
```

Without `--run`, it only generates scenario files (useful for review before execution):

```bash
node scripts/testcase-to-scenario.js cases.csv -o ./generated
```

### Input formats

| Format | Notes |
|--------|-------|
| `.json` | Recommended. Array of cases or `{ "cases": [...] }`. |
| `.csv` | Header row required; Chinese or English column names accepted. |
| `.xlsx` | Requires `npm install xlsx`; reads the first sheet. Export to CSV otherwise. |

A case is a list of steps; each step has an `action` (open/fill/click/select/verify…), an
optional `locator`, a `value`, and an optional `assertion`. Relative URLs are resolved against
`baseUrl` (from the file or `--param baseUrl`). Use `{{key}}` placeholders for credentials and
pass real values with `--param` — never store secrets in case files.

Example JSON case:

```json
{
  "baseUrl": "https://staging.example.com",
  "cases": [{
    "id": "TC001",
    "name": "Valid login",
    "steps": [
      { "action": "打开", "url": "/login" },
      { "action": "填写", "locator": "label:邮箱", "value": "{{username}}" },
      { "action": "点击", "locator": "role:button|登录",
        "assertion": { "type": "url", "contains": "/dashboard" } }
    ]
  }]
}
```

Example CSV (one row per step, same case id groups rows; quote fields containing commas):

```csv
用例ID,用例名称,步骤序号,操作,定位,值,断言类型,断言预期
TC001,Valid login,1,打开,/login,,,
TC001,Valid login,2,填写,label:邮箱,{{username}},,
TC001,Valid login,3,点击,role:button|登录,,url,/dashboard
```

Read [references/testcase-format.md](references/testcase-format.md) for the complete column
alias table, action/assertion aliases, locator syntax, and output layout. Working examples:
[scenarios/example-testcases.json](scenarios/example-testcases.json) and
[scenarios/example-testcases.csv](scenarios/example-testcases.csv).

### Important: locators must be discovered, not guessed

The converter maps explicit locators; it does not auto-detect elements from free-text test
steps. If a case only says "click login button" without a locator, first discover the real
selector, then write it into the case:

```bash
node scripts/browser.js goto https://staging.example.com/login snapshot
```

Prefer `role:` / `label:` / `testid:` prefixes over CSS classes. For a fully natural-language
test case, the agent should read the case, run `snapshot` on the target page, fill in the
discovered locators, and then generate the scenario.

### Output

```
generated/
├── TC001.json          # ready-to-run scenario
├── TC002.json
├── index.json          # manifest
└── runs/               # created with --run
    ├── tc001/report.html
    └── tc002/report.html
```

## Scenario-Driven Workflow Runner (Advanced)

For **complete, reproducible test flows** with assertions, screenshots, data extraction, and reports, use the workflow runner. It reads a JSON scenario file and executes every step with structured output.

### Quick Run

```bash
node scripts/workflow-runner.js scenarios/login-flow.json ^
  --param username=qa@test.com ^
  --param password=Test@123
```

### What It Produces

Every run generates a timestamped output directory containing:

| File | Content |
|------|---------|
| `report.html` | Visual test dashboard with pass/fail cards, step table, screenshots |
| `report.json` | Machine-readable results with assertions and extracted data |
| `browser-events.json` | Captured console errors, failed requests, page errors |
| `screenshots/` | Auto-captured screenshot after **every step** + named explicit ones |
| `exports/` | Exported CSV/JSON data files (when using `export` step) |

### Scenario JSON Structure

```json
{
  "name": "My Test Scenario",
  "slug": "my-scenario",
  "description": "What this scenario validates",
  "alwaysScreenshot": true,
  "steps": [
    {
      "label": "Navigate to dashboard",
      "type": "goto",
      "url": "https://app.example.com/dashboard",
      "assertions": [
        { "type": "url", "contains": "dashboard" },
        { "type": "visible", "selector": ".user-profile" }
      ]
    }
  ]
}
```

### All Step Types

| Type | What it does | Key params |
|------|-------------|-----------|
| `goto` | Navigate | `url`, `waitUntil` |
| `click` | Click element | `selector`, `force`, `double` |
| `fill` | Clear + fill input | `selector`, `value` |
| `type` | Human-like typing | `selector`, `value`, `delay` |
| `press` | Keyboard shortcut | `selector`, `key` |
| `select` | Dropdown choice | `selector`, `option` |
| `hover` | Hover tooltip/menu | `selector` |
| `scroll` | Scroll page or container | `direction`, `pixels` |
| `wait` | Explicit condition wait | `condition` |
| `screenshot` | Named screenshot | `name`, `fullPage` |
| `eval` | Run JS + save result | `code`, `saveAs` |
| `extract` | Pull DOM text/attributes | `selector`, `multiple`, `attr`, `name` |
| `export` | Save extracted data to file | `format`, `dataName`, `path` |
| `session` | Save/load auth state | `action`, `path` |
| `assert-only` | Assertions with no action | `assertions` |
| `log` | Emit informational message | `message` |
| `loop` | Iterate over extracted array | `over`, `steps`, `varName` |

### All Assertion Types

| Type | Purpose | Example |
|------|---------|---------|
| `visible` | Element exists and renders | `{ "type": "visible", "selector": ".dashboard" }` |
| `hidden` | Element not visible | `{ "type": "hidden", "selector": ".loading" }` |
| `text` | Page or selector text | `{ "type": "text", "contains": "Welcome back" }` |
| `url` | Current URL | `{ "type": "url", "contains": "/settings" }` |
| `title` | Page title | `{ "type": "title", "contains": "Dashboard" }` |
| `count` | Element count | `{ "type": "count", "selector": "tr", "atLeast": 3 }` |
| `value` | Input value | `{ "type": "value", "selector": "#email", "contains": "@example.com" }` |
| `extracted` | Validate saved data | `{ "type": "extracted", "name": "usernames", "notEmpty": true }` |

### Variable Substitution

Use `{{key}}` in scenario steps, pass values via `--param`:

```bash
node scripts/workflow-runner.js scenarios/login-flow.json ^
  --param baseUrl=https://staging.example.com ^
  --param username=staging_user ^
  --param password=Staging@123
```

Built-in variables: `{{timestamp}}`, `{{date}}`

### Session Reuse

Run login flow once, then reuse the saved session in subsequent scenarios:

```bash
# Step 1: Login flow saves session
node scripts/workflow-runner.js scenarios/login-flow.json

# Step 2: Other scenarios load it automatically
# (set "storageState": "path/to/session.json" in scenario, or pass via --storage)
node scripts/browser.js --storage path/to/session.json goto /dashboard snapshot
```

### Loop and Data-Driven Steps

```json
{
  "type": "loop",
  "over": "userList",
  "varName": "user",
  "steps": [
    { "type": "fill", "selector": "input.name", "value": "{{user}}" },
    { "type": "click", "selector": "button.save" },
    { "type": "wait", "condition": "visible:text:Saved" }
  ]
}
```

### Global Flags

```bash
node scripts/workflow-runner.js scenario.json \
  --headed \              # Show browser
  --browser firefox \     # firefox | webkit
  --timeout 30000 \       # Step timeout
  --output ./my-report \  # Custom output dir
  --verbose               # Detailed per-step logs
```

### Example Scenarios (built-in)

| Scenario | What it demonstrates |
|----------|----------------------|
| `scenarios/login-flow.json` | Form fill → submit → verify → save session |
| `scenarios/crud-operations.json` | Create → search → edit → submit → extract → export |
| `scenarios/data-export.json` | Extract multiple elements → transform → export JSON + CSV |

## Debugging Tips

| Symptom | Likely Cause | Fix |
|---------|-------------|-----|
| Timeout on click | Element not visible / covered | Use `--headed` to see what's happening; check if a modal is blocking |
| Selector not found | Dynamic ID or wrong frame | Use semantic role selectors; check if element is inside an iframe |
| Form values reset | React/Vue re-render cleared field | Use `fill()` not `type()`, or add small waits between fill and next action |
| Stale element | DOM changed between actions | Use `waitFor` before each critical action |
| CSP / bot detection | Site blocks automation | Add `--headed`, set realistic viewport, use session cookies |

When debugging, always run with `--headed` so you can see the browser:

```bash
node scripts/browser.js --headed goto https://problem-site.com snapshot
```

## Environment Variables

| Variable | Purpose | Default |
|----------|---------|---------|
| `PLAYWRIGHT_BROWSERS_PATH` | Custom browser install path | _(Playwright default)_ |
| `PW_HEADLESS` | `0` for headed, `1` for headless | `1` |
| `PW_DEFAULT_TIMEOUT` | Action timeout in ms | `15000` |

## References

- [references/cdp-low-interference.md](references/cdp-low-interference.md) — 方案③：CDP 附加用户已有浏览器，后台标签页低干扰执行（含动态端口、proxy 通道、实测坑）。需要人工实时观察且不干扰前台时读。
- [references/multi-account-concurrency.md](references/multi-account-concurrency.md) — 方案C：配置驱动 + 多账号隔离并发 + trace/video 轨迹留证 + 认证 cookie 免验证码。需要多账号并行/无人值守/可回放证据时读。
- [references/trace-and-evidence.md](references/trace-and-evidence.md) — 证据分层（截图/事件 → trace → 脚本快照）与 `QA_TRACE` 四档策略；含「trace 不等于复现」和重跑三个坑。要看现场录像、决定留证策略、或解释为何不能靠重跑复现时读。

| Document | When to Read |
|----------|--------------|
| [references/testcase-format.md](references/testcase-format.md) | Input format, column/action aliases, and locator syntax for test-case conversion |
| [references/selectors.md](references/selectors.md) | Choosing between CSS, semantic, and text selectors |
| [references/wait-strategies.md](references/wait-strategies.md) | Which wait to use and why (no hardcoded sleep!) |

## Multi-Browser Matrix Testing

Run the same scenario across **Chromium, Firefox, and WebKit** to detect browser-specific regressions. Uses `multi-browser-runner.js` which orchestrates `workflow-runner.js` as subprocesses and aggregates results into a cross-browser comparison report.

### Prerequisites

Install all three browsers first:

```bash
npx playwright install chromium firefox webkit
```

> On Windows, WebKit support may require system dependencies. If `webkit` fails, run only `chromium` + `firefox`.

### Quick Run

```bash
# Run on all 3 browsers sequentially
node scripts/multi-browser-runner.js scenarios/multi-browser-smoke.json

# Pick specific browsers
node scripts/multi-browser-runner.js scenarios/login-flow.json --browsers chromium,firefox

# Parallel execution (faster, harder to debug)
node scripts/multi-browser-runner.js scenarios/login-flow.json --parallel
```

### Define Browsers in Scenario

You can also embed the browser matrix directly in the scenario JSON:

```json
{
  "name": "Cross-Browser Validation",
  "matrix": {
    "browsers": ["chromium", "firefox", "webkit"]
  },
  "steps": [...]
}
```

CLI `--browsers` flag overrides scenario-internal list.

### What It Produces

```
workflow-output/<scenario>-matrix-<timestamp>/
├── chromium/
│   ├── report.html          # Individual browser report
│   ├── report.json
│   ├── screenshots/
│   └── exports/
├── firefox/
│   └── ... (same structure)
├── webkit/
│   └── ...
├── matrix-summary.json      # Aggregated JSON for CI parsing
└── matrix-report.html       # ⭐ Cross-browser comparison dashboard
```

### Matrix Report Highlights

| Feature | Description |
|---------|-------------|
| Per-browser cards | 🟢 Chrome / 🔶 Firefox / 🔵 Safari/WebKit stats |
| Step comparison table | Pass ✅ / Fail ❌ per browser for every step |
| Regression detection | Steps that pass on some browsers but fail on others |
| Cross-browser section | Detailed list of all regressions with which browsers are affected |
| Drill-down links | Each browser card links to its individual HTML report |
| Exit code | `1` if any browser fails → CI fails the build |

### Browser Flags

```bash
node scripts/multi-browser-runner.js scenario.json \
  --browsers chromium,firefox,webkit \   # Which browsers
  --headed \                              # Visible windows
  --parallel \                            # Concurrent runs
  --timeout 30000 \                       # Step timeout
  --output ./my-matrix \                  # Custom output
  --verbose                               # Detailed logs
```

### When to Use

| Scenario | Recommendation |
|----------|---------------|
| Smoke testing before release | Run on all 3 browsers |
| New feature validation | At least Chromium + Firefox |
| Safari/WebKit-specific bugs | WebKit-only run to isolate |
| Mobile web simulation | WebKit (Safari on iOS) + Chromium (Chrome on Android) |

### Head-to-Head Example Output

```
🌐 Running on CHROMIUM     ✅ 13/13 steps passed · 8/8 asserts · 2468ms
🌐 Running on FIREFOX      ✅ 13/13 steps passed · 8/8 asserts · 3102ms
🌐 Running on WEBKIT       ❌ 11/13 steps passed · 6/8 asserts · 4890ms

⚠️  2 cross-browser regression(s) found:
   Step 7 "Click checkbox": fails on WebKit
   Step 10 "Submit form": fails on WebKit
```

## Scripts

| Script | Purpose |
|--------|---------|
| [scripts/testcase-to-scenario.js](scripts/testcase-to-scenario.js) | Convert Excel/CSV/JSON test cases into executable scenarios; `--run` executes them |
| [scripts/tc11_to_scenario.py](scripts/tc11_to_scenario.py) | **11-column testcase-generator cases → executable scenarios**; fixes the generic converter's merged-steps / missing-assertion defect. Use for testcase-generator CSV |
| [scripts/browser.js](scripts/browser.js) | CLI for all single-step and chained browser actions |
| [scripts/workflow-runner.js](scripts/workflow-runner.js) | Scenario-driven test engine with assertions, auto-screenshots, and HTML reports |
| [scripts/multi-browser-runner.js](scripts/multi-browser-runner.js) | Cross-browser matrix runner — same scenario on Chromium/Firefox/WebKit with comparison report |
| [scripts/arithmetic_captcha_login.js](scripts/arithmetic_captcha_login.js) | **Arithmetic captcha login** (captcha is a math expression like `5+8=?`): capture → wait for OCR/vision answer → login → optional same-session scenario. Password via `QA_PASSWORD`, never on disk |
| [scripts/run_cases_session.js](scripts/run_cases_session.js) | **Run multiple cases in one logged-in session**; emits per-case `report.json` consumable by smoke-test-runner's `import_playwright_results.py` |
| [scripts/persistent_runner.js](scripts/persistent_runner.js) | **Config-driven multi-account concurrency**: one `launchPersistentContext` per account (isolated profiles), Promise.all parallel, native trace/video/screenshot evidence, auth-cookie injection for captcha-free reruns |

## Arithmetic Captcha Login (test-environment integration)

Some test environments use an **arithmetic captcha** (an image showing `5+8=?`, `6*4=?`)
instead of random characters. Ordinary OCR that reads "4 characters" will fail — you must
read the expression and submit the **computed result**.

Workflow (password comes from env `QA_PASSWORD`, never written to config or artifacts):

```bash
# 1. Capture captcha and wait for a human/vision answer written to answer.txt
QA_PASSWORD='***' node scripts/arithmetic_captcha_login.js \
  --url http://host/ --user demo_user --answer-file ./answer.txt --out ./login-out \
  --scenario ./after-login.json
```

At runtime the script writes `login-out/captcha.png`; the agent reads the expression with
vision, computes the result, and writes it to `answer.txt` (e.g. `13` for `5+8=?`). The
script fills it in and continues. Because the session token lives in `sessionStorage`,
**do the login and all subsequent steps in one browser instance** (use `--scenario`, or
`run_cases_session.js`) instead of exporting `storageState` and reopening a browser.

```bash
# 2. Run several cases in the same logged-in session, produce per-case reports
QA_PASSWORD='***' node scripts/run_cases_session.js \
  --url http://host/ --user demo_user --answer-file ./answer.txt \
  --cases ./cases.json --scenario ./prelude.json --out ./reports
```

Then feed `reports/TC-*.report.json` into smoke-test-runner:
`python import_playwright_results.py --run-dir <run> --reports "TC-0001=reports/TC-0001.report.json"`

## Scenarios

| Scenario | Purpose |
|----------|---------|
| [scenarios/example-testcases.json](scenarios/example-testcases.json) | Example JSON test cases for the converter |
| [scenarios/example-testcases.csv](scenarios/example-testcases.csv) | Same cases in CSV/Excel format |
| [scenarios/login-flow.json](scenarios/login-flow.json) | Form fill → submit → verify → save session for reuse |
| [scenarios/crud-operations.json](scenarios/crud-operations.json) | Create → search → edit → submit → extract → export data |
| [scenarios/data-export.json](scenarios/data-export.json) | Extract elements → transform → export JSON + CSV |
| [scenarios/multi-browser-smoke.json](scenarios/multi-browser-smoke.json) | Cross-browser smoke test with embedded matrix config |

## Anti-Patterns

- **Never use hardcoded sleep/timeout for synchronization.** Always wait for a condition (networkidle, element visible, text present).
- **Don't rely on CSS classes like `.btn-primary`.** They break when designers rename styles. Use role + name instead.
- **Don't run 100 actions blindly.** After each complex step, take a screenshot or snapshot to verify state before continuing.
- **Don't skip `networkidle` after navigation.** Pages that load API data need extra time beyond `load`.
- **Don't forget `browser.close()`.** Orphaned browser processes consume memory. The CLI handles this automatically on Ctrl+C.
