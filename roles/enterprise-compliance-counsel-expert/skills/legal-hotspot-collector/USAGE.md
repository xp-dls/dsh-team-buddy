# 使用说明

## 快速开始

### 最小调用（视图 A：热点摘要）

```
goals: summary
time_window_days: 7
domain_scope: ["合同", "公司"]
```

输出：带 urgency 排序的 5 分钟简报卡，每条包含一句话影响和建议动作。

### 内容生产（视图 B：写作要点）

```
goals: writing
time_window_days: 7
domain_scope: ["劳动", "侵权"]
tone: 科普
```

输出：热点底座 + 差异化切入角度 + 论证链 + 合规免责句式。

### 运营排期（视图 C：选题包）

```
goals: operation
time_window_days: 14
domain_scope: ["金融合规", "数据安全"]
```

输出：按 production_priority 排序的选题清单 + 格式建议 + 钩子模板 + FAQ。

---

## 参数说明

| 参数 | 必填 | 默认值 | 说明 |
|------|------|--------|------|
| `goals` | 是 | — | `summary`（简报）/ `writing`（写作）/ `operation`（运营） |
| `time_window_days` | 是 | 7 | 检索时间窗口（天） |
| `domain_scope` | 是 | — | 领域标签（合同/公司/侵权/劳动/金融合规/数据安全等） |
| `region` | 否 | 全国 | 地域偏好（如"广东省"、"上海市"） |
| `tone` | 否 | 严谨 | 表述风格：`严谨` / `科普` |
| `source_extensions[]` | 否 | [] | 用户自定义来源（Tier 3），详见 [input-spec.md](./docs/input-spec.md) |

---

## 输出结构

每次调用返回两层结构：

```
{
  "hotspots_bottom": [...],   // 统一底座（结构化、可追溯）
  "view_result": {...}        // 按 goals 渲染的视图结果
}
```

### 视图选择逻辑

| goals | 视图 | 核心用途 |
|-------|------|----------|
| `summary` | 视图 A | 5 分钟了解"发生了什么、跟我有什么关系" |
| `writing` | 视图 B | 获取写作素材 + 论证链 + 合规免责 |
| `operation` | 视图 C | 获取可排期的选题清单 + 排期优先级 |

> 详细字段规格见 [docs/output-spec.md](./docs/output-spec.md)

---

## 来源管理

### 内置来源

- Tier 1（权威源）：全国人大网、国务院公报、最高法公报、最高检公报等
- Tier 2（专业源）：中国法院网、裁判文书网、各监管部委官网等
- 完整清单见 [rules/source-whitelist.md](./rules/source-whitelist.md)

### 扩展来源

通过 `source_extensions` 参数添加自定义来源（Tier 3）：

```json
{
  "source_extensions": [
    {
      "name": "广东省高级人民法院",
      "url": "https://www.gdcourts.gov.cn",
      "types": ["judicial"],
      "note": "广东地区司法口径主关注"
    }
  ]
}
```

> Tier 3 来源单独召回的热点 legal_effect 最高为 `tendency`

---

## 下游技能对接

本技能产出可独立使用，也可对接下游技能：

| 下游技能 | 版本要求 | 对接方式 |
|----------|----------|----------|
| lawyer-content-generator | v5.0+ | 模式 A（热点解读）/ 模式 C（新规解读） |
| lawyer-shortvideo-script | v2.1+ | 模式 D（热点追踪型） |

> 依赖为弱引用，不锁定版本。详细消费契约见 [meta/dependencies.md](./meta/dependencies.md)

---

## 注意事项

1. 本技能产出仅供律师参考，需律师审核后方可使用
2. 所有结论必须带来源锚点，无可靠来源则标注"待核验"
3. 不做半年/年度策略分析，不做原创内容创作
4. 中国港澳台地区法律与外国法不在范围内
