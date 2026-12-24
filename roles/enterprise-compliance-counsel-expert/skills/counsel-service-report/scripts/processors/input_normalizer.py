"""
输入归一化器 (Input Normalizer)
==================================
识别多种输入格式并转换为统一的内部数据结构。

支持格式:
- 结构化 JSON/List[Dict]
- 自然语言文本（关键词提取）
- Excel/CSV 表格（行解析）
- DOCX 文件（上传模板/数据）

作者: 律师AI助理团队
版本: v3.0
"""

from typing import Dict, List, Optional, Any, Union
from dataclasses import dataclass, field
from enum import Enum
from datetime import datetime
import re
import json


class InputFormat(Enum):
    """输入格式枚举"""
    STRUCTURED = "structured"       # JSON / List[Dict]
    NATURAL_LANGUAGE = "natural_language"  # 自然语言文本
    TABLE = "table"                   # Excel / CSV
    DOCX = "docx"                     # DOCX 文件
    MIXED = "mixed"                   # 混合格式
    UNKNOWN = "unknown"


class ReportPeriod(Enum):
    """报告周期枚举"""
    MONTHLY = "monthly"
    QUARTERLY = "quarterly"
    ANNUAL = "annual"


@dataclass
class NormalizedServiceItem:
    """归一化后的服务事项"""
    name: str                           # 服务名称
    service_type: str                   # 服务类型（合同审查/法律咨询/...）
    date: Optional[str] = None          # 处理日期
    description: str = ""               # 描述
    result: str = ""                    # 处理结果
    value: Optional[str] = None         # 量化价值（如"降低损失380万"）
    client_department: str = ""         # 需求部门
    attachments: List[str] = field(default_factory=list)  # 附件


@dataclass
class NormalizedDisputeCase:
    """归一化后的争议案件"""
    case_id: str                        # 案件编号（如 L-01）
    title: str                          # 案由/对方
    case_type: str                      # 类型（诉讼/仲裁/诉前/调解）
    current_stage: str = ""             # 当前阶段
    progress: str = ""                  # 本期进展
    next_milestone: str = ""            # 下一节点
    strategy_options: str = ""          # 策略选项与利弊
    cost_estimate: str = ""             # 预估成本区间
    risk_rating: str = "黄"             # 风险评级（红/黄/绿）
    client_decision: str = ""           # 需客户决策


@dataclass
class NormalizedRegulatoryInsight:
    """归一化后的监管动态"""
    insight_type: str                   # 类型（新规施行/典型判例/监管处罚）
    summary: str                        # 内容摘要
    impact: str = ""                    # 对我司影响
    action_suggestion: str = ""          # 行动建议
    source: str = ""                    # 来源


@dataclass
class NormalizedInput:
    """归一化后的完整输入数据"""
    format_detected: InputFormat
    period: ReportPeriod = ReportPeriod.ANNUAL
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    company_info: Dict = field(default_factory=dict)
    service_list: List[NormalizedServiceItem] = field(default_factory=list)
    achievements: List[Dict] = field(default_factory=list)
    risk_matters: List[Dict] = field(default_factory=list)
    dispute_cases: List[NormalizedDisputeCase] = field(default_factory=list)
    regulatory_insights: List[NormalizedRegulatoryInsight] = field(default_factory=list)
    next_period_plan: Dict = field(default_factory=dict)
    lawyer_hours: Optional[int] = None
    market_value_estimate: Optional[str] = None
    annual_strategy_directions: List[str] = field(default_factory=list)
    current_service_package: Optional[Dict] = None
    upgrade_options: List[Dict] = field(default_factory=list)
    missing_fields: List[str] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)


# 服务类型分类规则
SERVICE_TYPE_RULES = {
    "日常法律咨询": ["法律咨询", "法律意见", "咨询", "口头咨询", "书面咨询"],
    "合同审查与修订": ["合同审查", "合同审核", "合同修改", "合同起草", "审查合同", "修订合同"],
    "法律文书支持": ["律师函", "法律意见书", "回复函", "催收函", "法律文书"],
    "会议与谈判支持": ["会议", "谈判", "会务支持", "谈判支持"],
    "争议/风险处理": ["争议", "纠纷", "诉讼", "仲裁", "风险处理", "争议解决", "劳动纠纷"],
    "合规制度输出": ["合规", "制度", "管理办法", "清单", "培训", "合规清单"],
    "尽职调查": ["尽职调查", "尽调", "核查"],
}

