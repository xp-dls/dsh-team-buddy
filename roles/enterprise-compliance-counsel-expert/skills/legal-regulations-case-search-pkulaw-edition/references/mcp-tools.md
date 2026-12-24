# 北大法宝 MCP 案例检索工具参考（RicheeAI）

本技能使用 北大法宝 MCP 原生工具进行案例检索。工具通过 `.mcp.json` 配置自动注册，协议为 **JSON-RPC 2.0 over HTTP POST + SSE**。

---

## 工具列表

| MCP 工具名 | 来源服务 | 用途 | 检索类型 |
|-----------|---------|------|---------|
| `search_case` | `pkulaw-case-search` | 语义检索案例 | 语义理解 |
| `get_case_list` | `pkulaw-case-list` | 按关键词检索案例列表 | 精确匹配 |
| `add-doc-link` | `pkulaw-doc-link` | 生成法宝直达链接 | 链接生成 |

---

## 协议格式（JSON-RPC 2.0）

所有工具通过 JSON-RPC 2.0 协议调用：

```
POST https://apim-gateway.pkulaw.com/{endpoint}
Content-Type: application/json
Accept: application/json, text/event-stream
Authorization: Bearer <Token>

{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "工具名",
    "arguments": { ... }
  }
}
```

> ⚠️ `Accept` 头**必须**同时包含 `application/json` 和 `text/event-stream`，缺少会导致 SSE 流式响应失败（406 错误）。

---

## search_case — 语义检索

按案情描述或法律问题的自然语义检索案例，基于 `mcp-case-search-service` 服务。

### 参数

| 参数 | 必填 | 说明 |
|------|------|------|
| `text` | 是 | 案情描述或法律问题的自然语言表述 |

### 调用示例

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "search_case",
    "arguments": {
      "text": "集体建设用地合作开发合同，未取得规划许可，合同效力如何认定"
    }
  }
}
```

> Endpoint: `https://apim-gateway.pkulaw.com/mcp-case-search-service`

---

## get_case_list — 关键词检索

按标题关键词或正文关键词精确检索案例列表，基于 `mcp-case` 服务。

### 参数

| 参数 | 必填 | 说明 |
|------|------|------|
| `title` | 否 | 案例标题关键词 |
| `fulltext` | 否 | 案例正文关键词（**如用户指定法院，法院名称必须包含在内**） |
| `courtLevel` | 否 | 法院层级过滤（如 MCP 支持此参数，与 fulltext 关键词形成双重过滤） |
| `page` | 否 | 页码，默认 1 |
| `pageSize` | 否 | 每页条数，默认 20 |

### 调用示例

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "get_case_list",
    "arguments": {
      "title": "集体建设用地合作开发",
      "fulltext": "合同效力 规划许可"
    }
  }
}
```

> Endpoint: `https://apim-gateway.pkulaw.com/mcp-case`

**法院关键词检索示例**（用户指定了「最高院」）：
```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "get_case_list",
    "arguments": {
      "title": "合同纠纷",
      "fulltext": "违约 最高人民法院"
    }
  }
}
```

---

## add-doc-link — 生成法宝直达链接

生成北大法宝数据库中案例的直达链接，增强检索结果的可追溯性，支持用户点击跳转进行**事实核验**。基于 `add-doc-link` 服务。

### 参数

| 参数 | 必填 | 说明 |
|------|------|------|
| `caseId` | 是 | 案例唯一标识 |

### 调用示例

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "add-doc-link",
    "arguments": {
      "caseId": "a6bdb3332ec0adc4..."
    }
  }
}
```

> Endpoint: `https://apim-gateway.pkulaw.com/add-doc-link`

### URL 回退方案

如 `add-doc-link` 服务未订阅或不可用，使用以下模式手动构造案例 URL：
- `https://www.pkulaw.com/case/{caseId}`
- 手动构造的 URL 需标注「链接为自动构造，请以北大法宝检索结果为准」

---

## 双路检索策略

每次检索必须同时使用 `get_case_list` + `search_case` 两路：

```
Step 1: get_case_list（关键词精确匹配）
Step 2: search_case（语义补充）
Step 3: add-doc-link（生成案例直达链接，支持事实核验）
Step 4: 按案号去重合并，取前 20 条
```

### 为什么必须双路

- `get_case_list` 精确但可能遗漏相关案例（表述不同但法律问题相同）
- `search_case` 覆盖面广但可能引入弱相关案例
- 双路合并 → 既保证精准又保证覆盖

---

## 法院与时间过滤

### 法院过滤的双路策略

用户指定的法院信息通过两条路径同时作用，确保命中率：

1. **关键词路径（保证基础命中）**：法院名称**必须**作为 `fulltext` 关键词传入 `get_case_list`，命中正文/标题中含该法院名的案例。这是确定性路径，不依赖 MCP 是否支持法院过滤参数
2. **过滤参数路径（增量精准）**：如 MCP 支持 `courtLevel` 参数，同步传入做结构化过滤，与关键词路径叠加使用

### 其他过滤

北大法宝 MCP 工具可能支持以下过滤参数（以实际工具返回的可用参数为准）：

- **时间范围过滤**：如支持 `dateFrom`/`dateTo` 参数，传入近2年范围
- **后处理标注**：如 MCP 不支持上述过滤，在结果中标注法院和年份信息，供用户手动筛选

在 AI 洞察中必须说明检索的实际过滤效果。

---

## 异常处理

| 情况 | 处理 |
|------|------|
| MCP 工具不可用 | 提示用户检查 `.mcp.json` 配置：Token 是否正确、是否已订阅对应服务、是否重启了会话 |
| 单路返回空 | 使用有结果的一路，并在检索覆盖说明中标注 |
| 返回结果过多（>100） | 取前 20 条，提示用户缩小检索范围 |
| 响应超时 | 重试一次，仍失败则降级提示 |

---

## 注意事项

1. **MCP 返回结果以当次返回为准**，不得脑补未检索到的案例、案号
2. 检索完成后必须调用 `add-doc-link` 为每条案例生成超链接；如不可用则手动构造
3. 检索完成后必须生成「检索覆盖说明」列出覆盖范围和未覆盖维度
4. 法院过滤采用双路策略：法院名称必须作为 `fulltext` 关键词传入，同时尝试 MCP 过滤参数。MCP 支持则传参叠加，不支持则依赖关键词匹配 + 后处理标注
5. 所有调用必须包含 `Accept: application/json, text/event-stream` 请求头
