"""
DOCX 报告生成器 (DOCX Report Generator)
======================================
生成符合中国顶级律所规范的 DOCX 格式法律顾问年度服务报告。

功能:
- 专业封面设计（文书编号、律所名称、日期）
- 目录页自动生成
- 章节层级自动编号（一、(一)、1、(1)）
- 三线表格式数据表格
- 页眉页脚自动设置
- 签署页格式化

作者: 律师AI助理团队
版本: v1.0
"""

from typing import Dict, List, Optional, Any, Tuple
from datetime import datetime
from docx import Document
from docx.shared import Pt, Cm, Inches, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml.ns import qn, nsdecls
from docx.oxml import parse_xml
import json
import os
import re


class DOCXReportGenerator:
    """DOCX 报告生成器"""
    
    def __init__(self, style_config_path: Optional[str] = None):
        """
        初始化 DOCX 生成器
        
        Args:
            style_config_path: 样式配置文件路径
        """
        self.doc = Document()
        self.config = self._load_style_config(style_config_path)
        self._setup_document()
        self._setup_styles()
        
    def _load_style_config(self, config_path: Optional[str]) -> Dict:
        """加载样式配置"""
        if config_path and os.path.exists(config_path):
            with open(config_path, 'r', encoding='utf-8') as f:
                return json.load(f)
        
        # 默认配置
        return {
            "page_setup": {
                "margin_top": "2.54cm",
                "margin_bottom": "2.54cm",
                "margin_left": "3.17cm",
                "margin_right": "3.17cm"
            },
            "fonts": {
                "title_main": {"name": "黑体", "size_pt": 22, "bold": True},
                "title_chapter": {"name": "黑体", "size_pt": 16, "bold": True},
                "title_section": {"name": "黑体", "size_pt": 14, "bold": True},
                "body_text": {"name": "宋体", "size_pt": 12, "bold": False},
                "footnote": {"name": "宋体", "size_pt": 10.5, "bold": False}
            },
            "paragraph_format": {
                "line_spacing": 1.5,
                "space_before_pt": 6,
                "space_after_pt": 6,
                "first_line_indent_cm": 0.74
            }
        }
    
    def _setup_document(self):
        """设置文档页面参数（从配置读取）"""
        sections = self.doc.sections
        for section in sections:
            # 从配置读取页边距，默认为国标 GB/T 9704-2012
            page_setup = self.config.get('page_setup', {})
            
            margin_top = page_setup.get('margin_top', '3.7cm')
            margin_bottom = page_setup.get('margin_bottom', '3.5cm')
            margin_left = page_setup.get('margin_left', '2.8cm')
            margin_right = page_setup.get('margin_right', '2.6cm')
            
            section.top_margin = self._parse_margin(margin_top)
            section.bottom_margin = self._parse_margin(margin_bottom)
            section.left_margin = self._parse_margin(margin_left)
            section.right_margin = self._parse_margin(margin_right)
    
    def _setup_styles(self):
        """设置文档样式"""
        # 设置默认中文字体
        self.doc.styles['Normal'].font.name = '宋体'
        self.doc.styles['Normal']._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
        self.doc.styles['Normal'].font.size = Pt(12)
    
    def _set_cell_font(self, cell, font_name: str, font_size: int, bold: bool = False):
        """设置单元格字体"""
        for paragraph in cell.paragraphs:
            for run in paragraph.runs:
                run.font.name = font_name
                run._element.rPr.rFonts.set(qn('w:eastAsia'), font_name)
                run.font.size = Pt(font_size)
                run.font.bold = bold
    
    def _parse_margin(self, margin_str: str) -> Cm:
        """解析边距字符串"""
        value = float(margin_str.replace('cm', ''))
        return Cm(value)
    
    def add_cover_page(
        self,
        company_name: str,
        law_firm_name: str,
        document_number: Optional[str] = None,
        report_year: Optional[str] = None
    ):
        """
        添加封面页
        
        Args:
            company_name: 公司名称
            law_firm_name: 律所名称
            document_number: 文书编号（可选）
            report_year: 报告年度（可选）
        """
        # 添加空行调整位置
        for _ in range(6):
            self.doc.add_paragraph()
        
        # 公司名称
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run(company_name)
        run.font.name = '黑体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
        run.font.size = Pt(22)
        run.font.bold = True
        
        # 空行
        self.doc.add_paragraph()
        
        # 报告标题
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        year_str = report_year if report_year else str(datetime.now().year)
        run = p.add_run(f"{year_str}年度法律顾问服务报告")
        run.font.name = '黑体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
        run.font.size = Pt(26)
        run.font.bold = True
        
        # 空行
        self.doc.add_paragraph()
        self.doc.add_paragraph()
        
        # 文书编号
        if document_number:
            p = self.doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            run = p.add_run(f"文书编号：{document_number}")
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(12)
            
            self.doc.add_paragraph()
            self.doc.add_paragraph()
        
        # 律所名称
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run(law_firm_name)
        run.font.name = '黑体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
        run.font.size = Pt(16)
        run.font.bold = True
        
        # 空行
        self.doc.add_paragraph()
        self.doc.add_paragraph()
        
        # 日期
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        date_str = datetime.now().strftime("%Y年%m月%d日")
        run = p.add_run(date_str)
        run.font.name = '宋体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
        run.font.size = Pt(12)
        
        # 分页
        self.doc.add_page_break()
    
    def add_toc_page(self, sections: List[Dict]):
        """
        添加目录页，支持层级缩进和制表位引导线
        
        Args:
            sections: 章节列表，每项包含：
                - title: 标题文本
                - level: 层级（1=主节，2=子节，3=子子节）
                - page: 页码（可选，默认为 i+2）
                - sub_sections: 子节列表（可选）
        """
        # 目录标题
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run("目  录")
        run.font.name = '黑体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
        run.font.size = Pt(16)
        run.font.bold = True
        
        self.doc.add_paragraph()
        
        # 递归添加目录项
        self._add_toc_items(sections, base_page=2)
        
        self.doc.add_page_break()
    
    def _add_toc_items(self, sections: List[Dict], base_page: int = 2, parent_level: int = 0):
        """
        递归添加目录项
        
        Args:
            sections: 章节列表
            base_page: 基准页码（封面+目录页数）
            parent_level: 父级层级，用于计算当前层级
        """
        for i, section in enumerate(sections):
            # 计算层级
            level = section.get('level', parent_level + 1)
            title = section.get('title', f'第{i+1}章')
            page = section.get('page', base_page + i)
            
            # 清理标题
            clean_title = self._clean_title_markers(title)
            
            p = self.doc.add_paragraph()
            p.paragraph_format.line_spacing = 1.5
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(2)
            
            # 根据层级设置缩进（每级缩进2字符=0.74cm）
            indent_cm = 0.74 * (level - 1)
            if indent_cm > 0:
                p.paragraph_format.left_indent = Cm(indent_cm)
            
            # 标题文本
            run = p.add_run(clean_title)
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(12)
            
            # 添加制表位（右对齐，引导线）
            tab_stop = p.paragraph_format.tab_stops.add_tab_stop(
                Cm(14), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS
            )
            p.add_run('\t')
            
            # 页码
            run = p.add_run(str(page))
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(12)
            
            # 递归处理子节
            sub_sections = section.get('sub_sections', [])
            if sub_sections:
                self._add_toc_items(sub_sections, base_page=page, parent_level=level)
    
    def _get_chapter_number(self, index: int) -> str:
        """获取章节编号"""
        chinese_nums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
        if index < 10:
            return chinese_nums[index]
        else:
            return f"第{index + 1}"
    
    def _clean_title_markers(self, text: str) -> str:
        """
        清理标题中的 markdown 符号和前导标记
        
        清理包括：
        - 前导符号：· - * # 等
        - 前导数字编号：1. 2. 等（在目录/正文中已含）
        - 中文括号编号：(一) (二) 等
        
        Args:
            text: 原始标题文本
            
        Returns:
            清理后的标题文本
        """
        patterns = [
            r'^[·\-\*#]+\s*',  # 前导符号
            r'^\d+\.\s*',  # 前导数字编号
            r'^\([一二三四五六七八九十]+\)\s*',  # 中文括号编号
            r'^\([1-9]\)\s*',  # 数字括号编号
        ]
        
        cleaned = text.strip()
        for pattern in patterns:
            cleaned = re.sub(pattern, '', cleaned)
        
        return cleaned.strip()

    def add_section_title(self, title: str, level: int = 1):
        """
        添加章节标题
        
        Args:
            title: 标题内容
            level: 层级（1-4）
        """
        # 清理标题中的 markdown 符号
        clean_title = self._clean_title_markers(title)
        
        p = self.doc.add_paragraph()
        
        if level == 1:
            # 一级标题：黑体、小二号、加粗
            run = p.add_run(title)
            run.font.name = '黑体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
            run.font.size = Pt(16)
            run.font.bold = True
            p.paragraph_format.space_before = Pt(12)
            p.paragraph_format.space_after = Pt(12)
        elif level == 2:
            # 二级标题：黑体、三号、加粗
            run = p.add_run(title)
            run.font.name = '黑体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
            run.font.size = Pt(14)
            run.font.bold = True
            p.paragraph_format.space_before = Pt(6)
            p.paragraph_format.space_after = Pt(6)
        else:
            # 三级及以下：黑体、小四、加粗
            run = p.add_run(title)
            run.font.name = '黑体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
            run.font.size = Pt(12)
            run.font.bold = True
            p.paragraph_format.space_before = Pt(3)
            p.paragraph_format.space_after = Pt(3)
    
    def add_paragraph_text(self, text: str, is_bold: bool = False, is_underline: bool = False):
        """
        添加正文段落
        
        Args:
            text: 文本内容
            is_bold: 是否加粗
            is_underline: 是否下划线
        """
        # 处理 Markdown 格式
        text = self._clean_markdown(text)
        
        p = self.doc.add_paragraph()
        p.paragraph_format.line_spacing = 1.5
        p.paragraph_format.first_line_indent = Cm(0.74)
        p.paragraph_format.space_before = Pt(3)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        
        # 解析文本中的加粗标记
        parts = re.split(r'(\*\*.*?\*\*|__.*?__)', text)
        for part in parts:
            run = p.add_run()
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(12)
            
            if part.startswith('**') and part.endswith('**'):
                run.text = part[2:-2]
                run.font.bold = True
            elif part.startswith('__') and part.endswith('__'):
                run.text = part[2:-2]
                run.font.underline = True
            else:
                run.text = part
                run.font.bold = is_bold
                run.font.underline = is_underline
    
    def _clean_markdown(self, text: str) -> str:
        """清理 Markdown 标记（仅保留加粗/下划线）"""
        text = re.sub(r'^#+\s*', '', text)
        text = re.sub(r'^>\s*', '', text)
        return text.strip()

    @staticmethod
    def _parse_markdown_table(lines: List[str], start_idx: int) -> Tuple[Optional[List[str]], Optional[List[List[str]]], int]:
        """
        从多行文本中解析 Markdown 表格。

        Args:
            lines: 文本行列表
            start_idx: 表格起始行索引

        Returns:
            (headers, rows, next_idx) 或 (None, None, start_idx) 如果不是表格
        """
        if start_idx >= len(lines):
            return None, None, start_idx

        first = lines[start_idx].strip()
        if not first.startswith('|') or not first.endswith('|'):
            return None, None, start_idx

        headers = [cell.strip() for cell in first.strip('|').split('|')]

        # 检查分隔行
        if start_idx + 1 >= len(lines):
            return None, None, start_idx
        sep = lines[start_idx + 1].strip()
        if not re.match(r'^[\|\-: ]+$', sep):
            return None, None, start_idx

        # 读取数据行
        rows = []
        idx = start_idx + 2
        while idx < len(lines):
            line = lines[idx].strip()
            if not line.startswith('|') or not line.endswith('|'):
                break
            cells = [cell.strip() for cell in line.strip('|').split('|')]
            rows.append(cells)
            idx += 1

        return headers, rows, idx

    def _add_three_line_table_from_parsed(
        self, headers: List[str], rows: List[List[str]]
    ):
        """将解析后的表格渲染为标准三线表（学术论文/公文标准）"""
        num_cols = len(headers)
        if num_cols == 0:
            return

        table = self.doc.add_table(rows=1 + len(rows), cols=num_cols)
        table.alignment = WD_TABLE_ALIGNMENT.CENTER

        # 清除所有边框（关键步骤：移除 Table Grid 样式）
        for row in table.rows:
            for cell in row.cells:
                tcPr = cell._tc.get_or_add_tcPr()
                tcBorders = parse_xml(r'''
                    <w:tcBorders {}>
                        <w:top w:val="nil"/>
                        <w:left w:val="nil"/>
                        <w:bottom w:val="nil"/>
                        <w:right w:val="nil"/>
                    </w:tcBorders>
                '''.format(nsdecls('w')))
                tcPr.append(tcBorders)

        # 表头
        for i, header in enumerate(headers):
            cell = table.rows[0].cells[i]
            cell.text = header
            self._set_cell_font(cell, '黑体', 10, bold=True)  # 10pt 接近五号字
            cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER

            # 添加顶线（1.5磅）
            self._set_cell_border(cell, 'top', 'single', 12)  # 12 = 1.5pt * 8

            # 添加栏目线（0.75磅）
            self._set_cell_border(cell, 'bottom', 'single', 6)  # 6 = 0.75pt * 8

        # 数据行
        for r_idx, row_data in enumerate(rows):
            for c_idx, cell_text in enumerate(row_data):
                if c_idx < num_cols:
                    cell = table.rows[r_idx + 1].cells[c_idx]
                    cell.text = str(cell_text)
                    self._set_cell_font(cell, '宋体', 10, bold=False)  # 10pt 接近五号字
                    cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER

                    # 最后一行添加底线（1.5磅）
                    if r_idx == len(rows) - 1:
                        self._set_cell_border(cell, 'bottom', 'single', 12)

        self.doc.add_paragraph()

    def _set_cell_border(self, cell, border_position: str, border_style: str, border_size: int):
        """设置单元格边框"""
        tc = cell._tc
        tcPr = tc.get_or_add_tcPr()
        tcBorders = tcPr.first_child_found_in('w:tcBorders')
        if tcBorders is None:
            tcBorders = parse_xml(r'<w:tcBorders {}></w:tcBorders>'.format(nsdecls('w')))
            tcPr.append(tcBorders)

        # 设置指定位置的边框
        border_elem = tcBorders.find(qn(f'w:{border_position}'))
        if border_elem is None:
            border_elem = parse_xml(
                f'<w:{border_position} {nsdecls("w")} w:val="{border_style}" w:sz="{border_size}" w:space="0" w:color="000000"/>'
            )
            tcBorders.append(border_elem)
    
    def add_table_three_line(
        self,
        headers: List[str],
        rows: List[List[str]],
        col_widths: Optional[List[float]] = None
    ):
        """
        添加三线表
        
        Args:
            headers: 表头列表
            rows: 数据行列表
            col_widths: 列宽列表（单位：cm，可选）
        """
        if not headers or not rows:
            return
        
        table = self.doc.add_table(rows=1 + len(rows), cols=len(headers))
        table.style = 'Table Grid'
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        
        # 设置列宽
        if col_widths:
            for i, width in enumerate(col_widths):
                for cell in table.columns[i].cells:
                    cell.width = Cm(width)
        
        # 表头
        header_cells = table.rows[0].cells
        for i, header in enumerate(headers):
            header_cells[i].text = header
            self._set_cell_font(header_cells[i], '宋体', 10.5, True)
            # 设置背景色
            shading_elm = parse_xml(
                r'<w:shd {} w:fill="F2F2F2"/>'.format(nsdecls('w'))
            )
            header_cells[i]._tc.get_or_add_tcPr().append(shading_elm)
        
        # 数据行
        for row_idx, row_data in enumerate(rows):
            cells = table.rows[row_idx + 1].cells
            for i, cell_text in enumerate(row_data):
                if i < len(cells):
                    cells[i].text = str(cell_text)
                    self._set_cell_font(cells[i], '宋体', 10.5, False)
        
        # 设置表格间距
        self.doc.add_paragraph()
    
    def add_signature_page(
        self,
        law_firm_name: str,
        license_number: str,
        lawyers: List[Dict],
        attachments: Optional[List[str]] = None
    ):
        """
        添加签署页
        
        Args:
            law_firm_name: 律所名称
            license_number: 执业许可证编号
            lawyers: 律师列表，每项包含 name 和 license_number
            attachments: 附件列表
        """
        self.doc.add_page_break()
        
        # 律所标题
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run(law_firm_name)
        run.font.name = '黑体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
        run.font.size = Pt(16)
        run.font.bold = True
        
        # 许可证编号
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run(f"执业许可证编号：{license_number}")
        run.font.name = '宋体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
        run.font.size = Pt(12)
        
        self.doc.add_paragraph()
        self.doc.add_paragraph()
        
        # 经办律师信息
        for i, lawyer in enumerate(lawyers[:2], 1):
            name = lawyer.get('name', '')
            lawyer_license = lawyer.get('license_number', '')
            
            # 标签
            p = self.doc.add_paragraph()
            run = p.add_run(f"经办律师{i}：")
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(12)
            
            # 签名区（占位）
            p = self.doc.add_paragraph()
            run = p.add_run("_________________（签名）")
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(12)
            
            # 执业证号
            p = self.doc.add_paragraph()
            run = p.add_run(f"执业证号：{lawyer_license}")
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(12)
            
            self.doc.add_paragraph()
        
        # 日期
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        date_str = datetime.now().strftime("%Y年%m月%d日")
        run = p.add_run(date_str)
        run.font.name = '宋体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
        run.font.size = Pt(12)
        
        # 附件清单
        if attachments:
            self.doc.add_paragraph()
            p = self.doc.add_paragraph()
            run = p.add_run("附件：")
            run.font.name = '黑体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '黑体')
            run.font.size = Pt(12)
            run.font.bold = True
            
            for i, attachment in enumerate(attachments, 1):
                p = self.doc.add_paragraph()
                p.paragraph_format.first_line_indent = Cm(0.74)
                run = p.add_run(f"{i}. {attachment}")
                run.font.name = '宋体'
                run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
                run.font.size = Pt(12)
    
    def add_header_footer(
        self,
        company_name: str,
        law_firm_name: str,
        confidential_text: Optional[str] = None
    ):
        """
        添加页眉页脚（修复版）
        
        Args:
            company_name: 公司名称（用于页眉）
            law_firm_name: 律所名称（用于页眉）
            confidential_text: 保密声明（用于页脚）
        """
        sections = self.doc.sections
        for section in sections:
            # 设置首页不同（封面不显示页眉页脚）
            section.different_first_page_header_footer = True
            
            # 页眉
            header = section.header
            header_para = header.paragraphs[0] if header.paragraphs else header.add_paragraph()
            header_para.clear()
            
            # 左侧：文件名称
            run = header_para.add_run(f"{company_name}法律顾问服务报告")
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(10.5)
            
            # 制表位到右侧
            header_para.add_run('\t')
            
            # 右侧：律所名称
            run = header_para.add_run(law_firm_name)
            run.font.name = '宋体'
            run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
            run.font.size = Pt(10.5)
            
            # 设置右对齐制表位
            tab_stop = header_para.paragraph_format.tab_stops.add_tab_stop(
                Cm(14), WD_TAB_ALIGNMENT.RIGHT
            )
            
            # 页脚
            footer = section.footer
            footer_para = footer.paragraphs[0] if footer.paragraphs else footer.add_paragraph()
            footer_para.clear()
            footer_para.alignment = WD_ALIGN_PARAGRAPH.CENTER
            
            # 使用完整的域代码添加页码
            self._add_page_number_field(footer_para)
            
            # 保密声明（如果有）
            if confidential_text:
                footer_para2 = footer.add_paragraph()
                footer_para2.alignment = WD_ALIGN_PARAGRAPH.CENTER
                run = footer_para2.add_run(confidential_text)
                run.font.name = '宋体'
                run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
                run.font.size = Pt(9)
                run.font.color.rgb = RGBColor(128, 128, 128)  # 灰色提示

    def _add_page_number_field(self, paragraph):
        """
        使用完整的 Word 域代码添加页码
        格式：第 X 页
        """
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        
        # "第"字
        run = paragraph.add_run("第 ")
        run.font.name = '宋体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
        run.font.size = Pt(10.5)
        
        # 页码字段（开始）
        run = paragraph.add_run()
        fldChar_begin = OxmlElement('w:fldChar')
        fldChar_begin.set(qn('w:fldCharType'), 'begin')
        run._r.append(fldChar_begin)
        
        # 字段指令
        run = paragraph.add_run()
        instrText = OxmlElement('w:instrText')
        instrText.set(qn('xml:space'), 'preserve')
        instrText.text = 'PAGE \\* MERGEFORMAT'
        run._r.append(instrText)
        
        # 分隔符
        run = paragraph.add_run()
        fldChar_separate = OxmlElement('w:fldChar')
        fldChar_separate.set(qn('w:fldCharType'), 'separate')
        run._r.append(fldChar_separate)
        
        # 字段结果（占位符，Word会自动更新）
        run = paragraph.add_run("1")
        run.font.name = '宋体'
        run.font.size = Pt(10.5)
        
        # 页码字段（结束）
        run = paragraph.add_run()
        fldChar_end = OxmlElement('w:fldChar')
        fldChar_end.set(qn('w:fldCharType'), 'end')
        run._r.append(fldChar_end)
        
        # "页"字
        run = paragraph.add_run(" 页")
        run.font.name = '宋体'
        run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
        run.font.size = Pt(10.5)
    
    def save(self, output_path: str):
        """
        保存文档
        
        Args:
            output_path: 输出文件路径
        """
        self.doc.save(output_path)
        return output_path