PERIOD_KEYWORDS = {
    ReportPeriod.MONTHLY: ["月", "月度", "本月", "上月", "当月"],
    ReportPeriod.QUARTERLY: ["季度", "季", "Q1", "Q2", "Q3", "Q4", "本季度", "上季度"],
    ReportPeriod.ANNUAL: ["年度", "年", "全年", "本年度", "2025", "2026", "2027"],
}


def detect_input_format(raw_input: Any) -> InputFormat:
    """
    自动检测输入格式

    Args:
        raw_input: 原始输入

    Returns:
        InputFormat 枚举值
    """
    if isinstance(raw_input, list):
        if all(isinstance(item, dict) for item in raw_input):
            return InputFormat.STRUCTURED
        elif all(isinstance(item, str) for item in raw_input):
            return InputFormat.TABLE if any("," in item or "\t" in item for item in raw_input) else InputFormat.NATURAL_LANGUAGE

    if isinstance(raw_input, dict):
        # 检查是否包含服务清单特征
        if "service_list" in raw_input or "services" in raw_input:
            return InputFormat.STRUCTURED
        return InputFormat.STRUCTURED

    if isinstance(raw_input, str):
        # 检查是否为文件路径
        if raw_input.endswith((".docx", ".xlsx", ".csv", ".xls")):
            return InputFormat.TABLE if raw_input.endswith((".csv", ".xlsx", ".xls")) else InputFormat.DOCX

        # 检查是否为 JSON
        try:
            parsed = json.loads(raw_input)
            if isinstance(parsed, (list, dict)):
                return InputFormat.STRUCTURED
        except (json.JSONDecodeError, TypeError):
            pass

        # 检查是否为自然语言（包含中文字符且无结构化标记）
        if re.search(r'[\u4e00-\u9fff]', raw_input):
            return InputFormat.NATURAL_LANGUAGE

    return InputFormat.UNKNOWN


def detect_period(text: str) -> ReportPeriod:
    """
    从文本中检测报告周期

    Args:
        text: 输入文本

    Returns:
        ReportPeriod 枚举值
    """
    for period, keywords in PERIOD_KEYWORDS.items():
        for kw in keywords:
            if kw in text:
                return period
    return ReportPeriod.ANNUAL  # 默认年度


def classify_service_type(text: str) -> str:
    """
    分类服务类型

    Args:
        text: 服务名称或描述

    Returns:
        服务类型字符串
    """
    for service_type, keywords in SERVICE_TYPE_RULES.items():
        for keyword in keywords:
            if keyword in text:
                return service_type
    return "其他"


def parse_natural_language(text: str) -> List[NormalizedServiceItem]:
    """
    从自然语言文本中提取服务事项

    Args:
        text: 自然语言文本

    Returns:
        归一化后的服务事项列表
    """
    items = []
    # 提取数量信息
    quantity_patterns = [
        r'(共|合计|总计)\s*(?:处理|完成|提供)?\s*(\d+)\s*(项|个|份|次|件)',
        r'(\d+)\s*(?:份|个|项|次|件)\s*(?:合同|咨询|服务|制度|培训|争议|纠纷)',
    ]

    total_count = 0
    for pattern in quantity_patterns:
        match = re.search(pattern, text)
        if match:
            total_count = int(match.group(2) if match.lastindex >= 2 else match.group(1))

    # 提取服务分类和数量
    category_patterns = [
        r'合同审查[与和]?\s*修订\s*(\d+)\s*份',
        r'法律咨询\s*(\d+)\s*次',
        r'(?:争议|纠纷|风险)处理\s*(\d+)\s*项',
        r'合规[制度输出]*\s*(\d+)\s*(?:份|项|个)',
        r'培训\s*(\d+)\s*次',
        r'制度建设\s*(\d+)\s*项',
        r'律师函\s*(\d+)\s*份',
        r'会议[与和]?\s*谈判支持\s*(\d+)\s*次',
    ]

    extracted = {}
    for pattern in category_patterns:
        match = re.search(pattern, text)
        if match:
            count = int(match.group(1))
            # 确定类型
            if "合同" in pattern:
                service_type = "合同审查与修订"
            elif "咨询" in pattern:
                service_type = "日常法律咨询"
            elif "争议" in pattern or "纠纷" in pattern or "风险" in pattern:
                service_type = "争议/风险处理"
            elif "合规" in pattern or "制度" in pattern:
                service_type = "合规制度输出"
            elif "培训" in pattern:
                service_type = "合规制度输出"
            elif "律师函" in pattern:
                service_type = "法律文书支持"
            elif "会议" in pattern or "谈判" in pattern:
                service_type = "会议与谈判支持"
            else:
                service_type = "其他"
            extracted[service_type] = count

    # 转换为 NormalizedServiceItem
    if extracted:
        for service_type, count in extracted.items():
            items.append(NormalizedServiceItem(
                name=f"{service_type}",
                service_type=service_type,
                result=f"完成{count}项"
            ))
    elif total_count > 0:
        items.append(NormalizedServiceItem(
            name="服务事项汇总",
            service_type="其他",
            result=f"共完成{total_count}项服务"
        ))

    return items


