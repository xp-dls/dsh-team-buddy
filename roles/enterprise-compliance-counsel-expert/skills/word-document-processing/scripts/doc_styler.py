#!/usr/bin/env python3
"""
可复用 Word 正式文档样式规范化模块。

遵循 Richee 输出规范 1.2.0（word-report / word-revision profile）。
适用于法律报告、意见书、备忘录、函件等所有正式法律文档。

使用方式：
    import sys
    from docx import Document
    from scripts.doc_styler import apply_doc_style

    doc = Document("pandoc_output.docx")
    violations = apply_doc_style(doc, profile="word-report", doc_name="文档名称")
    if violations:
        print("校验失败:", violations)
        sys.exit(1)
    doc.save("final.docx")
"""

import re
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

# ---- 配置常量 ----

# 字体
CN_FONT = "宋体"
EN_FONT = "Times New Roman"
FONT_EAST_ASIA = qn("w:eastAsia")
FONT_ASCII = qn("w:ascii")
FONT_H_ANSI = qn("w:hAnsi")

# 字号阶梯（单位 Pt）
SIZE_TITLE = 22
SIZE_H1 = 16
SIZE_H2 = 15
SIZE_H3 = 14
SIZE_BODY = 12
SIZE_SMALL = 10.5

# 配色 — 对齐 shared-design-system/tokens.json（打印浅色档）
# 文字 #1A1A1A（--color-text-primary-print）；表头浅灰底 #F7F7F7 深字（去黑底白字）；
# accent 绿 #029856
COLOR_BLACK = RGBColor(0x1A, 0x1A, 0x1A)
COLOR_DARK_GRAY = RGBColor(0x33, 0x33, 0x33)
COLOR_MID_GRAY = RGBColor(0x99, 0x99, 0x99)
COLOR_LIGHT_GRAY = RGBColor(0xE8, 0xE8, 0xE8)
COLOR_TABLE_HEADER_BG = RGBColor(0xF7, 0xF7, 0xF7)
COLOR_TABLE_HEADER_FG = RGBColor(0x1A, 0x1A, 0x1A)
COLOR_TABLE_BORDER = RGBColor(0xE2, 0xE2, 0xE2)
COLOR_TABLE_ZEBRA = RGBColor(0xFA, 0xFA, 0xFA)
COLOR_GREEN_ACCENT = RGBColor(0x02, 0x98, 0x56)

# 页面
A4_WIDTH = Cm(21)
A4_HEIGHT = Cm(29.7)
MARGIN_DEFAULT = Cm(2.54)

# 行距
LINE_SPACING_BODY = 1.5
LINE_SPACING_TABLE = 1.15

# 表格安全余量（约 2mm）
TABLE_WIDTH_PERCENT = 97  # 页面内容区的 97%

# 列宽比例参考
SEQ_COL_MAX = 9    # 序号列 ≤9%
SHORT_COL_MAX = 20  # 短值列（等级/状态/标识）≤20%

# 表格内容用于列类型推断的关键词扩展
_SEQ_KEYWORDS = ("序号", "no", "no.", "#", "编号", "项次")
_SHORT_KEYWORDS = ("等级", "级别", "风险", "状态", "标识", "程度", "level", "status", "type", "类型", "优先级", "是否", "有无")
_NARRATIVE_KEYWORDS = ("说明", "描述", "内容", "建议", "影响", "备注", "分析", "description", "remark", "note", "suggestion", "措施", "方案", "意见", "结论")

# ---- 内部辅助 ----

def _set_font(run, size_pt: float, bold: bool = False, color: RGBColor = COLOR_BLACK,
              cn: str = CN_FONT, en: str = EN_FONT):
    """在单个 run 上统一设置字体、字号、颜色、粗细。"""
    run.font.size = Pt(size_pt)
    run.font.bold = bold
    run.font.color.rgb = color
    rPr = run._element.get_or_add_rPr()
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = OxmlElement("w:rFonts")
        rPr.insert(0, rFonts)
    rFonts.set(FONT_EAST_ASIA, cn)
    rFonts.set(FONT_ASCII, en)
    rFonts.set(FONT_H_ANSI, en)


