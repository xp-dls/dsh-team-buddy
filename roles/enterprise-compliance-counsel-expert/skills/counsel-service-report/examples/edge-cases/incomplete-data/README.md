# 示例：数据不足时 SOFT_DEGRADED 骨架

## 输入

```json
{
  "company_info": {"name": "测试公司"},
  "report_period": "annual",
  "service_list": [
    {"name": "法律咨询", "type": "日常法律咨询", "date": "2026-03-15"}
  ],
  "year": "2026"
}
```

## 预期输出

- 状态：`soft_degraded`
- 原因：年度报告仅覆盖1个月数据，低于6个月最低阈值
- 输出内容：
  - **C) 待补充事实清单**：列出缺失字段（service_list 数据不足、company_info 不完整等）
  - **D) 治理与禁区**：列出4项禁止输出内容
  - **G) 下一步行动**：指导用户补充数据（≥12个月或≥6个月）
- **不会**生成完整的9章节报告
