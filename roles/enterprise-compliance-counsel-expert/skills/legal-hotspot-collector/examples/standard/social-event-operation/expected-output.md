# 标准示例：社会事件热点（视图 C — 运营选题包）

## 输入

```json
{
  "goals": ["operation"],
  "time_window_days": 7,
  "domain_scope": ["消费者维权", "侵权"],
  "tone": "科普"
}
```

## 预期输出

```json
{
  "hotspots_bottom": [
    {
      "hotspot_id": "HS-20260330-003",
      "hotspot_type": "social_event",
      "urgency": "important",
      "evergreen_potential": "medium",
      "title": "某知名餐饮品牌被曝使用过期食材，市场监管部门立案调查",
      "event_time": "2026-03-26",
      "source": [
        {
          "name": "国家市场监督管理总局",
          "url": "https://www.samr.gov.cn/xw/zj/202603/t20260326_001.html",
          "tier": 1,
          "type": "官方发布平台"
        },
        {
          "name": "法治日报",
          "url": "https://www.legaldaily.com.cn/20260326/content.html",
          "tier": 2,
          "type": "权威法治媒体"
        }
      ],
      "domain_tags": ["消费者维权", "侵权", "食品安全"],
      "summary": "某知名连锁餐饮品牌被媒体曝光多家门店使用过期食材，市场监管部门已立案调查。事件引发公众对食品安全和企业合规的广泛关注。",
      "core_points": [
        "涉事品牌多家门店被证实使用过期食材",
        "市场监管部门已立案调查，尚未公布处罚结果",
        "涉事品牌已公开道歉并宣布整改措施",
        "消费者可依据《食品安全法》主张惩罚性赔偿"
      ],
      "legal_effect": "pending",
      "applicability": "食品安全领域的消费者维权和惩罚性赔偿",
      "exclusions": "最终法律责任以监管部门调查结论和司法裁判为准；消费者主张惩罚性赔偿需证明实际损害",
      "issue_map": [
        "食品安全惩罚性赔偿构成要件",
        "消费者举证责任",
        "企业食品安全管理合规义务",
        "惩罚性赔偿金额的计算标准"
      ],
      "practical_impact": "消费者维权律师可借此热点普及食品安全惩罚性赔偿知识；企业法务需关注食品安全合规风险",
      "citations": [
        {
          "text": "国家市场监督管理总局：关于对 XX 餐饮品牌食品安全违法行为的立案调查通报",
          "url": "https://www.samr.gov.cn/xw/zj/202603/t20260326_001.html",
          "released": "2026-03-26"
        },
        {
          "text": "法治日报：知名餐饮品牌食品安全事件追踪报道",
          "url": "https://www.legaldaily.com.cn/20260326/content.html",
          "released": "2026-03-26"
        }
      ],
      "risk_flags": [
        "事件仍在调查中，最终处罚结果待定",
        "媒体曝光内容可能与调查结论存在差异",
        "消费者实际获赔需通过法律程序确认"
      ],
      "quotable_points": [
        "根据《食品安全法》第 148 条，消费者可主张价款十倍或损失三倍的惩罚性赔偿（来源：《食品安全法》2021 修订版）"
      ],
      "pending_questions": [
        "监管部门调查结论和处罚结果",
        "消费者集体诉讼是否已启动"
      ],
      "view_extensions": {
        "view_c": {
          "production_priority": "P0",
          "suggested_publish_timing": "48 小时内",
          "content_series_potential": "high",
          "content_topics": [
            {
              "title_candidates": [
                "吃了过期食材，能赔多少？律师告诉你食品安全惩罚性赔偿的标准",
                "餐饮店用过期食材，消费者可以怎么做？",
                "食品安全法'退一赔十'到底怎么算？"
              ],
              "target_audience": "普通消费者",
              "scene": "日常就餐后发现食品安全问题",
              "expected_spread": "高（公众关注度强，与切身利益相关）"
            }
          ],
          "format_recommendation": {
            "primary": "短视频（1-2 分钟，简明讲解惩罚性赔偿计算）",
            "secondary": "图文（公众号/小红书，详细讲解维权流程）",
            "tertiary": "问答（知乎/微博，回应消费者常见问题）"
          },
          "hook_templates": [
            "XX 餐饮品牌用过期食材被查！你吃到的过期食品，可能赔你 10 倍钱",
            "今天吃出问题，明天找谁赔？食品安全法的'退一赔十'很多人不知道",
            "曝光了！知名品牌用过期食材，律师教你一招索赔"
          ],
          "faq_prompts": [
            "在餐厅吃到过期食材，需要保留什么证据？",
            "食品安全法'退一赔十'和'退一赔三'有什么区别？",
            "外卖平台上的食品安全问题怎么维权？",
            "没有实际损害能不能主张惩罚性赔偿？"
          ]
        }
      }
    }
  ],
  "view_result": {
    "view_type": "C",
    "view_name": "运营选题包",
    "total_count": 1,
    "items": [
      {
        "title": "食品安全惩罚性赔偿（XX 餐饮品牌事件）",
        "production_priority": "P0",
        "priority_label": "最高优先级",
        "suggested_publish_timing": "48 小时内",
        "content_series_potential": "high",
        "title_candidates": [
          "吃了过期食材，能赔多少？律师告诉你食品安全惩罚性赔偿的标准",
          "餐饮店用过期食材，消费者可以怎么做？",
          "食品安全法'退一赔十'到底怎么算？"
        ],
        "format_recommendation": {
          "primary": "短视频（1-2 分钟）",
          "secondary": "图文（公众号/小红书）"
        },
        "hook_templates": [
          "XX 餐饮品牌用过期食材被查！你吃到的过期食品，可能赔你 10 倍钱",
          "今天吃出问题，明天找谁赔？"
        ],
        "faq_prompts": [
          "在餐厅吃到过期食材，需要保留什么证据？",
          "食品安全法'退一赔十'和'退一赔三'有什么区别？"
        ],
        "source_summary": "来源：国家市场监管总局（Tier 1）+ 法治日报（Tier 2），已交叉验证，2026-03-26",
        "risk_reminder": "事件仍在调查中，表述应使用'据报道''经初步调查'等限定用语"
      }
    ],
    "generated_at": "2026-03-30T11:00:00+08:00"
  }
}
```

## 验收要点

- [x] hotspot_type = social_event（社会热点）
- [x] legal_effect = pending（调查中，结论未定）
- [x] 交叉验证：至少 2 个独立来源（Tier 1 + Tier 2）
- [x] evergreen_potential = medium（短期传播力）
- [x] 视图 C 包含 production_priority = P0
- [x] 视图 C 包含 suggested_publish_timing = "48 小时内"
- [x] 视图 C 包含 content_series_potential = high
- [x] 视图 C 包含 hook_templates（3 个钩子模板）
- [x] 视图 C 保留 source_summary（含来源层级和交叉验证标注）
- [x] 视图 C 包含 risk_reminder（表述限定用语提醒）