def _set_paragraph_spacing(para, line_spacing: float = LINE_SPACING_BODY,
                           space_before: float = 0, space_after: float = 6):
    """设置段落行距与段前段后间距。"""
    pf = para.paragraph_format
    pf.line_spacing = line_spacing
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)


def _set_cell_border(cell, borders: dict):
    """设置单元格边框（一次设置所有边）。"""
    tcPr = cell._tc.get_or_add_tcPr()
    # 移除旧边框
    existing = tcPr.find(qn("w:tcBorders"))
    if existing is not None:
        tcPr.remove(existing)
    tcBorders = OxmlElement("w:tcBorders")
    for edge, val in borders.items():
        border = OxmlElement(f"w:{edge}")
        border.set(qn("w:val"), val.get("val", "single"))
        border.set(qn("w:sz"), val.get("sz", "4"))
        border.set(qn("w:color"), val.get("color", "BFBFBF"))
        tcBorders.append(border)
    tcPr.append(tcBorders)


def _set_cell_margins(cell, top: int = 40, bottom: int = 40, left: int = 80, right: int = 80):
    """设置单元格内边距（单位：dxa，1pt=20dxa）。"""
    tcPr = cell._tc.get_or_add_tcPr()
    existing = tcPr.find(qn("w:tcMar"))
    if existing is not None:
        tcPr.remove(existing)
    tcMar = OxmlElement("w:tcMar")
    for edge, val in [("top", top), ("bottom", bottom), ("left", left), ("right", right)]:
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:w"), str(val))
        el.set(qn("w:type"), "dxa")
        tcMar.append(el)
    tcPr.append(tcMar)


def _set_cell_shading(cell, color_hex: str):
    """设置单元格底纹。"""
    tcPr = cell._tc.get_or_add_tcPr()
    shading = OxmlElement("w:shd")
    shading.set(qn("w:val"), "clear")
    shading.set(qn("w:color"), "auto")
    shading.set(qn("w:fill"), color_hex)
    existing = tcPr.find(qn("w:shd"))
    if existing is not None:
        tcPr.remove(existing)
    tcPr.append(shading)


def _estimate_heading_level(para) -> int:
    """推断标题级别（1-3），0 表示非标题。

    仅依赖 Pandoc 生成的段落样式名（Heading 1/2/3/Title）。
    Pandoc 已将 Markdown 的 #/##/### 转为正确的 Heading 样式，无需文本回退。
    """
    style_name = (para.style.name if para.style else "").lower()

    if "heading 1" in style_name:
        return 1
    if "heading 2" in style_name:
        return 2
    if "heading 3" in style_name:
        return 3
    if "title" in style_name:
        return 0
    return 0


def _add_horizontal_line(doc, color_hex: str = "006D4A", width_pt: float = 1.0):
    """在文档末尾追加一条水平分隔线。"""
    para = doc.add_paragraph()
    pPr = para._element.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(int(width_pt * 8)))  # 1pt ≈ 8 EMU
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), color_hex)
    pBdr.append(bottom)
    pPr.append(pBdr)
    return para


# ---- 公开 API ----

def setup_page(doc: Document, profile: str = "word-report"):
    """设置页面尺寸与页边距。"""
    for section in doc.sections:
        section.page_width = A4_WIDTH
        section.page_height = A4_HEIGHT
        section.top_margin = MARGIN_DEFAULT
        section.bottom_margin = MARGIN_DEFAULT
        section.left_margin = MARGIN_DEFAULT
        section.right_margin = MARGIN_DEFAULT


