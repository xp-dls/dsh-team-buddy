# 律师年度报告 - 处理器脚本

本目录包含用于律师年度服务报告生成的 Python 处理脚本。

## 📁 脚本结构

```
scripts/processors/
├── service_statistics.py   # 服务数据统计器
├── report_generator.py     # 报告生成器
└── README.md               # 本文档
```

## 🔧 脚本说明

### 1. service_statistics.py - 服务数据统计器

**功能**:
- 统计服务事项总数量和类型分布
- 分析月度/季度服务密度
- 计算各类服务占比
- 识别服务高峰月份

**接口**:
```python
from service_statistics import calculate_statistics, generate_statistics_summary

# 计算统计数据
result = calculate_statistics(service_list, year="2025")
# 返回: ServiceStatistics
#   - total_count: 总数量
#   - by_type: 按类型统计
#   - by_month: 按月份统计
#   - by_quarter: 按季度统计
#   - type_percentage: 类型占比
#   - peak_months: 高峰月份

# 生成摘要文本
summary = generate_statistics_summary(result)
```

**服务类型分类**:
| 类型 | 关键词 |
|------|--------|
| 合同审查 | 合同审查, 合同审核, 合同修改 |
| 法律咨询 | 法律咨询, 法律意见, 咨询 |
| 制度建设 | 制度建设, 制度制定, 管理办法 |
| 培训 | 培训, 讲座, 内训 |
| 风险处理 | 风险, 纠纷, 诉讼, 仲裁 |
| 尽职调查 | 尽职调查, 尽调, 核查 |

---

### 2. report_generator.py - 报告生成器

**功能**:
- 按标准章节结构生成报告
- 整合统计数据和成果内容
- 生成执行摘要
- 输出续约沟通要点

**接口**:
```python
from report_generator import generate_report

report = generate_report(
    company_info={"name": "XX公司", "contract_period": "2025年度"},
    statistics=statistics_result,
    achievements=[...],
    risk_matters=[...],
    training_records=[...],
    client_feedback=[...],
    missing_data=[...],
    questions=[...],
    renewal_points=[...]
)
# 返回: Dict
#   - report_metadata: 报告元数据
#   - sections: 8个章节内容
```

**报告结构**:
1. 执行摘要
2. 服务概况与数据统计
3. 重点工作与成果
4. 风险事项处理
5. 服务价值总结
6. 下一年度展望
7. 待确认事项清单
8. 人工复核建议

---

## 🚀 使用示例

### 完整工作流

```python
import json
from service_statistics import calculate_statistics
from report_generator import generate_report

# 1. 准备数据
service_list = [
    {"name": "审查销售合同", "type": "合同审查", "date": "2025-01-15"},
    {"name": "法律咨询", "type": "法律咨询", "date": "2025-02-20"},
    # ... 更多服务记录
]

achievements = [
    {"name": "合同管理办法", "time": "2025-03", "description": "规范合同审批流程"}
]

risk_matters = [
    {"name": "劳动纠纷", "type": "劳动争议", "result": "已调解解决"}
]

# 2. 统计分析
statistics = calculate_statistics(service_list, year="2025")

# 3. 生成报告
report = generate_report(
    company_info={"name": "XX科技有限公司", "contract_period": "2025年度"},
    statistics=statistics,
    achievements=achievements,
    risk_matters=risk_matters,
    training_records=[],
    client_feedback=[],
    missing_data=[],
    questions=[],
    renewal_points=["年度服务覆盖完整", "制度建设成果显著"]
)

# 4. 输出报告
print(json.dumps(report, ensure_ascii=False, indent=2))
```

---

## ⚠️ 注意事项

1. **数据质量**: 输入的服务记录应尽量完整准确
2. **日期格式**: 支持多种日期格式（YYYY-MM-DD、YYYY年MM月等）
3. **类型分类**: 服务类型可自动识别，也可手动指定
4. **报告状态**: 生成的报告标记为"草稿"，需人工审核

---

## 📦 依赖

- Python 3.7+
- 标准库: `datetime`, `collections`, `re`, `json`, `dataclasses`

无需安装第三方依赖。

---

## 🔗 相关文件

- `skill.md` - 技能包主文件
- `rules/risk-framework.md` - 风险分级标准
- `templates/output-template.json` - 输出模板
- `examples/` - 示例输入输出
