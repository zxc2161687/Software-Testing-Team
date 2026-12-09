# 造数教训（V3.3 修订：造数分层规范（V2.4.0）：UI 新增类走 UI，查询类 setup 层可接口/fixture 造数）

> **⚠️ V3.3 红线提示**：本文件原为"接口造数实测教训"。自 V3.3 起，本包为**纯 UI 自动化**：
> **POST/PUT/DELETE 造数仅在 setup 前置层、限查询类用例合法；用例步骤内禁止、改状态、清理数据**。所有数据准备必须走 Playwright 真实 UI 操作。
> 下文第一至三节（接口造数）**已废止，仅作历史知识参考，不得用于执行**。第四节（UI 造数）与第五节（造数卫生）仍然有效。

---

## 一~三、接口造数（已废止，历史存档）

<details>
<summary>以下内容已被 V3.3 红线废止：接口请求体结构、枚举值实测、字段纠正对照表</summary>

> 原 V3 认知：逆向的 `automationCases[scenario=normal].request.body` = 结构来自实测 + 值占位符，只覆盖最小必填集。
> 原做法：从详情接口读 items 结构、实测枚举值、先造主数据取 ID。**这些做法现在一律禁止用于执行**，
> 因为它们是接口写入（POST/PUT），违反 V3.3 铁律 3。接口文档中的写接口只作为理解业务的参考。

字段纠正对照表（仅作理解数据模型的知识，不得据此调接口）：

| 实体 | 错误猜测 | 实测正确 |
|---|---|---|
| 物料业务类型 | `businessType` | `businessTypes`（数组）+ `specs`[]，必填 `categoryId` |
| 缺陷描述 | `defectDesc` | `description` |
| 询价/采购明细 | `materials` | `items`[]，元素需 `unit`/`costType`/`approvedUnitPrice` |
| 入库/出库/调拨 | 无 items | `materialId`/`materialCode`/`materialName`/`skuCode`/`spec`/`unit`/`qty` |
| 盘点 | 无 | 上述 + `bookQty`/`actualQty`/`diffQty`/`diffReason` |
| 询价供应商 | — | `suppliers`[] 元素 `{supplierId,supplierName}` |
| 供应商联系人 | 无 | `contacts`[] 元素 `isMain:'Y'`，UI 强制联系人姓名必填 |

</details>

---

## 四、UI 造数（V3.3 唯一合法的造数方式）

**所有造数必须通过浏览器真实操作**：

- 需要一条供应商 → 页面点「新增供应商」，逐个字段填写、选下拉、加联系人，点保存；
- 需要把任务改成"进行中" → 页面点该任务的「开始」按钮；
- 需要异常前置（空值/超长/非法字符）→ 在页面输入框里真实输入；
- 需要删除测试数据 → 页面点「删除」并确认。

UI 造数的优势（实测）：前端保证枚举值/子表结构/全字段正确：
- 供应商 type 自动带 `material`/`service`，联系人 `contacts[]` 结构完整；
- 客户提交自动带出 `companyName=customerName`；
- 比直接调接口造出的"半成品"（type 显示 0、缺联系人）可靠得多。

**UI 造数要点**：
- Element Plus 下拉必须真实 `click .el-select` 后遍历 `.el-select-dropdown__item:visible` 按文本匹配（JS click 无效）；
- 循环造数每轮开头 reload + 等弹窗真正出现，否则残留弹窗导致校验失败；
- 级联选择器（省市区）逐层点击 `.el-cascader-node` 文本匹配的节点；
- 表单填写用原生 setter 触发 Vue 响应式：`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, val); el.dispatchEvent(new Event('input',{bubbles:true}))`。

**造数后辅助断言（合法）**：UI 保存后，可调 **GET 查询接口**核对记录是否真的落库（见红线铁律 2）。

---

## 五、造数卫生

- 所有 UI 造出的数据加 `【示例前缀】`/`【示例前缀】` 前缀，便于事后在页面上识别清理；
- 清理也必须走 UI：列表页筛选带前缀的记录 → 逐条点「删除」确认；
- 各模块 ID 字段名不同（客户 `customerId`、物料档案/单据用 `id`），页面删除按钮定位要逐一核对；
- 状态流转类数据在 UI 上要先置到对应状态（点「提交」/「审核」/「过账」按钮），不是改字段；
- UI 操作三次失败后停手并标 blocked 写明，属页面/后端问题不猜、不绕道调接口。
