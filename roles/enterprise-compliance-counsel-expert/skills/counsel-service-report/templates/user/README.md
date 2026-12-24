# 用户自定义模板目录

本目录用于存放用户上传并解析后的自定义模板。

## 使用方法

1. 将 DOCX 模板文件放在此目录下
2. 使用 `template_parser.py` 解析模板：
   ```bash
   python template_parser.py your_template.docx
   ```
3. 解析结果自动保存为同名 JSON 文件
4. 下次生成报告时，用户模板将优先于内置模板使用

## 模板优先级

- 用户自定义模板（此目录） > 内置模板（`built-in/` 目录）
- 同一目录下，后加载的模板覆盖先加载的

## 注意事项

- 用户模板需包含标准标题格式（中文数字编号或 Word 内置标题样式）
- 支持 `{company_name}`、`{law_firm_name}` 等标准占位符
- 解析结果为 JSON 文件，可直接编辑微调