def generate_docx_report(
    report_data: Dict,
    output_path: str,
    law_firm_config: Optional[Dict] = None,
    style_config_path: Optional[str] = None
) -> str:
    """
    生成 DOCX 格式报告的主函数
    
    Args:
        report_data: 报告数据（包含 sections, metadata, cover, signature_page）
        output_path: 输出文件路径
        law_firm_config: 律所配置信息（可选，优先使用 report_data 中的）
        style_config_path: 样式配置文件路径
        
    Returns:
        生成的文件路径
    """
    generator = DOCXReportGenerator(style_config_path)

    # 提取信息
    metadata = report_data.get('report_metadata', {})
    company_name = metadata.get('company_name', '客户企业')

    # 律所信息：report_data 内部 law_firm > 参数 law_firm_config > 空白
    internal_firm = metadata.get('law_firm', {})
    law_firm_config = law_firm_config or internal_firm or {}

    # 优先使用 report_data 中已有的 cover / signature_page 结构
    cover = report_data.get('cover', {})
    signature_page = report_data.get('signature_page', {})

    law_firm_name = law_firm_config.get('name', cover.get('law_firm_team', 'XX律师事务所'))
    license_number = law_firm_config.get('license_number', signature_page.get('license_number', ''))
    lawyers = law_firm_config.get('lawyers', [])

    # 如果 lawyers 为空，从 signature_page 构建
    if not lawyers and signature_page:
        lawyers = [
            {"name": signature_page.get("lead_lawyer", ""), "license_number": signature_page.get("lead_lawyer_license", "")},
            {"name": signature_page.get("team_leader", ""), "license_number": signature_page.get("team_leader_license", "")},
        ]
        lawyers = [l for l in lawyers if l["name"]]

    # 生成文书编号
    year = datetime.now().year
    document_number = metadata.get('document_number', f"[{year}]律顾字第001号")

    # 封面年度
    config_start_date = metadata.get('start_date', '')
    config_end_date = metadata.get('end_date', '')
    report_year = metadata.get('year') or str(year)

    # 封面
    generator.add_cover_page(
        company_name=company_name,
        law_firm_name=law_firm_name,
        document_number=document_number,
        report_year=report_year
    )
    
    # 目录
    sections = report_data.get('sections', [])
    generator.add_toc_page(sections)
    
    # 正文章节
    for i, section in enumerate(sections):
        title = section.get('title', '')
        content = section.get('content', '')

        # 章节标题
        generator.add_section_title(title, level=1)

        # 按行解析内容（支持 Markdown 表格、标题、列表）
        lines = content.split('\n')
        j = 0
        while j < len(lines):
            line = lines[j].strip()

            # 跳过空行
            if not line:
                j += 1
                continue

            # Markdown 表格检测
            if line.startswith('|') and line.endswith('|'):
                headers, rows, next_j = DOCXReportGenerator._parse_markdown_table(lines, j)
                if headers is not None:
                    generator._add_three_line_table_from_parsed(headers, rows)
                    j = next_j
                    continue

            # 引用块（> [RISK:L3] 等）
            if line.startswith('>'):
                clean = re.sub(r'^>\s*', '', line)
                if clean.startswith('[') and 'RISK' in clean.upper():
                    p = generator.doc.add_paragraph()
                    p.paragraph_format.left_indent = Cm(0.5)
                    run = p.add_run(clean)
                    run.font.name = '宋体'
                    run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
                    run.font.size = Pt(10.5)
                    run.font.italic = True
                else:
                    generator.add_paragraph_text(clean)
                j += 1
                continue

            # 二级标题（### ）
            if line.startswith('### '):
                generator.add_section_title(line[4:], level=2)
                j += 1
                continue

            # 分隔线
            if re.match(r'^-{3,}$', line) or line == '---':
                j += 1
                continue

            # 列表项
            if line.startswith('- ') or line.startswith('* '):
                generator.add_paragraph_text("• " + line[2:])
                j += 1
                continue

            # 编号项
            if re.match(r'^\d+\.', line):
                generator.add_paragraph_text(line)
                j += 1
                continue

            # 普通段落
            generator.add_paragraph_text(line)
            j += 1
    
    # 签署页
    attachments = report_data.get('attachments', [])
    generator.add_signature_page(
        law_firm_name=law_firm_name,
        license_number=license_number,
        lawyers=lawyers,
        attachments=attachments if attachments else None
    )
    
    # 添加页眉页脚
    generator.add_header_footer(
        company_name=company_name,
        law_firm_name=law_firm_name,
        confidential_text="本报告仅供内部使用，未经许可不得对外披露"
    )
    
    # 保存
    return generator.save(output_path)


