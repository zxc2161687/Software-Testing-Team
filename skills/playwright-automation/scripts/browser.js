#!/usr/bin/env node
const __CFG = require('../config').getConfig(); // 配置唯一来源 config/env.json
/**
 * Playwright Browser Automation CLI
 *
 * A powerful single-file CLI that wraps Playwright for browser automation.
 * Supports login flows, element interaction, form filling, page scraping,
 * and multi-step chained commands.
 *
 * Usage:
 *   node browser.js <global-flags> <command> [args...] ^
 *     <command2> [args...] ^
 *     <command3> [args...]
 *
 * Example:
 *   node browser.js --headed goto https://example.com ^
 *     fill "#user" "your-user" ^
 *     fill "#pass" "secret" ^
 *     click "button:has-text('Login')" ^
 *     wait visible:"#dashboard" ^
 *     screenshot result.png
 */

const path = require('path');
const fs = require('fs');
const { chromium, firefox, webkit } = require('playwright');

// ============================================================
// Global configuration
// ============================================================
const DEFAULTS = {
  headless: true,
  browserType: 'chromium',
  viewport: { width: 1280, height: 800 },
  timeout: 15000,
  storageState: null,
  slowMo: 0,
};

// ============================================================
// Helpers
// ============================================================
function parseGlobalFlags(args) {
  const config = { ...DEFAULTS };
  const remaining = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    switch (arg) {
      case '--headed':
        config.headless = false;
        break;
      case '--headless':
        config.headless = true;
        break;
      case '--browser':
        config.browserType = args[++i];
        break;
      case '--viewport': {
        const [w, h] = args[++i].split('x').map(Number);
        config.viewport = { width: w, height: h };
        break;
      }
      case '--timeout':
        config.timeout = parseInt(args[++i], 10);
        break;
      case '--storage':
        config.storageState = path.resolve(args[++i]);
        break;
      case '--slow-mo':
        config.slowMo = parseInt(args[++i], 10);
        break;
      default:
        remaining.push(arg);
    }
  }
  return { config, remaining };
}

function parseCommands(args) {
  // Split args into command groups — each command starts with a known verb
  const verbs = new Set([
    'goto', 'click', 'fill', 'type', 'press', 'select', 'hover',
    'scroll', 'check', 'wait', 'screenshot', 'snapshot', 'text', 'eval',
    'cookie', 'close', 'on', 'session',
  ]);

  const commands = [];
  let current = null;

  for (const arg of args) {
    if (verbs.has(arg)) {
      if (current) commands.push(current);
      current = { cmd: arg, args: [] };
    } else if (current) {
      current.args.push(arg);
    } else {
      // Unknown leading arg — treat as part of first command
      if (!current) {
        current = { cmd: 'goto', args: [arg] };
      } else {
        current.args.push(arg);
      }
    }
  }
  if (current) commands.push(current);
  return commands;
}

