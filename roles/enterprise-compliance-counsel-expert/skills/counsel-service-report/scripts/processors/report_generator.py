"""
报告生成器 (Report Generator) v3.0
===================================
模板驱动的报告生成引擎，支持多周期、多模板。

功能:
- 基于模板 JSON 动态生成报告章节
- 支持月度/季度/年度周期自适应
- 整合统计数据、争议案件、监管动态等多维度数据
- 生成 Markdown（中间格式）、DOCX（主要格式）、PDF（补充格式）
- SOFT_DEGRADED 降级机制（数据不足时输出最小骨架）

作者: 律师AI助理团队
版本: v3.0
"""

from typing import Dict, List, Optional, Any
from dataclasses import dataclass, field
from datetime import datetime
import json
import os
import re

try:
    from .service_statistics import ReportPeriod, calculate_statistics, check_completeness, generate_statistics_summary
except ImportError:
    from service_statistics import ReportPeriod, calculate_statistics, check_completeness, generate_statistics_summary

try:
    from .template_manager import TemplateManager
except ImportError:
    from template_manager import TemplateManager

try:
    from .input_normalizer import NormalizedInput
except ImportError:
    from input_normalizer import NormalizedInput

try:
    from .docx_generator import generate_docx_report
except ImportError:
    try:
        from docx_generator import generate_docx_report
    except ImportError:
        generate_docx_report = None

try:
    from .pdf_generator import generate_pdf_report
except ImportError:
    try:
        from pdf_generator import generate_pdf_report
    except ImportError:
        generate_pdf_report = None


@dataclass
class ReportConfig:
    """报告配置"""
    period: ReportPeriod = ReportPeriod.ANNUAL
    template_id: Optional[str] = None
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    year: Optional[str] = None
    output_formats: List[str] = field(default_factory=lambda: ["docx", "markdown"])
    output_dir: str = "."
    include_cover: bool = True
    include_toc: bool = True
    include_signature: bool = True
    law_firm_config: Optional[Dict] = None


PERIOD_LABELS = {
    ReportPeriod.MONTHLY: {"label": "月度", "short": "月", "prefix": "本月", "next": "下月"},
    ReportPeriod.QUARTERLY: {"label": "季度", "short": "季度", "prefix": "本季度", "next": "下季度"},
    ReportPeriod.ANNUAL: {"label": "年度", "short": "年度", "prefix": "本年度", "next": "下一年度"},
}

CHINESE_NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
                '十一', '十二', '十三', '十四', '十五']


def get_chinese_num(n: int) -> str:
    """数字转中文"""
    if 1 <= n <= 15:
        return CHINESE_NUMS[n - 1]
    return str(n)


