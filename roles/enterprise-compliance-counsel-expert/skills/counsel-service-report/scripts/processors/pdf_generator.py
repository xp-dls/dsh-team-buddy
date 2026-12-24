"""
PDF 报告生成器 (PDF Report Generator)
====================================
生成符合中国顶级律所规范的 PDF 格式法律顾问年度服务报告。

支持两种生成方式:
1. DOCX 转换法（推荐）: 先生成 DOCX，再转换为 PDF，保持格式完全一致
2. 直接生成法: 使用 reportlab 直接生成 PDF

作者: 律师AI助理团队
版本: v1.0
"""

from typing import Dict, List, Optional, Any
from datetime import datetime
import os
import subprocess
import tempfile


def convert_docx_to_pdf(docx_path: str, pdf_path: Optional[str] = None) -> str:
    """
    将 DOCX 文件转换为 PDF
    
    支持多种转换方式（按优先级排序）:
    1. LibreOffice (跨平台，推荐)
    2. Microsoft Word COM (Windows 环境)
    3. docx2pdf (Python 库，Windows/Mac)
    
    Args:
        docx_path: DOCX 文件路径
        pdf_path: PDF 输出路径（可选，默认与 DOCX 同路径）
        
    Returns:
        PDF 文件路径
        
    Raises:
        RuntimeError: 转换失败时抛出
    """
    if not os.path.exists(docx_path):
        raise FileNotFoundError(f"DOCX 文件不存在: {docx_path}")
    
    if pdf_path is None:
        pdf_path = docx_path.replace('.docx', '.pdf')
    
    # 确保输出目录存在
    output_dir = os.path.dirname(pdf_path)
    if output_dir and not os.path.exists(output_dir):
        os.makedirs(output_dir)
    
    # 尝试不同的转换方式
    converters = [
        _convert_with_libreoffice,
        _convert_with_docx2pdf,
        _convert_with_word_com,
    ]
    
    last_error = None
    for converter in converters:
        try:
            result = converter(docx_path, pdf_path)
            if result and os.path.exists(pdf_path):
                return pdf_path
        except Exception as e:
            last_error = e
            continue
    
    raise RuntimeError(f"PDF 转换失败，请检查是否安装了转换工具。错误: {last_error}")


