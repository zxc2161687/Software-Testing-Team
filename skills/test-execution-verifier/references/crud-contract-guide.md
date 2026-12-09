# 验收契约编写指南（V3.3 修订：UI 操作 + GET 查询辅助断言）

> 🔴 **V3.3 红线**：增删改必须用 Playwright 在页面上真实点击完成（点新增/编辑/删除按钮、填表、确认）。
> 本指南中的 crud_verifier.py / state_verifier.py 工具**只能调 GET 查询接口**做辅助断言，
> 即"UI 操作之后核对数据是否真的落库/消失/变更"。**严禁调用 POST/PUT/DELETE 接口执行增删改本身。**
>
> 目的：让用例明确"什么叫通过"（UI 操作后数据确实落库/消失/变更），由 GET 查询辅助核验，
> 避免"点到按钮就报通过"。本指南供你自行填写验收契约。
>
> 标准流程：① UI 真实操作（Playwright 点击）→ ② `crud_verifier.py snapshot --phase before/after`（只读 GET）
> → ③ `compare` 判定。**before/after 快照与 compare 都是 GET，不含任何写请求。**

## 一、编写位置：独立的「验收契约 CSV」

**不要改测试用例 CSV 的 11 列结构**（门禁 self_check 固定校验 11 列）。
在项目执行目录下新建一份 CSV，例如：

```
03测试用例/四板块_20261125/执行证据/V3全量执行_20261125/验收契约.csv
```

模板：`V3/skills/test-execution-verifier/assets/验收契约.template.csv`（可直接复制后改）。

一行 = 一条用例的数据验收规则，用 `用例编号` 与测试用例关联。

## 二、字段说明（9 列）

| 列名 | 必填 | 含义 | 取值/示例 |
|:--|:--|:--|:--|
| 用例编号 | 是 | 与测试用例.csv 的编号一致 | `TC-0343` |
| 实体 | 是 | 数据对象类型（决定调哪个列表/详情接口） | `supplier`/`client`/`contact`/`contract`/`task`/`project`/`stock-in`/`stock-out`/`rfq`/`invoice` |
| 校验类型 | 是 | create / delete / update | `create` |
| 目标定位 | create/delete/update 建议填 | 在列表中定位目标记录的关键字（名称/单号/ID 片段） | `广州展装之道` |
| 期望字段 | update 必填 | 要校验落库的字段名（后端字段名，非中文 label） | `supplierType` |
| 期望值 | update 必填 | 该字段操作后的期望值 | `service` |
| 期望条数变化 | create/delete 选填 | 列表总数的预期增减 | `1` / `-1` / `0` |
| 预期仍存在 | 异常用例填 | 预期删除被阻断/新增被拦截时，记录应仍存在 | `是` |
| 备注 | 否 | 说明 | `重名被拦截` |

**实体→接口映射（内置，无需在契约里写接口URL）**：
- supplier：`/supply/supplier/list` + `/supply/supplier/{id}`
- client：`/customer/client/list`（无详情接口，按列表记录校验）
- contact：`/customer/contact/list` + `/customer/contact/{id}`
- contract：`/customer/contract/list` + `/customer/contract/{id}`
- task / project / stock-in / stock-out / rfq / invoice：见 `crud_verifier.py` 的 `ENTITIES` 常量。

## 三、工具调用方式（三步，操作前后各一步）

```bash
CV=<V3>/skills/test-execution-verifier/scripts/crud_verifier.py
CONTRACT=<项目>/验收契约.csv
EV=<run>/evidence/TC-0343

# ① 操作前：取列表总数 + 目标记录是否存在（+ 详情旧值）
python3 "$CV" snapshot --case TC-0343 --contract "$CONTRACT" --evidence "$EV" --phase before

# ② 执行 UI 动作（robust_case_runner.js 或人工操作）

# ③ 操作后：再取一次快照，并对比判定（退出码 0=通过 1=失败 2=数据不足）
python3 "$CV" snapshot --case TC-0343 --contract "$CONTRACT" --evidence "$EV" --phase after
python3 "$CV" compare  --case TC-0343 --contract "$CONTRACT" --evidence "$EV"
```