def generate_report_from_template(
    normalized_input: NormalizedInput,
    config: ReportConfig,
    template_manager: Optional[TemplateManager] = None,
) -> Dict[str, Any]:
    """
    模板驱动的主生成入口

    Args:
        normalized_input: 归一化后的输入数据
        config: 报告配置
        template_manager: 模板管理器（可选，默认自动初始化）

    Returns:
        完整报告数据字典
    """
    period = config.period
    period_info = PERIOD_LABELS[period]
    company_name = normalized_input.company_info.get("name", "企业客户")

    # 初始化模板管理器
    if template_manager is None:
        template_manager = TemplateManager()

    # 获取模板
    template_data = template_manager.get_template_data(config.template_id, period.value)
    if not template_data:
        template_data = template_manager.get_template_data("standard-comprehensive", period.value)
    if not template_data:
        return _generate_soft_degraded(normalized_input, config, "无法加载模板")

    # 检查数据完整度
    service_list_dicts = [
        {"name": s.name, "type": s.service_type, "date": s.date,
         "description": s.description, "result": s.result}
        for s in normalized_input.service_list
    ]
    completeness = check_completeness(
        service_list_dicts, period, config.start_date, config.end_date, config.year
    )

    if completeness["level"] == "严重不足":
        return _generate_soft_degraded(normalized_input, config, completeness["message"])

    # 计算统计
    statistics = calculate_statistics(
        service_list_dicts, period, config.start_date, config.end_date, config.year
    )

    # 加载律所配置
    law_firm = config.law_firm_config or _load_law_firm_config()

    # 构建报告
    report_data = {
        "report_metadata": {
            "generated_at": datetime.now().isoformat(),
            "template_id": config.template_id or "standard-comprehensive",
            "period": period.value,
            "period_label": period_info["label"],
            "company_name": company_name,
            "start_date": config.start_date,
            "end_date": config.end_date,
            "status": "draft",
            "risk_level": "L2",
            "completeness": completeness,
            "law_firm": law_firm,
        },
        "sections": [],
        "cover": _generate_cover(normalized_input, config, template_data, law_firm),
        "appendix": _generate_appendix(normalized_input, template_data),
        "signature_page": _generate_signature_page(config, law_firm),
    }

    # 动态生成章节
    sections_def = template_data.get("sections", [])
    section_counter = 0

    for sec_def in sections_def:
        # 检查周期适用性
        periods = sec_def.get("periods", ["monthly", "quarterly", "annual"])
        if period.value not in periods and periods:
            continue

        section_counter += 1
        title = _resolve_section_title(sec_def, period)

        content = _generate_section_content(
            sec_def, section_counter, period, normalized_input,
            statistics, completeness, template_data, law_firm
        )

        report_data["sections"].append({
            "section_id": sec_def.get("section_id", section_counter),
            "title": title,
            "content": content,
            "risk_level": _get_section_risk_level(sec_def),
        })

    # 生成 Markdown 输出
    md_content = _render_markdown(report_data)
    report_data["markdown_content"] = md_content

    # 写入文件
    safe_name = company_name.replace(' ', '_').replace('/', '_')
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    base_filename = f"{safe_name}_{period_info['label']}服务报告_{timestamp}"

    output_files = {}
    os.makedirs(config.output_dir, exist_ok=True)

    if "markdown" in config.output_formats:
        md_path = os.path.join(config.output_dir, f"{base_filename}.md")
        with open(md_path, 'w', encoding='utf-8') as f:
            f.write(md_content)
        output_files["markdown"] = md_path

    # DOCX 生成
    if "docx" in config.output_formats:
        if generate_docx_report is not None:
            try:
                docx_path = os.path.join(config.output_dir, f"{base_filename}.docx")
                # 查找样式配置
                style_cfg = os.path.join(
                    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                    "templates", "docx_style_config.json"
                )
                generate_docx_report(
                    report_data=report_data,
                    output_path=docx_path,
                    law_firm_config=config.law_firm_config,
                    style_config_path=style_cfg if os.path.exists(style_cfg) else None,
                )
                output_files["docx"] = docx_path
            except Exception as e:
                report_data.setdefault("_warnings", []).append(f"DOCX 生成失败: {e}")
        else:
            report_data.setdefault("_warnings", []).append("python-docx 未安装，跳过 DOCX 生成。安装命令：pip install python-docx")

    # PDF 生成（需 DOCX 先生成）
    if "pdf" in config.output_formats and output_files.get("docx"):
        if generate_pdf_report is not None:
            try:
                pdf_path = os.path.join(config.output_dir, f"{base_filename}.pdf")
                generate_pdf_report(output_files["docx"], pdf_path)
                output_files["pdf"] = pdf_path
            except Exception as e:
                report_data.setdefault("_warnings", []).append(f"PDF 生成失败: {e}")
        else:
            report_data.setdefault("_warnings", []).append("PDF 转换工具不可用，跳过 PDF 生成。")

    report_data["output_files"] = output_files
    return report_data


def _resolve_section_title(sec_def: Dict, period: ReportPeriod) -> str:
    """解析章节标题（周期自适应）"""
    period_titles = sec_def.get("period_titles", {})
    if period.value in period_titles:
        return period_titles[period.value]

    title_pattern = sec_def.get("title_pattern", "")
    if not title_pattern:
        return sec_def.get("title", "未命名章节")

    period_info = PERIOD_LABELS[period]
    title = title_pattern.replace("{period_label}", period_info["label"])
    title = title.replace("{period_prefix}", period_info["prefix"])
    title = title.replace("{period_next_label}", period_info["next"])
    title = title.replace("{period_short}", period_info["short"])
    return title