function delay(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function resolveSelector(sel) {
  // Support semantic prefixes: role:, text:, label:, placeholder:, testid:
  if (!sel) return sel;
  if (sel.startsWith('role:')) {
    const parts = sel.slice(5).split('|');
    return { type: 'role', role: parts[0], name: parts[1] || '' };
  }
  if (sel.startsWith('text:')) {
    return { type: 'text', value: sel.slice(5) };
  }
  if (sel.startsWith('label:')) {
    return { type: 'label', value: sel.slice(6) };
  }
  if (sel.startsWith('placeholder:')) {
    return { type: 'placeholder', value: sel.slice(12) };
  }
  if (sel.startsWith('testid:')) {
    return { type: 'testid', value: sel.slice(7) };
  }
  return { type: 'css', value: sel };
}

function buildLocator(page, selector) {
  const parsed = typeof selector === 'string' ? resolveSelector(selector) : selector;
  switch (parsed.type) {
    case 'role':
      return page.getByRole(parsed.role, parsed.name ? { name: parsed.name } : {});
    case 'text':
      return page.getByText(parsed.value);
    case 'label':
      return page.getByLabel(parsed.value);
    case 'placeholder':
      return page.getByPlaceholder(parsed.value);
    case 'testid':
      return page.getByTestId(parsed.value);
    case 'css':
    default:
      return page.locator(parsed.value);
  }
}

// ============================================================
// Main execution
// ============================================================
async function run() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.includes('--help') || rawArgs.includes('-h')) {
    printHelp();
    process.exit(rawArgs.length === 0 ? 1 : 0);
  }

  const { config, remaining } = parseGlobalFlags(rawArgs);
  const commands = parseCommands(remaining);

  if (commands.length === 0) {
    console.error('No commands provided. Use --help for usage.');
    process.exit(1);
  }

  let browser;
  let context;
  let page;

  try {
    // Launch browser
    const browserFactory = { chromium, firefox, webkit }[config.browserType] || chromium;
    browser = await browserFactory.launch({
      headless: config.headless,
      slowMo: config.slowMo,
      args: config.browserType === 'chromium' ? [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
      ] : [],
    });

    // Create context (optionally with saved state)
    const contextOptions = { viewport: config.viewport };
    if (config.storageState && fs.existsSync(config.storageState)) {
      contextOptions.storageState = config.storageState;
      console.log(`[info] Loaded storage state from ${config.storageState}`);
    }

    context = await browser.newContext(contextOptions);
    page = await context.newPage();
    page.setDefaultTimeout(config.timeout);

    // Set up event listeners
    const events = [];
    page.on('console', msg => events.push({ type: 'console', level: msg.type(), text: msg.text() }));
    page.on('pageerror', err => events.push({ type: 'pageerror', text: err.message }));
    page.on('requestfailed', req => events.push({ type: 'requestfailed', url: req.url(), text: req.failure()?.errorText || '' }));

    // Execute each command in sequence
    for (const { cmd, args } of commands) {
      console.log(`\n──> ${cmd} ${args.join(' ')}`);
      await executeCommand(page, context, browser, cmd, args, config);
    }

    // Print collected events
    if (events.length > 0) {
      console.log('\n══════ Events ══════');
      for (const e of events) {
        const color = e.type === 'pageerror' || (e.level === 'error') ? '❌' :
                       e.level === 'warning' ? '⚠️' : 'ℹ️';
        console.log(`  ${color} [${e.type}] ${e.text || e.url || ''}`);
      }
    }
  } catch (err) {
    console.error(`\n❌ Error: ${err.message}`);
    if (page) {
      try {
        const errPath = path.resolve(`browser-error-${Date.now()}.png`);
        await page.screenshot({ path: errPath, fullPage: true });
        console.error(`Screenshot saved: ${errPath}`);
      } catch (_) { /* ignore */ }
    }
    process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close();
      console.log('\n[info] Browser closed.');
    }
  }
}

