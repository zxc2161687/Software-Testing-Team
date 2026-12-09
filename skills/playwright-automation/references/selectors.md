# Selector Strategy Guide

Choose the right selector for stable, maintainable automation.

> 本项目专用规范见 [testid-convention.md](testid-convention.md)：
> 用例只写语义 id，统一走 `helpers/selectors.js`（`byTestId` / `visibleFirst` / `selectByLabel` /
> `cascaderSelect` / `dialogByTitle` / `confirmDialog`），禁止裸 `querySelector` 与 `.visible()`。

## Priority Order

```
1. getByTestId      - Most stable, purpose-built for testing
2. getByRole        - Semantic, matches what users see and accessibility tools read
3. getByLabel       - Great for form inputs (associated <label>)
4. getByPlaceholder - Form fields with placeholders
5. getByText        - Simple text match (use when role won't work)
6. CSS selectors    - Last resort - only when semantic selectors fail
```

## Semantic Selectors (Recommended)

### Role + Name

```javascript
// In CLI: role:button|Sign in
page.getByRole('button', { name: 'Sign in' }).click();

// CLI equivalent:
// node browser.js click "role:button|Sign in"
```

Common roles: button, link, textbox, checkbox, radio, combobox, listbox, option, menuitem, heading, tab, dialog.

### Label

```javascript
// In CLI: label:Email address
page.getByLabel('Email address').fill('user@example.com');

// CLI equivalent:
// node browser.js fill "label:Email address" "user@example.com"
```

### Test ID (Best for stability)

```javascript
// In CLI: testid:submit-form
page.getByTestId('submit-form').click();

// CLI equivalent:
// node browser.js click "testid:submit-form"
```

> Advocate for data-testid attributes in development. They never change from style refactors.

## CSS Selectors (Fallback)

When semantic selectors don't work, use CSS - but keep it robust:

### Good CSS

```css
/* Element + attribute */
button[type='submit']

/* Specific but not brittle */
.login-form > button.primary

/* Data attributes (prefer over classes) */
[data-action='delete']
[data-field='email']

/* Structural */
form > input:first-of-type
```

### Bad CSS (Avoid These)

```css
/* Auto-generated frameworks */
.sc-abc123 > div:nth-child(2) > .btn

/* Style classes that will change */
.btn-primary-red.active > span.icon

/* Deep nth-child chains */
body > main > div > section > div > div > button
```

## Pseudo-Selectors

Playwright supports useful CSS extensions:

```javascript
// Text content (partial match)
page.locator('button:has-text("Submit")').click();

// Element containing another element
page.locator('form:has(input[name="email"])').click('button');

// Visible element only
page.locator('.item:visible').first().click();
```

## Multi-Locator Strategy

Sometimes you need to be precise:

```javascript
// Button inside a specific dialog
page.getByRole('dialog', { name: 'Confirm delete' })
    .getByRole('button', { name: 'Delete' })
    .click();

// Specific row in a table
page.getByRole('row', { name: 'Alice Smith' })
    .getByRole('button', { name: 'Edit' })
    .click();
```

## CLI Selector Quick Reference

| CLI Syntax | Playwright API | Notes |
|------------|---------------|-------|
| role:button\|Submit | getByRole('button', { name: 'Submit' }) | Semantic, best for most cases |
| text:Create account | getByText('Create account') | Simple but may match multiple |
| label:Email | getByLabel('Email') | Form inputs with labels |
| placeholder:Enter name | getByPlaceholder('Enter name') | Form inputs with placeholders |
| testid:login-btn | getByTestId('login-btn') | Most stable |
| button.primary | locator('button.primary') | Plain CSS (fallback) |

## Debugging Selectors

When a selector fails:

1. Run snapshot to see available roles and names:
   ```bash
   node browser.js goto https://problem-site.com snapshot
   ```

2. Evaluate in browser console to test:
   ```bash
   node browser.js eval "document.querySelectorAll('button').length"
   ```

3. Check iframes - elements inside iframes need frame locators:
   ```javascript
   const frame = page.frameLocator('#iframe-id');
   await frame.getByRole('button', { name: 'Submit' }).click();
   ```

4. Check visibility - hidden elements can't be clicked:
   ```javascript
   const isVisible = await page.locator('.hidden-btn').isVisible();
   ```
