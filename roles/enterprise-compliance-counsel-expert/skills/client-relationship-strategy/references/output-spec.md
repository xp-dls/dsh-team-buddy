# 输出规格 (Output Specification)

## §1 产物总览

### 1.1 输出格式

- **唯一格式**：HTML（自包含，内联style，复制即用，打印优先，`<!DOCTYPE html>` 完整结构）
- **严禁**输出 Markdown、DOCX 或其他格式——HTML 可直接浏览器打印为 PDF
- **格式严肃度**：C-Professional 客户级（对标 McKinsey/BCG 顶级咨询报告），允许表格/卡片/进度条/色条/圆角/阴影/渐变
- **排版规范**：详见 `references/html-format-spec.md`（CSS变量/字体系统/页面布局/组件规格/打印兼容性/模板路由）

### 1.2 各模式产出差异

| 模式 | 产物结构 | 预计阅读时间 | 产出SKU | HTML模板 |
|------|---------|------------|---------|---------|
| Mode 0 | 关系温度矩阵表格 + 觉醒引导 | 30秒 | 快速扫描卡片 | card-mode0.html |
| Mode B | 事件触发背景 + 1-2项行动卡片 + 参考话术 + 避坑提醒 + 下次引导 | 1分钟 | 即时互动建议卡片 | card-modeb.html |
| Mode C v1 | 封面 + 7模块 + 3附录 | 5-8分钟 | 首次关系经营方案（5-8页） | report-v1.html |
| Mode C vN | 封面 + 3迭代模块 + 7模块 + 3附录 | 5-8分钟 | 迭代关系经营方案（6-9页） | report-vn.html |
| Mode A (1-5客户) | 每客户简化卡片 + 跨客户对比 | 5-10分钟 | 批量健康报告（3-5页） | report-modea.html |
| Mode A (6+客户) | 健康矩阵总表 + 低温展开 | 3-5分钟 | 批量健康速报（2-4页） | report-modea.html |

---

## §2 完整方案结构（Mode C v1 首次）

**输出格式**：自包含 HTML 文档，使用模板 `templates/html/report-v1.html`。
**严禁**使用 Markdown 格式（`#` `##` `**` `━━━` 等）——所有排版由 HTML 模板中的内联 style 控制。

### 2.0 整体结构（10个板块，按HTML模板顺序）

| 板块 | 内容要求 | 对应HTML组件 |
|------|---------|-------------|
| 封面页 | 深藏蓝渐变背景 + 密级徽章 + 3指标卡（温度/亲密度/风险数）+ 方案ID + 日期 + 底部免责声明 | html-format-spec.md §5.1 封面页 |
| 一、客户画像 | 3子节：1.1基础画像表 + 1.2偏好画像表（🔍待验证标注）+ 1.3亲密度A1-A5分级含升级路径 | html-format-spec.md §5.2 模块节标题 |
| 二、关系诊断 | 3子节：2.1温度计（渐变进度条+因素列表）+ 2.2风险信号卡（3色左边框）+ 2.3四维度1-10薄弱点评分表 | html-format-spec.md §5.3/5.4 |
| 三、互动策略 | 4子节：3.1策略总纲表 + 3.2推荐方式卡（P0金框/P1深蓝框/P2灰框/P3无框+适配度徽章）+ 3.3未推荐方法说明（如有）+ 3.4本周期经营主题（金框高亮："主题标题"+主题详情） | html-format-spec.md §5.5 |
| 四、30天行动清单 | 3子节：4.1行动日历表（深蓝表头+隔行条纹+今日高亮）+ 4.2关键行动详解（P0/P1展开：参考话术+预期反应+无回复处理）+ 4.3素材库（如检索成功：含来源/日期/时效性标记🔥⏰📅）| html-format-spec.md §5.6/5.7 |
| 五、避坑清单 | 2子节：5.1客户专属避坑表（#/禁止行为/原因/替代方案）+ 5.2通用执业边界（红边框警告框：5条底线） | — |
| 六、偏好观察清单 | 观察项表格（#/观察项/观察方法/验证信号）+ 🔍待验证标注 + 30秒更新提示 | — |
| 七、下次运行指引 | 复查时间表（单行3列）+ 日历导入指引框 + 舒适区发展路线图框 | html-format-spec.md §5.9 页脚 |
| 附录A | 互动行动记录表（深蓝表头6列+连续多行）+ 法律属性红边框警告 + 评级说明A/B/C | html-format-spec.md §5.8 |
| 附录B | 偏好观察记录表（4列表格）+ 新发现虚线框区域 | html-format-spec.md §5.8 |
| 附录C | 下次运行准备清单（4项CSS圆角复选框）+ 下次运行时间金框 | html-format-spec.md §5.8 |