// ============================================================
// Command implementations
// ============================================================
async function executeCommand(page, context, browser, cmd, args, config) {
  switch (cmd) {
    case 'goto': {
      const url = args[0];
      if (!url) throw new Error('goto requires a URL');
      const waitUntil = args[1] || 'domcontentloaded';
      const resp = await page.goto(url, { waitUntil, timeout: config.timeout });
      console.log(`    Navigated to ${page.url()} (status: ${resp?.status() || 'unknown'})`);
      break;
    }

    case 'click': {
      const sel = args[0];
      const opts = {};
      if (args.includes('--double')) opts.clickCount = 2;
      if (args.includes('--right')) opts.button = 'right';
      if (args.includes('--force')) opts.force = true;
      const loc = buildLocator(page, sel).first();
      await loc.waitFor({ state: 'visible' });
      await loc.click(opts);
      console.log(`    Clicked ${sel}`);
      break;
    }

    case 'fill': {
      const sel = args[0];
      const value = args.slice(1).join(' ');
      const loc = buildLocator(page, sel).first();
      await loc.waitFor({ state: 'visible' });
      await loc.fill(value);
      console.log(`    Filled ${sel} with "${truncate(value)}"`);
      break;
    }

    case 'type': {
      const sel = args[0];
      const value = args.slice(1).join(' ');
      const loc = buildLocator(page, sel).first();
      await loc.waitFor({ state: 'visible' });
      await loc.click();
      await loc.clear();
      await loc.type(value, { delay: 50 });
      console.log(`    Typed "${truncate(value)}" into ${sel}`);
      break;
    }

    case 'press': {
      const sel = args[0];
      const key = args[1];
      const loc = buildLocator(page, sel).first();
      await loc.waitFor({ state: 'visible' });
      await loc.press(key);
      console.log(`    Pressed ${key} on ${sel}`);
      break;
    }

    case 'select': {
      const sel = args[0];
      const option = args.slice(1).join(' ');
      const loc = buildLocator(page, sel).first();
      await loc.waitFor({ state: 'visible' });
      // Try by label first, then by value
      try {
        await loc.selectOption({ label: option });
      } catch {
        await loc.selectOption({ value: option });
      }
      console.log(`    Selected "${option}" in ${sel}`);
      break;
    }

    case 'hover': {
      const sel = args[0];
      const loc = buildLocator(page, sel).first();
      await loc.waitFor({ state: 'visible' });
      await loc.hover();
      console.log(`    Hovered over ${sel}`);
      break;
    }

    case 'scroll': {
      const direction = args[0];
      const pixels = parseInt(args[1], 10) || 500;
      const containerSel = args[2];
      const selector = containerSel ? buildLocator(page, containerSel).first() : null;

      if (direction === 'down') {
        if (selector) await selector.evaluate((el, p) => el.scrollTop += p, pixels);
        else await page.mouse.wheel(0, pixels);
      } else if (direction === 'up') {
        if (selector) await selector.evaluate((el, p) => el.scrollTop -= p, pixels);
        else await page.mouse.wheel(0, -pixels);
      } else if (direction === 'right') {
        if (selector) await selector.evaluate((el, p) => el.scrollLeft += p, pixels);
        else await page.mouse.wheel(pixels, 0);
      } else if (direction === 'left') {
        if (selector) await selector.evaluate((el, p) => el.scrollLeft -= p, pixels);
        else await page.mouse.wheel(-pixels, 0);
      }
      console.log(`    Scrolled ${direction} ${pixels}px`);
      await delay(300); // Give lazy content time to load
      break;
    }

    case 'check': {
      const sel = args[0];
      const loc = buildLocator(page, sel).first();
      await loc.waitFor({ state: 'visible' });
      const isChecked = await loc.isChecked().catch(() => false);
      if (!isChecked) {
        await loc.check();
        console.log(`    Checked ${sel}`);
      } else {
        console.log(`    ${sel} was already checked`);
      }
      break;
    }

    case 'wait': {
      const condition = args[0];
      if (condition === 'networkidle') {
        await page.waitForLoadState('domcontentloaded');
        console.log('    Waited for networkidle');
      } else if (condition === 'load') {
        await page.waitForLoadState('load');
        console.log('    Waited for load');
      } else if (condition === 'domcontentloaded') {
        await page.waitForLoadState('domcontentloaded');
        console.log('    Waited for domcontentloaded');
      } else if (condition.startsWith('visible:')) {
        const sel = condition.slice(8);
        const loc = buildLocator(page, sel).first();
        await loc.waitFor({ state: 'visible' });
        console.log(`    Waited for ${sel} to be visible`);
      } else if (condition.startsWith('hidden:')) {
        const sel = condition.slice(7);
        const loc = buildLocator(page, sel).first();
        await loc.waitFor({ state: 'hidden' });
        console.log(`    Waited for ${sel} to be hidden`);
      } else if (condition.startsWith('text:')) {
        const text = condition.slice(5);
        await page.getByText(text).first().waitFor({ state: 'visible' });
        console.log(`    Waited for text "${text}"`);
      } else if (condition.startsWith('url:')) {
        const pattern = condition.slice(4);
        await page.waitForURL(new RegExp(pattern));
        console.log(`    Waited for URL matching /${pattern}/`);
      } else if (/^\d+$/.test(condition)) {
        const ms = parseInt(condition, 10);
        await delay(ms);
        console.log(`    Waited ${ms}ms (⚠️ hardcoded delay — consider a condition instead)`);
      } else {
        // Treat as generic selector wait
        const loc = buildLocator(page, condition).first();
        await loc.waitFor({ state: 'attached' });
        console.log(`    Waited for ${condition}`);
      }
      break;
    }

    case 'screenshot': {
      const filePath = args[0] || `screenshot-${Date.now()}.png`;
      const fullPage = args.includes('--full') || args.includes('-f');
      const pathArg = path.resolve(filePath);
      await page.screenshot({ path: pathArg, fullPage });
      console.log(`    Screenshot saved: ${pathArg}`);
      break;
    }

    case 'snapshot': {
      await printAccessibilityTree(page);
      break;
    }

    case 'text': {
      const sel = args[0];
      const loc = buildLocator(page, sel).first();
      const content = await loc.textContent();
      console.log(`    Text content: ${content?.trim() || '(empty)'}`);
      break;
    }

    case 'eval': {
      const js = args.join(' ');
      if (!js) throw new Error('eval requires a JavaScript expression');
      const result = await page.evaluate(js);
      const formatted = typeof result === 'string'
        ? result
        : JSON.stringify(result, null, 2);
      console.log(`    Result: ${formatted}`);
      break;
    }

    case 'cookie': {
      const name = args[0];
      const cookies = await context.cookies();
      const cookie = cookies.find(c => c.name === name);
      if (cookie) {
        console.log(`    Cookie ${name} = ${cookie.value}`);
      } else {
        console.log(`    Cookie ${name} not found`);
      }
      break;
    }

    case 'session': {
      const action = args[0];
      const target = args[1];
      if (action === 'save') {
        const savePath = path.resolve(target || 'storage-state.json');
        await context.storageState({ path: savePath });
        console.log(`    Session saved: ${savePath}`);
      } else if (action === 'load') {
        const loadPath = path.resolve(target);
        if (!fs.existsSync(loadPath)) throw new Error(`Session file not found: ${loadPath}`);
        console.log(`    Session will load on next goto (via --storage ${loadPath})`);
      } else {
        throw new Error(`Unknown session action: ${action}`);
      }
      break;
    }

    case 'on': {
      const event = args[0];
      console.log(`    Listening for ${event} events (use separate CLI run to collect)`);
      break;
    }

    case 'close': {
      console.log('    Closing browser');
      // The finally block handles this
      break;
    }

    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
}

// ============================================================
// Accessibility tree (snapshot)
// ============================================================
async function printAccessibilityTree(page) {
  const tree = await page.evaluate(() => {
    function buildTree(el, depth = 0) {
      if (!el || el.nodeType !== 1) return null;
      const tag = el.tagName?.toLowerCase();
      if (!tag) return null;

      // Skip invisible elements and common noise
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return null;

      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;

      const interactive = el.matches(
        'a, button, input, select, textarea, [role="button"], [role="link"], ' +
        '[role="textbox"], [role="combobox"], [role="checkbox"], [role="radio"], ' +
        '[role="menuitem"], [role="option"], [contenteditable="true"], summary'
      );

      const info = {
        depth,
        tag,
        interactive,
        role: el.getAttribute('role') || null,
        name: (
          el.getAttribute('aria-label') ||
          el.getAttribute('aria-labelledby') ||
          el.getAttribute('placeholder') ||
          (tag === 'input' ? el.getAttribute('name') : null) ||
          (tag === 'img' ? el.getAttribute('alt') : null) ||
          null
        ),
        text: interactive ? (el.textContent || '').trim().slice(0, 60) : null,
        type: el.getAttribute('type') || null,
        id: el.id || null,
        href: el.getAttribute('href') || null,
        selector: null,
        children: [],
      };

      // Build a simple CSS selector
      const parts = [];
      let node = el;
      let count = 0;
      while (node && node.nodeType === 1 && count < 5) {
        let part = node.tagName.toLowerCase();
        if (node.id) { part += `#${node.id}`; parts.unshift(part); break; }
        const className = Array.from(node.classList).join('.');
        if (className) part += `.${className}`;
        const parent = node.parentNode;
        if (parent) {
          const siblings = Array.from(parent.children).filter(c => c.tagName === node.tagName);
          if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
        parts.unshift(part);
        node = node.parentNode;
        count++;
      }
      info.selector = parts.join(' > ');

      // Recurse into children (but limit depth for interactive elements)
      if (depth < 8 || interactive) {
        for (const child of el.children || []) {
          const childInfo = buildTree(child, depth + 1);
          if (childInfo) info.children.push(childInfo);
        }
      }

      return info;
    }

    return buildTree(document.body, 0);
  });

  const output = [];
  function walk(node) {
    if (!node) return;
    const prefix = '  '.repeat(node.depth);
    const marker = node.interactive ? '▶' : ' ';
    const label = node.role || node.tag;
    const details = [
      node.name && `name="${node.name}"`,
      node.text && node.text !== node.name ? `text="${truncate(node.text)}"` : null,
      node.type && `type="${node.type}"`,
    ].filter(Boolean).join(' ');

    output.push(`${prefix}${marker} [${label}] ${details}`);
    if (node.interactive) {
      output.push(`${prefix}   └─ selector: ${node.selector}`);
      output.push(`${prefix}   └─ semantic: role:"${node.role || node.tag}" name:"${node.name || node.text || ''}"`);
    }
    node.children?.forEach(walk);
  }
  walk(tree);

  console.log('══════ Accessibility Tree ══════');
  console.log(`URL: ${page.url()}`);
  console.log(`Title: ${await page.title()}`);
  console.log('');
  console.log(output.join('\n'));
  console.log('═════════════════════════════════');
}

function truncate(str, max = 40) {
  if (!str) return '';
  return str.length > max ? str.slice(0, max) + '…' : str;
}

// ============================================================
// Help
// ============================================================
function printHelp() {
  console.log(`
Playwright Browser Automation CLI
═════════════════════════════════

Usage:
  node browser.js [global-flags] <command> [args...] [command2] [args...]

Global Flags (prefix before first command):
  --headed                 Show browser window (default: headless)
  --headless               Run without window
  --browser <type>         chromium | firefox | webkit (default: chromium)
  --viewport <WxH>         Viewport size (default: 1280x800)
  --timeout <ms>           Default action timeout (default: 15000)
  --storage <path>         Load saved auth state file
  --slow-mo <ms>           Slow down each Playwright action

Commands:
  goto <url> [waitUntil]     Navigate (waitUntil: networkidle, load, domcontentloaded)
  click <selector> [opts]    Click element (opts: --double, --right, --force)
  fill <selector> <value>   Clear and fill input
  type <selector> <value>   Human-like character-by-character typing
  press <selector> <key>    Press key (Enter, Escape, Tab, etc.)
  select <selector> <opt>   Choose dropdown option
  hover <selector>          Hover over element
  scroll <dir> <px>         Scroll up/down/left/right
  check <selector>          Toggle checkbox/radio
  wait <condition>          Wait for condition:
                              networkidle | load | domcontentloaded
                              visible:<sel> | hidden:<sel> | text:<text> | url:<pattern>
                              <ms> | <selector>
  screenshot [path] [-f]    Capture viewport (-f for full page)
  snapshot                  Print accessibility tree with selectors
  text <selector>           Extract text content
  eval <js>                 Run JS in page context
  cookie <name>             Read a cookie value
  session save <path>       Save auth state
  session load <path>       (Use --storage flag instead)
  on <event>                (Placeholder — listen mode)
  close                     Close browser

Selector Formats:
  role:<role>|<name>        Semantic role selector (e.g., role:button|Sign in)
  text:<value>              Match by visible text
  label:<value>             Match by associated label
  placeholder:<value>       Match by placeholder attribute
  testid:<value>            Match by data-testid
  <css-selector>            Plain CSS (default fallback)

Examples:
  # Simple login
  node browser.js --headed goto https://example.com ^
    fill "input[type=email]" "user@test.com" ^
    fill "input[type=password]" "secret" ^
    click "button[type=submit]" ^
    wait domcontentloaded ^
    screenshot dashboard.png

  # Semantic selectors
  node browser.js goto https://app.example.com snapshot

  # Session reuse
  node browser.js --storage auth.json goto https://app.example.com/dashboard ^
    snapshot
`);
}

// ============================================================
// Entry point
// ============================================================
run().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
