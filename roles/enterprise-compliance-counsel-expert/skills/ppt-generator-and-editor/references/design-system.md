# Design System

## Style Recipes

The same design can be rendered in 4 distinct visual styles by adjusting corner radius (`rectRadius`) and spacing. Choose the style recipe that fits the presentation tone.

> **Unit note**: PptxGenJS uses inches. Slide dimensions are 10" x 5.625" (LAYOUT_16x9).

### Style Overview

| Style | Corner Radius | Spacing | Best For |
|-------|--------------|---------|----------|
| **Sharp & Compact** | 0 ~ 0.05" | Tight | Data-dense, tables, professional reports |
| **Soft & Balanced** | 0.08" ~ 0.12" | Moderate | Corporate, business presentations, general use |
| **Rounded & Spacious** | 0.15" ~ 0.25" | Relaxed | Product intros, marketing, creative showcases |
| **Pill & Airy** | 0.3" ~ 0.5" | Open | Brand showcases, launch events, premium presentations |

### Sharp & Compact

**Visual character**: Geometric, high information density, formal and serious.

| Category               | Value (inches) | Notes            |
| ------------------------| ----------------| ------------------|
| Corner radius — small  | 0"             | Full right angle |
| Corner radius — medium | 0.03"          | Micro-rounded    |
| Corner radius — large  | 0.05"          | Slight rounding  |
| Element padding        | 0.1" ~ 0.15"   | Compact          |
| Element gap            | 0.1" ~ 0.2"    | Compact          |
| Page margin            | 0.3"           | Narrow           |
| Block gap              | 0.25" ~ 0.35"  | Compact          |

### Soft & Balanced

**Visual character**: Moderate rounding, comfortable whitespace, professional yet approachable.

| Category | Value (inches) | Notes |
|----------|---------------|-------|
| Corner radius — small | 0.05" | Slight rounding |
| Corner radius — medium | 0.08" | Medium rounding |
| Corner radius — large | 0.12" | Larger rounding |
| Element padding | 0.15" ~ 0.2" | Moderate |
| Element gap | 0.15" ~ 0.25" | Moderate |
| Page margin | 0.4" | Standard |
| Block gap | 0.35" ~ 0.5" | Moderate |

### Rounded & Spacious

**Visual character**: Large corners, generous whitespace, friendly and modern.

| Category               | Value (inches) | Notes               |
| ------------------------| ----------------| ---------------------|
| Corner radius — small  | 0.1"           | Medium rounding     |
| Corner radius — medium | 0.15"          | Large rounding      |
| Corner radius — large  | 0.25"          | Very large rounding |
| Element padding        | 0.2" ~ 0.3"    | Relaxed             |
| Element gap            | 0.25" ~ 0.4"   | Relaxed             |
| Page margin            | 0.5"           | Wide                |
| Block gap              | 0.5" ~ 0.7"    | Relaxed             |

### Pill & Airy

**Visual character**: Full pill-shaped corners, abundant whitespace, light and open feel, strong brand presence.

| Category | Value (inches) | Notes |
|----------|---------------|-------|
| Corner radius — small | 0.2" | Large rounding |
| Corner radius — medium | 0.3" | Pill shape |
| Corner radius — large | 0.5" | Full pill |
| Element padding | 0.25" ~ 0.4" | Open |
| Element gap | 0.3" ~ 0.5" | Open |
| Page margin | 0.6" | Wide |
| Block gap | 0.6" ~ 0.9" | Open |

### Component Style Mapping

| Component | Sharp | Soft | Rounded | Pill |
|-----------|-------|------|---------|------|
| **Button / Tag** | rectRadius: 0 | rectRadius: 0.05 | rectRadius: 0.1 | rectRadius: 0.2 |
| **Card / Container** | rectRadius: 0.03 | rectRadius: 0.1 | rectRadius: 0.2 | rectRadius: 0.3 |
| **Image Container** | rectRadius: 0 | rectRadius: 0.08 | rectRadius: 0.15 | rectRadius: 0.25 |
| **Input Field** | rectRadius: 0 | rectRadius: 0.05 | rectRadius: 0.1 | rectRadius: 0.2 |
| **Badge** | rectRadius: 0.02 | rectRadius: 0.05 | rectRadius: 0.08 | rectRadius: 0.15 |
| **Avatar Frame** | rectRadius: 0 | rectRadius: 0.1 | rectRadius: 0.2 | rectRadius: 0.5 (circle) |

#### PptxGenJS Corner Radius Examples

