# HTML 排版格式规范 (HTML Format Specification)

## 目录

- [§1 设计哲学](#1)
- [§2 配色体系](#2)
- [§3 字体系统](#3)
- [§4 页面布局](#4)
- [§5 视觉组件设计规格](#5)
- [§6 HTML模板架构](#6)
- [§7 打印兼容性](#7)
- [§8 代码编写约定](#8)
- [§9 模板路由规则](#9)

---

## <a id="1"></a>§1 设计哲学

**信任感优先**。律师在阅读自己的客户策略方案时，视觉上需要感受到：

- **专业性**：不是"AI随便生成的"，而是"可以打印出来放在案头当做系统工具"的
- **可读性**：信息密度高但不拥挤，30秒内定位关键信号
- **可执行性**：行动项视觉突出（金色点缀），行动记录表极简（复选框式，10秒记录）

**格式严肃度**：C-Professional（客户级），介于F-Strict（法院级）和I-Practical（内部级）之间。

拒绝花哨装饰——深藏蓝 + 白色主调 + 金色点缀，与 lawyer-niche-discovery 模板保持家族一致性。

---

## <a id="2"></a>§2 配色体系

| 变量 | 色值 | 用途 |
|------|------|------|
| `--color-primary` | `#0A1628` | 一级标题/封面渐变主体 |
| `--color-secondary` | `#1A365D` | 二级标题/节号圆圈 |
| `--color-accent` | `#C59B27` | P0优先级/关键行动/金色分割线 |
| `--color-risk-high` | `#C53030` | 高风险信号/沉睡风险 |
| `--color-risk-mid` | `#D69E2E` | 中等风险信号 |
| `--color-risk-low` | `#38A169` | 健康信号/低风险 |
| `--color-bg` | `#FFFFFF` | 主背景 |
| `--color-bg-alt` | `#F7FAFC` | 隔行条纹/卡片背景 |
| `--color-bg-highlight` | `#FFFDF5` | 金色高亮框（经营主题/优先行动） |
| `--color-border` | `#E2E8F0` | 边框/分隔线 |
| `--color-text` | `#2D3748` | 正文 |
| `--color-text-muted` | `#718096` | 次要文字/标签 |
| `--color-text-heading` | `#1A202C` | 标题文字 |

### 风险色语义

| 颜色 | 色值 | 含义 | 适用场景 |
|------|------|------|---------|
| 红 | `#C53030` | 高风险/危险/禁止 | 高风险信号卡左边框、禁止行为标记、硬拒绝警告 |
| 琥珀 | `#D69E2E` | 中等风险/警告 | 中风险信号卡左边框、适配度中标记 |
| 绿 | `#38A169` | 健康/低风险/推荐 | 低风险信号卡左边框、健康信号、适配度高标记 |

### 优先级色语义

| 颜色 | 色值 | 含义 | 适用场景 |
|------|------|------|---------|
| 金 | `#C59B27` | P0最优先/关键行动 | P0行动卡左边框、经营主题高亮框 |
| 深蓝 | `#1A365D` | P1高优先 | P1行动卡左边框 |
| 灰 | `#718096` | P2中优先 | P2行动卡左边框 |

---

## <a id="3"></a>§3 字体系统

| 用途 | 字号 | 字重 | 字体降级链 |
|------|------|------|-----------|
| 封面主标题 | 28pt | 700 | `'PingFang SC','Microsoft YaHei','SimHei',sans-serif` |
| 一级标题（模块） | 18pt | 700 | 同标题链 |
| 二级标题（子节） | 13pt | 700 | 同标题链 |
| 正文 | 11pt | 400 | `'PingFang SC','Microsoft YaHei','SimSun',serif` |
| 表格内容 | 10pt | 400 | 同正文字体链 |
| 标签/徽章 | 9pt | 600 | 同正文字体链 |
| 页脚 | 8.5pt | 400 | 同正文字体链 |
| 代码/ID/方案编号 | 10pt | 400 | `'SF Mono','Consolas','Courier New',monospace` |

---

## <a id="4"></a>§4 页面布局

| 参数 | 值 | 说明 |
|------|-----|------|
| 纸张 | A4 纵向 | `@page { size: A4 portrait; }` |
| 上边距 | 25mm | C-Professional 默认 |
| 下边距 | 25mm | C-Professional 默认 |
| 左边距 | 20mm | C-Professional 默认 |
| 右边距 | 20mm | C-Professional 默认 |
| 正文行距 | 1.8 | 舒适阅读 |
| 表格行距 | 1.5 | 紧凑信息 |

### 屏幕显示

- 居中卡片：`max-width: 210mm; margin: 1em auto; box-shadow: 0 2px 20px rgba(10,22,40,0.12);`
- 背景：`#E8ECF1`

---

## <a id="5"></a>§5 视觉组件设计规格

### 5.1 封面页

仅在 Mode C v1 / vN 完整方案中使用，独立一页（`page-break-after: always`）。

- 深藏蓝→藏蓝渐变背景：`linear-gradient(160deg, #0A1628 0%, #1A365D 40%, #3B82A0 100%)`
- 密级徽章：金色边框 `1.5pt solid rgba(197,155,39,0.7)`，文字 `#C59B27`
- 3个关键指标卡片：半透明白底 `rgba(255,255,255,0.1)` + 金色数字 24pt
- 金色分割线：60px宽，`linear-gradient(to right, #C59B27, rgba(197,155,39,0.3))`
- 几何装饰：右上和左下各一个半透明圆形光斑

### 5.2 模块节标题

每个模块（一至七）使用统一的节标题组件：

- 左侧 4px 深藏蓝竖条（`#0A1628`）+ 右侧标题文字 18pt 粗体
- 模块编号使用实心圆圈数字：背景 `#0A1628`，白色文字，28px 直径

### 5.3 关系温度计（2.1节核心组件）

- 外层容器：`border-radius: 12px; height: 24px; background: #E2E8F0;`
- 填充层：`background: linear-gradient(to right, #C53030 0%, #D69E2E 40%, #38A169 100%);`
- 宽度百分比 = 温度值 × 10%
- 右侧标注 "{TEMP}/10"
- 下方 + 正向因素（绿色）/ - 负向因素（红色）

### 5.4 风险信号卡片（2.2节）

每个风险信号渲染为带左边框的卡片：

| 严重度 | 左边框色 | 背景色 |
|--------|---------|--------|
| 🔴 高 | `#C53030` | `#FFF5F5` |
| 🟡 中 | `#D69E2E` | `#FFFFF0` |
| 🟢 低 | `#38A169` | `#F0FFF4` |

卡片内容：信号名称 + 严重度徽章 + 说明 + 建议。

### 5.5 推荐方式卡片（3.2节，P0-P3优先级）

| 优先级 | 左边框 | 背景色 |
|--------|--------|--------|
| P0 | `4px solid #C59B27` 金色 | `#FFFDF5` |
| P1 | `4px solid #1A365D` 深蓝 | `#F0F5FA` |
| P2 | `3px solid #718096` 灰色 | `#FFFFFF` |
| P3 | 无特殊边框 | `#FFFFFF` |

适配度标签：🟢高（绿色圆角徽章 `#38A169`）/ 🟡中（琥珀圆角徽章 `#D69E2E`）/ 🔴低（红色圆角徽章 `#C53030`）。

### 5.6 30天行动日历表（4.1节）

- 表头行：深藏蓝背景 `#0A1628` + 白色文字
- 偶数行：浅灰背景 `#F7FAFC`
- 今日日期行：金色背景 `#FFFDF5` + 左侧金色色条
- P0行动行：左侧金色小圆点

### 5.7 参考话术引用块

- 浅灰背景 + 左边 3px 金色竖条 `#C59B27`
- 话术正文 11pt
- "为什么这样说" 部分 10pt 斜体灰色 `#718096`
- 底部"💡 请按你的风格调整"提示

### 5.8 行动记录表（附录A/B/C）

设计原则：极简，10秒记录，复选框式。

- 附录A：`border: 2px solid #C53030` 法律属性警告框 + 宽行距表格，行间留白便于手写
- 附录B：偏好维度复选框（□沟通风格 □务实 □细致 □正式 □随意）+ 新发现区域
- 附录C：复选框清单 + 下次运行时间

### 5.9 页脚

每页底部（通过 `position: fixed` 底部条实现）：

- 左侧：技能名称 + 版本号（9pt 灰色）
- 中间：方案ID
- 右侧：页码（CSS counter）
- 底部分隔线：`1px solid #E2E8F0`

### 5.10 觉醒引导框（Mode 0 / Mode B）

- 金色高亮背景 `#FFFDF5`
- 左侧 4px 金色边框 `#C59B27`
- 引导语 11pt 正文颜色

---

## <a id="6"></a>§6 HTML模板架构

```
release/templates/html/
├── report-v1.html          # Mode C v1 完整方案模板（7模块+3附录+封面）
├── report-vn.html          # Mode C vN 迭代方案模板（10模块+3附录+封面）
├── card-mode0.html         # Mode 0 快速扫描卡片模板
├── card-modeb.html         # Mode B 即时建议卡片模板
├── report-modea.html       # Mode A 多客户报告模板
└── components/
    └── shared-styles.css.html  # 共享样式片段（CSS变量/字体/布局变量，内联注入用）
```

### 模板选择路由

| 条件 | 模板 |
|------|------|
| mode = "0" | `card-mode0.html` |
| mode = "B" | `card-modeb.html` |
| mode = "C" + is_initial = true | `report-v1.html` |
| mode = "C" + is_initial = false | `report-vn.html` |
| mode = "A" | `report-modea.html` |

---

## <a id="7"></a>§7 打印兼容性

- `@media print` 中强制打印背景色：`-webkit-print-color-adjust: exact !important;`
- `page-break-inside: avoid` 应用于风险信号卡片、关键行动详解块、表格行
- `page-break-after: avoid` 应用于模块节标题（不与后续内容分离）
- 屏幕专属元素使用 `class="screen-only"` 在 `@media print` 中隐藏
- 封面独立一页：`page-break-after: always`
- 屏幕：居中卡片（`max-width: 210mm; margin: 1em auto; box-shadow`）on 浅灰背景 `#E8ECF1`

---

## <a id="8"></a>§8 代码编写约定

### 样式书写

- **所有排版样式使用内联 `style="..."`** 直接写在 HTML 元素上（占 95%）
- 仅 `@page`、`@media` 打印规则、CSS `counter` 保留在 `<style>` 块中
- 不使用 CSS 类选择器承载排版样式

### 占位符

- 格式：`{{PLACEHOLDER_NAME}}`（全大写+下划线）
- 条件块标记：`<!-- IF: CONDITION -->` ... `<!-- ENDIF: CONDITION -->`
- 循环块标记：`<!-- REPEAT: ITEM -->` ... `<!-- ENDREPEAT: ITEM -->`

### 注释

- 模块分隔：`<!-- ===== 模块名称 ===== -->`
- 子节分隔：`<!-- ---- 子节名称 ---- -->`

### LLM 生成指令

1. 按模板路由规则选择对应 HTML 模板
2. 将 Phase 1-6 的计算结果注入占位符
3. 处理条件块（素材库为空→跳过4.3节；DEGRADED-L1→标注降级原因；无互动历史→隐藏趋势对比模块）
4. 输出完整 `<!DOCTYPE html>` 结构

---

## <a id="9"></a>§9 模板路由规则

### Phase 7 模板路由逻辑

```
IF mode == "0":
    template = "card-mode0.html"
ELIF mode == "B":
    template = "card-modeb.html"
ELIF mode == "C":
    IF is_initial:
        template = "report-v1.html"
    ELSE:
        template = "report-vn.html"
ELIF mode == "A":
    template = "report-modea.html"
```

### 占位符注入来源

| Phase | 产出数据 | 注入占位符组 |
|-------|---------|------------|
| P1 | 模式识别、客户名称、方案ID | `{{PLAN_ID}}`, `{{CLIENT_NAME}}`, `{{DATE}}`, `{{MODE}}` |
| P2 | 客户画像、亲密度 | `{{BASE_PROFILE_TABLE}}`, `{{PREF_PROFILE_TABLE}}`, `{{INTIMACY_INFO}}` |
| P3 | 温度、风险信号、薄弱点 | `{{TEMP_VALUE}}`, `{{TEMP_BAR_PCT}}`, `{{RISK_CARDS}}`, `{{WEAKNESS_TABLE}}` |
| P4 | 策略总纲、推荐方式、经营主题 | `{{STRATEGY_TABLE}}`, `{{METHOD_CARDS}}`, `{{THEME_BLOCK}}` |
| P5 | 30天行动日历、素材库、话术 | `{{ACTION_CALENDAR}}`, `{{KEY_ACTIONS}}`, `{{MATERIALS}}`, `{{SCRIPT_BLOCKS}}` |
| P6 | 避坑清单、执业边界 | `{{AVOID_TABLE}}`, `{{ETHICS_LIST}}` |

### 条件块处理规则

| 条件 | 处理 |
|------|------|
| 素材库为空 | 跳过 4.3 节整个块 |
| DEGRADED-L1 | 输出后标注降级原因条 |
| DEGRADED-L2 | 仅输出 C+G 最小骨架 |
| 无互动历史（首次v1） | vN模板中隐藏上期回溯/趋势/迭代模块 |
| Mode A 1-5客户 | 展开每客户简化卡片 |
| Mode A 6+客户 | 仅展开温度<5的客户 |