def normalize_input(raw_input: Any, context: Optional[Dict] = None) -> NormalizedInput:
    """
    主归一化入口：将任意格式输入转换为统一的 NormalizedInput 结构

    Args:
        raw_input: 原始输入（任意格式）
        context: 上下文信息（可选，如已知的 company_info、period 等）

    Returns:
        NormalizedInput 归一化数据结构
    """
    result = NormalizedInput()
    ctx = context or {}

    # 检测格式
    result.format_detected = detect_input_format(raw_input)

    # 从上下文或输入中提取周期
    if "period" in ctx:
        result.period = ReportPeriod(ctx["period"]) if isinstance(ctx["period"], str) else ctx["period"]
    elif isinstance(raw_input, str):
        result.period = detect_period(raw_input)
    elif isinstance(raw_input, dict):
        result.period = detect_period(json.dumps(raw_input))

    # 从上下文中提取企业信息
    result.company_info = ctx.get("company_info", {})

    # 按格式处理
    if result.format_detected == InputFormat.STRUCTURED:
        if isinstance(raw_input, list):
            for item in raw_input:
                if isinstance(item, dict):
                    result.service_list.append(NormalizedServiceItem(
                        name=item.get("name", item.get("title", "未命名")),
                        service_type=item.get("type", item.get("service_type", classify_service_type(str(item)))),
                        date=item.get("date", item.get("time")),
                        description=item.get("description", ""),
                        result=item.get("result", ""),
                        value=item.get("value"),
                        client_department=item.get("department", ""),
                    ))
        elif isinstance(raw_input, dict):
            # 从字典中提取各类数据
            result.service_list = [
                NormalizedServiceItem(
                    name=item.get("name", "未命名"),
                    service_type=item.get("type", item.get("service_type", classify_service_type(str(item)))),
                    date=item.get("date", item.get("time")),
                    description=item.get("description", ""),
                    result=item.get("result", ""),
                    value=item.get("value"),
                )
                for item in raw_input.get("service_list", raw_input.get("services", []))
            ]
            result.achievements = raw_input.get("achievements", [])
            result.risk_matters = raw_input.get("risk_matters", [])
            result.company_info.update(raw_input.get("company_info", {}))

            # 提取争议案件
            for case in raw_input.get("dispute_cases", []):
                result.dispute_cases.append(NormalizedDisputeCase(
                    case_id=case.get("case_id", case.get("编号", "")),
                    title=case.get("title", case.get("案由", "")),
                    case_type=case.get("case_type", case.get("类型", "")),
                    current_stage=case.get("current_stage", case.get("阶段", "")),
                    progress=case.get("progress", case.get("进展", "")),
                    next_milestone=case.get("next_milestone", case.get("下一节点", "")),
                    strategy_options=case.get("strategy_options", case.get("策略选项", "")),
                    cost_estimate=case.get("cost_estimate", case.get("成本预估", "")),
                    risk_rating=case.get("risk_rating", case.get("风险评级", "黄")),
                    client_decision=case.get("client_decision", case.get("需客户决策", "")),
                ))

            # 提取监管动态
            for insight in raw_input.get("regulatory_insights", []):
                result.regulatory_insights.append(NormalizedRegulatoryInsight(
                    insight_type=insight.get("type", insight.get("insight_type", "")),
                    summary=insight.get("summary", insight.get("内容摘要", "")),
                    impact=insight.get("impact", insight.get("对我司影响", "")),
                    action_suggestion=insight.get("action_suggestion", insight.get("行动建议", "")),
                    source=insight.get("source", ""),
                ))

            # 年度特有字段
            result.lawyer_hours = raw_input.get("lawyer_hours")
            result.market_value_estimate = raw_input.get("market_value_estimate")
            result.annual_strategy_directions = raw_input.get("annual_strategy_directions", [])
            result.current_service_package = raw_input.get("current_service_package")
            result.upgrade_options = raw_input.get("upgrade_options", [])
            result.next_period_plan = raw_input.get("next_period_plan", {})

    elif result.format_detected == InputFormat.NATURAL_LANGUAGE:
        text = str(raw_input)
        result.service_list = parse_natural_language(text)
        result.company_info = ctx.get("company_info", {})

    elif result.format_detected == InputFormat.TABLE:
        result.warnings.append("表格输入需要安装 openpyxl 库。请提供文件路径或转为结构化数据。")
        result.missing_fields.append("service_list（表格解析需要 openpyxl）")

    elif result.format_detected == InputFormat.DOCX:
        result.warnings.append("DOCX 模板解析需要安装 python-docx 库。请确保文件可访问。")
        result.missing_fields.append("template_source（DOCX 文件路径）")

    else:
        result.warnings.append(f"无法识别输入格式，请提供结构化数据或自然语言描述。")
        result.missing_fields.append("service_list")

    # 检测缺失
    if not result.service_list:
        result.missing_fields.append("service_list（服务事项清单）")
    if not result.company_info.get("name"):
        result.missing_fields.append("company_info.name（企业名称）")

    return result


