# UI 批量执行稳健性（V3 新增，实测修正）

> 来源：示例供应链 216 条全量执行。v2 执行器在长批次中浏览器卡死、假阳性、路径报错，V3 固化修正。

## 一、必用工具

`scripts/robust_case_runner.js`（本目录），配合 `test-execution-verifier` 的证据链流程。

```bash
# 1) Python 预把 CSV 转 JSON（避免字段内换行导致 JS 解析断裂）
python3 -c "import csv,json; rows=list(csv.DictReader(open('cases.csv',encoding='utf-8-sig'))); json.dump(rows,open('cases.json','w',encoding='utf-8'),ensure_ascii=False)"
# 2) 分批执行（每批 20 条，避免单次超时被 SIGTERM）
node robust_case_runner.js cases.json <run_dir>/evidence 0 20
node robust_case_runner.js cases.json <run_dir>/evidence 20 40
```

## 二、六个实测坑与修正

1. **浏览器卡死**（`innerText` 在复杂页面渲染阻塞）：
   - 单用例 Promise.race 硬超时（默认 12s，`QA_CASE_TIMEOUT` 可调）；
   - 超时标 blocked 并强制 `goto about:blank` 恢复；
   - 连续 2 次 DOM 读取超时自动恢复会话，不拖垮整批。
2. **CDP 截图不支持中文路径**：先存系统临时目录英文文件名，再 `copyFileSync` 到目标中文路径。
3. **证据哈希复用**：多条用例同页面截图相同 → verify 报 warning。截图加用例编号水印
   （PIL 画白底黑字），且**必须在 seal 之前完成**。
4. **CSV 字段内换行**：操作步骤/预期结果含 `\n`，JS 按行 split 会断。一律 Python csv 模块读后转 JSON。
5. **Git Bash 路径转换**：`/supply/xxx` 作为参数被转 Windows 路径；路由写死 JS 内或走 JSON。
6. **路由最长匹配**：`routeOf()` 按 key 长度降序匹配，避免"工作台"抢先命中"消息中心"导致错落首页。

## 三、诚实判定（防假通过，核心）

| 情况 | 判定 | 理由 |
|---|---|---|
| 真实点击了步骤中的按钮且页面有响应 | `passed` | UI 交互动作+页面变化存证 |
| 预期关键词命中 ≥50% | `passed` | 断言关键词过半命中 |
| 页面可达但关键词低命中 / 无可比对项 | `blocked` | 写明"断言未自动确认，需人工核对"，**不伪造 passed** |
| 点击后页面无变化 | `blocked` | 无法确认动作生效（避免假阳性） |
| 渲染超时 / 404 / 登录页 | `blocked` | 附具体 reason |

**验证深度要在报告中说清**：`passed` 仅代表"页面可达/交互动作+内容存证"，
不等于业务断言逐条核对通过；具体数值/状态需人工对照证据。

## 四、证据文件规范

每条用例目录 `evidence/<用例编号>/` 含：
- `case.txt` — 用例全文（编号/标题/模块/类型/优先级/前置/数据/步骤/预期）；
- `page_text.txt` / `page_after.txt` — 操作前/后页面文本（供人工核对断言）；
- `check.json` — 关键词命中、点击项、截图状态；
- `screenshot.png` — 带用例编号水印的截图。

写入执行记录只能通过 `record_case.py`（subprocess 逐条调用），`--evidence` 传**相对 run 目录**路径
（如 `evidence/TC-0001`），传绝对路径会被拒绝。

## 七、BLOCKED 自动诊断（V1.9 新增，建议 12）

凡「找不到」类阻塞（找不到按钮 / 字段 / 下拉 / 上传框、下拉未展开、选项为空）**不得直接记 BLOCKED**，
须先走完诊断流程：

1. **遍历所有 Tab**：逐个点击并记录 Tab 名称与其中可见字段 / 按钮，直到命中目标或遍历完毕；
2. **展开高级筛选 / 更多**：有「高级筛选」「更多条件」「展开」时逐一展开后重试定位；
3. **有头复现**：`--headed` 重跑同一用例，人工肉眼确认真实位置与交互行为；
4. **回写差异**：结果写入同 run-dir 的 `ui-discovery-diff.json`（设计阶段 `ui-discovery.json` 的差异回写，见建议 14）；
5. 三步完成仍未命中才判 `BLOCKED_LOCATOR`，附遍历过的 Tab 清单与截图。

> 真实案例：TC-PM-0230 有头遍历 11 个 Tab 后，才在项目详情「物料与成本」Tab 找到正确字段，
> 实测 4 项（待询价/询价中/已核准/手工），而非页面顶部标签计数的 5 项。
> 完整策略见 `execution-anti-blockage.md` 第 4、6 节。
