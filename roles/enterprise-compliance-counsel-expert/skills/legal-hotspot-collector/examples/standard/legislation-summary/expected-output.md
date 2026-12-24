# 标准示例：立法动态热点（视图 A — 热点摘要）

## 输入

```json
{
  "goals": ["summary"],
  "time_window_days": 7,
  "domain_scope": ["劳动"],
  "tone": "严谨"
}
```

## 预期输出

```json
{
  "hotspots_bottom": [
    {
      "hotspot_id": "HS-20260330-001",
      "hotspot_type": "legislation",
      "urgency": "urgent",
      "evergreen_potential": "high",
      "title": "最高人民法院发布《关于审理劳动争议案件适用法律问题的解释（三）》征求意见稿",
      "event_time": "2026-03-28",
      "source": {
        "name": "最高人民法院",
        "url": "https://www.court.gov.cn/zixun/20260328001.shtml",
        "tier": 1,
        "type": "官方发布平台"
      },
      "domain_tags": ["劳动", "争议解决"],
      "summary": "最高法就劳动争议案件审理发布新司法解释征求意见稿，主要涉及新就业形态劳动者权益保护、竞业限制违约金调整标准、加班费举证责任分配等议题。",
      "core_points": [
        "新就业形态劳动者（外卖骑手、网约车司机等）纳入劳动关系认定参考标准",
        "竞业限制违约金上限建议调整为劳动者月平均工资的 36 个月",
        "加班费举证责任：用人单位掌握考勤记录的，由用人单位承担举证责任"
      ],
      "legal_effect": "tendency",
      "applicability": "全国范围，适用于征求意见稿发布后的劳动争议案件审理参考",
      "exclusions": "征求意见稿阶段，不具有强制力；正式发布后以生效版本为准",
      "issue_map": [
        "新就业形态劳动关系认定标准",
        "竞业限制违约金裁量尺度",
        "加班费举证责任分配规则"
      ],
      "practical_impact": "劳动争议代理需关注新司法解释对劳动关系认定和违约金裁判标准的影响",
      "citations": [
        {
          "text": "最高人民法院关于审理劳动争议案件适用法律问题的解释（三）（征求意见稿）",
          "url": "https://www.court.gov.cn/zixun/20260328001.shtml",
          "released": "2026-03-28"
        }
      ],
      "risk_flags": [
        "征求意见稿阶段，条文可能调整",
        "尚未有裁判案例落地，实际适用效果待观察"
      ],
      "quotable_points": [
        "最高法发布劳动争议新司法解释征求意见稿，涉及新就业形态劳动者权益保护（来源：最高法官网 2026-03-28）"
      ],
      "pending_questions": [
        "正式发布时间待定",
        "最终条文与征求意见稿的差异待对比"
      ],
      "view_extensions": {
        "view_a": {
          "urgency": "urgent",
          "one_liner_impact": "劳动争议代理实务将面临重大变化，竞业限制违约金和加班费举证规则可能调整",
          "action_items": [
            "通知劳动法业务团队关注征求意见稿全文",
            "排查现有竞业限制案件是否受影响",
            "准备新就业形态劳动关系认定策略"
          ]
        }
      }
    }
  ],
  "view_result": {
    "view_type": "A",
    "view_name": "热点摘要（5 分钟简报卡）",
    "total_count": 1,
    "items": [
      {
        "urgency": "urgent",
        "urgency_label": "紧急",
        "title": "最高人民法院发布劳动争议新司法解释征求意见稿",
        "one_liner_impact": "劳动争议代理实务将面临重大变化，竞业限制违约金和加班费举证规则可能调整",
        "domain_tags": ["劳动", "争议解决"],
        "action_items": [
          "通知劳动法业务团队关注征求意见稿全文",
          "排查现有竞业限制案件是否受影响",
          "准备新就业形态劳动关系认定策略"
        ],
        "source_summary": "来源：最高人民法院官网（Tier 1），2026-03-28"
      }
    ],
    "generated_at": "2026-03-30T10:00:00+08:00"
  }
}
```

## 验收要点

- [x] urgency = urgent（征求意见稿 30 天反馈期）
- [x] hotspot_type = legislation（立法动态）
- [x] evergreen_potential = high（司法解释可长期使用）
- [x] citations 完整（Tier 1 官方来源，带链接和发布日期）
- [x] legal_effect = tendency（征求意见稿阶段）
- [x] 视图 A 保留 source_summary（来源不因精简丢失）
- [x] exclusions 明确（征求意见稿不具强制力）