def extract_period_dates(period: ReportPeriod, year: Optional[str] = None) -> Dict[str, str]:
    """
    根据周期和年份计算起止日期

    Args:
        period: 报告周期
        year: 年份（默认当前年）

    Returns:
        {"start_date": "YYYY-MM-DD", "end_date": "YYYY-MM-DD"}
    """
    year = year or str(datetime.now().year)
    quarter_map = {"Q1": ("01-01", "03-31"), "Q2": ("04-01", "06-30"),
                   "Q3": ("07-01", "09-30"), "Q4": ("10-01", "12-31")}

    if period == ReportPeriod.ANNUAL:
        return {"start_date": f"{year}-01-01", "end_date": f"{year}-12-31"}
    elif period == ReportPeriod.QUARTERLY:
        # 默认取最近一个季度
        month = datetime.now().month
        q = (month - 1) // 3 + 1
        q_key = f"Q{q}"
        if q_key in quarter_map:
            start, end = quarter_map[q_key]
            return {"start_date": f"{year}-{start}", "end_date": f"{year}-{end}"}
    elif period == ReportPeriod.MONTHLY:
        month = datetime.now().month
        last_day = 31
        for m in [4, 6, 9, 11]:
            if month == m:
                last_day = 30
        if month == 2:
            last_day = 29 if int(year) % 4 == 0 and (int(year) % 100 != 0 or int(year) % 400 == 0) else 28
        return {"start_date": f"{year}-{month:02d}-01", "end_date": f"{year}-{month:02d}-{last_day}"}

    return {"start_date": f"{year}-01-01", "end_date": f"{year}-12-31"}


if __name__ == "__main__":
    # 测试自然语言解析
    test_text = """
    服务对象：XX科技有限公司
    合同期限：2026.1.1-2026.12.31
    本季度共处理服务事项89项，包括合同审查45份、法律咨询28次、争议处理8项、合规制度输出8份。
    """
    result = normalize_input(test_text, {"company_info": {"name": "XX科技有限公司", "contract_period": "2026.1.1-2026.12.31"}})
    print(f"格式: {result.format_detected}")
    print(f"周期: {result.period}")
    print(f"服务事项: {len(result.service_list)} 项")
    for item in result.service_list:
        print(f"  - [{item.service_type}] {item.name}: {item.result}")
