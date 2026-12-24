# 依赖声明

## 上游依赖

| 依赖项 | 类型 | 必需程度 | 降级行为 |
|--------|------|----------|----------|
| 网络检索能力 | 工具 | **必需** | 无法召回时进入 SOFT_DEGRADED，输出待补充清单。最低要求：能接受关键词查询并返回包含 URL 的搜索结果（不锁定特定工具名称，如 web_search / browser_search / MCP 搜索工具等均可） |
| goals（输出目的） | 输入参数 | **必需** | 缺失则无法渲染视图，提示用户提供 |
| domain_scope（领域范围） | 输入参数 | **必需** | 缺失则无法确定召回策略，提示用户提供 |
| 三级来源白名单 | 规则 | **必需** | 内置于 rules/source-whitelist.md，用户可通过 source_extensions 扩展 |

## 下游技能消费契约（弱引用）

### lawyer-content-generator v5.0+

| 消费模式 | 消费字段 | 用途 |
|----------|----------|------|
| 模式 A（热点法律解读） | title / summary / core_points / issue_map / quotable_points / citations | 热点底座 → 写作输入（映射为 event / known_facts） |
| 模式 C（法律新规解读） | title / source / legal_effect / applicability / citations / domain_tags | 新规类底座 → 新规解读输入（映射为 regulation_* 系列） |

### lawyer-shortvideo-script v2.1+

| 消费模式 | 消费字段 | 用途 |
|----------|----------|------|
| 模式 D（热点追踪型） | content_topics / hook_templates / differentiation_angles / citations | 选题包 → 短视频脚本（映射为 topic） |

### 弱引用规则

1. 不锁定下游技能的具体版本号，仅建议最低版本
2. 消费字段以"建议映射"方式提供，不强制下游遵循
3. 本技能的核心交付物（底座 + 三视图）有独立价值，即使下游技能不存在产物仍然可用
4. 下游技能负责自身的字段验证和转换，本技能不保证下游兼容性

---

## 来源标注传递契约（硬约束）

无论产物如何传递（底座→视图→下游技能→最终用户），以下规则为硬约束：

1. `citations` 字段在所有传递环节不可丢弃
2. 视图渲染时保留来源摘要（不因精简而丢失来源）
3. 下游技能消费时，来源信息作为传递字段不可删除
4. 最终交付物必须标注数据来源

---

## 跨技能协作关系

| 协作技能 | 协作方向 | 协作内容 |
|----------|----------|----------|
| civil-quote | 平行 | 法律热点可能影响报价策略（如新规增加合规成本） |
| limitation-analysis | 平行 | 法律新规可能影响诉讼时效计算规则 |
| answer-draft | 下游 | 热点底座的争点映射可辅助答辩策略 |
| litigation-risk-list | 平行 | 法律新规/监管动向可能变更风险清单 |