```javascript
// Sharp style card
slide.addShape("rect", {
  x: 0.5, y: 1, w: 4, h: 2.5,
  fill: { color: "F5F5F5" },
  rectRadius: 0.03
});

// Rounded style card
slide.addShape("rect", {
  x: 0.5, y: 1, w: 4, h: 2.5,
  fill: { color: "F5F5F5" },
  rectRadius: 0.2
});

// Pill style button (height 0.4", rectRadius 0.2" = perfect pill)
slide.addShape("rect", {
  x: 3, y: 4, w: 2, h: 0.4,
  fill: { color: "4A90D9" },
  rectRadius: 0.2
});
```

### Mixing Rules

#### 1. Outer container corner >= inner element corner

```javascript
// Correct: outer > inner
card:   rectRadius: 0.2
button: rectRadius: 0.1

// Wrong: inner > outer → visual overflow effect
card:   rectRadius: 0.1
button: rectRadius: 0.2
```

#### 2. Information density drives spacing

| Zone Type | Recommended Style |
|-----------|------------------|
| Data display zone | Sharp / Soft (compact spacing) |
| Content browsing zone | Rounded / Pill (relaxed spacing) |
| Title zone | Soft / Rounded (moderate spacing) |

#### 3. Corner radius vs element height

| Element Height | Sharp | Soft | Rounded | Pill |
|---------------|-------|------|---------|------|
| Small (< 0.3") | 0" | 0.03" | 0.08" | height/2 |
| Medium (0.3" ~ 0.6") | 0.02" | 0.05" | 0.12" | height/2 |
| Large (0.6" ~ 1.2") | 0.03" | 0.08" | 0.2" | 0.3" |
| Extra large (> 1.2") | 0.05" | 0.12" | 0.25" | 0.4" |

> **Pill tip**: For a perfect pill shape, set `rectRadius = element height / 2`

### Typography Scale (PPT)

| Usage | Size (pt) | Notes |
|-------|-----------|-------|
| Annotations / Sources | 10 ~ 12 | Minimum readable size |
| Body / Description | 14 ~ 16 | Standard body |
| Subtitle | 18 ~ 22 | Secondary heading |
| Title | 28 ~ 36 | Page title |
| Large Title | 44 ~ 60 | Cover / section title |
| Data Callout | 60 ~ 96 | Key number display |

### Spacing Scale (PPT)

Based on 10" x 5.625" slide dimensions:

| Usage | Recommended (inches) |
|-------|---------------------|
| Icon-to-text gap | 0.08" ~ 0.15" |
| List item spacing | 0.15" ~ 0.25" |
| Card inner padding | 0.2" ~ 0.4" |
| Element group gap | 0.3" ~ 0.5" |
| Page safe margin | 0.4" ~ 0.6" |
| Major block gap | 0.5" ~ 0.8" |

### Quick Selection Guide

| Presentation Type | Recommended Style | Reason |
|------------------|------------------|--------|
| Finance / Data reports | Sharp & Compact | High density, serious and precise |
| Corporate / Business | Soft & Balanced | Balances professionalism and approachability |
| Product intro / Marketing | Rounded & Spacious | Modern feel, friendly |
| Launch events / Brand | Pill & Airy | Premium feel, visual impact |
| Training / Education | Soft / Rounded | Clear, readable, friendly |
| Tech sharing | Sharp / Soft | Professional, information-dense |

---

## 设计规范

### 配色

```javascript
const theme = {
  primary:   "1A1A1A",   // 标题文字、主要文字色
  secondary: "9CA3AF",   // 次级文字
  accent:    "12B76A",   // 标准绿 — 图标、步骤数字、强调元素
  light:     "F7F7F7",   // Light Gray — 浅色内容页背景
  bg:        "FFFFFF",   // 浅色页卡片背景
};
```

**扩展 key**：

| Key | HEX | 用途 |
|-----|-----|------|
| `theme.accentDark` | `029856` | 深绿 — 按钮、关键标签、强调线 |
| `theme.accentLight` | `6EE7A8` | 亮绿 — 背景绿色装饰 |
| `theme.accentBg` | `F0FFF4` | 极浅绿 — 卡片绿色背景 |
| `theme.cardDark` | `1A1A1A` | 深色点缀区块背景（= --color-text-primary-print） |
| `theme.textWhite` | `FFFFFF` | 深色区块上的文字 |
| `theme.textDark` | `1A1A1A` | 浅底文字（= --color-text-primary-print，非纯黑） |
| `theme.textMuted` | `6B6B6B` | 三级文字/注释（= --color-text-tertiary-print） |
| `theme.dividerDark` | `1A1A1A` | 深色区块分割线 |
| `theme.dividerLight` | `E2E2E2` | 页面分割线 |

> **仅绿色系作为彩色强调色**。禁止引入蓝、紫、橙、红等其他彩色。色值对齐 `shared-design-system/tokens.json`。

### 字体

| 场景　　　| `fontFace` 值　　　　　　　　　　　　　　　|
| -----------| --------------------------------------------|
| 中文　　　| `阿里巴巴普惠体 2.0`（备选 `PingFang SC`） |
| 英文/数字 | `PingFang SC`（备选 `Segoe UI`，**禁 Inter/Roboto**）　　　　　　　|
| 代码　　　| `JetBrains Mono`（备选 `Fira Code`）　　　 |

**字号映射**：

| 层级 | `fontSize` | `bold` | 使用场景 |
|------|-----------|--------|---------|
| 超大标题 | 48–115 | `true` | 封面主标题、数据数字 |
| 大标题 | 40–44 | `true` | 章节页标题 |
| 页面标题 | 28–36 | `true` | 内容页主标题 |
| 副标题 | 20–24 | `true` | 二级标题、卡片标题 |
| 正文 | 14–16 | `false` | 内容说明文字 |
| 辅助文字 | 13 | `false` | 图注、来源、小标签 |
| 注释 | 11–12 | `false` | 数据来源、免责说明 |

> `bold:true` 对应字重 500（medium），`bold:false` 对应 400（regular）；**禁 600/700**。同一页面最多使用 2 种字重。

### 版式

所有页面统一使用浅色背景 `#F7F7F7`（= --color-bg-secondary），通过卡片、留白和绿色强调建立视觉层次。

**留白**（英寸）：

| 位置 | 值 |
|------|-----|
| 页面边距 | ≥ 0.5" |
| 卡片内边距 | 0.25"–0.33" |
| 卡片间距 | 0.17"–0.25" |
| 标题与内容间距 | 0.33"–0.5" |

**网格列数**：1列（全宽）、2列（50/50 或 40/60）、3列（平行要点）、4列（步骤/特性）。

### 卡片

```javascript
// 卡片
{
  fill: { color: "FFFFFF" },
  rectRadius: 0.15,
  shadow: { type: "outer", blur: 6, offset: 1, color: "000000", opacity: 0.08 },
  line: { color: "E2E2E2", width: 1 }
}
```

### 标签 / Badge

| 类型 | 背景色 | 文字色 | 使用场景 |
|------|--------|--------|---------|
| 绿色 | `F0FFF4` | `12B76A` | 正向特性、成功、产品优势 |
| 灰色 | `F3F4F6` | `9CA3AF` | 中性说明、功能分类 |
| 橙色 | `FEF3C7` | `FBB724` | 注意事项 |
| 红色 | `FEF2F2` | `EF4444` | 禁止/错误示例 |

```javascript
// 绿色标签示例
slide.addShape(pres.shapes.ROUNDED_RECTANGLE, {
  x: 0.5, y: 0.5, w: 1.5, h: 0.35,
  fill: { color: "F0FFF4" },
  rectRadius: 0.1
});
slide.addText("专业可信", {
  x: 0.5, y: 0.5, w: 1.5, h: 0.35,
  fontSize: 11, fontFace: "PingFang SC",
  color: "12B76A", align: "center", valign: "middle"
});
```

### 图标

- 推荐 Lucide Icons（细线风格，`react-icons/lu`）
- 尺寸：20–24px（内容图标），32–40px（特性展示图标）
- 颜色：`12B76A`（标准绿）或 `1A1A1A`（文字色）

### 图片

- 产品截图加圆角（`rectRadius: 0.15`）+ 轻阴影
- 禁止低分辨率（<150DPI）、带水印、色彩鲜艳插画、通用商务图、表情包

### 页面模板速查

| 页面类型 | 背景 | 核心要素 |
|---------|------|---------|
| 封面 | 浅色 `F7F7F7` | 主标题（48pt+，绿色关键词）+ 副标题 + 讲师/日期/场次 |
| 讲师介绍 | 浅色 `F7F7F7` | 左：头像+姓名+职位 / 右：3-5条数字量化经历 |
| 课程背景 | 浅色 | 2-3个数据卡片 / Before-After 对比 |
| 章节目录 | 浅色 `F7F7F7` | 左：章节号+名称+说明 / 右：进度可视化 |
| 核心观点 | 浅色 | 大字号观点居中（≤20字）+ 2-3条支撑论据 |
| 方法论 | 浅色 | 框架可视化（3-4模块横排/环形），每模块图标+名称+说明 |
| 流程步骤 | 浅色 | 横向步骤条 01→02→...（4-6步），箭头连接 |
| 功能介绍 | 浅色 | 3-4个功能卡片（图标+功能名+律师视角价值说明） |
| 案例拆解 | 浅色 | 场景→传统方式→Richee方案→量化结果，Before/After 对比 |
| 数据成果 | 浅色 | 3-4个大字号数据（40-60pt），附来源注脚 |
| 对比分析 | 浅色 | 表格：维度/传统/通用AI/Richee（Richee列绿色高亮），≤6维度 |
| 总结 | 浅色 | 3个核心结论（金字塔式）+ 一句话总结 |
| Q&A | 浅色 | 大字号 Q&A + 3个预设问题 + 联系方式 |
| 结束页 | 浅色 | 品牌 Slogan + CTA（扫码体验/加群）+ Logo |

### 视觉 Do/Don't

| ✅ Do | ❌ Don't |
|------|---------|
| 绿色作为唯一彩色强调色 | 引入蓝、紫、粉等非品牌色 |
| 卡片圆角 rectRadius ≥ 0.13 | 直角卡片 |
| 正文 fontSize ≥ 14 | 正文 ≤ 12pt |
| 产品截图加圆角 + 阴影 | 截图直接贴上 |
| 页面边距 ≥ 0.5" | 内容塞满 |
| 流程步骤 4-6 步 | 8+ 步骤塞一页 |
| 单卡片正文 ≤ 50 字 | 卡片内大段文字 |

### 内容表达（摘要）

> 详见 [course-guideline.md §9](../course-guideline.md#9-内容表达规范)

- **标题**：结论型（"律师正在被重复劳动消耗"），不用描述型（"律师行业现状"）
- **产品介绍**：律师价值视角（"上传图片，AI自动识别"），不用技术视角（"多模态文档解析"）
- **数据**：必须有来源注脚
- **AI边界**：用"辅助""帮助""参考"，不用"完全""100%""替代"
- **可信词汇**："可以""初稿""律师最终确认""仅供参考"

---

## Visual Details Options

To avoid monotonous presentations, apply these visual detail techniques across slides. Do NOT use the same technique on every slide — vary the approach.

### Geometric Patterns

Add visual interest through geometric elements:
- **Diagonal section dividers**: Use trapezoids or triangles to separate content sections at an angle instead of horizontal lines
- **Asymmetric column widths**: Break the grid occasionally — one narrow column (image/icon/quotation) + one wide column (main content)
- **Floating accent shapes**: Small circles, squares, or dots anchored to corners of text blocks, not centered
- **Overlapping shapes with transparency**: Use semi-transparent rectangles or circles layered behind text

### Border and Frame Treatments

Frame content to add structure:
- **Single thick colored border** on one side of a text block (left or bottom)
- **Double-line borders** at section boundaries
- **Corner accents** (L-shaped brackets at text block corners) instead of full borders
- **Partial frames**: Border that extends only 60-80% of the width, leaving an asymmetric gap

### Font Treatments

Create typographic contrast:
- **Oversized numbers** for statistics (80pt+ for the number, 14pt label below)
- **All-caps section labels** in small font (8-10pt) above titles with increased letter-spacing
- **Reverse type**: Light text on dark colored blocks for key quotes or callouts
- **Colored first word**: First word of a title in accent color, rest in primary

### Chart and Data Styling

Data presentation beyond default charts:
- **Horizontal bar charts** when labels are long (more readable than vertical)
- **Icon + number pairings** for key metrics (icon left, big number right, small label below)
- **Progress bar style**: Rectangle with filled portion + unfilled portion to show completion/ratio
- **Comparison tables with color coding**: Green/red highlights for positive/negative changes

### Layout Innovations

Break standard layouts:
- **Z-pattern layouts**: Content flows top-left → top-right → bottom-left → bottom-right for visual scanning
- **Split screen**: Two distinct colored halves with contrasting content types (e.g. text left/half, image right half)
- **Card-based content**: Individual colored cards for each point/team member/feature, arranged in a grid
- **Full-bleed image with overlay text**: Image fills entire slide, semi-transparent dark overlay, white text on top

### Background Treatments

Slide backgrounds beyond solid colors:
- **Gradient backgrounds**: Simple two-color gradient (top-to-bottom or diagonal), subtle — no more than 10-15% difference between colors
- **Split backgrounds**: Two colors divided diagonally or vertically (60/40 or 70/30 split)
- **Pattern backgrounds**: Very subtle dot grids or line patterns in 5-8% opacity — barely visible, for texture only
- **Photo backgrounds**: Full-bleed image, darkened with semi-transparent overlay before adding text

**CRITICAL:**
- No animations, transitions, or motion effects
- No gradients more complex than two-color simple gradients
- Pattern opacity should never exceed 10% — the pattern should be barely visible
- Always ensure text contrast on any non-solid background (use dark overlays on images)
