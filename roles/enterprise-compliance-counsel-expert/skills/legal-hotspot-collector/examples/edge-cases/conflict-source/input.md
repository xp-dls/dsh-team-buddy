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

关于某劳动争议司法解释的适用范围，两个 Tier 2 来源给出了不一致的解读。此场景应检测冲突、降级 legal_effect 为 pending、并标注冲突信息。
