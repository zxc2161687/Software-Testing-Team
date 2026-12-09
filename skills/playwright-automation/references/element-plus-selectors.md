# Element Plus 组件定位策略（Vue 3）

> **本文件解决的核心问题**：你用 `getByRole('button', { name: '新增' })` 找不到元素，
> 但肉眼看页面上明明有个"新增"按钮。根因是 Element Plus 的 Vue 组件渲染出来的
> HTML 结构不符合 Playwright 语义选择器的 role/name 假设。

---

## 一、Element Plus 的渲染特性速查

| 原生 `<button>` | Element Plus `<el-button>` | 问题 |
|---|---|---|
| `<button type="submit">保存</button>` | `<button class="el-button"><span>保存</span></button>` | role=button 能匹配，但 `name='保存'` 有时因被 span 切开匹配失败 |
| 直接可见 | 额外包了 `.el-button`、可能带 loading 图标 | `:has-text()` 更可靠 |
| — | 可能 disabled 时加 `.is-disabled` | 要先过滤掉 disabled 状态 |

---

## 二、各组件类型精准定位表（示例实测验证）

### 2.1 按钮（Button）

```javascript
// ❌ 不要用：role 匹配不稳定（文字被 span 包裹时 name 不匹配）
page.getByRole('button', { name: '新增' })

// ✅ 要用：CSS + :has-text，且限定 visible
page.locator('.el-button:has-text("新增"):visible')

// 精确：限定在某个容器内（避免全局匹配多个）
const drawer = page.locator('.el-drawer.open')
await drawer.locator('.el-button:has-text("保存"):visible').first().click()
```

### 2.2 侧边导航菜单（Menu）

```javascript
// ❌ 不要用：el-menu-item 渲染后不是 role=menuitem
page.getByRole('menuitem', { name: '工作台' })

// ✅ 要用：el-menu-item 类 + 文字
page.locator('.el-menu-item:has-text("工作台")').first().click()

// 当前激活项（工作台首页默认高亮）
page.locator('.el-menu-item.is-active')
```

### 2.3 Tab 切换（Tabs）

```javascript
// ❌ role=tab 可以匹配，但 el-tabs__item 内部文字结构复杂
page.getByRole('tab', { name: '待我审批' })

// ✅ 直接用 el-tabs__item
page.locator('.el-tabs__item:has-text("待我审批")').first().click()

// 激活态 Tab
page.locator('.el-tabs__item.is-active')
```

### 2.4 表格（Table）

```javascript
// 表格容器（body）
page.locator('.el-table__body-wrapper')

// 表格行（所有数据行）
const rows = page.locator('.el-table__body-wrapper tbody tr')
await rows.first().click()

// 在特定行里找按钮（操作列）
const targetRow = page.locator('.el-table__body-wrapper tbody tr').filter({ hasText: '张三' })
await targetRow.locator('.el-button:has-text("编辑"):visible').click()
```

### 2.5 抽屉（Drawer） vs 对话框（Dialog）

```javascript
// 抽屉（侧滑弹出，el-drawer）
const drawer = page.locator('.el-drawer.open')

// 对话框（居中弹出，el-dialog）
const dialog = page.locator('.el-dialog:visible')

// 优先用抽屉（示例大多数"新增/编辑"用抽屉不用对话框）
// 等抽屉/对话框动画结束后再操作
await drawer.waitFor({ state: 'visible' })
await page.waitForTimeout(300)  // 动画收尾
```

### 2.6 输入框（Input）

```javascript
// 简单 placeholder 匹配（最稳）
page.getByPlaceholder('请输入仓库名称').fill('测试仓库')

// label 匹配（当 placeholder 变化时）
page.getByLabel('仓库名称').fill('测试仓库')

// CSS + placeholder 兜底
page.locator('input[placeholder*="仓库名称"]').first().fill('测试仓库')
```

### 2.7 下拉选择（Select）

```javascript
// 先点开下拉触发器
await page.locator('.el-select:visible').first().click()

// 再选选项（el-select-dropdown 在 body 根节点，不在 select 组件内！）
await page.locator('.el-select-dropdown__item:has-text("材料类")').click()
```

### 2.8 树形选择（Tree）

```javascript
// 树节点内容
const treeNodes = page.locator('.el-tree-node__content')
await treeNodes.filter({ hasText: '华南一号仓' }).click()

// 树内新增图标（部分场景是纯 SVG 图标按钮，无文字）
await page.locator('.tree-action-icon').nth(2).click()  // 第三个 = 新增
```

### 2.9 标签页 / 面包屑 / 卡片

```javascript
// 面包屑
page.locator('.el-breadcrumb__item')

// 统计卡片（工作台首页）
const statCard = page.locator('.stat-card').filter({ hasText: '待我审批' })
// 取卡片上的数字
const count = await statCard.locator('.stat-number').innerText()
```

---

## 三、定位器稳定性分级（直接抄进 scenario）

| 等级 | 示例 | 稳定性 | 何时用 |
|:--:|------|:--:|------|
| ⭐⭐⭐ | `.el-menu-item:has-text("工作台"):visible` | 高 | 首选 |
| ⭐⭐ | `getByPlaceholder('请输入名称')` | 中 | placeholder 稳定时 |
| ⭐ | `role:button\|新增` | 低 | 仅调试用，不要进生产脚本 |

---

## 四、当定位器还是找不到时的 4 步排查

```bash
# Step 1: snapshot 看当前页面的完整角色树
node browser.js goto $URL snapshot

# Step 2: 直接 eval 查 DOM
node browser.js goto $URL eval "document.querySelectorAll('.el-button').length"
node browser.js goto $URL eval "[...document.querySelectorAll('.el-button')].map(b=>b.innerText.trim())"

# Step 3: 检查是不是被 iframe 包了
node browser.js goto $URL eval "document.querySelectorAll('iframe').length"

# Step 4: 检查是不是还没渲染出来（Vue v-if 条件）
node browser.js goto $URL eval "document.querySelector('.el-drawer.open')?.innerHTML?.slice(0,200)"
```
