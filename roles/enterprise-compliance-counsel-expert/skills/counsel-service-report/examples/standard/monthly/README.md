# 示例：月度标准综合报告（数据完整）

## 输入

```json
{
  "company_info": {"name": "智联云科技有限公司", "contract_period": "2026.1.1-2026.12.31"},
  "report_period": "monthly",
  "start_date": "2026-04-01",
  "end_date": "2026-04-30",
  "service_list": [
    {"name": "审查采购框架协议", "type": "合同审查与修订", "date": "2026-04-02", "description": "供应商A年度采购框架协议审查", "result": "建议修改3处条款"},
    {"name": "广告文案合规审查", "type": "合规制度输出", "date": "2026-04-05", "description": "618大促预热广告素材合规审核", "result": "要求修改2处绝对化用语"},
    {"name": "劳动用工咨询", "type": "日常法律咨询", "date": "2026-04-08", "description": "关于外包人员管理合规性咨询", "result": "出具书面咨询意见"},
    {"name": "发送催告函", "type": "法律文书支持", "date": "2026-04-12", "description": "向供应商B发出履约催告函", "result": "对方书面承诺补救方案"},
    {"name": "数据合规培训", "type": "合规制度输出", "date": "2026-04-18", "description": "面向产品团队的数据安全法培训", "result": "参训32人，考核通过率100%"}
  ],
  "risk_matters": [
    {"name": "供应商B延迟交货", "level": "黄", "description": "已影响生产计划", "result": "已发催告函，对方承诺4月25日前交付"},
    {"name": "618广告素材风险", "level": "绿", "description": "部分素材含绝对化用语", "result": "已要求修改，待确认"}
  ],
  "achievements": [
    {"name": "避免产线停工损失", "description": "通过催告函促使供应商B承诺补救", "value": "预计避免损失约50万元"}
  ],
  "next_period_plan": {
    "items": [
      {"priority": "P0", "topic": "618大促合规终审", "goal": "零违规下线", "milestone": "5/25前完成", "cooperation": "提供商品清单（市场部）"}
    ]
  }
}
```

## 预期输出

- 周期：月度
- 模板：标准综合报告
- 章节数：9（月度版，省略服务范围与机制和风险治理成熟度）
- 状态：draft（正常生成）
- 风险等级：L2
