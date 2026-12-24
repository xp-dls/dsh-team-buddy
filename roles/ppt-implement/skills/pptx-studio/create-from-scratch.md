# 从零构建 PPT

上级：[SKILL.md](SKILL.md)。

---

## 工作目录约定

```text
<workspace_dir>/
└── <project_dir>/                  # 目录名 = pptx 文件名去后缀
    ├── assets/                     # 提取或收集的图片/图标资源（文件名避免空格和特殊字符）
    ├── DESIGN.md                   # 需求对齐 + 叙事大纲 + 视觉设计方案
    ├── build_deck.py               # 可复现的 python-pptx / pptxgenjs 构建脚本
    └── <name>.pptx                 # 生成的最终演示文稿
```

---

## Step 1：需求对齐

确定 6 个核心维度：**主题、目标、受众、页数预期、使用场合、风格/约束**。

**对话策略**：
- **只问缺失的**：能从上下文推断的直接采用，一轮问完，文字提问 ≤ 3 个。
- **页数规则**：用户指定则严格遵守；给了逐页大纲则对齐其页数；只给主题时自行规划合理页数并说明理由。
- **默认不打断**：非硬阻塞的空缺按合理默认推进，不反复确认。
- **意图未对齐前不盲目开写**：确保核心目标和受众明确后再进入设计。

---

## Step 2：收集信息与素材

### 2.1 提取用户提供的材料（如有）
- 阅读用户上传的文档、表格、大纲或数据。
- 如材料中包含可复用的高质量配图（PDF / DOCX / XLSX / PPTX），使用内置脚本提取到 `<project_dir>/assets/`：
  ```bash
  python3 scripts/doc_image_extractor.py <参考文档路径> <project_dir>/assets
  ```

### 2.2 补充核实（按需）
- 当主题涉及时效性行业数据、陌生概念或需要外部佐证且当前环境允许联网检索时，先检索核实再入稿；绝不编造业务数据。

---

## Step 3：设计 PPT（风格路由 + `DESIGN.md`）

### 3.1 风格路由（选定 Scenario）

根据主题领域、目标受众、使用场合和调性倾向，选择对应场景规范并阅读：

| 风格 | 核心调性 | 适用场景 |
| --- | --- | --- |
| [通用](references/scenarios/general.md) | 自由设计、按需推导 | 产品介绍、技术分享、项目提案、职业/企业培训等大多数通用场景 |
| [工作汇报](references/scenarios/work-report.md) | 数据说话、结论先行、面向决策 | 周报/月报/季报/年终总结、述职答辩、OKR/KPI 复盘、经营数据分析 PPT |
| [学术风](references/scenarios/academic.md) | 可信、证据驱动、蓝白克制 | 开题/中期/毕业答辩、科研结题、文献综述、学术会议、临床医学汇报、高校课堂汇报 |
| [教学课件](references/scenarios/teaching-courseware.md) | 教会学习者、问题驱动 | 中小学新授课/复习课/公开课/微课、大学授课讲义与教学课件 |
| [投资分析](references/scenarios/investment-analysis.md) | 深度严谨、证据留痕、假设透明 | 行业研究、公司深度、投研 Deck、投委会汇报、券商研报、尽调与估值报告 |
| [红金政务风](references/scenarios/redgold.md) | 庄重、红金热烈、中文优先 | 党政机关汇报、国企央企汇报、专题学习宣讲、表彰大会 |
| [品牌故事](references/scenarios/brand-storytelling.md) | 叙事感、大留白、摄影主导 | 品牌故事、品牌视觉提案、品牌手册/年鉴、消费品牌与艺术展览作品集 |
| [商业提案](references/scenarios/business-proposal.md) | 外向有戏剧感、卖点密度高 | 服务报告、营销/销售提案、商业计划书（BP）、融资路演、产品/品牌发布会 |

### 3.2 编写 `DESIGN.md`

1. 阅读选定的 `references/scenarios/<style>.md`，吸收该场景的配色、字体层级、版式候选与禁用项。
2. 必须阅读 [references/design-principle.md](references/design-principle.md)，掌握通用结构原则、写作原则、叙事骨架与反模式清单。
3. 将需求维度 + 选定场景视觉规范 + 逐页大纲（每页的结论句标题、核心要点、版式类型、图表/视觉元素规划）整理为 `<project_dir>/DESIGN.md`。

---

## Step 4：盘点生成工具并编写可复现脚本

按当前运行环境实际可用能力选择构建工具：

1. **首选 Python `python-pptx`**（最通用、可直接构造原生母版/图表/表格/形状，且易于后续改稿）：
   - 先检查 `python3 -c "import pptx"`；如缺失且环境允许安装，可安装 `python-pptx`（如需绘高定制图表可配合 `matplotlib` / `Pillow`）。
2. **备选 Node.js `pptxgenjs`**（适合前端/Node 环境快速生成高定制卡片与原生图表）。
3. **统一视觉实现要求**：
   - 使用标准 16:9 宽屏画布（`13.333 × 7.5 in`），明确定义全局 `THEME` 常量（主色、辅色、强调色、中性背景/文本色、字号层级、页边距、卡片圆角与间距）。
   - 每页聚焦一个核心观点；标题写成结论句；按内容功能选用结构化版式（KPI 卡片组、左右分屏、流程图/时间轴、对比表、原生图表 + 洞察条），避免连续多页纯项目符号堆砌。
   - 严格控制文本框字数与行高，给中文留足行距（`1.25–1.4x`）和内边距，避免文字溢出或元素重叠。
   - 默认中文文件名（如 `季度经营汇报.pptx`），用户明确要求英文时才用英文。

---

## Step 5：生成与程序化自检

1. 运行构建脚本生成 `<project_dir>/<name>.pptx`。
2. 运行内置解析脚本对成品执行结构化校验：
   ```bash
   python3 scripts/pptx_inspector.py "<project_dir>/<name>.pptx"
   ```
3. 逐项核对：
   - 文件可被 `python-pptx` 正常加载，总页数与 `DESIGN.md` 一致；
   - 每页均有清晰标题与实质内容，无 `TODO` / `占位` / `Lorem` 等未替换文本；
   - 图表/表格数值与源材料完全一致，无臆造数据；
   - 文本框边界均在画布安全区内（`left >= 0`、`top >= 0`、`left + width <= slide_width`、`top + height <= slide_height`），无明显重叠。
4. 如发现缺陷直接修改 `build_deck.py` 重新生成并复检，全部通过后交付 `.pptx` 文件路径与逐页概览说明。
