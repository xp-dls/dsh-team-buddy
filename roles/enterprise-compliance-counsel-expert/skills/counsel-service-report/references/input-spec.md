# 输入规格详细定义

> 本文件为 `SKILL.md` 的引用外置文档，定义输入参数、数据格式、周期适配规则。

---

## 1. 核心参数

| 参数 | 类型 | 必填 | 默认值 | 法律含义 |
|------|------|------|--------|----------|
| `report_period` | string | 否 | `annual` | 报告周期：`monthly`/`quarterly`/`annual`，决定章节结构和统计粒度 |
| `template_id` | string | 否 | `standard-comprehensive` | 内置模板选择：`standard-comprehensive`/`concise-briefing`/`renewal-focused` |
| `company_info` | dict | 是 | — | 客户企业信息（名称、合同期限等），用于封面和报告内容填充 |
| `service_list` | list[dict] | 是 | — | 服务事项清单，核心数据输入 |
| `law_firm_config` | dict | 否 | 从配置文件加载 | 律所/律师信息，用于封面和签署页（见 §6） |
| `start_date` / `end_date` | string | 否 | 自动推断 | 报告期间起止日期，格式 YYYY-MM-DD |
| `year` | string | 否 | 当前年 | 筛选年份（向后兼容，优先使用 start_date/end_date） |
| `output_formats` | list[string] | 否 | `["markdown"]` | 输出格式：`markdown`/`docx`/`pdf` |

### report_period 详细说明

| 周期 | 中文标签 | 适用场景 | 最小数据要求 | 独有章节 |
|------|----------|----------|-------------|----------|
| `monthly` | 月度 | 日常执行跟踪 | ≥20天 | 无 |
| `quarterly` | 季度 | 管理层汇报+趋势分析 | ≥3个月 | 风险治理成熟度评估、环比趋势 |
| `annual` | 年度 | 全年价值总结+续约 | ≥12个月 | 执行摘要、重大事项价值复盘、续签建议 |

---

## 2. 数据输入结构

### 2.1 company_info（企业信息）

```json
{
  "name": "XX科技有限公司",
  "contract_period": "2026.1.1-2026.12.31",
  "logo": null,
  "industry": "互联网/电子商务",
  "management_contact": "法务部 张总"
}
```

### 2.2 service_list（服务事项清单）

每项为字典，关键字段：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | string | 是 | 服务事项名称 |
| `type` / `service_type` | string | 推荐 | 服务类型（见分类规则） |
| `date` / `time` | string | 推荐 | 处理日期（用于月度/季度分布统计） |
| `description` | string | 否 | 简要描述 |
| `result` | string | 否 | 处理结果 |
| `value` | string | 否 | 量化价值（如"降低损失380万"） |
| `department` | string | 否 | 需求部门 |

**服务类型自动分类规则**：若未提供 `type`，系统根据 `name`/`description` 自动归类至七大模块。

### 2.3 dispute_cases（争议案件列表）

```json
[
  {
    "case_id": "L-01",
    "title": "合同违约 / A公司",
    "case_type": "诉讼（被告）",
    "current_stage": "一审质证",
    "progress": "提交反证材料",
    "next_milestone": "庭审：2026-05-20",
    "strategy_options": "和解 vs 抗辩",
    "cost_estimate": "8-50万元",
    "risk_rating": "黄",
    "client_decision": "审批和解上限"
  }
]
```

### 2.4 regulatory_insights（监管动态）

```json
[
  {
    "type": "新规施行",
    "summary": "《网络数据安全管理条例》自2026年4月1日起实施",
    "impact": "用户数据出境、平台责任加重",
    "action_suggestion": "5月启动数据出境自评估"
  }
]
```

### 2.5 年度特有输入

| 字段 | 类型 | 适用周期 | 说明 |
|------|------|----------|------|
| `lawyer_hours` | int | annual | 律师投入小时数 |
| `market_value_estimate` | string | quarterly, annual | 规避潜在损失估算金额 |
| `annual_strategy_directions` | list[string] | annual | 公司战略方向（用于路线图对齐） |
| `current_service_package` | dict | annual | 当前服务套餐信息 |
| `upgrade_options` | list[dict] | annual | 可推荐的升级包列表 |

### 2.6 achievements（成果清单）

```json
[
  {
    "name": "合同模板V2.0",
    "description": "统一责任上限和验收标准",
    "value": "预计降低争议率30%"
  }
]
```

### 2.7 risk_matters（风险事项）

```json
[
  {
    "name": "供应商资质风险",
    "level": "黄",
    "description": "3家供应商缺少安全生产资质",
    "result": "已发整改通知"
  }
]
```

### 2.8 next_period_plan（下期计划）

```json
{
  "items": [
    {
      "priority": "P0",
      "topic": "数据出境安全评估",
      "goal": "通过监管检查",
      "milestone": "6/15前完成DPIA报告",
      "cooperation": "提供数据流图（IT部）"
    }
  ],
  "cooperation_items": [
    {
      "id": "C-01",
      "content": "提供618活动商品清单",
      "department": "市场部",
      "deadline": "2026-05-10",
      "impact": "无法完成合规终审"
    }
  ]
}
```

---

## 3. 多格式输入支持

| 格式 | 检测方式 | 处理方式 |
|------|----------|----------|
| 结构化 JSON / List[Dict] | `isinstance(list/dict)` | 直接映射到 NormalizedInput |
| 自然语言文本 | 含中文且无结构标记 | 正则提取服务分类和数量 |
| Excel / CSV | `.xlsx/.csv` 文件路径 | 需安装 openpyxl，逐行解析 |
| DOCX 文件 | `.docx` 文件路径 | 需安装 python-docx，文本提取+模板解析 |
| 混合格式 | 多类型混合 | 分流处理各类型后合并 |

**自动检测**：系统根据输入内容自动识别格式，用户也可通过 `input_format` 参数显式指定。

---

## 4. 律所/律师信息（law_firm_config）

### 配置结构

```json
{
  "name": "北京市中伦律师事务所",
  "short_name": "中伦",
  "license_number": "31110000E00012345",
  "team_name": "企业法律顾问团队",
  "phone": "010-12345678",
  "email": "lawyer@example.com",
  "lawyers": [
    {"name": "张律师", "license_number": "11101202010123456", "role": "主办律师"},
    {"name": "李律师", "license_number": "11101201910123457", "role": "团队负责人"}
  ]
}
```

### 加载优先级

1. 本次输入中显式提供的 `law_firm_config` 参数（最高）
2. `config/user-profile.json` 已保存的信息（默认复用）
3. 两者均无 → 触发互动收集流程（Phase 0）

### 使用位置

- **封面**：律所全称 + "法律顾问团队"、报告编制
- **签署页**：主办律师/团队负责人签名区、律所盖章位、执业证号
- **页眉**：律所名称
