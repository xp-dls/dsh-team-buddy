# 边界示例：信息来源不足

## 输入

```json
{
  "goals": ["summary"],
  "time_window_days": 7,
  "domain_scope": ["数据安全"],
  "tone": "严谨"
}
```

## 场景说明

某个数据安全相关话题在社交媒体上被大量讨论，但找不到 Tier 1-2 官方来源，仅有自媒体转述。此场景应触发 SOFT_DEGRADED 降级。

## 预期输出

```json
{
  "hotspots_bottom": [],
  "view_result": {
    "view_type": "A",
    "view_name": "热点摘要（降级模式）",
    "degraded": true,
    "degrade_level": "S1",
    "reason": "候选热点'某互联网公司因数据安全违规被处罚'仅来源于自媒体，无 Tier 1-2 官方来源可交叉验证，验收式研判四硬规则无法通过",
    "pending_facts": {
      "missing_sources": [
        "需要监管部门（网信办/工信部）的官方处罚通报",
        "需要至少 2 个独立来源交叉验证"
      ],
      "missing_fields": [
        "legal_effect 无法判定（来源不可靠）",
        "citations 无权威锚点"
      ],
      "suggested_actions": [
        "等待官方通报发布后重新召回",
        "用户提供可靠来源后可进入完整流程"
      ]
    },
    "governance": {
      "boundaries": [
        "不替代律师判断",
        "不基于不可靠来源生成法律结论"
      ],
      "non_goals": [
        "不做原创内容创作",
        "不做案件实体分析"
      ]
    },
    "next_steps": [
      "用户提供官方来源链接或等待官方通报",
      "重新运行 goals=summary 可进入完整流程"
    ],
    "generated_at": "2026-03-30T12:00:00+08:00"
  }
}
```

## 验收要点

- [x] 降级为 S1（仅输出 C+D+G 最小骨架）
- [x] 不输出实质研判内容
- [x] `pending_facts` 明确缺失来源和缺失字段
- [x] `governance` 包含边界声明和非目标
- [x] `next_steps` 指导用户如何升级到完整输出
