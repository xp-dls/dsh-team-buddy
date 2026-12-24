---
name: pptx-studio
display_name_zh: PPT 演示文稿
display_name_en: Presentation Studio
description: "创建、模板复用、理解与编辑专业的 PowerPoint（.pptx）演示文稿。适用于根据主题、大纲、文档、数据或参考材料从零生成完整 .pptx；基于已有 PPTX 模板保留视觉规范生成新演示文稿；解析已有 PPT 并回答结构/内容问题；以及对已有 .pptx 执行精准改稿（改标题、替换内容、增删页、统一排版）。触发词：做PPT、生成PPT、改PPT、看这份PPT、这一页讲什么、pptx、幻灯片。"
description_en: "Create, reuse templates, inspect, and edit professional PowerPoint (.pptx) presentations. Supports building decks from scratch, reusing existing PPTX templates, answering questions about existing decks, and making targeted edits."
version: 1.0.0
---

# PPT 演示文稿工作室（`pptx-studio`）

运行环境无关的 PowerPoint（`.pptx`）全流程制作与编辑技能，基于标准 `python-pptx` / `pptxgenjs` / OOXML 工具链，内置 8 大行业视觉场景规范、文档配图提取脚本与结构化 PPT 解析脚本。

## 任务路由

| 任务类型 | 执行路径 |
| --- | --- |
| 从零创建、生成 PPT（含基于参考文档/数据） | 阅读 [create-from-scratch.md](create-from-scratch.md) |
| 基于已有 `.pptx` 模板生成新演示文稿 | 阅读 [template-reuse.md](template-reuse.md) |
| 理解已有 PPT / 问答 / 内容诊断 | 阅读 [understand.md](understand.md) |
| 编辑已有 `.pptx`（含生成后的改稿） | 阅读 [edit-existing.md](edit-existing.md) |

## 内置配套资源与脚本

- **通用设计原则**：[references/design-principle.md](references/design-principle.md)（结构原则、写作原则、叙事骨架与视觉禁令）
- **8 大垂直场景规范**：`references/scenarios/`（`general`、`work-report`、`academic`、`teaching-courseware`、`investment-analysis`、`redgold`、`brand-storytelling`、`business-proposal`）
- **PPT 结构化解析脚本**：`scripts/pptx_inspector.py`（基于 `python-pptx` 提取逐页文本、版式、表格、图表数据、讲者备注与形状坐标，输出 Markdown / JSON）
- **文档内嵌图片提取脚本**：`scripts/doc_image_extractor.py`（从 PDF / PPTX / DOCX / XLSX 批量提取高质量内嵌图片素材）

## 高效程序化校验原则

- **优先用程序化校验替代反复截图看图**：交付前通过 `python3 scripts/pptx_inspector.py "<file.pptx>"` 及脚本断言校验 `.pptx` 可正常打开、页数与大纲一致、无残留占位符、表格/图表数据与源材料一致、文本框字数与尺寸匹配、XML/媒体引用无损坏。
- 仅在用户明确要求渲染导出预览图时，才按环境可用能力进行渲染导出，避免无谓的反复截图返工拖慢交付节奏。
