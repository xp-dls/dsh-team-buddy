"""
模板解析器 (Template Parser)
==============================
解析用户上传的 DOCX 模板文件，提取章节结构、占位符和固定文本，
生成对应的模板描述 JSON。

功能:
- 解析 DOCX 文件的标题层级结构
- 识别占位符标记（如 {company_name}）
- 提取固定文本段落
- 生成标准化的模板描述 JSON

作者: 律师AI助理团队
版本: v3.0
"""

from typing import Dict, List, Optional, Tuple
from dataclasses import dataclass, field, asdict
from enum import Enum
import re
import json
import os


class TemplateParseError(Exception):
    """模板解析错误"""
    pass


@dataclass
class TemplateSection:
    """解析出的章节结构"""
    section_id: int
    title: str
    level: int                     # 标题层级（1=一级，2=二级等）
    content_hints: List[str] = field(default_factory=list)  # 内容提示
    has_table: bool = False        # 是否包含表格
    has_placeholder: bool = False  # 是否包含占位符
    placeholders: List[str] = field(default_factory=list)   # 发现的占位符列表


@dataclass
class ParsedTemplate:
    """解析后的模板"""
    template_name: str
    source_file: str
    sections: List[TemplateSection] = field(default_factory=list)
    cover_fields: List[Dict] = field(default_factory=list)
    signature_fields: List[Dict] = field(default_factory=list)
    appendix_items: List[Dict] = field(default_factory=list)
    has_toc: bool = False
    placeholders: List[str] = field(default_factory=list)
    parse_warnings: List[str] = field(default_factory=list)

    def to_json(self) -> Dict:
        """转换为 JSON 兼容字典"""
        return {
            "template_name": self.template_name,
            "source_file": self.source_file,
            "sections": [asdict(s) for s in self.sections],
            "cover_fields": self.cover_fields,
            "signature_fields": self.signature_fields,
            "appendix_items": self.appendix_items,
            "has_toc": self.has_toc,
            "placeholders": self.placeholders,
            "parse_warnings": self.parse_warnings,
        }


# 标准占位符映射
STANDARD_PLACEHOLDERS = {
    "{company_name}": {"label": "客户公司名称", "type": "text", "required": True},
    "{law_firm_name}": {"label": "律所名称", "type": "text", "required": True},
    "{lawyer_name}": {"label": "主办律师姓名", "type": "text", "required": True},
    "{report_period}": {"label": "报告期间", "type": "text", "required": True},
    "{report_date}": {"label": "呈报日期", "type": "date", "required": True},
    "{contract_period}": {"label": "合同期限", "type": "text", "required": False},
    "{team_name}": {"label": "项目团队", "type": "text", "required": False},
    "{phone}": {"label": "联系电话", "type": "text", "required": False},
    "{email}": {"label": "联系邮箱", "type": "text", "required": False},
    "{license_number}": {"label": "执业许可证编号", "type": "text", "required": False},
    "{lawyer_license}": {"label": "律师执业证号", "type": "text", "required": False},
    "{year}": {"label": "年度", "type": "text", "required": False},
    "{quarter}": {"label": "季度", "type": "text", "required": False},
    "{month}": {"label": "月份", "type": "text", "required": False},
    "{period_label}": {"label": "周期标签（月度/季度/年度）", "type": "text", "required": False},
}

# 中文占位符映射
CN_PLACEHOLDERS = {
    "客户公司名称": "{company_name}",
    "企业名称": "{company_name}",
    "公司名称": "{company_name}",
    "律所名称": "{law_firm_name}",
    "主办律师": "{lawyer_name}",
    "报告期间": "{report_period}",
    "呈报日期": "{report_date}",
    "合同期限": "{contract_period}",
}


def extract_placeholders(text: str) -> List[str]:
    """从文本中提取占位符"""
    # 匹配 {xxx} 格式
    pattern_brace = r'\{([a-zA-Z_][a-zA-Z0-9_]*)\}'
    matches = re.findall(pattern_brace, text)

    # 匹配 [xxx] 格式
    pattern_bracket = r'\[([^\]]+)\]'
    bracket_matches = re.findall(pattern_bracket, text)

    placeholders = [f"{{{m}}}" for m in matches]
    for bm in bracket_matches:
        if bm in CN_PLACEHOLDERS:
            placeholders.append(CN_PLACEHOLDERS[bm])

    return list(set(placeholders))


def classify_placeholder(placeholder: str) -> Optional[Dict]:
    """分类占位符"""
    if placeholder in STANDARD_PLACEHOLDERS:
        info = STANDARD_PLACEHOLDERS[placeholder].copy()
        info["key"] = placeholder.replace("{", "").replace("}", "")
        return info
    return None


def detect_heading_level(text: str, style_name: str = "") -> Optional[int]:
    """
    检测文本的标题层级

    Args:
        text: 段落文本
        style_name: DOCX 样式名称

    Returns:
        层级（1-4），None 表示不是标题
    """
    # 通过样式名称判断
    if style_name:
        style_lower = style_name.lower()
        for level in range(1, 5):
            if f"heading {level}" in style_lower or f"标题 {level}" in style_name:
                return level
        if "title" in style_lower or "标题" in style_name:
            return 1

    # 通过中文数字判断
    cn_patterns = [
        (r'^[一二三四五六七八九十]+[、．.]', 1),
        (r'^（[一二三四五六七八九十]+）', 2),
        (r'^\d+[、．.]', 2),
    ]
    for pattern, level in cn_patterns:
        if re.match(pattern, text.strip()):
            return level

    # 通过格式判断：全大写或居中的短文本
    text_stripped = text.strip()
    if 2 <= len(text_stripped) <= 30 and not text_stripped.endswith(('。', '，', '；', '：')):
        # 可能是一级标题
        if re.match(r'^[一二三四五六七八九十]+[、．.]', text_stripped):
            return 1

    return None