def normalize_fonts(doc: Document, profile: str = "word-report"):
    """
    规范化全文字体与字号：
    - 显式声明中文 Noto Sans SC + 西文 Arial
    - 按字号阶梯覆盖每个 run
    - 覆盖正文段落 + 表格内段落 + 页眉页脚段落
    """
    def _process_paragraph(para):
        level = _estimate_heading_level(para)
        style_name = (para.style.name if para.style else "").lower()

        if "title" in style_name:
            size = SIZE_TITLE
        elif level == 1:
            size = SIZE_H1
        elif level == 2:
            size = SIZE_H2
        elif level == 3:
            size = SIZE_H3
        else:
            text = para.text[:50] if para.text else ""
            if any(k in text for k in ("免责声明", "AI 辅助", "仅供参考", "不构成")):
                size = SIZE_SMALL
            else:
                size = SIZE_BODY

        for run in para.runs:
            _set_font(run, size)

    # 正文段落
    for para in doc.paragraphs:
        _process_paragraph(para)

    # 表格内段落
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for para in cell.paragraphs:
                    _process_paragraph(para)  # 先统一设置为正文字体，style_tables 会覆盖

    # 页眉页脚段落
    for section in doc.sections:
        for para in section.header.paragraphs:
            _process_paragraph(para)
        for para in section.footer.paragraphs:
            _process_paragraph(para)


def style_headings(doc: Document, profile: str = "word-report"):
    """标题样式：统一黑色加粗，不添加装饰色。"""
    if profile != "word-report":
        return

    # 样式级颜色：统一黑色，覆盖 Word 默认主题蓝
    for style in doc.styles:
        name = (style.name or "").lower()
        if name.startswith("heading") or name == "title":
            style.font.color.rgb = COLOR_BLACK

    for para in doc.paragraphs:
        level = _estimate_heading_level(para)
        if level == 0:
            style_name = (para.style.name if para.style else "").lower()
            if "title" in style_name:
                para.alignment = WD_ALIGN_PARAGRAPH.CENTER
                for run in para.runs:
                    _set_font(run, SIZE_TITLE, bold=True, color=COLOR_BLACK)
            continue

        # 标题统一黑色加粗
        for run in para.runs:
            _set_font(run, {1: SIZE_H1, 2: SIZE_H2, 3: SIZE_H3}[level],
                      bold=True, color=COLOR_BLACK)

        # 行距
        _set_paragraph_spacing(para, LINE_SPACING_BODY, space_before=12, space_after=6)


