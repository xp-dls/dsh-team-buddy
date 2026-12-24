# slidep CLI

slidep 已安装到 Node 托管环境中，可直接使用。

---

## slidep create

创建空白 PPTX 文件。

```bash
slidep create <file> [options]
```

| 参数/选项 | 说明 |
|-----------|------|
| `<file>` | 输出 PPTX 文件路径（必填） |
| `--size <json>` | 画布原始尺寸（EMU）：`{"cx":12192000,"cy":6858000}`，与 `--width/--height` 互斥；缺省 16:9 |
| `--width <px>` / `--height <px>` | 按像素指定画布，需成对传入 |
| `--base-url <url>` | editor_sdk base URL（默认 `$TENCENT_DOCS_LOCAL_MCP` 或 `http://localhost:39099`） |
| `--timeout <ms>` | HTTP 超时毫秒数（默认 120000） |

**stdout**（成功）：

```json
{ "ok": true, "file_id": "...", "file_path": "/abs/path.pptx", "latest_version": 1 }
```

**示例**：

```bash
slidep create output.pptx
```

---

## slidep lint

校验 DSL 页内容。默认只做本地布局检查；加 `--visual` 时，追加对已写入页的视觉检查（留白检测）。

```bash
slidep lint <file> --dsl-file <path> --page-index N [--visual] [--project-dir <dir>] [--baseline <path>] [--full-output <path>]
```

| 参数/选项 | 说明 |
|-----------|------|
| `<file>` | 目标 PPTX 文件路径（必填，作为 lint 上下文） |
| `--dsl <string>` | 内联 DSL 字符串（与 `--dsl-file` 互斥） |
| `--dsl-file <path>` | 从文件读取 DSL（与 `--dsl` 互斥） |
| `--page-index <n>` | 0-based 页码上下文（默认 0），用于诊断中的 `slide_index`；`--visual` 时必须显式传入 |
| `--visual` | 布局检查无 error 时，截图 `<file>` 的第 `<n>` 页并追加视觉留白检查（默认关闭） |
| `--base-url <url>` | editor_sdk base URL，仅 `--visual` 可用（默认 `$TENCENT_DOCS_LOCAL_MCP` 或 `http://localhost:39099`） |
| `--timeout <ms>` | 截图 HTTP 超时毫秒数，仅 `--visual` 可用（默认 120000） |
| `--project-dir <dir>` | DSL 里 `assets/...` 的解析根（默认当前目录）。模板页带 `template-source` 标记时，同时据此找到来源页做 baseline 比对；带标记却不传会报错 |
| `--baseline <path>` | 来源页 DSL：来源页原有、且未被本次改动加重的违规不计入 error（计入 `baselined`）。一般不用手写，页面有标记时自动选择；写了且与标记不一致会报错 |
| `--full-output <path>` | 把完整 JSON 写到该路径，无论结果是否超过输出上限。默认不写任何隐式临时文件，父目录自动创建 |

行为要点：

- 布局检查纯本地执行，不依赖 editor_sdk；`--visual` 在 lint 进程内完成截图与留白检测，需要 editor_sdk 在本地运行，截图文件用完即删。
- `--base-url` / `--timeout` 只在 `--visual` 下有效，未开 `--visual` 时传入会按未知参数报错。
- 视觉检查针对 `<file>` 中已经存在的页面：先用 `upsert-dsl` 写入该页，再用 `--page-index` 指向它。
- 布局检查已经报 error 时不再截图，直接返回布局结果。
- 视觉模型 ID 由 slidep 固定为 `kinfra-office-agent-v3`，不读取宿主注入的模型版本；缺少注入项、截图失败或模型调用失败时静默降级为纯布局结果，不追加视觉诊断，也不会回落到其它模型网关。

> **验收定位**：`lint --visual` 是逐页视觉验收的主要手段，非必要不额外截图；只有用户明确要求截图、或用户要求查看页面实际效果时才另截图查看。封面、过渡页、结束页天然留白多，容易触发 `visual-vlm` 误报，这三类页面省略 `--visual`，只做布局检查。

**stdout**（成功）：

```json
{ "ok": true, "file": "/abs/path.pptx", "page_index": 0, "slide_count": 1, "diagnostics": [] }
```

**diagnostics 条目**：

| 来源 | ruleId | severity | 说明 |
|---|---|---|---|
| 布局 | `no-overflow` / `zero-size-text` / `text-slot-overflow` / `component-overlap` / `child-containment` / `zero-position` | error / warning | 页面布局问题，`slide_index` 为 DSL 内页序号加上 `--page-index`。`text-slot-overflow`：文字实测高度超出固定尺寸的文本框 |
| 模板残留 | `template-text-residue` | warning | 有来源页时，列出与来源页文字完全相同的文本框（可能是漏改的占位文字），不影响 `ok` |
| 视觉 | `visual-vlm` | error | 过度留白，message 带 `reasonCode`、bbox（0-1000 归一化坐标，左上角为 `[0,0]`）与置信度，`slide_index` 等于 `--page-index` |