### 2.1 内容生成原则（各板块公用）

- **表格**：LLM生成完整的 `<table>` HTML片段（含内联style），注入占位符 `{{BASE_PROFILE_TABLE}}` 等
- **风险信号卡片**：每个风险信号渲染为独立 `<div>` 卡片（左边框色=严重度色+背景色），注入 `{{RISK_SIGNAL_CARDS}}`
- **推荐方式卡片**：按P0→P3优先级排序，每个卡片含适配度徽章（CSS圆角 span），注入 `{{METHOD_CARDS}}`
- **参考话术**：金框引用块（`border-left: 3px solid #C59B27`）+ "为什么这样说"理由 + "💡 请按你的风格调整"提示
- **行动记录表行**：每行含深蓝背景复选框 + A/B/C 反应评级列，注入 `{{ACTION_RECORD_ROWS}}`
- **页脚**：每页底部统一格式 "技能名 v1.3.1 | {{PLAN_ID}} | — 第 X 页 —"

### 2.2 降级处理

| 条件 | HTML条件块 | 效果 |
|------|-----------|------|
| DEGRADED-L1 | `<!-- IF: IS_DEGRADED -->` | 底部输出琥珀色降级原因条 |
| DEGRADED-L2 | — | 仅输出C（客户名+类型）+ G（温度+1行动+下次指引），其余块跳过 |
| 素材库为空 | `<!-- IF: NO_MATERIALS -->` | 显示灰框 "⚠️ 未能获取客户公开信息" |
| 素材库有数据 | `<!-- IF: HAS_MATERIALS -->` | 显示4.3节完整素材卡 |

---

## §3 完整方案结构（Mode C vN 后续）

**输出格式**：自包含 HTML 文档，使用模板 `templates/html/report-vn.html`。
**严禁**使用 Markdown 格式——所有排版由 HTML 模板中的内联 style 控制。

vN方案在v1的10个板块之前，新增迭代追溯板块（共13个板块，~235行HTML模板）。整体结构按HTML模板顺序：

| 板块 | 内容要求 | 对应HTML组件 |
|------|---------|-------------|
| 封面页 | 与v1相同 + 累计迭代次数 + 上期方案ID + 温度/亲密度/风险趋势箭头(↑→↓) | html-format-spec.md §5.1 |
| 〇、上期执行回溯（vN新增） | 3子节：行动完成情况表（计划行动/完成状态/客户反应/效果评估）+ 偏好验证结果对照表 + 关键发现列表 | 金色圆圈编号"←" |
| 关系温度趋势（vN新增） | 双温度计对比（vN-1 vs vN色条并排）+ 趋势箭头方向（↑↑/↑→/↓↓）+ 亲密度进展表 + 风险信号变化表（消除/新增/持续三分类） | html-format-spec.md §5.3 双列变体 |
| 策略迭代（vN新增） | 4子节：策略调整对照表 + 经营主题升级（上期/本期双卡片对比）+ 下期新增尝试表 + 舒适区进展（vN-1→vN位置+下阶段目标） | 双卡片对比布局（灰色/金色） |
| 一~七、附录A/B/C | 与v1 §2.0 板块相同（见上表），客户画像标注"(更新)" | 与v1相同 |

### 3.1 vN迭代特有规则

- **上期方案ID缺失**：封面元信息中 `{{PREV_PLAN_ID}}` 显示为 "—"，温度趋势仅显示本期值（无对比）
- **上期记录表缺失**：上期执行回溯板块降级为 "⚠️ 未获取上期行动记录，回溯数据不可用"，策略迭代板块仅展示本期（无"上期"列）
- **无互动历史但标记为vN**：退化为v1级别（隐藏〇 + 趋势 + 迭代三个板块），通过 `<!-- IF: NO_PREV_RECORD -->` 条件块控制