def style_tables(doc: Document, profile: str = "word-report"):
    """
    表格样式规范化：
    - 黑底白字表头
    - 细灰边框
    - 斑马纹数据行
    - 首行跨页重复
    - 数据行禁跨页拆分
    - 单元格内边距
    - 列宽按语义 + 内容分析分配
    - 表头居中、数据行左对齐（短列居中）
    """
    for table in doc.tables:
        num_rows = len(table.rows)
        num_cols = len(table.columns)
        if num_rows == 0:
            continue

        # ---- 表格属性 ----
        tblPr = table._tbl.tblPr
        if tblPr is None:
            tblPr = OxmlElement("w:tblPr")
            table._tbl.insert(0, tblPr)

        # 首行跨页重复
        for old in tblPr.findall(qn("w:tblHeader")):
            tblPr.remove(old)
        tblHeader = OxmlElement("w:tblHeader")
        tblHeader.set(qn("w:val"), "true")
        tblPr.append(tblHeader)

        # 表格总宽度
        tblW = OxmlElement("w:tblW")
        tblW.set(qn("w:w"), str(int(TABLE_WIDTH_PERCENT * 50)))
        tblW.set(qn("w:type"), "pct")
        existing_w = tblPr.find(qn("w:tblW"))
        if existing_w is not None:
            tblPr.remove(existing_w)
        tblPr.append(tblW)

        # ---- 列宽分配 ----
        _apply_column_widths(table, num_cols)

        # ---- 确定每列的文本对齐方式 ----
        col_alignments = _infer_column_alignments(table, num_cols)

        # ---- 行处理 ----
        for i, row in enumerate(table.rows):
            is_header = (i == 0)

            for j, cell in enumerate(row.cells):
                # 边框
                _set_cell_border(cell, {
                    "top":    {"val": "single", "sz": "4", "color": "BFBFBF"},
                    "bottom": {"val": "single", "sz": "4", "color": "BFBFBF"},
                    "left":   {"val": "single", "sz": "4", "color": "BFBFBF"},
                    "right":  {"val": "single", "sz": "4", "color": "BFBFBF"},
                })

                # 单元格内边距
                _set_cell_margins(cell, top=40, bottom=40, left=80, right=80)

                # 底纹
                if is_header:
                    _set_cell_shading(cell, "F7F7F7")
                elif i % 2 == 0:
                    _set_cell_shading(cell, "F5F5F5")
                else:
                    _set_cell_shading(cell, "FFFFFF")

                # 禁止数据行跨页拆分
                if not is_header:
                    tcPr = cell._tc.get_or_add_tcPr()
                    cant_split = OxmlElement("w:cantSplit")
                    cant_split.set(qn("w:val"), "true")
                    existing_cs = tcPr.find(qn("w:cantSplit"))
                    if existing_cs is not None:
                        tcPr.remove(existing_cs)
                    tcPr.append(cant_split)

                # 垂直居中
                tcPr = cell._tc.get_or_add_tcPr()
                vAlign = OxmlElement("w:vAlign")
                vAlign.set(qn("w:val"), "center")
                existing_va = tcPr.find(qn("w:vAlign"))
                if existing_va is not None:
                    tcPr.remove(existing_va)
                tcPr.append(vAlign)

                # 单元格文本样式
                cell_align = col_alignments[j] if not is_header else WD_ALIGN_PARAGRAPH.CENTER
                for para in cell.paragraphs:
                    para.alignment = cell_align
                    para.paragraph_format.first_line_indent = Pt(0)  # 表格内禁止首行缩进
                    _set_paragraph_spacing(para, LINE_SPACING_TABLE, space_before=2, space_after=2)
                    for run in para.runs:
                        if is_header:
                            _set_font(run, SIZE_SMALL, bold=True, color=COLOR_TABLE_HEADER_FG)
                        else:
                            _set_font(run, SIZE_SMALL, color=COLOR_BLACK)


def _infer_column_alignments(table, num_cols: int):
    """根据表头关键词推断每列的文本对齐方式。"""
    alignments = []
    header_row = table.rows[0]
    for j in range(num_cols):
        txt = header_row.cells[j].text.strip().lower()
        if any(k in txt for k in _SEQ_KEYWORDS + _SHORT_KEYWORDS):
            alignments.append(WD_ALIGN_PARAGRAPH.CENTER)
        else:
            alignments.append(WD_ALIGN_PARAGRAPH.LEFT)
    return alignments