def _get_section_risk_level(sec_def: Dict) -> str:
    """获取章节风险等级"""
    title = sec_def.get("title", "")
    if "争议解决" in title or "争议案件" in title:
        return "L3"
    if "重大风险" in title or "红色风险" in title:
        return "L3"
    return "L2"


def _generate_section_content(
    sec_def: Dict, section_num: int, period: ReportPeriod,
    normalized_input: NormalizedInput, statistics: Any,
    completeness: Dict, template_data: Dict, law_firm: Dict,
) -> str:
    """根据章节定义动态生成内容"""
    sec_id = sec_def.get("section_id", section_num)
    lines = []
    period_info = PERIOD_LABELS[period]

    # === 第一章：服务总览 ===
    if sec_id == 1:
        total = statistics.total_count
        lines.append(f"本{period_info['prefix']}共完成法律咨询、合同审查、合规支持、争议处理及监管响应等服务事项 **{total}** 项，关键业务环节法律风险整体可控。")

        # 风险统计
        risk_matters = normalized_input.risk_matters
        red_count = len([r for r in risk_matters if r.get("level") == "红" or r.get("risk_level") == "红"])
        yellow_count = len([r for r in risk_matters if r.get("level") == "黄" or r.get("risk_level") == "黄"])
        green_count = len([r for r in risk_matters if r.get("level") == "绿" or r.get("risk_level") == "绿"])
        lines.append("")
        lines.append(f"重大风险（红）：{red_count}项")
        lines.append(f"一般风险（黄）：{yellow_count}项")
        lines.append(f"提示风险（绿）：{green_count}项")

        # 规避损失（季度/年度）
        if period in (ReportPeriod.QUARTERLY, ReportPeriod.ANNUAL):
            loss = normalized_input.market_value_estimate or "（请补充）"
            lines.append("")
            lines.append(f"本{period_info['prefix']}规避潜在损失估算：约 {loss} 万元")

        # 成果概要
        achievements = normalized_input.achievements
        if achievements:
            lines.append("")
            lines.append(f"通过条款优化、合规前置与争议策略部署，本{period_info['prefix']}有效支持贵司关键目标达成。")

    # === 第二章：服务范围与工作机制 ===
    elif sec_id == 2:
        lines.append("**基础法律顾问服务**：日常咨询、合同审查与修订、法律文书起草、会议谈判支持、风险识别与跟踪。")
        lines.append("")
        lines.append("**工作留痕与质控**：所有服务均通过工作台账、邮件、会议纪要或签批记录形成可核查证据链；重大事项实行\"主办律师负责 + 内部复核\"机制。")

    # === 第三章：量化服务数据 ===
    elif sec_id == 3:
        lines.append("| 服务模块 | 完成量 | 主要交付物 | 覆盖场景 |")
        lines.append("|----------|--------|------------|----------|")

        modules = [
            ("日常法律咨询", "咨询纪要/邮件回复", "用工/合同/合规/争议"),
            ("合同审查与修订", "审查意见/修订稿", "采购/销售/合作/渠道"),
            ("法律文书支持", "律师函/法律意见书", "催收/异议处理/争议预防"),
            ("会议与谈判支持", "会议纪要/谈判要点表", "供应商/客户/风控会"),
            ("风险识别与跟踪", "风险登记表/整改清单", "红/黄/绿三级风险"),
            ("合规制度输出", "合规清单/制度建议", "流程固化/审批嵌入"),
        ]

        by_type = statistics.by_type
        for module, deliverables, scenarios in modules:
            count = by_type.get(module, 0)
            if count > 0:
                lines.append(f"| {module} | {count} | {deliverables} | {scenarios} |")
            else:
                lines.append(f"| {module} | — | {deliverables} | {scenarios} |")

        # 环比（季度/年度）
        if period in (ReportPeriod.QUARTERLY, ReportPeriod.ANNUAL) and statistics.comparison:
            lines.append("")
            total_change = statistics.comparison.get("total_change", "→N/A")
            lines.append(f"**{period_info['prefix']}变化**：总量{total_change}")
            if statistics.comparison.get("type_changes"):
                for t, change in statistics.comparison["type_changes"].items():
                    lines.append(f"- {t}：{change}")

    # === 第四章：重点业务成果与商业价值 ===
    elif sec_id == 4:
        achievements = normalized_input.achievements
        if achievements:
            for ach in achievements[:5]:
                name = ach.get("name", ach.get("title", ""))
                desc = ach.get("description", ach.get("result", ""))
                value = ach.get("value", "")
                lines.append(f"**{name}**")
                if desc:
                    lines.append(f"{desc}")
                if value:
                    lines.append(f"量化价值：{value}")
                lines.append("")
        else:
            lines.append("（请补充本周期重点业务成果）")

    # === 第五章：争议解决与案件进展 ===
    elif sec_id == 5:
        lines.append(f"> [RISK:L3] 本章节涉及争议策略判断，必须由执业律师独立复核。")
        lines.append("")
        dispute_cases = normalized_input.dispute_cases
        if dispute_cases:
            lines.append("| 案件编号 | 案由/对方 | 类型 | 当前阶段 | 本{period_info['short']}进展 | 下一节点 | 风险评级 | 需客户决策 |")
            lines.append("|----------|----------|------|----------|------------------|----------|----------|------------|")
            for case in dispute_cases:
                lines.append(f"| {case.case_id} | {case.title} | {case.case_type} | {case.current_stage} | {case.progress} | {case.next_milestone} | {case.risk_rating} | {case.client_decision} |")
        else:
            lines.append(f"本{period_info['prefix']}无新增争议案件。")

    # === 第六章：行业与监管动态洞察 ===
    elif sec_id == 6:
        insights = normalized_input.regulatory_insights
        if insights:
            lines.append("| 动态类型 | 内容摘要 | 对我司影响 | 行动建议 |")
            lines.append("|----------|----------|------------|----------|")
            for ins in insights:
                lines.append(f"| {ins.insight_type} | {ins.summary} | {ins.impact} | {ins.action_suggestion} |")
        else:
            lines.append("（请补充本周期行业与监管动态）")

    # === 第七章：风险与合规提示 ===
    elif sec_id == 7:
        risk_matters = normalized_input.risk_matters
        if not risk_matters:
            lines.append(f"本{period_info['prefix']}关键业务环节法律风险整体可控，无重大合规风险。")
        else:
            # 红色风险
            reds = [r for r in risk_matters if r.get("level") in ("红", "red", "高")]
            if reds:
                lines.append("### 重大风险（红）")
                lines.append("")
                lines.append(f"> [RISK:L3] 以下风险事项需特别关注。")
                for r in reds:
                    lines.append(f"- **{r.get('name', r.get('type', '未命名'))}**：{r.get('description', r.get('result', ''))}")
                lines.append("")

            # 黄色风险
            yellows = [r for r in risk_matters if r.get("level") in ("黄", "yellow", "中")]
            if yellows:
                lines.append("### 一般风险（黄）")
                lines.append("")
                for r in yellows:
                    lines.append(f"- **{r.get('name', r.get('type', '未命名'))}**：{r.get('description', r.get('result', ''))}")
                lines.append("")

            # 绿色提示
            greens = [r for r in risk_matters if r.get("level") in ("绿", "green", "低")]
            if greens:
                lines.append("### 提示风险（绿）")
                lines.append("")
                for r in greens:
                    lines.append(f"- **{r.get('name', r.get('type', '未命名'))}**：{r.get('description', r.get('result', ''))}")

    # === 第八章：风险治理成熟度评估（季度/年度独有） ===
    elif sec_id == 8:
        lines.append("| 维度 | 期初状态 | 期末状态 | 提升效果 |")
        lines.append("|------|----------|----------|----------|")
        lines.append("| 合同管理 | （请补充） | （请补充） | （请补充） |")
        lines.append("| 合规响应 | （请补充） | （请补充） | （请补充） |")
        lines.append("| 争议预防 | （请补充） | （请补充） | （请补充） |")

    # === 第九章：下期服务计划与配合事项 ===
    elif sec_id == 9:
        plan = normalized_input.next_period_plan
        if plan:
            if period == ReportPeriod.QUARTERLY:
                items = plan.get("items", [])
                if items:
                    lines.append("| 优先级 | 工作主题 | 目标 | 关键里程碑 | 所需客户配合 |")
                    lines.append("|--------|----------|------|------------|--------------|")
                    for item in items[:8]:
                        lines.append(f"| {item.get('priority', 'P2')} | {item.get('topic', '')} | {item.get('goal', '')} | {item.get('milestone', '')} | {item.get('cooperation', '')} |")
                else:
                    lines.append("（请补充下季度工作路线图）")
            else:
                work_items = plan.get("work_items", plan.get("items", []))
                for item in work_items[:8]:
                    lines.append(f"- {item.get('topic', item.get('name', str(item)))}")
        else:
            lines.append(f"（请补充{period_info['next']}服务计划）")

        # 客户配合事项
        cooperation = plan.get("cooperation_items", [])
        if cooperation:
            lines.append("")
            lines.append("### 客户配合事项")
            lines.append("")
            lines.append("| 事项编号 | 需客户提供/决策内容 | 责任部门 | 截止日期 | 未完成影响 |")
            lines.append("|----------|---------------------|----------|----------|------------|")
            for item in cooperation[:5]:
                lines.append(f"| {item.get('id', '')} | {item.get('content', '')} | {item.get('department', '')} | {item.get('deadline', '')} | {item.get('impact', '')} |")

    else:
        lines.append("（章节内容待生成）")

    # 附加免责声明
    if _get_section_risk_level(sec_def) == "L3":
        lines.append("")
        lines.append(f"> [RISK:L3] 以上内容涉及专业法律判断，需执业律师独立复核后方可使用。")

    return "\n".join(lines)