有来源页时输出额外带 `baselined`（按规则统计被豁免的违规数）与 `baseline: { source, auto }`。

输出超过 50KB 或 2000 行时，必须传 `--full-output <path>`；否则命令返回 `ok:false`，提示重跑。传了路径后，完整 JSON 会写入该路径，stdout 仍返回合法 JSON，但 `diagnostics` 会替换为 `diagnostics_preview`（最多 3 条）和 `output_summary`（总数、按规则计数、截断原因）。预览不是完整诊断，逐条处理时读取 `output_summary.full_output_path`。

**stdout**（有 error，退出码 1）：

```json
{ "ok": false, "file": "...", "page_index": 0, "slide_count": 1, "diagnostics": [{ "ruleId": "...", "severity": "error", "message": "...", "slide_index": 0 }] }
```

只要存在 `severity: "error"` 的诊断，`ok` 即为 false 且退出码为 1；只有 warning 时仍算通过。

**示例**：

```bash
# 只做布局检查
slidep lint output.pptx --dsl-file slides/01.slide

# 已写入第 3 页（0-based 2）后追加视觉留白检查
slidep lint output.pptx --dsl-file slides/03.slide --page-index 2 --visual

slidep lint output.pptx --dsl '<Slide>...</Slide>'
```

---

## slidep upsert-dsl

向 PPTX 插入或替换 DSL 页。

```bash
slidep upsert-dsl <file> [options]
```

| 参数/选项 | 说明 |
|-----------|------|
| `<file>` | 目标 PPTX 文件路径（必填） |
| `--dsl <string>` | 内联 DSL 字符串（与 `--dsl-file` 互斥） |
| `--dsl-file <path>` | 从文件读取 DSL（与 `--dsl` 互斥） |
| `--page-index <n>` | 0-based 页码，指定则替换该页；`-1` 或省略则追加到末尾。显式越界（≥ 当前页数）会报错，不会静默追加 |
| `--project-dir <dir>` | DSL 里 `assets/...` 的解析根（默认 PPTX 所在目录） |
| `--theme <path>` | 模板 `theme.json`，写入时设置整稿主题（整稿只需一次） |
| `--strict-resources` | 有图片/图标加载失败时返回 `ok:false`、退出码 1（页面已写入但不完整）；默认只在 `failures` 里列出 |
| `--base-url <url>` | editor_sdk base URL（默认 `$TENCENT_DOCS_LOCAL_MCP` 或 `http://localhost:39099`） |
| `--timeout <ms>` | HTTP 超时毫秒数（默认 120000） |

**示例**：

```bash
slidep upsert-dsl output.pptx --dsl-file slides/01.slide
slidep upsert-dsl output.pptx --dsl-file slides/01.slide --page-index 0
```

**stdout**（成功）：

```json
{ "ok": true, "newPageId": "...", "revisionId": "...", "failures": [], "slide_count": 3 }
```

`slide_count` 是写入后的实际页数，顺序追加时应等于已写入的页数。

---

## slidep inspect

将 PPT/PPTX 转成 Markdown，供理解和问答流程使用。解析过程不调用模型、不修改源文件。

```bash
slidep inspect <file> --out <path>
```

| 参数/选项 | 说明 |
|-----------|------|
| `<file>` | 本地 `.ppt` / `.pptx` 文件路径（必填） |
| `--out <path>` | 必填。指定尚不存在的 `.md` 文件，或指定新建/空目录；目录模式默认写入 `slides.md` |
| `--base-url <url>` | editor_sdk base URL（默认 `$TENCENT_DOCS_LOCAL_MCP` 或 `http://localhost:39099`） |
| `--timeout <ms>` | HTTP 超时毫秒数（默认 120000） |

行为要点：

- 成功时 stdout 为空；调用方读取 `--out` 指定的 Markdown 文件。
- `### 结构` 只写确定的关系：图表/表格上的标注、带起止引用的连接线、源文件中的“标题 + 正文”组。
- 线、箭头、自由形状、阶段色块等无法可靠解释的结构不写成关系；无法从文件结构确认时按信息不足处理。
- `.md` 目标已存在或输出目录非空时直接报错，不会覆盖或删除已有文件；需要重新生成时换一个 `--out`。

**示例**：

```bash
slidep inspect input.pptx --out ./input-review.md
slidep inspect input.pptx --out ./input-inspect
```