def _apply_column_widths(table, num_cols: int):
    """按语义 + 内容分析分配列宽。

    两层策略：
    1. 表头关键词 → 语义分类（seq/short/narrative/normal）
    2. 内容分析回退 → 当全部列为 normal 或分类不合理时，按实际内容宽度重新分配
    """
    if num_cols == 0:
        return

    # 收集表头与内容信息
    header_texts = []
    num_rows = len(table.rows)
    if num_rows == 0:
        return

    header_row = table.rows[0]
    for cell in header_row.cells:
        txt = cell.text.strip().lower()
        header_texts.append(txt)

    # 每列内容统计（跳过表头行）
    col_content_lengths = [[] for _ in range(num_cols)]
    for i in range(1, num_rows):
        row = table.rows[i]
        for j in range(num_cols):
            if j < len(row.cells):
                col_content_lengths[j].append(len(row.cells[j].text))

    # ---- 第1层：表头关键词分类 ----
    col_types = []
    for txt in header_texts:
        if any(k in txt for k in _SEQ_KEYWORDS):
            col_types.append("seq")
        elif any(k in txt for k in _SHORT_KEYWORDS):
            col_types.append("short")
        elif any(k in txt for k in _NARRATIVE_KEYWORDS):
            col_types.append("narrative")
        else:
            col_types.append("normal")

    # ---- 第2层：内容分析回退 ----
    # 计算每列平均内容长度（中位数更健壮）
    col_medians = []
    for lengths in col_content_lengths:
        if lengths:
            sorted_lens = sorted(lengths)
            mid = len(sorted_lens) // 2
            col_medians.append(sorted_lens[mid])
        else:
            col_medians.append(len(header_texts[j]) if j < len(header_texts) else 0)

    # 当全部列为 normal 或所有列内容长度差异大时，启用内容分析
    all_normal = all(ct == "normal" for ct in col_types)
    max_median = max(col_medians) if col_medians else 1
    min_median = min(col_medians) if col_medians else 0
    length_disparity = (max_median > 3 * min_median and min_median > 0) if col_medians else False

    if all_normal or length_disparity:
        for j, (ct, median) in enumerate(zip(col_types, col_medians)):
            if ct != "normal":
                continue
            if median <= 10:
                col_types[j] = "seq"
            elif median <= 30:
                col_types[j] = "short"
            else:
                col_types[j] = "narrative"

    # ---- 权重分配 ----
    weights = []
    for ct in col_types:
        if ct == "seq":
            weights.append(SEQ_COL_MAX)
        elif ct == "short":
            weights.append(SHORT_COL_MAX)
        elif ct == "narrative":
            weights.append(100)
        else:
            weights.append(30)

    total_w = sum(weights)
    if total_w == 0:
        return

    # ---- 写入列宽 ----
    for j in range(num_cols):
        pct = max(3, round(weights[j] / total_w * TABLE_WIDTH_PERCENT))
        for row in table.rows:
            cell = row.cells[j]
            tcPr = cell._tc.get_or_add_tcPr()
            tcW = OxmlElement("w:tcW")
            tcW.set(qn("w:w"), str(pct * 50))
            tcW.set(qn("w:type"), "pct")
            existing = tcPr.find(qn("w:tcW"))
            if existing is not None:
                tcPr.remove(existing)
            tcPr.append(tcW)


def style_body(doc: Document, profile: str = "word-report"):
    """正文段落：1.5 倍行距、设置首行缩进、列表项间距等。"""
    for para in doc.paragraphs:
        level = _estimate_heading_level(para)
        if level > 0:
            continue
        style_name = (para.style.name if para.style else "").lower()
        if "title" in style_name or "heading" in style_name:
            continue

        # 判断是否为列表项
        is_list = _is_list_paragraph(para)

        if is_list:
            _set_paragraph_spacing(para, LINE_SPACING_BODY, space_before=2, space_after=2)
        else:
            _set_paragraph_spacing(para, LINE_SPACING_BODY, space_after=6)


def _is_list_paragraph(para) -> bool:
    """判断段落是否为列表项（有序/无序）。"""
    style_name = (para.style.name if para.style else "").lower()
    if "list" in style_name:
        return True
    text = para.text.strip()
    if len(text) < 2:
        return False
    # 有序列表模式：1. / (1) / ① / a) / A.
    if re.match(r'^[\d]+[.)]\s*', text):
        return True
    if re.match(r'^[a-zA-Z][.)]\s*', text):
        return True
    if re.match(r'^\([0-9a-zA-Z]+\)\s*', text):
        return True
    # 无序列表模式：- /* / •
    if text.startswith(('- ', '* ', '• ')):
        return True
    # 中文序号：一、 / 1）
    if re.match(r'^[一二三四五六七八九十][、）)]\s*', text):
        return True
    return False


def add_disclaimer(doc: Document, profile: str = "word-report"):
    """在文末插入 AI 免责声明段落。"""
    if profile != "word-report":
        return

    # 检查是否已存在
    for para in doc.paragraphs:
        if "AI 辅助" in para.text or "不构成正式法律意见" in para.text:
            return

    disclaimer_text = (
        "免责声明：本文档由 AI 辅助生成，仅供参考，不构成正式法律意见。"
        "如涉及重大决策，建议咨询执业律师并依据现行有效法律法规作出独立判断。"
    )
    _add_horizontal_line(doc, color_hex="006D4A", width_pt=0.5)
    para = doc.add_paragraph()
    run = para.add_run(disclaimer_text)
    _set_font(run, SIZE_SMALL, color=COLOR_MID_GRAY)
    para.alignment = WD_ALIGN_PARAGRAPH.CENTER
    _set_paragraph_spacing(para, LINE_SPACING_BODY, space_before=6, space_after=0)