def _generate_cover(normalized_input: NormalizedInput, config: ReportConfig,
                    template_data: Dict, law_firm: Dict) -> Dict:
    """生成封面信息"""
    period_info = PERIOD_LABELS[config.period]
    company_name = normalized_input.company_info.get("name", "企业客户")
    firm_name = law_firm.get("name", "律师事务所")

    return {
        "client_logo": normalized_input.company_info.get("logo", None),
        "law_firm_team": f"{firm_name} 法律顾问团队",
        "report_title": f"法律顾问{period_info['label']}服务报告",
        "report_period": f"{config.start_date or '—'}—{config.end_date or '—'}",
        "report_to": f"{company_name} 管理层",
        "report_date": datetime.now().strftime("%Y年%m月%d日"),
        "lead_lawyer": _format_lawyer_line(law_firm),
        "contact_info": _format_contact(law_firm),
        "disclaimer": f"本报告基于本{period_info['label']}服务所掌握的事实与资料编制，不构成对未来事项的保证。如贵司经营事实或材料发生重大变化，请及时告知以便重新评估。",
    }


def _generate_signature_page(config: ReportConfig, law_firm: Dict) -> Dict:
    """生成签署页"""
    lawyers = law_firm.get("lawyers", [])
    firm_name = law_firm.get("name", "律师事务所")
    license_no = law_firm.get("license_number", "")

    return {
        "lead_lawyer": lawyers[0].get("name", "") if lawyers else "",
        "lead_lawyer_license": lawyers[0].get("license_number", "") if lawyers else "",
        "team_leader": lawyers[1].get("name", "") if len(lawyers) > 1 else lawyers[0].get("name", "") if lawyers else "",
        "team_leader_license": lawyers[1].get("license_number", "") if len(lawyers) > 1 else lawyers[0].get("license_number", "") if lawyers else "",
        "law_firm_name": firm_name,
        "license_number": license_no,
        "date": datetime.now().strftime("%Y年%m月%d日"),
    }


