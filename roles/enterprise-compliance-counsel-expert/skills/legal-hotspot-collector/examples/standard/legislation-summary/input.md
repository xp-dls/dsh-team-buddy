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

## 上下文说明

本示例模拟律师需要快速了解本周劳动法领域的重要动态，使用视图 A（热点摘要）获取 5 分钟简报卡。

## 预期行为

- 按 `hotspot_type = legislation` 走 Tier 1 召回路径
- 按 `urgency` 降序排列输出
- 视图 A 仅返回精简字段，但保留 `source_summary`
- `legal_effect` 根据来源层级和文件状态合理标注