---

## §4 Mode 0 产出结构

**输出格式**：自包含 HTML 文档，使用模板 `templates/html/card-mode0.html`（单页，~106行）。
**严禁**使用 Markdown 表格或 `>` 引用块——所有排版由 HTML 模板内联 style 控制。

### 4.1 板块结构（按HTML模板顺序）

| 板块 | 内容要求 | HTML组件 |
|------|---------|---------|
| 顶部Header Bar | 深藏蓝全宽条：左侧"MODE 0 · 快速扫描"+标题"客户关系温度矩阵"，右侧日期 | 内联style，深蓝背景 |
| 温度矩阵表格 | 6列表格（#/客户/关系温度/风险信号/上次互动/建议），深蓝表头+每客户一行 | 温度列：CSS渐变进度条（宽度=温度×10%） |
| 温度图例 | 3个色块说明（红=低温0-4/琥珀=中温5-6/绿=高温7-10），横向排列 | 内联色块 span |
| 觉醒引导框 | 条件块：低温客户存在→金框高亮建议（列出最低温客户+建议运行Mode C）；全部健康→绿框"✅ 所有客户健康" | html-format-spec.md §5.10 |
| 下次运行指引 | 灰底框：复查时间 + "深度诊断：'诊断 [客户名]'" | — |
| 页脚 | 技能名 v1.3.1 + "快速扫描" + 页码 | html-format-spec.md §5.9 |

### 4.2 关键渲染规则

- **温度列**：不使用 🔴🟡🟢 emoji，改用 CSS 背景色块：`<span style="display:inline-block;width:{{TEMP_BAR_PCT}}%;height:8px;background:linear-gradient(...);border-radius:4px;"></span>` + 数字
- **风险信号列**：使用 CSS badge：`<span style="display:inline-block;padding:2px 8px;border-radius:12px;background:{{RISK_BG}};color:{{RISK_TEXT}};font-size:8pt;">{{RISK_SIGNAL}}</span>`
- **觉醒引导框**：`background:#FFFDF5; border-left:4px solid #C59B27; padding:16px 20px;`

---

## §5 Mode B 产出结构

**输出格式**：自包含 HTML 文档，使用模板 `templates/html/card-modeb.html`（单页，~109行）。
**严禁**使用 Markdown 格式——所有排版由 HTML 模板内联 style 控制。

### 5.1 板块结构（按HTML模板顺序）

| 板块 | 内容要求 | HTML组件 |
|------|---------|---------|
| 顶部Header Bar | 深藏蓝全宽条：左侧"MODE B · 事件触发"+标题"即时互动建议"，右侧日期+客户名 | 内联style，深蓝背景 |
| 触发事件背景 | 灰底圆角框：标题"触发事件" + 事件描述正文 | `background:#F7FAFC; border-radius:6px;` |
| 建议行动卡片（1-2条） | 循环块 `<!-- REPEAT: ACTION -->`：每条=白色卡片（左边框4px按优先级着色）+ 标题+适配度徽章 + 方式/时机属性行 + 参考话术引用块（金框：话术+"为什么这样说"+"💡 请按风格调整"） | html-format-spec.md §5.5/5.7 |
| 避坑提醒 | 红边框卡片：`border:2px solid #C53030; background:#FFF5F5;` + 禁止行为列表（列表项使用HTML `<p>` 含 `❌ `前缀） | — |
| 下次引导 | 金框高亮：建议运行Mode C完整诊断 + 30天后复查指引 | html-format-spec.md §5.10 |
| 页脚 | 技能名 v1.3.1 + "Mode B 即时建议" + 页码 | html-format-spec.md §5.9 |

### 5.2 关键渲染规则

- **适配度徽章**：CSS圆角span —— 🟢高 = `background:#F0FFF4; color:#38A169;` / 🟡中 = `background:#FFFFF0; color:#D69E2E;` / 🔴低 = `background:#FFF5F5; color:#C53030;`
- **话术引用块**：`background:#F7FAFC; border-left:3px solid #C59B27; padding:12px 16px;`
- **避坑列表**：使用HTML `<p>` 标签（不用 `<ul>`），每项前缀 `❌ `