def _generate_appendix(normalized_input: NormalizedInput, template_data: Dict) -> List[Dict]:
    """生成附件索引"""
    default_items = [
        {"id": "A", "title": f"{PERIOD_LABELS[normalized_input.period]['prefix']}合同审查清单"},
        {"id": "B", "title": "咨询与文书支持清单"},
        {"id": "C", "title": "风险整改与留痕索引"},
        {"id": "D", "title": "争议案件档案索引"},
    ]
    return default_items


def _format_lawyer_line(law_firm: Dict) -> str:
    """格式化律师信息行"""
    lawyers = law_firm.get("lawyers", [])
    if not lawyers:
        return ""
    names = [l.get("name", "") for l in lawyers[:2]]
    team = law_firm.get("team_name", "")
    return f"{names[0]}｜{team}" if team else names[0]


def _format_contact(law_firm: Dict) -> str:
    """格式化联系方式"""
    phone = law_firm.get("phone", "")
    email = law_firm.get("email", "")
    parts = [p for p in [phone, email] if p]
    return "｜".join(parts)


def _load_law_firm_config() -> Dict:
    """加载律所配置"""
    # 尝试从 user-profile.json 加载
    base_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    profile_path = os.path.join(base_dir, "config", "user-profile.json")

    if os.path.exists(profile_path):
        try:
            with open(profile_path, 'r', encoding='utf-8') as f:
                return json.load(f)
        except (json.JSONDecodeError, IOError):
            pass

    return {"name": "律师事务所", "lawyers": []}


