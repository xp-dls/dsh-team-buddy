# 北大法宝 MCP 配置操作指引（RicheeAI）

> 版本：v1.0 | 适用平台：RicheeAI（基于 Claude SDK）| 更新日期：2026-05-03

---

## 一、概述

本文档描述在 RicheeAI 平台中配置北大法宝 MCP 服务的完整操作流程。配置完成后，本技能将获得北大法宝的案例检索等法律数据服务能力。

### 本技能依赖的 MCP 服务

| 序号 | 服务名称 | Endpoint | 用途 | 优先级 |
|------|----------|----------|------|--------|
| 1 | 案例语义检索 | `mcp-case-search-service` | 语义搜索司法案例（`search_case`） | ⭐ 必选 |
| 2 | 案例列表查询 | `mcp-case` | 按关键词检索案例列表（`get_case_list`） | ⭐ 必选 |
| 3 | 文档关联 | `add-doc-link` | 生成案例详情页直达链接（事实核验） | ⭐ 必选 |
| 4 | 案号识别 | `case_number_recognition` | 案号识别与精准定位 | 按需 |

---

## 二、配置步骤

### 步骤一：注册并登录北大法宝 MCP 平台

1. 访问 [https://mcp.pkulaw.com/](https://mcp.pkulaw.com/)，点击右上角 **"登录/注册"**
2. 完成账号注册并登录
3. 进入 **"控制台"** [https://mcp.pkulaw.com/console](https://mcp.pkulaw.com/console)

### 步骤二：创建应用并获取凭证

1. 在控制台 **「应用管理」** 界面，点击 **「创建应用」**
2. 填写应用名称（如 "RicheeAI法律助手"），完成创建
3. 创建成功后，获取以下凭证信息：
   - **应用 ID**：创建应用后自动生成，UUID 格式
     - 示例：`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`
   - **Token**：UUID 格式的认证令牌，用于 Bearer 认证
     - 示例：`a1b2c3d4-e5f6-7890-abcd-ef1234567890`
   - **API Key**：JWT 格式的密钥（较长的一串编码字符串）
     - 示例：`eyJxxxxx.eyJxxxxx.xxxxx`

### 步骤三：订阅所需 MCP 服务

1. 在控制台中找到 **「MCP 服务购买」** 或 **「订阅管理」** 页面
2. 按需选择并订阅以下高优先级服务（至少订阅前 3 个）：
   - `mcp-case-search-service` — 案例语义检索（**必选**）
   - `mcp-case` — 案例列表查询（**必选**）
   - `add-doc-link` — 文档关联/直达链接（**必选**）
3. 其余服务按实际需求订阅

### 步骤四：配置 .mcp.json 文件

在 RicheeAI 工作区目录下创建或编辑 `.mcp.json` 文件（`<Token>` 替换为你的实际 Token）：

```json
{
  "mcpServers": {
    "pkulaw-case-search": {
      "type": "http",
      "url": "https://apim-gateway.pkulaw.com/mcp-case-search-service",
      "headers": {
        "Authorization": "Bearer <Token>",
        "Accept": "application/json, text/event-stream"
      }
    },
    "pkulaw-case-list": {
      "type": "http",
      "url": "https://apim-gateway.pkulaw.com/mcp-case",
      "headers": {
        "Authorization": "Bearer <Token>",
        "Accept": "application/json, text/event-stream"
      }
    },
    "pkulaw-doc-link": {
      "type": "http",
      "url": "https://apim-gateway.pkulaw.com/add-doc-link",
      "headers": {
        "Authorization": "Bearer <Token>",
        "Accept": "application/json, text/event-stream"
      }
    }
  }
}
```

> ⚠️ **重要**：配置文件创建或修改后，必须**重启 RicheeAI 会话**（关闭当前对话，新建对话），MCP 工具才会生效。

---

## 三、验证清单

配置完成后，按以下清单逐项核验：

| 检查项 | 预期结果 |
|--------|----------|
| Token 有效 | 401 错误消失，返回 200 |
| 已订阅目标服务 | 403 错误消失，返回工具列表 |
| `.mcp.json` 配置正确 | 文件存在、JSON 格式合法 |
| Accept 头正确设置 | 不报 "Not Acceptable" 错误 |
| 重启会话后工具可用 | 工具列表中包含 `search_case`、`get_case_list`、`add-doc-link` |
| 实际检索测试 | 输入"合同纠纷"能返回真实案例数据 |

### 验证命令参考

```bash
# 验证案例语义检索服务可用性
curl -s -X POST \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer <Token>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  --max-time 15 \
  "https://apim-gateway.pkulaw.com/mcp-case-search-service"
```

---

## 四、常见问题

**Q1: 配置完成后工具仍不可见？**
A: 检查是否重启了 RicheeAI 会话。MCP 配置仅在会话启动时加载。

**Q2: 返回 403 Resource forbidden？**
A: 确认已在北大法宝控制台订阅对应的 MCP 服务。403 表示认证通过但无服务权限。

**Q3: 返回 401 Invalid Credentials？**
A: Token 无效或已过期。在北大法宝控制台重新生成 Token，并更新 `.mcp.json`。

**Q4: Token 过期了怎么办？**
A: 在北大法宝控制台重新生成 Token，并更新 `.mcp.json` 中的配置，然后重启会话。

**Q5: 是否需要配置所有服务？**
A: 不需要。本技能核心需要：`mcp-case-search-service` + `mcp-case` + `add-doc-link`。

**Q6: 返回 "Not Acceptable" (406) 错误？**
A: Accept 头未设置或格式不正确。务必包含 `application/json, text/event-stream`。

---

## 五、附录：服务 Endpoint 与工具对照

| MCP 服务别名 | Endpoint URL | 提供的工具 |
|-------------|-------------|-----------|
| `pkulaw-case-search` | `https://apim-gateway.pkulaw.com/mcp-case-search-service` | `search_case` |
| `pkulaw-case-list` | `https://apim-gateway.pkulaw.com/mcp-case` | `get_case_list` |
| `pkulaw-doc-link` | `https://apim-gateway.pkulaw.com/add-doc-link` | `add-doc-link` |
| `pkulaw-case-number` | `https://apim-gateway.pkulaw.com/case_number_recognition` | 案号识别（按需） |
