# 数据结构参考（北大法宝 MCP）

本文件描述 北大法宝 MCP 案例检索工具返回的案例数据结构，供 AI 洞察分析和详情展示使用。

---

## 案例对象字段

以下为 `case-keyword` / `case-semantic` 返回的案例对象可能包含的字段：

### 基本信息

| 字段 | 类型 | 说明 |
|------|------|------|
| `caseTitle` | string | 案件名称/文书名称 |
| `caseNo` | string | 案号 |
| `caseType` | string | 案件类型（民事/刑事/行政等） |
| `caseCause` | string | 案由 |
| `trialDate` | string | 判决日期 |
| `trialLevel` | string | 审判层级（一审/二审/再审） |
| `trialProgram` | string | 审判程序 |
| `referLevel` | string | 参考级别（指导性案例/参考性案例/其他） |

### 法院信息

| 字段 | 类型 | 说明 |
|------|------|------|
| `trialCourt.name` | string | 审理法院名称 |
| `trialCourt.commonLevel` | string | 法院层级（基层/中级/高级/最高） |
| `trialCourt.province` | string | 省份 |

### 当事人与争议

| 字段 | 类型 | 说明 |
|------|------|------|
| `litigationParticipant` | string | 当事人/诉讼参与人 |
| `litigants` | string | 当事人信息 |
| `disputeFocus` | string | 争议焦点 |
| `disputeFocusTag` | array | 争议焦点标签 |
| `keyfacts` | string | 核心事实摘要 |

### 裁判内容

| 字段 | 类型 | 说明 |
|------|------|------|
| `verdict` | string | 裁判结果 |
| `legalBasis` | string | 法律依据（援引的法条） |
| `appliedLaws` | string | 适用的法律法规 |
| `judgReason` | string | 裁判理由 |
| `refereeGist` | string | 裁判要点（指导性案例特有） |

### 完整内容（详情阶段使用）

| 字段 | 类型 | 说明 |
|------|------|------|
| `courtFindOut` | string | 本院查明（完整案情） |
| `courtThink` | string | 本院认为（完整说理） |
| `sourceContent` | string | 裁判文书全文 |

### 元数据

| 字段 | 类型 | 说明 |
|------|------|------|
| `caseId` | string | 案件唯一标识 |
| `caseUrl` | string | 北大法宝案例详情页直达链接（由 `add-doc-link` 工具生成或由 `caseId` 手动构造） |
| `similarity` | string/float | 检索相似度得分（注意：可能为字符串类型，排序时需转为数值比较） |
| `dataFrom` | string | 数据来源 |

---

## 检索响应结构

MCP 工具返回的典型数据结构：

```json
{
  "data": {
    "cases": [
      {
        "caseTitle": "XX合同纠纷案",
        "caseNo": "(2024)最高法民终XX号",
        "similarity": 0.92,
        "...": "..."
      }
    ],
    "totalCount": 100,
    "currentPage": 1,
    "pageSize": 20
  }
}
```

> 注意：实际字段名以 MCP 工具返回为准。各工具的具体响应结构可能略有差异。

---

## 双路去重规则

`case-keyword` 和 `case-semantic` 两路结果合并时：

1. 按 `caseNo`（案号）去重
2. 同一案号在两路都出现时，保留 `case-keyword` 的数据（更结构化）
3. 合并后按 `similarity` 降序排列
4. 取前 20 条用于 AI 分析

---

## 字段使用场景

| 阶段 | 使用的字段 |
|------|-----------|
| 案例列表展示 | `caseTitle`, `trialCourt.name`, `trialDate`, `disputeFocus`（生成关联说明）, `caseUrl`（超链接） |
| AI 洞察分析 | `disputeFocus`, `verdict`, `legalBasis`, `appliedLaws`, `judgReason`, `keyfacts` |
| 详情展示 | 全部字段（含 `caseUrl` 作为原文跳转链接） |

---

## 案例 URL 构造

案例详情页链接用于支持用户点击跳转进行**事实核验**。

### 推荐方式（add-doc-link 工具）
调用 MCP `add-doc-link` 工具，传入 `caseId` 获取官方直达链接：
```
POST /tools/call
{
  "method": "tools/call",
  "params": {
    "name": "add-doc-link",
    "arguments": { "caseId": "a6bdb3332ec0adc4..." }
  }
}
```

### 回退方式（手动构造）
如 `add-doc-link` 不可用，使用以下模式构造：
- `https://www.pkulaw.com/case/{caseId}`
- 手动构造的 URL 需标注「链接为自动构造，请以北大法宝检索结果为准」