def _generate_soft_degraded(normalized_input: NormalizedInput, config: ReportConfig, reason: str) -> Dict[str, Any]:
    """生成 SOFT_DEGRADED 最小骨架"""
    period_info = PERIOD_LABELS[config.period]
    company_name = normalized_input.company_info.get("name", "企业客户")

    lines = []
    lines.append(f"> **RISK:L2** 本文件为专业底稿，须经执业律师审核确认后方可使用。")
    lines.append("")
    lines.append(f"# {company_name} 法律顾问{period_info['label']}服务报告（草稿）")
    lines.append("")
    lines.append(f"**状态**: 数据不足 — {reason}")
    lines.append("")
    lines.append("---")
    lines.append("")

    # C) 待补充事实清单
    lines.append("## C. 待补充事实清单")
    lines.append("")
    missing = normalized_input.missing_fields
    if missing:
        for i, m in enumerate(missing, 1):
            impact = "content_detail"
            if "service" in m.lower():
                impact = "boundary"
            lines.append(f"{i}. **{m}** — 影响程度：{impact}")
    else:
        lines.append("1. **service_list** — 服务事项清单（影响报告数据完整性）")
        lines.append("2. **company_info** — 客户公司信息（影响封面和整体呈现）")
    lines.append("")

    # D) 治理与禁区
    lines.append("## D. 治理与禁区")
    lines.append("")
    lines.append("本报告**不输出**以下内容：")
    lines.append("- 确定性胜诉把握或败诉风险量化结论")
    lines.append("- 对第三方（如对方当事人、供应商）的法律评价")
    lines.append("- 超出已有事实和数据范围的推测性结论")
    lines.append("- 未经核实的金额估算（除非用户提供原始数据）")
    lines.append("")

    # G) 下一步行动
    lines.append("## G. 下一步行动")
    lines.append("")
    lines.append("为生成完整报告，请补充以下信息：")
    lines.append("1. 提供本周期法律服务事项清单（至少包含：服务名称、类型、日期、简要描述）")
    lines.append("2. 确认客户公司全称和报告期间")
    lines.append("3. 如有争议案件或重大风险事项，请一并提供")
    lines.append("")
    lines.append(f"数据完整度要求（{period_info['label']}）：{config.period.value == 'monthly' and '≥20天' or config.period.value == 'quarterly' and '≥3个月' or '≥12个月'}")

    return {
        "report_metadata": {
            "generated_at": datetime.now().isoformat(),
            "status": "soft_degraded",
            "risk_level": "L2",
            "degraded_reason": reason,
            "period": config.period.value,
            "company_name": company_name,
        },
        "markdown_content": "\n".join(lines),
        "sections": [],
        "output_files": {},
    }


