# Waiting Strategy Guide

Hardcoded `sleep` delays are the #1 cause of flaky automation. Use Playwright's auto-waiting and explicit conditions instead.

## Playwright's Built-in Auto-Waiting

Playwright **automatically** waits for most actions. You don't need to explicitly wait before:

| Action | Auto-wait condition | Default timeout |
|--------|---------------------|-----------------|
| `click()` | Element is visible, enabled, stable (no animation) | 30s |
| `fill()` | Element is visible, enabled, editable | 30s |
| `hover()` | Element is visible | 30s |
| `selectOption()` | Element is visible, enabled | 30s |
| `goto()` | `load` (or specified) | 30s |

> Playwright keeps retrying the action every ~50ms until the condition is met or timeout expires. This is **way** better than a fixed sleep.

## When You DO Need Explicit Waits

Only use explicit waits when:

1. **After navigation but before next action** — a page that loads data via AJAX after `load`
2. **For non-action events** — toast notifications, auto-save indicators, progress bars
3. **For new windows/tabs** — context.waitForEvent('page')
4. **For downloads** — page.waitForEvent('download')
5. **For navigation that follows an action** — clicking a Submit button that triggers a redirect

## The Three Correct Wait Types

### 1. Wait for Load State (after navigation)

```javascript
// 本技能包统一使用 helpers/wait.js 的 gotoReady / waitReady
const { gotoReady, waitForText, waitForTableData } = require('./helpers/wait');
await gotoReady(page, url, { critical: '.el-table' });

// 写操作后等待请求完成（不替代 verifyAfterWrite 的重新 goto）
const { waitForWriteSettled } = require('./helpers/wait');
await waitForWriteSettled(page, { urlPattern: '/api/save' });
```

| State | What it waits for | When to use |
|-------|-------------------|-------------|
| `domcontentloaded` | HTML parsed, DOM ready | **本技能包默认** — 避免长轮询页面卡死 |
| `load` | All resources loaded (images, CSS, scripts) | 短超时兜底，不因个别静态资源阻塞 |
| `networkidle` | No network connections for 500ms | **禁止使用（R-009）** — 库存等长轮询页面会永久等待直到超时 |

> R-009 复盘结论：`networkidle` 在长轮询页面卡死。统一 `domcontentloaded` + 显式元素/文本/数据等待。
> `helpers/wait.js` 会主动拒绝 `waitUntil: 'domcontentloaded'`。

### 2. Wait for Element State

```javascript
// CLI: wait visible:"button.save"
await page.locator('button.save').waitFor({ state: 'visible' });

// CLI: wait hidden:".loading-spinner"
await page.locator('.loading-spinner').waitFor({ state: 'hidden' });

// CLI: wait text:"Settings saved"
await page.getByText('Settings saved').waitFor({ state: 'visible' });
```

| State | What it means | Use case |
|-------|---------------|----------|
| `attached` | Element in DOM | Subtle — rarely needed |
| `visible` | Element rendered and not hidden | Wait for something to appear |
| `hidden` | Element not visible | Wait for a loading overlay to disappear |
| `detached` | Element removed from DOM | Wait for an element to be removed |

### 3. Wait for Event

```javascript
// New tab
const [newPage] = await Promise.all([
  context.waitForEvent('page'),
  page.getByRole('link', { name: 'Open in new tab' }).click(),
]);

// Download
const downloadPromise = page.waitForEvent('download');
await page.getByRole('link', { name: 'Download' }).click();
const download = await downloadPromise;

// Navigation after click
await Promise.all([
  page.waitForURL('**/dashboard'),
  page.getByRole('button', { name: 'Go' }).click(),
]);
```

## Anti-Pattern: Hardcoded Sleep

```javascript
// ❌ BAD — flaky, slow, or too fast
await page.getByRole('button').click();
await page.waitForTimeout(2000);  // 2 seconds — wasteful if it loads in 200ms

// ✅ GOOD — adaptive, fast when fast, reliable when slow
await page.getByRole('button').click();
await waitForText(page, '保存成功');   // 显式条件，不是固定 sleep
```

```bash
# ❌ BAD in CLI
node browser.js click "text=Submit" wait 2000 screenshot result.png

# ✅ GOOD — 等待可见元素/文本，而不是 networkidle 或固定时间
node browser.js click "text=Submit" wait visible:'.el-message--success' screenshot result.png
```

## Decision Tree: Which Wait to Use?

```
Is it a navigation (goto or click→redirect)?
├── Yes → domcontentloaded + waitReady（关键元素出现）+ waitForTableData（表格数据）
└── No
    │
    Does the next action need an element to exist?
    ├── Yes → Playwright auto-waits for click/fill/etc. (no explicit wait needed)
    └── No (you're observing a result)
        │
        Are you waiting for a specific element state?
        ├── Yes → wait visible:<selector> or wait hidden:<selector>
        └── Are you waiting for a condition on the page?
            ├── Text appears → wait text:"..."
            ├── URL changes → wait url:<pattern>
            ├── New tab → context.waitForEvent('page')
            └── Everything else → Re-examine. Do you REALLY need to wait?
```

## Real-World Examples

### Login Flow

```bash
# goto 统一 domcontentloaded，再显式等待关键元素
node browser.js goto https://app.example.com/login ^
  fill "role:textbox|Email" "user@test.com" ^
  fill "role:textbox|Password" "secret" ^
  click "role:button|Sign in" ^
  wait visible:"heading:Dashboard" ^
  screenshot dashboard.png
```

### Form with Async Validation

```bash
node browser.js goto https://app.example.com/profile ^
  fill "label:Email" "invalid-email" ^
  click "role:button|Save" ^
  wait text:"Please enter a valid email address" ^
  screenshot error-state.png
```

### Loading Overlay Pattern

```bash
node browser.js goto https://app.example.com/dashboard ^
  wait hidden:".spinner-overlay" ^
  wait visible:"role:table" ^
  snapshot
```

### Slow Network / Loading Skeleton

```bash
node browser.js goto https://app.example.com/reports ^
  wait visible:"role:table" ^
  wait hidden:".skeleton-loader" ^
  screenshot reports-full.png
```

## Timeout Tuning

If defaults are too aggressive for a specific scenario:

```javascript
// Per-action timeout
await page.getByRole('button', { name: 'Very slow submit' }).click({ timeout: 60000 });

// Navigation timeout（禁止 networkidle，R-009）
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

// Global timeout in CLI
// node browser.js --timeout 30000 goto https://slow-site.com
```

## Summary

| Situation | Correct Approach |
|-----------|-----------------|
| After `goto` | `waitUntil: 'domcontentloaded'` + `waitReady(critical)` + `waitForTableData` |
| After click that triggers redirect | `waitForText` / `waitForURL` 等显式条件，禁止 `networkidle` |
| Before clicking/filling | **Nothing** — Playwright auto-waits |
| Waiting for element to appear | `wait visible:<selector>` |
| Waiting for loading to finish | `wait hidden:<selector>` |
| Waiting for toast/notification | `wait text:"Successfully saved"` |
| New tab/window | `context.waitForEvent('page')` |
| Download | `page.waitForEvent('download')` |
| **Never use** | Hardcoded `wait 3000` — ever |
