# 标准示例：司法口径热点（视图 B — 内容生产要点）

## 输入

```json
{
  "goals": ["writing"],
  "time_window_days": 14,
  "domain_scope": ["合同", "公司"],
  "tone": "科普"
}
```

## 预期输出

```json
{
  "hotspots_bottom": [
    {
      "hotspot_id": "HS-20260330-002",
      "hotspot_type": "judicial",
      "urgency": "important",
      "evergreen_potential": "high",
      "title": "最高人民法院发布第 48 批指导性案例：涉及隐名股东显名化的裁判规则",
      "event_time": "2026-03-22",
      "source": {
        "name": "最高人民法院",
        "url": "https://www.court.gov.cn/shenpan/20260322001.shtml",
        "tier": 1,
        "type": "官方发布平台"
      },
      "domain_tags": ["公司", "合同"],
      "summary": "最高法发布第 48 批指导性案例，其中案例 1 明确了隐名股东请求显名化的裁判条件和举证责任分配标准，强调实际出资人与名义股东之间的代持协议效力认定规则。",
      "core_points": [
        "隐名股东显名化需满足'实际出资+参与经营管理+其他股东过半数同意'三要件",
        "代持协议效力的认定以不违反法律强制性规定为前提",
        "名义股东处分股权时，隐名股东的救济路径和优先购买权问题"
      ],
      "legal_effect": "confirmed",
      "applicability": "全国法院审理隐名股东显名化纠纷案件时应参照适用",
      "exclusions": "涉及外商投资限制类领域的隐名投资不适用；涉及国有资产代持的特殊规则另行规定",
      "issue_map": [
        "隐名股东显名化构成要件",
        "代持协议效力认定",
        "名义股东处分股权的善意取得",
        "隐名股东优先购买权"
      ],
      "practical_impact": "公司纠纷代理中隐名股东案件的处理路径更加明确，可直接引用指导性案例的裁判要旨",
      "citations": [
        {
          "text": "最高人民法院第 48 批指导性案例（案例 1：张某诉李某等隐名股东显名化纠纷案）",
          "url": "https://www.court.gov.cn/shenpan/20260322001.shtml",
          "released": "2026-03-22"
        },
        {
          "text": "裁判要旨：隐名股东显名化应当综合考察实际出资事实、参与经营管理情况及其他股东同意等因素",
          "url": "https://www.court.gov.cn/shenpan/20260322001.shtml",
          "released": "2026-03-22"
        }
      ],
      "risk_flags": [
        "指导性案例的参照效力不等同于法律渊源",
        "不同地区法院对类似案件的裁判尺度可能存在差异"
      ],
      "quotable_points": [
        "最高法第 48 批指导性案例明确：隐名股东显名化需满足实际出资、参与经营管理、其他股东过半数同意三要件（来源：最高法官网 2026-03-22）"
      ],
      "pending_questions": [],
      "view_extensions": {
        "view_b": {
          "audience_target": "中小企业主、创业公司创始人、公司法律师",
          "differentiation_angles": [
            "从'代持协议签了就安全'的误区切入，揭示显名化的三要件门槛",
            "用真实案例对比'成功显名'与'无法显名'的结果差异",
            "从名义股东处分股权的风险出发，讲隐名股东的救济路径"
          ],
          "time_sensitive_hook": "指导性案例刚发布，多数人尚未关注到此裁判规则变化，现在写能抢占先机",
          "suggested_angles": [
            "角度1：代持协议的三大误区——签了协议就能显名？",
            "角度2：老板把股权登记在别人名下，风险到底有多大？",
            "角度3：最高法新案例：隐名股东显名化的三道门槛",
            "角度4：名义股东偷偷转让股权，隐名股东怎么办？"
          ],
          "article_outline": "现象（股权代持的普遍性）→ 规则（指导性案例三要件）→ 争点（代持协议效力/显名化条件/救济路径）→ 怎么办（风险防范建议）→ 边界提醒（外商投资/国有资产除外）",
          "argument_chain": [
            {
              "segment": "现象",
              "fact": "实践中大量存在股权代持安排，但代持协议的约定往往不够完善",
              "rule": "《公司法》及相关司法解释对隐名股东有明确规则",
              "conclusion": "律师应在代持协议签订阶段就做好风险防范设计",
              "citation_index": 0
            },
            {
              "segment": "规则",
              "fact": "最高法第 48 批指导案例明确三要件",
              "rule": "实际出资 + 参与经营管理 + 其他股东过半数同意",
              "conclusion": "仅签订代持协议不等于可以显名化",
              "citation_index": 1
            }
          ],
          "compliance_language": "本文仅为法律知识分享，不构成法律意见。具体案件请咨询专业律师。指导性案例参照效力不等同于法律渊源。"
        }
      }
    }
  ],
  "view_result": {
    "view_type": "B",
    "view_name": "内容生产要点",
    "total_count": 1,
    "items": [
      {
        "title": "隐名股东显名化裁判规则（指导性案例解读）",
        "urgency": "important",
        "audience_target": "中小企业主、创业公司创始人、公司法律师",
        "differentiation_angles": [
          "从'代持协议签了就安全'的误区切入",
          "用成功/失败对比案例讲三要件",
          "从名义股东处分股权风险出发"
        ],
        "time_sensitive_hook": "指导性案例刚发布，现在写能抢占先机",
        "suggested_angles": [
          "代持协议的三大误区——签了协议就能显名？",
          "老板把股权登记在别人名下，风险到底有多大？"
        ],
        "article_outline": "现象 → 规则 → 争点 → 怎么办 → 边界提醒",
        "argument_chain_count": 2,
        "compliance_language": "本文仅为法律知识分享，不构成法律意见。",
        "source_summary": "来源：最高人民法院官网（Tier 1），第 48 批指导性案例，2026-03-22"
      }
    ],
    "generated_at": "2026-03-30T10:30:00+08:00"
  }
}
```

## 验收要点

- [x] hotspot_type = judicial（司法口径）
- [x] legal_effect = confirmed（指导性案例，已生效）
- [x] evergreen_potential = high（裁判规则可长期引用）
- [x] 视图 B 包含 differentiation_angles（3 个差异化角度）
- [x] 视图 B 包含 time_sensitive_hook（时效钩子）
- [x] 视图 B 包含 compliance_language（合规免责）
- [x] argument_chain 每段带 citation_index（回指 citations）
- [x] 视图 B 保留 source_summary（来源不丢失）
- [x] exclusions 明确（外商投资/国有资产除外）