def _render_markdown(report_data: Dict) -> str:
    """将报告数据渲染为 Markdown"""
    lines = []
    meta = report_data.get("report_metadata", {})

    # 风险声明
    lines.append(f"> **RISK:L2** 本文件为专业底稿，须经执业律师审核确认后方可使用。本文件不构成法律意见，不替代律师独立专业判断。")
    lines.append("")

    # 封面信息
    cover = report_data.get("cover", {})
    if cover:
        lines.append(f"# {cover.get('law_firm_team', '')}")
        lines.append("")
        lines.append(f"# {cover.get('report_title', '')}")
        lines.append("")
        for key in ["report_period", "report_to", "report_date", "lead_lawyer", "contact_info"]:
            label = key.replace("_", " ").title()
            val = cover.get(key, "")
            if val:
                lines.append(f"**{label}**: {val}")
        lines.append("")
        if cover.get("disclaimer"):
            lines.append(f"> **重要提示**：{cover['disclaimer']}")
            lines.append("")

    lines.append("---")
    lines.append("")

    # 执行摘要（年度）
    period = meta.get("period", "annual")
    if period == "annual":
        lines.append("## 执行摘要")
        lines.append("")
        stats_summary = generate_statistics_summary(report_data.get("_statistics", type('obj', (), {'total_count': 0, 'by_type': {}, 'comparison': None, 'peak_periods': [], 'period': type('obj', (), {'value': 'annual'})})()))
        lines.append("（执行摘要将在数据完整后生成）")
        lines.append("")
        lines.append("---")
        lines.append("")

    # 正文章节
    chinese_counter = 0
    for section in report_data.get("sections", []):
        chinese_counter += 1
        title = section.get("title", "")
        content = section.get("content", "")
        risk = section.get("risk_level", "L2")

        lines.append(f"## {get_chinese_num(chinese_counter)}、{title}")
        lines.append("")
        lines.append(content)
        lines.append("")
        lines.append("---")
        lines.append("")

    # 附件索引
    appendix = report_data.get("appendix", [])
    if appendix:
        lines.append("## 附件索引")
        lines.append("")
        for item in appendix:
            lines.append(f"- 附录{item['id']}：{item['title']}")
        lines.append("")

    # 签署页
    sig = report_data.get("signature_page", {})
    if sig:
        lines.append("---")
        lines.append("")
        lines.append(f"主办律师：__________________")
        if sig.get("team_leader"):
            lines.append(f"团队负责人：__________________")
        lines.append("")
        lines.append(f"**{sig.get('law_firm_name', '')}**（盖章）")
        lines.append(f"日期：{sig.get('date', '')}")
        lines.append("")
        lines.append(f"> **RISK:L2** 本报告为草稿，需经执业律师审核确认后方可交付客户。")

    return "\n".join(lines)


if __name__ == "__main__":
    from input_normalizer import normalize_input, ReportPeriod as IP

    test_input = {
        "company_info": {"name": "XX科技有限公司", "contract_period": "2026.1.1-2026.12.31"},
        "service_list": [
            {"name": "审查销售合同", "type": "合同审查与修订", "date": "2026-01-15", "description": "客户采购合同审查"},
            {"name": "法律咨询-用工问题", "type": "日常法律咨询", "date": "2026-01-20", "description": "员工竞业协议咨询"},
        ],
        "risk_matters": [
            {"name": "供应商资质风险", "level": "黄", "description": "3家供应商缺少安全生产资质", "result": "已发整改通知"},
        ],
        "achievements": [
            {"name": "合同模板V2.0", "description": "统一责任上限和验收标准", "value": "预计降低争议率30%"},
        ],
    }

    normalized = normalize_input(test_input)
    config = ReportConfig(period=ReportPeriod.MONTHLY, year="2026")
    report = generate_report_from_template(normalized, config)

    print(f"状态: {report['report_metadata']['status']}")
    print(f"章节数: {len(report['sections'])}")
    for sec in report.get("sections", []):
        print(f"  - {sec['title']} [{sec.get('risk_level', 'L2')}]")
    if report.get("markdown_content"):
        print("\n" + "=" * 50)
        print(report["markdown_content"][:500])