def _convert_with_libreoffice(docx_path: str, pdf_path: str) -> bool:
    """使用 LibreOffice 转换"""
    output_dir = os.path.dirname(pdf_path) or '.'
    
    try:
        # 尝试使用 soffice 命令
        cmd = [
            'soffice',
            '--headless',
            '--convert-to', 'pdf',
            '--outdir', output_dir,
            docx_path
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        
        if result.returncode == 0:
            # LibreOffice 生成的文件名可能与预期不同
            base_name = os.path.basename(docx_path).replace('.docx', '.pdf')
            generated_pdf = os.path.join(output_dir, base_name)
            if os.path.exists(generated_pdf) and generated_pdf != pdf_path:
                os.rename(generated_pdf, pdf_path)
            return os.path.exists(pdf_path)
        return False
    except (subprocess.TimeoutExpired, FileNotFoundError):
        return False


def _convert_with_docx2pdf(docx_path: str, pdf_path: str) -> bool:
    """使用 docx2pdf 库转换"""
    try:
        from docx2pdf import convert
        convert(docx_path, pdf_path)
        return os.path.exists(pdf_path)
    except ImportError:
        return False


def _convert_with_word_com(docx_path: str, pdf_path: str) -> bool:
    """使用 Windows Word COM 转换"""
    try:
        import win32com.client
        word = win32com.client.Dispatch("Word.Application")
        word.Visible = False
        
        doc = word.Documents.Open(os.path.abspath(docx_path))
        doc.SaveAs(os.path.abspath(pdf_path), FileFormat=17)  # 17 = PDF
        doc.Close()
        word.Quit()
        
        return os.path.exists(pdf_path)
    except Exception:
        return False


def generate_pdf_from_docx(
    docx_path: str,
    output_path: Optional[str] = None,
    keep_docx: bool = True
) -> Dict[str, str]:
    """
    从 DOCX 生成 PDF 报告
    
    Args:
        docx_path: DOCX 文件路径
        output_path: PDF 输出路径（可选）
        keep_docx: 是否保留 DOCX 文件
        
    Returns:
        包含 docx_path 和 pdf_path 的字典
    """
    if output_path is None:
        output_path = docx_path.replace('.docx', '.pdf')
    
    # 执行转换
    pdf_path = convert_docx_to_pdf(docx_path, output_path)
    
    result = {
        "pdf_path": pdf_path,
        "docx_path": docx_path if keep_docx else None
    }
    
    # 如果不保留 DOCX，则删除
    if not keep_docx and os.path.exists(docx_path):
        os.remove(docx_path)
    
    return result


class PDFGeneratorDirect:
    """
    直接生成 PDF 的生成器（备用方案）
    
    使用 reportlab 直接生成 PDF，适用于:
    - 无法安装 LibreOffice 的环境
    - 需要完全控制 PDF 生成的场景
    
    注意: 此方式在复杂排版（如表格、页眉页脚）方面能力有限
    """
    
    def __init__(self):
        try:
            from reportlab.lib import colors
            from reportlab.lib.pagesizes import A4
            from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak
            from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
            from reportlab.lib.units import cm
            from reportlab.pdfbase import pdfmetrics
            from reportlab.pdfbase.ttfonts import TTFont
            self.has_reportlab = True
        except ImportError:
            self.has_reportlab = False
    
    def generate_simple_pdf(
        self,
        report_data: Dict,
        output_path: str,
        law_firm_config: Dict
    ) -> str:
        """
        生成简单 PDF（备用方案）
        
        Args:
            report_data: 报告数据
            output_path: 输出路径
            law_firm_config: 律所配置
            
        Returns:
            生成的 PDF 路径
        """
        if not self.has_reportlab:
            raise ImportError("请安装 reportlab: pip install reportlab")
        
        from reportlab.lib.pagesizes import A4
        from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib.units import cm
        
        # 创建文档
        doc = SimpleDocTemplate(
            output_path,
            pagesize=A4,
            rightMargin=3.17*cm,
            leftMargin=3.17*cm,
            topMargin=2.54*cm,
            bottomMargin=2.54*cm
        )
        
        # 样式
        styles = getSampleStyleSheet()
        elements = []
        
        # 封面
        metadata = report_data.get('report_metadata', {})
        company_name = metadata.get('company_name', '客户企业')
        law_firm_name = law_firm_config.get('name', 'XX律师事务所')
        year = datetime.now().year
        
        # 添加空行
        for _ in range(10):
            elements.append(Spacer(1, 0.5*cm))
        
        # 公司名称
        title_style = ParagraphStyle(
            'CustomTitle',
            parent=styles['Heading1'],
            fontName='Helvetica-Bold',
            fontSize=22,
            alignment=1,  # 居中
            spaceAfter=30
        )
        elements.append(Paragraph(company_name, title_style))
        
        # 报告标题
        subtitle_style = ParagraphStyle(
            'CustomSubtitle',
            parent=styles['Heading1'],
            fontName='Helvetica-Bold',
            fontSize=20,
            alignment=1,
            spaceAfter=50
        )
        elements.append(Paragraph(f"{year}年度法律顾问服务报告", subtitle_style))
        
        # 律所名称
        firm_style = ParagraphStyle(
            'FirmName',
            parent=styles['Heading2'],
            fontName='Helvetica-Bold',
            fontSize=16,
            alignment=1,
            spaceAfter=20
        )
        elements.append(Paragraph(law_firm_name, firm_style))
        
        # 日期
        date_style = ParagraphStyle(
            'DateStyle',
            parent=styles['Normal'],
            fontSize=12,
            alignment=1
        )
        elements.append(Paragraph(datetime.now().strftime("%Y年%m月%d日"), date_style))
        
        # 分页
        elements.append(PageBreak())
        
        # 正文内容
        sections = report_data.get('sections', [])
        for section in sections:
            title = section.get('title', '')
            content = section.get('content', '')
            
            # 章节标题
            elements.append(Paragraph(title, styles['Heading2']))
            elements.append(Spacer(1, 0.3*cm))
            
            # 内容
            for line in content.split('\n'):
                if line.strip():
                    elements.append(Paragraph(line, styles['Normal']))
            
            elements.append(Spacer(1, 0.5*cm))
        
        # 生成 PDF
        doc.build(elements)
        return output_path


def generate_pdf_report(
    docx_path: str,
    output_path: Optional[str] = None,
    keep_docx: bool = True
) -> Dict[str, str]:
    """
    生成 PDF 报告的主函数
    
    这是推荐的生成方式：先生成 DOCX，再转换为 PDF
    
    Args:
        docx_path: DOCX 文件路径
        output_path: PDF 输出路径（可选）
        keep_docx: 是否保留 DOCX 文件
        
    Returns:
        包含 pdf_path 和 docx_path 的字典
        
    Example:
        >>> result = generate_pdf_report("report.docx", "report.pdf")
        >>> print(result['pdf_path'])
    """
    return generate_pdf_from_docx(docx_path, output_path, keep_docx)


def check_pdf_conversion_availability() -> Dict[str, bool]:
    """
    检查可用的 PDF 转换工具
    
    Returns:
        各工具的可用状态
    """
    availability = {
        "libreoffice": False,
        "docx2pdf": False,
        "word_com": False,
        "reportlab": False
    }
    
    # 检查 LibreOffice
    try:
        result = subprocess.run(['soffice', '--version'], capture_output=True, timeout=5)
        availability["libreoffice"] = result.returncode == 0
    except:
        pass
    
    # 检查 docx2pdf
    try:
        import docx2pdf
        availability["docx2pdf"] = True
    except ImportError:
        pass
    
    # 检查 Word COM (仅 Windows)
    try:
        import win32com.client
        availability["word_com"] = True
    except ImportError:
        pass
    
    # 检查 reportlab
    try:
        import reportlab
        availability["reportlab"] = True
    except ImportError:
        pass
    
    return availability


# 主函数示例
if __name__ == "__main__":
    # 检查可用工具
    print("PDF 转换工具可用性检查:")
    availability = check_pdf_conversion_availability()
    for tool, available in availability.items():
        status = "✓ 可用" if available else "✗ 不可用"
        print(f"  {tool}: {status}")
    
    # 测试转换（如果有示例 DOCX）
    test_docx = "test_annual_report.docx"
    if os.path.exists(test_docx):
        try:
            result = generate_pdf_report(test_docx)
            print(f"\nPDF 生成成功: {result['pdf_path']}")
        except Exception as e:
            print(f"\nPDF 生成失败: {e}")
    else:
        print(f"\n未找到测试文件: {test_docx}")