---

## §6 Mode A 多客户产出结构

**输出格式**：自包含 HTML 文档，使用模板 `templates/html/report-modea.html`（单页，~136行）。
**严禁**使用 Markdown 格式——所有排版由 HTML 模板内联 style 控制。

### 6.1 模式判定与分支

| 客户数 | HTML条件块 | 板块结构 |
|--------|-----------|---------|
| 1-5客户 | `<!-- IF: CLIENT_COUNT_LTE_5 -->` | 每客户简化卡片 + 末尾跨客户对比分析 |
| 6+客户 | `<!-- IF: CLIENT_COUNT_GTE_6 -->` | 健康矩阵总表 + 仅温度 <5 客户展开简化方案 |

### 6.2 1-5客户模式

| 板块 | 内容要求 | HTML组件 |
|------|---------|---------|
| 顶部Header Bar | 深藏蓝："MODE A · 定期经营" + "客户关系健康报告" + 日期+客户数 | 内联style，深蓝背景 |
| 客户健康概览 | 循环块 `<!-- REPEAT: CLIENT -->`：每客户=圆角卡片（Header按温度着色：红/琥珀/绿渐变）+ 温度进度条（CSS渐变）+ 风险badge（CSS圆角span）+ 1-2项行动建议（HTML `<p>` 列表）+ 下次复查指引 | 卡片内联style |
| 跨客户对比分析 | 占位符 `{{CROSS_CLIENT_COMPARISON}}`：温度最高-最低对比 + 共性风险 + 共性薄弱点 | — |
| 下次运行建议 | 灰底框：复查周期（每季度）+ 运行方式 | — |
| 页脚 | 技能名 v1.3.1 + "Mode A 健康报告" + 页码 | html-format-spec.md §5.9 |

### 6.3 6+客户模式

| 板块 | 内容要求 | HTML组件 |
|------|---------|---------|
| 关系健康矩阵 | 7列表格（#/客户/温度/趋势/风险/优先级/建议动作），深蓝表头+每客户一行 | 温度列：CSS渐变进度条；趋势列：↑→↓箭头；优先级列：P0红/P1琥珀/P2灰badge |
| 重点关注客户 | 红色标题"重点关注客户（温度 < 5）"，每个低温度客户展开简化卡片（同1-5模式） | 客户卡片组件同上 |

### 6.4 关键渲染规则

- **客户卡片Header着色**：温度≥7=绿底渐变、5-6=琥珀底渐变、0-4=红底渐变
- **风险badge**：CSS圆角span，红色底白字/琥珀底白字/绿底白字
- **温度进度条**：同 §4.2 渲染规则

---

## §7 适配度标注规范

在HTML输出中，适配度使用CSS圆角badge替代纯emoji：

| 等级 | 阈值 | CSS badge样式 | 示例HTML |
|------|------|-------------|---------|
| 高适配 | ≥0.5 | `background:#F0FFF4; color:#38A169; border:1px solid #38A169;` | `<span style="display:inline-block;padding:2px 10px;border-radius:12px;font-size:8pt;font-weight:700;background:#F0FFF4;color:#38A169;border:1px solid #38A169;">适配度：高</span>` |
| 中适配 | 0.3~0.49 | `background:#FFFFF0; color:#D69E2E; border:1px solid #D69E2E;` | `<span style="...background:#FFFFF0;color:#D69E2E;border:1px solid #D69E2E;">适配度：中</span>` |
| 低适配 | <0.3 | `background:#FFF5F5; color:#C53030; border:1px solid #C53030;` | `<span style="...background:#FFF5F5;color:#C53030;border:1px solid #C53030;">适配度：低</span>` |

处理逻辑：
- 高适配（≥0.5）：直接纳入行动清单
- 中适配（0.3~0.49）：纳入但必须提供替代方案（替代A/B/C三级）
- 低适配（<0.3）：排除，列入"未推荐方法说明"（如有）

---

## §8 话术变体规范

话术在HTML中渲染为金框引用块（`border-left: 3px solid #C59B27; background:#F7FAFC;`），不使用Markdown `>` 引用。

### 8.1 HTML话术块结构

