# TAPD 字段映射与工具调用规范

> 用途：Step 1/2 加载。所有取值均来自本会话 TAPD MCP 工具的真实契约，禁止臆造字段。

## 1. 建单工具契约

`mcp__tapd__create_bug`：
- 必填：`workspace_id`（int/str）、`title`（str）
- 可选 `options`：
  - `priority_label`：urgent / high / medium / low / insignificant（**用这个，不用 priority**；若项目配置了自定义候选值，先 `get_entity_custom_fields(workspace_id, {"entity_type":"bugs"})` 确认）
  - `severity`：fatal 致命 / serious 严重 / normal 一般 / prompt 提示 / advice 建议
  - `description`、`current_owner`、`te`（测试人员）、`de`（开发人员）、`confirmer`（验证人员）、`module`、`feature`、`iteration_id`、`release_id`、`template_id`、`custom_field_*`
- 返回：`{"data": <字段JSON>, "url": <链接>}`，链接原样输出给用户，格式 `{tapd_base_url}/{workspace_id}/bugtrace/bugs/view/{id}`

## 2. 本地 → TAPD 字段映射

| 本地字段 | TAPD 字段 | 映射规则 |
|---|---|---|
| 优先级 P0/P1/P2/P3 | `priority_label` | P0→urgent、P1→high、P2→medium、P3→low |
| 严重程度 fatal/serious/normal/prompt/advice | `severity` | 直接透传；从用例优先级默认 P0→fatal、P1→serious、P2→normal、P3→prompt，允许人工改并写理由 |
| 模块 | `module` | 与用例所属模块一致 |
| 标题 | `title` | `【模块】功能点 - 现象` |
| 复现步骤+实际+预期+环境+追溯+证据 | `description` | 按 02-defect-writing.md 的模板拼接 |
| 测试人员 | `te` | 当前用户（get_current_user 返回） |
| 验证人员 | `confirmer` | 默认当前用户，可在配置改 |

## 3. 查重流程

1. `get_bug_count(workspace_id, {"name": <标题>})` 与 `get_bug(workspace_id, {"title": <标题>, "fields":"id,title,status,module", "limit":20})`；
2. 同模块下标题相似度 ≥ 0.85（配置可调）且状态非关闭 → 判重复，不新建；
3. 重复单：在提单结果标 `duplicate_of=<已有单号>`，描述里追加本次复现说明，不新建单。

## 4. 状态与更新

- 查询状态中英文名：`get_workflows_status_map(workspace_id, {"system":"bug","workitem_type_id":<id>})`；
- 查可流转状态：`get_workflows_all_transitions(workspace_id, {"system":"bug","workitem_type_id":<id>})`；
- 改状态：`mcp__tapd__update_bug(workspace_id, {"id":<bug_id>, "v_status":<中文状态别名>})`，默认用 `v_status`，状态原名用 `status`；
- 关闭动作在 verification-closer 中执行，本 Skill 只负责创建与回填。

## 5. 失败降级（必须遵守）

以下任一情况：凭据/权限不足、接口不可达、workspace_id 无效、工具报错——**不声称提交成功**：
- 保留工具失败原文到提单结果表的"失败原文"列；
- 提单状态标 `manual_required`，生成完整缺陷草稿（复现步骤、实际、预期、追溯、证据齐全）供人工复制；
- 同一失败只重试 1 次，仍失败即转人工。