# 主函数示例
if __name__ == "__main__":
    # 测试示例
    test_report_data = {
        "report_metadata": {
            "company_name": "XX科技有限公司",
            "contract_period": "2025.1.1-2025.12.31"
        },
        "sections": [
            {
                "title": "一、执行摘要",
                "content": "**服务周期**: 2025.1.1-2025.12.31\n\n本年度共提供法律服务 **156** 项。主要服务类型包括：合同审查 85项、法律咨询 47项、制度建设 6项。\n\n**服务价值亮点**:\n1. 制定《合同管理办法》等重要制度\n2. 妥善处理风险事项 14 项"
            },
            {
                "title": "二、服务概况与数据统计",
                "content": "### 服务类型分布\n\n| 服务类型 | 数量 | 占比 |\n| 合同审查 | 85 | 54.5% |\n| 法律咨询 | 47 | 30.1% |\n| 制度建设 | 6 | 3.8% |"
            }
        ]
    }
    
    test_law_firm_config = {
        "name": "北京市中央律师事务所",
        "license_number": "31110000E00012345",
        "lawyers": [
            {"name": "张律师", "license_number": "11101202010123456"},
            {"name": "李律师", "license_number": "11101201910123457"}
        ]
    }
    
    output = generate_docx_report(
        report_data=test_report_data,
        output_path="test_annual_report.docx",
        law_firm_config=test_law_firm_config
    )
    print(f"报告已生成: {output}")
