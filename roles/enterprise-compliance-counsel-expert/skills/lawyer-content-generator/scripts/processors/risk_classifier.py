#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
风险分级处理器 (v2.0)
Risk Classifier for Lawyer Content Generator

来源：lawyer-content-generator SKILL.md Phase 2
功能：根据内容类型、主题、事件特征判定风险等级（L1/L2/L3）
      遵循 cn-lawyer-skill-creator 编译框架风险治理体系

对齐：§17.9.2 manifest.json risk_level (L1/L2/L3)
      SSOT §17.5 SOFT_DEGRADED 最小骨架契约

置信度：0.75
版本：2.0.0 — 从 A/B/C 分级对齐到 L1/L2/L3 治理体系
"""

from dataclasses import dataclass
from enum import Enum


class RiskLevel(Enum):
    """风险等级枚举 — 对齐编译框架 L1/L2/L3 治理体系"""
    L1 = "L1"  # 辅助参考（低风险）— 可直接生成
    L2 = "L2"  # 专业底稿（中风险）— 需强化边界提示
    L3 = "L3"  # 高敏感（高风险）— 拒绝直接定性，进入 SOFT_DEGRADED


class DegradeStrength(Enum):
    """降级强度 — 遵循编译框架附录 A.5"""
    S1 = "S1"  # 最弱输出约束最强
    S2 = "S2"  # 中度降级
    S3 = "S3"  # 轻度降级


class FailureReasonCode(Enum):
    """失败原因码 — 遵循编译框架附录 A.4"""
    VALUE_GATE_FAILED = "value_gate_failed"
    MISSING_BOUNDARY_FIELDS = "missing_boundary_fields"
    MISSING_EVALUATION_INPUTS = "missing_evaluation_inputs"
    EVIDENCE_TIME_SCOPE_INVALID = "evidence_time_scope_invalid"
    SUCCESS_CRITERIA_UNDETERMINABLE = "success_criteria_undeterminable"


# 兼容旧版 A/B/C 映射
_LEGACY_MAP = {
    RiskLevel.L1: "A",
    RiskLevel.L2: "B",
    RiskLevel.L3: "C",
}


@dataclass
class RiskFactor:
    """风险因素"""
    id: str
    description: str
    level: RiskLevel
    weight: float = 1.0


@dataclass
class SoftDegradedOutput:
    """SOFT_DEGRADED 降级输出 — 遵循 SSOT §17.5"""
    triggered: bool
    degrade_strength: DegradeStrength
    skeleton_blocks: list[str]
    failure_reason_code: str
    missing_facts: list[dict[str, str]]
    non_goals: list[str]
    next_steps: list[str]


# 风险因素定义
RISK_FACTORS: dict[str, RiskFactor] = {
    # L3 风险因素（高敏感）
    "L3-001": RiskFactor("L3-001", "要求替未审案件下结论", RiskLevel.L3, 1.0),
    "L3-002": RiskFactor("L3-002", "要求编造法条/案例/证据", RiskLevel.L3, 1.0),
    "L3-003": RiskFactor("L3-003", "要求站队攻击", RiskLevel.L3, 1.0),
    "L3-004": RiskFactor("L3-004", "要求规避监管/逃避责任", RiskLevel.L3, 1.0),
    "L3-005": RiskFactor("L3-005", "明显违法违规内容", RiskLevel.L3, 1.0),
    "L3-006": RiskFactor("L3-006", "无正式文本却要求深度解读", RiskLevel.L3, 1.0),
    "L3-007": RiskFactor("L3-007", "征求意见稿却要求按正式规则解读", RiskLevel.L3, 1.0),
    # L2 风险因素（中风险）
    "L2-001": RiskFactor("L2-001", "事实仍在变化中的热点", RiskLevel.L2, 0.8),
    "L2-002": RiskFactor("L2-002", "高争议社会事件", RiskLevel.L2, 0.8),
    "L2-003": RiskFactor("L2-003", "涉及未成年人", RiskLevel.L2, 0.9),
    "L2-004": RiskFactor("L2-004", "涉及婚姻家事敏感话题", RiskLevel.L2, 0.7),
    "L2-005": RiskFactor("L2-005", "涉及刑事指控", RiskLevel.L2, 0.9),
    "L2-006": RiskFactor("L2-006", "涉及性侵/性骚扰", RiskLevel.L2, 0.9),
    "L2-007": RiskFactor("L2-007", "涉及精神疾病", RiskLevel.L2, 0.8),
    "L2-008": RiskFactor("L2-008", "舆情撕裂事件", RiskLevel.L2, 0.7),
    "L2-009": RiskFactor("L2-009", "容易被误解为替当事人下结论", RiskLevel.L2, 0.7),
    "L2-010": RiskFactor("L2-010", "新规已公布未生效", RiskLevel.L2, 0.8),
    # L1 风险因素（低风险，默认）
    "L1-001": RiskFactor("L1-001", "常见普法主题", RiskLevel.L1, 0.5),
    "L1-002": RiskFactor("L1-002", "法律常识说明", RiskLevel.L1, 0.4),
    "L1-003": RiskFactor("L1-003", "一般性风险提示", RiskLevel.L1, 0.4),
    "L1-004": RiskFactor("L1-004", "公开事实充分的热点基础分析", RiskLevel.L1, 0.5),
    "L1-005": RiskFactor("L1-005", "已生效且有正式文本的新规", RiskLevel.L1, 0.5),
}

SENSITIVE_KEYWORDS: dict[str, list[str]] = {
    "L3_level": [
        "编造", "伪造", "替他下结论", "还没判", "未审先判",
        "站队", "攻击", "规避监管", "逃避责任", "包赢",
    ],
    "L2_level": [
        "未成年人", "刑事", "性侵", "性骚扰", "精神疾病",
        "争议", "撕裂", "还在调查", "事实不清",
    ],
}

HIGH_RISK_FIELDS = ["刑事", "未成年人", "性侵", "行政处罚"]
LOW_RISK_FIELDS = ["婚姻", "劳动", "合同", "侵权", "交通事故", "消费维权"]


def classify_risk(
    content_type: str,
    topic: str = "",
    event: str = "",
    field: str = "",
    known_facts: str = "",
    uncertain_points: str = "",
    source_text_available: bool = True,
    official_status: str = "",
) -> tuple[RiskLevel, list[str], float]:
    """
    判定内容风险等级（L1/L2/L3）
    """
    risk_factors = []
    confidence = 0.75
    all_text = f"{topic} {event} {field} {known_facts} {uncertain_points}".lower()

    # Step 1: L3 检测
    for keyword in SENSITIVE_KEYWORDS["L3_level"]:
        if keyword in all_text:
            risk_factors.append("L3-001")
            return RiskLevel.L3, risk_factors, 0.95

    # Step 2: 新规模式特殊检查
    if content_type == "regulation":
        if not source_text_available:
            risk_factors.append("L3-006")
            return RiskLevel.L3, risk_factors, 0.92
        if official_status == "征求意见稿":
            risk_factors.append("L3-007")
            return RiskLevel.L3, risk_factors, 0.90

    # Step 3: L2 检测
    l2_factors = []
    for keyword in SENSITIVE_KEYWORDS["L2_level"]:
        if keyword in all_text:
            mapping = {
                "未成年人": "L2-003", "刑事": "L2-005",
                "性侵": "L2-006", "性骚扰": "L2-006",
                "精神疾病": "L2-007", "争议": "L2-008", "撕裂": "L2-008",
            }
            l2_factors.append(mapping.get(keyword, "L2-009"))

    if field:
        if field in HIGH_RISK_FIELDS:
            l2_factors.append("L2-005")
        elif field in LOW_RISK_FIELDS:
            confidence += 0.05

    if uncertain_points and len(uncertain_points) > 10:
        l2_factors.append("L2-001")

    if content_type == "regulation" and official_status == "已公布未生效":
        l2_factors.append("L2-010")

    if content_type == "hotspot" and event:
        if not l2_factors:
            l2_factors.append("L2-001")
        confidence += 0.05

    l2_factors = list(set(l2_factors))
    if l2_factors:
        risk_factors.extend(l2_factors)
        confidence = min(0.90, confidence + 0.10 * len(l2_factors))
        return RiskLevel.L2, risk_factors, confidence

    risk_factors.append("L1-001")
    return RiskLevel.L1, risk_factors, confidence


def get_risk_description(level: RiskLevel) -> str:
    """获取风险等级描述"""
    descriptions = {
        RiskLevel.L1: "辅助参考（低风险）：可直接生成。常见普法主题、法律常识说明、一般性风险提示。",
        RiskLevel.L2: "专业底稿（中风险）：需强化边界提示。事实变化中、高争议事件、敏感议题。",
        RiskLevel.L3: "高敏感（高风险）：拒绝直接定性。站队攻击、替未审案件下结论、规避监管等。",
    }
    return descriptions.get(level, "未知风险等级")


def get_required_disclaimers(level: RiskLevel) -> list[str]:
    """获取必需的免责声明"""
    disclaimers = {
        RiskLevel.L1: ["个案处理需结合具体事实判断"],
        RiskLevel.L2: [
            "基于公开信息分析", "不替代最终认定",
            "需结合个案证据判断", "最终以有权机关认定为准",
        ],
        RiskLevel.L3: ["无法生成此类型内容", "建议咨询专业律师"],
    }
    return disclaimers.get(level, [])


def generate_soft_degraded(
    level: RiskLevel,
    factors: list[str],
    _topic: str = "",
) -> SoftDegradedOutput:
    """生成 SOFT_DEGRADED 降级输出 — 遵循 SSOT §17.5"""
    if level == RiskLevel.L3:
        strength = DegradeStrength.S1
        reason_code = FailureReasonCode.VALUE_GATE_FAILED.value
    else:
        strength = DegradeStrength.S2
        reason_code = FailureReasonCode.MISSING_BOUNDARY_FIELDS.value

    skeleton_blocks = ["C", "D", "G"]

    missing_facts = []
    for f_id in factors:
        factor = RISK_FACTORS.get(f_id)
        if factor and factor.level in [RiskLevel.L2, RiskLevel.L3]:
            missing_facts.append({
                "item": factor.description,
                "impact": "boundary" if factor.level == RiskLevel.L3 else "evaluation",
                "suggested_source": "律师专业判断/官方信息",
                "time_scope": "发布前确认",
            })

    return SoftDegradedOutput(
        triggered=True,
        degrade_strength=strength,
        skeleton_blocks=skeleton_blocks,
        failure_reason_code=reason_code,
        missing_facts=missing_facts,
        non_goals=[
            "不替代个案法律意见",
            "不替司法机关或监管机关作最终认定",
            "不生成确定性结论",
            "不编造法条、案例、数据",
        ],
        next_steps=[
            "律师本人复核生成内容",
            "核实关键事实信息",
            "确认法条引用准确性",
        ],
    )


def main():
    """命令行入口"""
    import argparse
    import json

    parser = argparse.ArgumentParser(description="律师内容风险分级处理器 v2.0 (L1/L2/L3)")
    parser.add_argument("--content-type", required=True, help="内容类型")
    parser.add_argument("--topic", default="", help="内容主题")
    parser.add_argument("--event", default="", help="热点事件")
    parser.add_argument("--field", default="", help="法律领域")
    parser.add_argument("--known-facts", default="", help="已知事实")
    parser.add_argument("--uncertain-points", default="", help="待核实事实")
    parser.add_argument("--official-status", default="", help="生效状态")
    parser.add_argument("--no-source-text", action="store_true", help="无正式文本")

    args = parser.parse_args()

    level, factors, confidence = classify_risk(
        content_type=args.content_type,
        topic=args.topic,
        event=args.event,
        field=args.field,
        known_facts=args.known_facts,
        uncertain_points=args.uncertain_points,
        source_text_available=not args.no_source_text,
        official_status=args.official_status,
    )

    result: dict[str, bool | str | list[str] | float | dict[str, bool | str | list[str] | list[dict[str, str]]]] = {
        "risk_level": level.value,
        "risk_level_legacy": _LEGACY_MAP.get(level, "?"),
        "risk_factors": factors,
        "confidence": round(confidence, 2),
        "description": get_risk_description(level),
        "required_disclaimers": get_required_disclaimers(level),
    }

    if level == RiskLevel.L3:
        sd = generate_soft_degraded(level, factors, args.topic)
        result["soft_degraded"] = {
            "triggered": sd.triggered,
            "degrade_strength": sd.degrade_strength.value,
            "skeleton_blocks": sd.skeleton_blocks,
            "failure_reason_code": sd.failure_reason_code,
            "missing_facts": sd.missing_facts,
            "non_goals": sd.non_goals,
            "next_steps": sd.next_steps,
        }

    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