```
<div style="background:#F7FAFC;border-left:3px solid #C59B27;padding:12px 16px;border-radius:0 6px 6px 0;">
  <p style="font-size:10pt;font-weight:700;color:#C59B27;margin:0 0 6px 0;">参考话术（写作型）</p>
  <p style="font-size:11pt;color:#2D3748;margin:0 0 8px 0;line-height:1.7;">"[话术正文]"</p>
  <p style="font-size:10pt;color:#718096;margin:0;font-style:italic;">为什么这样说：[理由]</p>
  <p style="font-size:9pt;color:#94A3B8;margin:6px 0 0 0;">💡 请按你的风格调整</p>
</div>
```

### 8.2 变体类型

同一行动项根据律师输出偏好，话术标签不同：

- **写作型律师话术**：标签 = "参考话术（写作型）"，正文为可复制发送的完整文字
- **口头型律师话术**：标签 = "参考话术（口头型）"，正文为口语化表达 + [语气建议] 标注

**严禁**使用 Markdown `>` 块引用（`> "[话术]"`）渲染话术。

---

## §9 视觉元素规范（v1.0.0 旧版Markdown规范，v1.1.1起已被HTML组件替代）

旧版Markdown视觉元素已全部升级为HTML CSS组件，详见 `references/html-format-spec.md` §5视觉组件设计规格：

| 旧版Markdown元素 | 新版HTML组件 | 说明 |
|-----------------|-------------|------|
| ▮▮▮▯▯▯ 字符温度计 | CSS渐变进度条 | `linear-gradient(to right, #C53030, #D69E2E, #38A169)` |
| 🔴🟡🟢 emoji标记 | CSS色条 + 徽章 | 左边框4px + 对应底色卡片 |
| ⚠️ 风险标记 | 红边框警告卡片 | `border: 2px solid #C53030` |
| □/☑ 复选框 | CSS圆角复选框 | `border: 2px solid #0A1628; border-radius: 3px` |
| 🔥⏰📅 时效标记 | CSS标签徽章 | 内联圆角 `border-radius: 12px` |

### §9.1 HTML视觉组件索引

| 组件 | 规格章节 | 用途 |
|------|---------|------|
| 封面页 | html-format-spec.md §5.1 | 全版式渐变，3指标卡片，模式C v1/vN |
| 模块节标题 | html-format-spec.md §5.2 | 左侧4px色条+圆圈编号 |
| 关系温度计 | html-format-spec.md §5.3 | CSS渐变进度条 |
| 风险信号卡片 | html-format-spec.md §5.4 | 3色左边框卡片 |
| 推荐方式卡片 | html-format-spec.md §5.5 | P0-P3优先级分级卡片 |
| 行动日历表 | html-format-spec.md §5.6 | 深蓝表头+隔行条纹+今日高亮 |
| 参考话术引用块 | html-format-spec.md §5.7 | 金色左边框+斜体说明 |
| 行动记录表 | html-format-spec.md §5.8 | 极简复选框+法律属性警告 |
| 页脚 | html-format-spec.md §5.9 | 方案ID+页码CSS counter |
| 觉醒引导框 | html-format-spec.md §5.10 | 金色高亮引导框 |

## §10 HTML输出规格索引

### 10.1 模板路由规则

| 条件 | 模板文件 |
|------|---------|
| mode = "0" | `templates/html/card-mode0.html` |
| mode = "B" | `templates/html/card-modeb.html` |
| mode = "C" + is_initial = true | `templates/html/report-v1.html` |
| mode = "C" + is_initial = false | `templates/html/report-vn.html` |
| mode = "A" | `templates/html/report-modea.html` |

### 10.2 占位符格式

- 占位符：`{{PLACEHOLDER_NAME}}`（全大写+下划线）
- 条件块：`<!-- IF: CONDITION -->` ... `<!-- ENDIF: CONDITION -->`
- 循环块：`<!-- REPEAT: ITEM -->` ... `<!-- ENDREPEAT: ITEM -->`

### 10.3 样式策略

- 95% 排版样式使用内联 `style="..."`（自包含，复制即用）
- 仅 `@page` / `@media print` / CSS `counter` 保留在 `<style>` 块中
- 不使用CSS类选择器承载排版样式