def parse_docx_template(docx_path: str) -> ParsedTemplate:
    """
    解析 DOCX 模板文件

    Args:
        docx_path: DOCX 文件路径

    Returns:
        ParsedTemplate 解析结果
    """
    try:
        from docx import Document
    except ImportError:
        raise TemplateParseError(
            "需要安装 python-docx 库才能解析 DOCX 模板。请运行：pip install python-docx"
        )

    if not os.path.exists(docx_path):
        raise TemplateParseError(f"文件不存在：{docx_path}")

    doc = Document(docx_path)
    result = ParsedTemplate(
        template_name=os.path.splitext(os.path.basename(docx_path))[0],
        source_file=docx_path,
    )

    all_placeholders = set()
    section_counter = 0
    in_appendix = False

    for para in doc.paragraphs:
        text = para.text.strip()
        if not text:
            continue

        # 检测目录
        if "目录" == text or "目  录" == text:
            result.has_toc = True
            continue

        # 检测附件区域
        if re.match(r'^(附件|附录|附)', text):
            in_appendix = True

        # 提取占位符
        para_placeholders = extract_placeholders(text)
        all_placeholders.update(para_placeholders)

        # 检测标题
        style_name = para.style.name if para.style else ""
        level = detect_heading_level(text, style_name)

        if level and level <= 2:
            section_counter += 1

            # 检查是否为封面/签署页标题
            if any(kw in text for kw in ["签", "盖章", "日期", "律师"]):
                result.signature_fields.append({"title": text, "placeholders": para_placeholders})
                continue

            if any(kw in text for kw in ["封面", "Logo", "报告标题"]):
                result.cover_fields.append({"title": text, "placeholders": para_placeholders})
                continue

            section = TemplateSection(
                section_id=section_counter,
                title=text,
                level=level,
                placeholders=para_placeholders,
                has_placeholder=len(para_placeholders) > 0,
            )

            if in_appendix:
                result.appendix_items.append({"title": text, "placeholders": para_placeholders})
                continue

            result.sections.append(section)

    result.placeholders = sorted(list(all_placeholders))

    # 验证
    if not result.sections:
        result.parse_warnings.append("未检测到章节标题结构，请确认模板使用标准标题格式")

    if result.placeholders:
        unknown = [p for p in result.placeholders if not classify_placeholder(p)]
        if unknown:
            result.parse_warnings.append(f"发现未识别的占位符：{', '.join(unknown)}")

    return result


def parsed_template_to_built_in(parsed: ParsedTemplate) -> Dict:
    """
    将解析结果转换为内置模板 JSON 格式

    Args:
        parsed: ParsedTemplate 解析结果

    Returns:
        内置模板 JSON 字典
    """
    sections = []
    for i, sec in enumerate(parsed.sections, 1):
        section = {
            "section_id": i,
            "title": sec.title,
            "level": sec.level,
            "has_table": sec.has_table,
            "content_spec": {
                "description": f"（从用户模板提取）{sec.title}",
                "has_placeholder": sec.has_placeholder,
            },
            "required_inputs": [],
        }
        sections.append(section)

    return {
        "$schema": "report-template-schema-v1",
        "template": {
            "template_id": f"user-{parsed.template_name}",
            "template_name": parsed.template_name,
            "template_name_en": parsed.template_name,
            "description": f"用户自定义模板（解析自 {parsed.source_file}）",
            "applicable_periods": ["monthly", "quarterly", "annual"],
            "default_period": "annual",
            "is_user_template": True,
        },
        "sections": sections,
        "cover": {
            "fields": parsed.cover_fields,
            "placeholders": parsed.placeholders,
        },
        "signature_page": {
            "fields": parsed.signature_fields,
        },
        "appendix": {
            "items": parsed.appendix_items,
        },
        "parse_metadata": {
            "source_file": parsed.source_file,
            "parsed_at": __import__('datetime').datetime.now().isoformat(),
            "warnings": parsed.parse_warnings,
        },
    }


def save_parsed_template(parsed: ParsedTemplate, output_dir: str) -> str:
    """
    保存解析结果为 JSON 文件

    Args:
        parsed: 解析结果
        output_dir: 输出目录

    Returns:
        保存的 JSON 文件路径
    """
    os.makedirs(output_dir, exist_ok=True)
    template_json = parsed_template_to_built_in(parsed)
    output_path = os.path.join(output_dir, f"{parsed.template_name}.json")
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(template_json, f, ensure_ascii=False, indent=2)
    return output_path


if __name__ == "__main__":
    import sys
    if len(sys.argv) > 1:
        path = sys.argv[1]
        result = parse_docx_template(path)
        print(f"模板名称: {result.template_name}")
        print(f"章节数: {len(result.sections)}")
        print(f"占位符: {result.placeholders}")
        print(f"警告: {result.parse_warnings}")
    else:
        print("用法: python template_parser.py <docx文件路径>")