产出证据文件（写入 `$EV`）：
- `crud_before.json` / `crud_after.json` — 前后列表总数、目标记录、详情原始响应；
- `crud_check.json` — 判定结果（passed/reason/前后值），**失败时对 passed 一票否决**。

也可不用契约、命令行直传（临时验证用）：
```bash
python3 "$CV" snapshot --case X --evidence DIR --phase before --entity supplier --locate 广州展装之道
python3 "$CV" compare --case X --evidence DIR --check-type delete --expect-delta -1
```

## 四、三个完整示例（用真实用例）

### 示例1：新增——TC-0343「填写完整档案新增供应商落库并提示成功」

契约行：
```csv
TC-0343,supplier,create,广州展装之道,supplierName,广州展装之道,1,,新增成功
```

验证逻辑：
- before：列表中「广州展装之道」不存在，list_total=N；
- after：列表中能定位到该名称记录，list_total=N+1；
- 任一不满足 → `crud_check.json` passed=false → 用例不得标 passed。

### 示例2：删除——TC-0354「零关联供应商删除后从列表移除」

契约行：
```csv
TC-0354,supplier,delete,上海临时搭建服务商,,,-1,,删除成功后从列表移除
```

验证逻辑：
- before：能定位到「上海临时搭建服务商」，list_total=N；
- after：定位不到该记录，list_total=N-1。

**异常场景**——TC-0355「有关联数据的供应商删除被阻断」：
```csv
TC-0355,supplier,delete,广州展装之道,,,,是,有关联被阻断记录应仍在
```
验证逻辑：after 仍能定位到记录（预期仍存在），若记录消失反而判失败。

### 示例3：编辑——TC-0347「编辑供应商修改类型后档案按新值展示」

契约行：
```csv
TC-0347,supplier,update,深圳艺展材料,supplierType,service,,,"类型改为服务类"
```

验证逻辑：
- before：取该记录详情，取 `supplierType` 旧值（如 material）；
- after：取详情，`supplierType` 应 = `service` 且旧值 != 新值；
- 页面显示"服务类供应商"但后端字段没变 → 判失败（防止假通过）。

> 字段名必须用后端字段名（`supplierType`），不是页面 label（"供应商类型"）。
> 不确定字段名时：从 `接口自动化测试数据.json` 的对应接口 body fields 或详情接口响应里查。

## 五、编写要点与坑

1. **目标定位要唯一**：填能被唯一识别的名称/单号（如完整公司名），不要填"测试"这种会匹配多条的词。
2. **异常用例反向填**："删除被拦截"填 `预期仍存在=是`；"新增重名被拦截"填 `期望条数变化=0` + `预期仍存在=是`。
3. **枚举值用后端值**：supplierType 后端是 `material`/`service`，不是中文"材料类供应商"（实测结论）。
4. **无详情接口的实体**（如 client）：只做列表条数与记录存在性校验，update 场景改用列表记录的字段值。
5. **与状态流转校验并存**：状态类用例（提交/取消/审核/过账）用 `state_verifier.py`；增删改用 `crud_verifier.py`；两者证据文件不同（`state_*` vs `crud_*`），互不覆盖。
6. **失败即否决**：`crud_check.json` 的 passed=false 时，即使 UI 点击成功、截图正常，也不得把用例标为 passed。

## 六、自测（写完契约后先验证契约本身有效）

```bash
# 用一个已知存在的记录跑一次 before，确认能定位到目标
python3 "$CV" snapshot --case TC-0347 --contract "$CONTRACT" --evidence /tmp/contract_test --phase before
# 输出应含 target_found=true、target_id=非空；若为 false，说明"目标定位"写得不对，需修正后再用。
```
