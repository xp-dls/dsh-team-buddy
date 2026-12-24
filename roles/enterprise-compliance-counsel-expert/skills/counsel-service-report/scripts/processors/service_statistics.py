"""
服务数据统计器 (Service Statistics)
==================================
统计分析法律服务数据，支持月度/季度/年度周期感知统计。

功能:
- 统计服务事项总数量和类型分布
- 分析服务密度（按月/周/日，根据周期自动调整）
- 计算各类服务占比
- 支持环比/同比变化计算
- 识别服务高峰时段

作者: 律师AI助理团队
版本: v3.0
"""

from typing import List, Dict, Optional, Any
from dataclasses import dataclass, field
from datetime import datetime
from collections import Counter, defaultdict
from enum import Enum
import re


class ReportPeriod(Enum):
    """报告周期枚举"""
    MONTHLY = "monthly"
    QUARTERLY = "quarterly"
    ANNUAL = "annual"


@dataclass
class ServiceStatistics:
    """服务统计数据"""
    total_count: int
    by_type: Dict[str, int]
    by_month: Dict[str, int]
    by_quarter: Dict[str, int]
    type_percentage: Dict[str, float]
    monthly_density: Dict[str, float]
    peak_periods: List[str]
    comparison: Optional[Dict[str, Any]] = None  # 环比/同比数据
    period: ReportPeriod = ReportPeriod.ANNUAL
    statistics_metadata: Dict = field(default_factory=dict)


# 服务类型分类规则（与 v2.0 兼容，扩展分类）
SERVICE_TYPE_RULES = {
    "日常法律咨询": ["法律咨询", "法律意见", "咨询", "口头咨询", "书面咨询"],
    "合同审查与修订": ["合同审查", "合同审核", "合同修改", "合同起草", "审查合同", "修订合同"],
    "法律文书支持": ["律师函", "法律意见书", "回复函", "催收", "法律文书"],
    "会议与谈判支持": ["会议", "谈判", "会务支持"],
    "争议/风险处理": ["风险", "纠纷", "诉讼", "仲裁", "争议解决"],
    "合规制度输出": ["合规", "制度建设", "制度制定", "制度修订", "管理办法", "培训", "合规清单"],
    "尽职调查": ["尽职调查", "尽调", "核查"],
    "其他": []
}

# 周期完整度标准
PERIOD_COMPLETENESS = {
    ReportPeriod.MONTHLY: {
        "full": 20,       # 天
        "basic": 15,
        "incomplete": 10,
        "insufficient": 0,
        "unit": "天",
    },
    ReportPeriod.QUARTERLY: {
        "full": 3,        # 月
        "basic": 2,
        "incomplete": 1,
        "insufficient": 0,
        "unit": "月",
    },
    ReportPeriod.ANNUAL: {
        "full": 12,
        "basic": 10,
        "incomplete": 6,
        "insufficient": 0,
        "unit": "月",
    },
}


def classify_service_type(service_name: str, service_desc: str = "") -> str:
    """分类服务类型"""
    combined_text = service_name + service_desc
    for service_type, keywords in SERVICE_TYPE_RULES.items():
        for keyword in keywords:
            if keyword in combined_text:
                return service_type
    return "其他"


def extract_month(date_str: str) -> Optional[str]:
    """从日期字符串提取月份"""
    patterns = [
        r'(\d{4})[年\-/](\d{1,2})',
        r'(\d{1,2})月',
    ]
    for pattern in patterns:
        match = re.search(pattern, date_str)
        if match:
            groups = match.groups()
            if len(groups) == 2:
                year = groups[0]
                month = groups[1].zfill(2)
                return f"{year}-{month}"
            elif len(groups) == 1:
                month = groups[0].zfill(2)
                current_year = datetime.now().year
                return f"{current_year}-{month}"
    return None


def get_quarter(month: str) -> str:
    """根据月份获取季度"""
    try:
        month_num = int(month.split('-')[1])
        quarter = (month_num - 1) // 3 + 1
        return f"Q{quarter}"
    except Exception:
        return "未知季度"


def calculate_change(current: float, previous: Optional[float]) -> str:
    """计算变化百分比并返回格式化字符串"""
    if previous is None or previous == 0:
        return "→N/A"
    change = (current - previous) / previous * 100
    if abs(change) < 0.5:
        return "→持平"
    elif change > 0:
        return f"↑{change:.0f}%"
    else:
        return f"↓{abs(change):.0f}%"


