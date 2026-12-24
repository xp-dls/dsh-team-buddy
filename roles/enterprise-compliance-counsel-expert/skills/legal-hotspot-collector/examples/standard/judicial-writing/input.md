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

## 上下文说明

本示例模拟律师需要针对最高法新发布的指导性案例撰写普法文章，使用视图 B（内容生产要点）获取写作素材。

## 预期行为

- 按 `hotspot_type = judicial` 走 Tier 1 召回路径
- 视图 B 在底座基础上追加差异化角度、论证链、合规免责
- `argument_chain` 每段必须带 `citation_index` 回指 citations
- 最终输出保留 source_summary
