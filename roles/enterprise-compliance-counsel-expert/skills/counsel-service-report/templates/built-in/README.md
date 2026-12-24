# 内置报告模板索引

本目录包含 counsel-service-report 技能的 3 套内置报告模板。

## 模板选择指南

| 模板文件 | 适用周期 | 章节数 | 适用场景 |
|---------|---------|--------|---------|
| `standard-comprehensive.json` | 月度/季度/年度 | 9+附件+签署页 | 正式交付、全面汇报、年度总结 |
| `concise-briefing.json` | 月度/季度 | 5 | 管理层快速汇报、日常例行报告 |
| `renewal-focused.json` | 年度 | 7+附件+签署页 | 续约谈判准备、价值呈现、董事会汇报 |

## 模板优先级

1. **用户上传模板**（`templates/user/`）— 最高优先级
2. **内置模板**（本目录）— 默认使用

## 选择策略

- 用户未指定模板且周期为月度/季度 + 场景为快速汇报 → 推荐 `concise-briefing`
- 用户未指定模板且周期为年度 + 场景为续约谈判 → 推荐 `renewal-focused`
- 用户未指定模板 + 其他场景 → 默认 `standard-comprehensive`

## 自定义模板

将用户自定义模板放置在 `templates/user/` 目录下，系统自动解析并优先使用。

模板格式支持 DOCX 文件，系统通过 `template_parser.py` 解析标题层级和占位符。