def add_footer(doc: Document, doc_name: str = ""):
    """添加页码页脚。"""
    for section in doc.sections:
        footer = section.footer
        footer.is_linked_to_previous = False

        # 清除页脚所有现有内容（含 SDT 内容控件包裹的模板页码）
        ftr = footer._element
        for child in list(ftr):
            ftr.remove(child)

        para = footer.add_paragraph()
        para.alignment = WD_ALIGN_PARAGRAPH.CENTER

        if doc_name:
            run = para.add_run(f"{doc_name}  |  ")
            _set_font(run, SIZE_SMALL, color=COLOR_MID_GRAY)

        # 页码域代码
        run_page = para.add_run()
        fldChar_begin = OxmlElement("w:fldChar")
        fldChar_begin.set(qn("w:fldCharType"), "begin")
        run_page._element.append(fldChar_begin)
        instrText = OxmlElement("w:instrText")
        instrText.set(qn("xml:space"), "preserve")
        instrText.text = " PAGE "
        run_page._element.append(instrText)
        fldChar_end = OxmlElement("w:fldChar")
        fldChar_end.set(qn("w:fldCharType"), "end")
        run_page._element.append(fldChar_end)
        _set_font(run_page, SIZE_SMALL, color=COLOR_MID_GRAY)


def validate_output(doc: Document, profile: str = "word-report") -> list[str]:
    """
    交付前自检，返回违规列表（空列表 = 通过）。

    检查项：
    - 无绝对化法律结论
    - 免责声明存在（word-report）
    """
    violations = []

    # 1. 绝对化用语检查
    absolute_terms = ["保证胜诉", "绝无风险", "完全合规", "一定合法", "100%胜诉", "绝对安全"]
    for i, para in enumerate(doc.paragraphs):
        for term in absolute_terms:
            if term in para.text:
                violations.append(f"绝对化用语: 段落#{i} 含\"{term}\"")

    # 3. 免责声明检查
    if profile == "word-report":
        has_disclaimer = any(
            "不构成正式法律意见" in p.text or "AI 辅助" in p.text
            for p in doc.paragraphs
        )
        if not has_disclaimer:
            violations.append("缺少 AI 免责声明")

    return violations


def apply_doc_style(doc: Document, profile: str = "word-report",
                    doc_name: str = "", add_page_numbers: bool = True):
    """
    主入口：对 Document 对象应用完整的正式文档样式规范化。

    Args:
        doc: python-docx Document 对象
        profile: "word-report" 或 "word-revision"
        doc_name: 文档名称（用于页脚）
        add_page_numbers: 是否添加页码

    Returns:
        list[str]: 校验违规列表（空 = 全部通过）

    Usage:
        doc = Document("draft.docx")
        violations = apply_doc_style(doc, "word-report", "租赁合同法律研究报告")
        if violations:
            print("违规:", violations)
        doc.save("final.docx")
    """
    # 1. 页面设置
    setup_page(doc, profile)

    # 2. 字体规范化（必须最先执行，确保所有 run 有显式字体声明）
    normalize_fonts(doc, profile)

    # 3. 标题样式
    style_headings(doc, profile)

    # 4. 正文样式
    style_body(doc, profile)

    # 5. 表格样式
    style_tables(doc, profile)

    # 6. 免责声明
    add_disclaimer(doc, profile)

    # 7. 页脚（页码 + 文档名）
    if add_page_numbers:
        add_footer(doc, doc_name)

    # 8. 交付前校验
    return validate_output(doc, profile)
