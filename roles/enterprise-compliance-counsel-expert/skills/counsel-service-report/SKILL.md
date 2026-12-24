---
name: 法律顾问服务报告
name_en: counsel-service-report
description: 面向常年法律顾问场景，根据企业法律服务记录生成符合顶级律所标准的月度/季度/年度结构化服务报告草稿，触发条件如：1、帮我生成服务报告，2、给顾问单位报告一下本月服务内容。
---

# 法律顾问服务报告

> **RISK:L2** 本技能产出物为专业底稿（L2），须经执业律师审核确认后方可对外交付。本技能不构成法律意见，不替代律师独立专业判断。适用法域：中国大陆。

## 快速开始

**一句话定位**：根据企业法律服务记录，自动生成符合顶级律所标准的月度/季度/年度结构化服务报告草稿。

**最小输入**：
```json
{
  "company_info": {"name": "XX科技有限公司"},
  "service_list": [
    {"name": "审查销售合同", "type": "合同审查", "date": "2026-01-15"}
  ],
  "report_period": "monthly"
}
```

**预期输出**：DOCX 格式服务报告（默认），包含封面、目录、服务总览、量化数据表格、成果与风险、下期计划、签署页、页眉页脚。同时生成 Markdown 中间文件。可选 PDF 格式。报告状态为 `draft`，需律师审核。

---

## 核心参数与输入规格

| 参数 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| `report_period` | string | 否 | `annual` | 周期：`monthly`/`quarterly`/`annual` |
| `template_id` | string | 否 | `standard-comprehensive` | 模板：`standard-comprehensive`/`concise-briefing`/`renewal-focused` |
| `company_info` | dict | 是 | — | 客户企业信息 |
| `service_list` | list[dict] | 是 | — | 服务事项清单 |
| `law_firm_config` | dict | 否 | 自动加载 | 律所/律师信息（见 Phase 0） |
| `dispute_cases` | list[dict] | 否 | — | 争议案件列表 |
| `regulatory_insights` | list[dict] | 否 | — | 监管动态 |
| `risk_matters` | list[dict] | 否 | — | 风险事项 |
| `achievements` | list[dict] | 否 | — | 成果清单 |
| `next_period_plan` | dict | 否 | — | 下期计划 |
| `output_formats` | list[string] | 否 | `["docx", "markdown"]` | 输出格式，支持 `docx`/`markdown`/`pdf` |

**输入格式**：支持结构化 JSON/List[Dict]、自然语言文本、Excel/CSV 表格、DOCX 文件，系统自动检测并归一化。

**详细参数定义** → [references/input-spec.md](references/input-spec.md)

---

## 输出格式与质量标准

### 三套内置模板

| 模板 | 周期 | 章节 | 场景 |
|------|------|------|------|
| 标准综合报告 | 月/季/年 | 9+附件+签署 | 默认，全面覆盖 |
| 精简汇报版 | 月/季 | 5 | 管理层快速汇报 |
| 续约专版 | 季/年 | 7 | 续约谈判、价值量化 |

**用户模板**：支持上传 DOCX 模板，自动解析结构并优先使用。

### 六大核心维度（标准综合模板）

1. **合同治理**：关键条款管理、责任边界、违约赔偿优化
2. **合规管理**：前置审查、制度建设、培训输出
3. **争议解决**：案件跟踪表格、策略选项、成本预估
4. **监管洞察**：新规/判例/处罚三类动态
5. **风险分级**：红/黄/绿三级风险表格
6. **商业价值**：量化价值呈现、规避损失估算

### 质量红线

- 争议解决章节整节标注 `[RISK:L3]`
- 红色风险段落级标注 `[RISK:L3]`
- 免责声明出现在报告头部和签署页
- 数据严重不足时输出 SOFT_DEGRADED 骨架（C+D+G）
- 不得编造服务数据或量化金额

**详细输出规格** → [references/output-spec.md](references/output-spec.md)

---

## 适用场景与不适用场景

### 适用场景
- 常年法律顾问月度/季度/年度例行报告生成
- 管理层快速汇报（精简版）
- 续约谈判准备（续约专版）
- 内部工作复盘和服务价值总结

### 不适用场景
- **本技能不适用于**：需要出具正式法律意见书的事项
- **本技能不适用于**：需要执业律师亲自审查并签章的正式报告
- **本技能不适用于**：涉及国家秘密、军事秘密等特殊领域的报告
- **本技能不适用于**：用户要求夸大或虚构服务成果的场景（必须拒绝）

---

## 工作流程

### Phase 0: 律所/律师信息加载
首次调用时通过互动收集律所全称、执业许可证编号、经办律师列表，存入 `config/user-profile.json`，后续自动复用。详见 [references/workflow-detail.md](references/workflow-detail.md)。

### Phase 1-2: 输入接收与归一化
自动检测输入格式（JSON/自然语言/Excel/DOCX），归一化为统一数据结构。

### Phase 3-4: 模板选择与统计
按优先级选择模板（用户 > 内置），计算统计数据，检查数据完整度。

### Phase 5-7: 生成、质检与输出
模板驱动生成报告章节，质量检查与风险标注，渲染 DOCX（默认）和 Markdown。可选 PDF（由 DOCX 转换）。

### 降级机制
数据严重不足时输出 SOFT_DEGRADED 最小骨架（C:待补充事实 + D:治理禁区 + G:下一步行动）。

**详细工作流** → [references/workflow-detail.md](references/workflow-detail.md)
**法律依据** → [references/legal-references.md](references/legal-references.md)

---

## 常见问题

**Q: 月度和季度报告有何区别？**
A: 月度侧重执行跟踪（本月/下月），无风险治理成熟度章节。季度增加环比趋势分析、P0/P1/P2 路线图和风险治理成熟度评估。

**Q: 争议策略建议能否直接使用？**
A: 不可以。争议解决章节标注 `[RISK:L3]`，必须由执业律师独立复核后方可使用。

**Q: 数据不足时如何处理？**
A: 基本完整时正常生成并标注缺失；严重不足时输出 SOFT_DEGRADED 骨架，指导用户补充数据。

**Q: 续约专版的 ROI 数据从哪来？**
A: 来自用户提供的 `market_value_estimate` 和 `lawyer_hours`。未提供时标注"请补充"，不会编造。

**Q: 报告输出什么格式？**
A: 默认输出 DOCX（律师可用版，含封面/目录/三线表/签署页/页眉页脚）和 Markdown 中间文件。如需 PDF，设置 `output_formats: ["docx", "pdf", "markdown"]`。DOCX 生成依赖 `python-docx`，PDF 转换依赖 LibreOffice 或 Word COM。

**Q: DOCX 的排版规范是什么？**
A: A4 纵向，上下边距 2.54cm，左右边距 3.17cm；标题黑体（一/二/三级分别为 16/14/12pt），正文宋体 12pt，行距 1.5 倍，首行缩进 0.74cm；表格为三线表。可通过 `docx_style_config.json` 自定义。