def calculate_statistics(
    service_list: List[Dict],
    period: ReportPeriod = ReportPeriod.ANNUAL,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    year: Optional[str] = None,
    previous_period_data: Optional[Dict[str, int]] = None,
) -> ServiceStatistics:
    """
    计算服务统计数据（周期感知）

    Args:
        service_list: 服务事项列表
        period: 报告周期
        start_date: 起始日期（可选）
        end_date: 结束日期（可选）
        year: 筛选年份（向后兼容，优先使用 start_date/end_date）
        previous_period_data: 上一周期统计数据（用于环比计算）

    Returns:
        ServiceStatistics 统计结果
    """
    if not service_list:
        return ServiceStatistics(
            total_count=0, by_type={}, by_month={}, by_quarter={},
            type_percentage={}, monthly_density={}, peak_periods=[],
            period=period, statistics_metadata={"message": "无服务数据"}
        )

    type_counter = Counter()
    month_counter = Counter()
    quarter_counter = Counter()

    for service in service_list:
        service_type = service.get('type')
        if not service_type:
            service_type = classify_service_type(
                service.get('name', ''), service.get('description', '')
            )
        type_counter[service_type] += 1

        date_str = service.get('date', service.get('time', ''))
        month = extract_month(date_str)

        if month:
            # 筛选
            if year and not month.startswith(year):
                continue
            if start_date and month < start_date[:7]:
                continue
            if end_date and month > end_date[:7]:
                continue
            month_counter[month] += 1
            quarter = get_quarter(month)
            quarter_counter[quarter] += 1

    total_count = sum(type_counter.values())

    # 类型占比
    type_percentage = {
        t: round(count / total_count * 100, 1)
        for t, count in type_counter.items()
    } if total_count > 0 else {}

    # 密度计算
    if month_counter:
        avg_monthly = total_count / len(month_counter)
        monthly_density = {
            m: round(count / avg_monthly, 2) if avg_monthly > 0 else 0
            for m, count in month_counter.items()
        }
        peak_threshold = 1.2
        peak_periods = sorted([m for m, d in monthly_density.items() if d > peak_threshold])
    else:
        monthly_density = {}
        peak_periods = []

    # 环比/同比计算
    comparison = None
    if previous_period_data:
        prev_total = previous_period_data.get('total_count', 0)
        comparison = {
            "total_change": calculate_change(total_count, prev_total),
            "type_changes": {}
        }
        prev_by_type = previous_period_data.get('by_type', {})
        for t, count in type_counter.items():
            prev_count = prev_by_type.get(t)
            if prev_count and prev_count > 0:
                comparison["type_changes"][t] = calculate_change(count, prev_count)

    return ServiceStatistics(
        total_count=total_count,
        by_type=dict(sorted(type_counter.items())),
        by_month=dict(sorted(month_counter.items())),
        by_quarter=dict(sorted(quarter_counter.items())),
        type_percentage=type_percentage,
        monthly_density=monthly_density,
        peak_periods=peak_periods,
        comparison=comparison,
        period=period,
        statistics_metadata={
            "analyzed_at": datetime.now().isoformat(),
            "total_types": len(type_counter),
            "months_covered": len(month_counter),
            "period": period.value,
            "start_date": start_date,
            "end_date": end_date,
        }
    )


def check_completeness(
    service_list: List[Dict],
    period: ReportPeriod = ReportPeriod.ANNUAL,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    year: Optional[str] = None,
) -> Dict[str, any]:
    """
    检查数据完整度

    Args:
        service_list: 服务事项列表
        period: 报告周期
        start_date: 起始日期
        end_date: 结束日期
        year: 筛选年份

    Returns:
        {"level": str, "covered": int, "required": int, "message": str}
    """
    # 计算实际覆盖的时间单位数
    months_covered = set()
    for service in service_list:
        date_str = service.get('date', service.get('time', ''))
        month = extract_month(date_str)
        if month:
            if year and not month.startswith(year):
                continue
            if start_date and month < start_date[:7]:
                continue
            if end_date and month > end_date[:7]:
                continue
            months_covered.add(month)

    covered = len(months_covered)
    standards = PERIOD_COMPLETENESS[period]

    if covered >= standards["full"]:
        level = "完整"
    elif covered >= standards["basic"]:
        level = "基本完整"
    elif covered >= standards["incomplete"]:
        level = "不完整"
    else:
        level = "严重不足"

    return {
        "level": level,
        "covered": covered,
        "required": standards["full"],
        "unit": standards["unit"],
        "message": f"覆盖 {covered}/{standards['full']} {standards['unit']}（{level}）"
    }


def generate_statistics_summary(statistics: ServiceStatistics) -> str:
    """生成统计摘要文本"""
    lines = []
    lines.append(f"**服务事项总数**: {statistics.total_count}项")
    lines.append(f"**报告周期**: {statistics.period.value}")

    if statistics.by_type:
        lines.append("\n**类型分布**:")
        for t, count in sorted(statistics.by_type.items(), key=lambda x: -x[1]):
            pct = statistics.type_percentage.get(t, 0)
            lines.append(f"  - {t}: {count}项 ({pct}%)")

    if statistics.by_quarter:
        lines.append("\n**季度分布**:")
        for q, count in sorted(statistics.by_quarter.items()):
            lines.append(f"  - {q}: {count}项")

    if statistics.comparison:
        lines.append(f"\n**变化趋势**: 总量{statistics.comparison['total_change']}")
        if statistics.comparison.get("type_changes"):
            for t, change in statistics.comparison["type_changes"].items():
                lines.append(f"  - {t}: {change}")

    if statistics.peak_periods:
        lines.append(f"\n**服务高峰**: {', '.join(statistics.peak_periods)}")

    return "\n".join(lines)


if __name__ == "__main__":
    test_services = [
        {"name": "审查销售合同", "type": "合同审查", "date": "2026-01-15"},
        {"name": "法律咨询", "type": "法律咨询", "date": "2026-01-20"},
        {"name": "审查采购合同", "type": "合同审查", "date": "2026-02-10"},
        {"name": "合规制度输出", "type": "合规制度输出", "date": "2026-03-01"},
        {"name": "劳动纠纷处理", "type": "争议/风险处理", "date": "2026-03-15"},
    ]

    # 月度统计
    result = calculate_statistics(test_services, period=ReportPeriod.MONTHLY, year="2026")
    print("=== 月度统计 ===")
    print(generate_statistics_summary(result))

    # 完整度检查
    completeness = check_completeness(test_services, period=ReportPeriod.ANNUAL, year="2026")
    print(f"\n=== 完整度 ===")
    print(f"等级: {completeness['level']}, 覆盖: {completeness['message']}")
