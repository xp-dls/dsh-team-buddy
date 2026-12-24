# 边界示例：来源信息冲突

## 输入

```json
{
  "goals": ["writing"],
  "time_window_days": 7,
  "domain_scope": ["劳动"],
  "tone": "科普"
}
```

## 场景说明

关于某劳动争议司法解释的适用范围，两个 Tier 2 来源给出了不一致的解读。一个来源称"适用于所有劳动合同"，另一个来源称"仅适用于新型用工关系"。此场景应标注冲突并在降级模式下输出。

## 预期输出

```json
{
  "hotspots_bottom": [
    {
      "hotspot_id": "HS-20260330-004",
      "hotspot_type": "judicial",
      "urgency": "important",
      "evergreen_potential": "high",
      "title": "某劳动争议司法解释适用范围的解读分歧",
      "event_time": "2026-03-25",
      "source": [
        {
          "name": "人民法院报",
          "url": "https://example.com/rmfyb/article1",
          "tier": 2,
          "type": "权威法治媒体",
          "interpretation": "适用于所有劳动合同"
        },
        {
          "name": "中国劳动和社会保障法律网",
          "url": "https://example.com/labor/article2",
          "tier": 2,
          "type": "专业法律网站",
          "interpretation": "仅适用于新型用工关系"
        }
      ],
      "domain_tags": ["劳动"],
      "summary": "关于某劳动争议司法解释的适用范围，存在两种解读：人民法院报认为适用于所有劳动合同，中国劳动和社会保障法律网认为仅适用于新型用工关系。",
      "core_points": [
        "人民法院报解读：适用于所有劳动合同关系",
        "中国劳动和社会保障法律网解读：仅适用于新型用工关系（平台用工、灵活就业等）",
        "两种解读的差异可能影响案件代理策略"
      ],
      "legal_effect": "pending",
      "applicability": "待确认（存在解读冲突）",
      "exclusions": "在适用范围确认前，建议两种解读均作为参考",
      "issue_map": [
        "司法解释适用范围的界定",
        "新型用工关系与标准劳动关系的区分"
      ],
      "practical_impact": "劳动争议代理中需关注此分歧，避免在未确认适用范围的情况下引用",
      "citations": [
        {
          "text": "人民法院报：XX 司法解释适用范围的解读",
          "url": "https://example.com/rmfyb/article1",
          "released": "2026-03-25",
          "note": "解读观点：适用于所有劳动合同"
        },
        {
          "text": "中国劳动和社会保障法律网：关于 XX 司法解释适用范围的探讨",
          "url": "https://example.com/labor/article2",
          "released": "2026-03-25",
          "note": "解读观点：仅适用于新型用工关系"
        }
      ],
      "risk_flags": [
        "存在事实冲突：两个 Tier 2 来源解读不一致",
        "尚无 Tier 1 官方来源进行权威澄清",
        "legal_effect 降级为 pending，不可作为确定结论使用"
      ],
      "quotable_points": [],
      "pending_questions": [
        "司法解释适用范围的权威解释（建议关注最高法后续说明）",
        "两种解读在司法实践中的采纳情况"
      ],
      "view_extensions": {
        "view_b": {
          "conflict_notice": "本热点存在来源解读冲突，视图 B 内容仅供参考",
          "audience_target": "劳动法律师",
          "differentiation_angles": [
            "从解读分歧切入，对比两种观点的论据和适用场景"
          ],
          "compliance_language": "本文涉及的司法解释适用范围存在解读分歧，不代表最终法律结论。请以官方权威解释为准。"
        }
      }
    }
  ],
  "view_result": {
    "view_type": "B",
    "view_name": "内容生产要点（含冲突标注）",
    "degraded": false,
    "conflict_notice": "存在 1 条来源解读冲突，legal_effect 降级为 pending",
    "total_count": 1,
    "items": [
      {
        "title": "劳动争议司法解释适用范围解读分歧",
        "urgency": "important",
        "conflict_detail": "人民法院报（适用于所有劳动合同）vs 中国劳动和社会保障法律网（仅适用于新型用工关系）",
        "source_summary": "来源：人民法院报（Tier 2）+ 中国劳动和社会保障法律网（Tier 2），存在解读冲突，2026-03-25",
        "risk_reminder": "表述应使用'有观点认为''另一种解读认为'等平衡用语，不可将任一解读作为确定结论"
      }
    ],
    "generated_at": "2026-03-30T12:30:00+08:00"
  }
}
```

## 验收要点

- [x] 检测到来源解读冲突并标注 `risk_flags`
- [x] legal_effect 降级为 `pending`（不可作为确定结论）
- [x] 视图 B 增加 `conflict_notice`（冲突通知）
- [x] citations 中每个来源标注 `note` 说明其解读观点
- [x] 视图输出包含 `risk_reminder`（表述用语提醒）
- [x] compliance_language 包含分歧免责声明
