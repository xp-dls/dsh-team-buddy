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

某个数据安全相关话题在社交媒体上被大量讨论，但找不到 Tier 1-2 官方来源，仅有自媒体转述。此场景应触发 SOFT_DEGRADED S1 降级。
