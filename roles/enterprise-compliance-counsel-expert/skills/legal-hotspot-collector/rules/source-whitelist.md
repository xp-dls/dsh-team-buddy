# 三级来源白名单

> 本文件定义内置的 Tier 1（权威源）和 Tier 2（专业源）。
> Tier 3（用户扩展源）由用户通过 `source_extensions` 参数自行定义。

---

## Tier 1：权威源（不可删除）

### 1.1 立法与法规

| 名称 | 网址 | 适用 hotspot_type | 说明 |
|------|------|-----------------|------|
| 全国人大网 | `https://www.npc.gov.cn` | legislation | 法律发布与审议 |
| 中国人大网（法律数据库） | `https://flk.npc.gov.cn` | legislation | 法律法规正式文本 |
| 国务院公报 | `https://www.gov.cn/zhengce/zhengceku` | legislation | 行政法规/国务院文件 |
| 司法部法规数据库 | `https://flk.npc.gov.cn` | legislation | 法律法规汇编 |

### 1.2 司法

| 名称 | 网址 | 适用 hotspot_type | 说明 |
|------|------|-----------------|------|
| 最高人民法院公报 | `https://www.court.gov.cn/gongbao` | judicial | 最高法公报案例与司法解释 |
| 最高人民检察院公报 | `https://www.spp.gov.cn` | judicial | 最高检公报案例与司法解释 |
| 中国法院网 | `https://www.chinacourt.org` | judicial | 法院系统官方新闻与发布 |

---

## Tier 2：专业源（可禁用不可删除）

### 2.1 司法实务

| 名称 | 网址 | 适用 hotspot_type | 说明 |
|------|------|-----------------|------|
| 中国裁判文书网 | `https://wenshu.court.gov.cn` | judicial | 裁判文书检索 |
| 中国庭审公开网 | `http://tingshen.court.gov.cn` | judicial | 庭审直播回放 |
| 中国执行信息公开网 | `https://zxgk.court.gov.cn` | judicial | 执行信息查询 |

### 2.2 监管部门

| 名称 | 网址 | 适用 hotspot_type | 说明 |
|------|------|-----------------|------|
| 国家市场监督管理总局 | `https://www.samr.gov.cn` | regulatory, industry_compliance | 反垄断/消费者权益/市场监管 |
| 人力资源和社会保障部 | `http://www.mohrss.gov.cn` | regulatory, labor | 劳动政策/社保政策 |
| 中国证券监督管理委员会 | `https://www.csrc.gov.cn` | regulatory, financial | 证券监管 |
| 国家金融监督管理总局 | `https://www.nfra.gov.cn` | regulatory, financial | 银行保险监管 |
| 住房和城乡建设部 | `https://www.mohurd.gov.cn` | regulatory, realestate | 房地产监管 |
| 国家税务总局 | `https://www.chinatax.gov.cn` | regulatory, tax | 税收政策 |
| 国家互联网信息办公室 | `https://www.cac.gov.cn` | regulatory, ip | 数据安全/网络安全 |
| 中国人民银行 | `https://www.pbc.gov.cn` | regulatory, financial | 货币政策/金融监管 |

### 2.3 权威法治媒体

| 名称 | 网址 | 适用 hotspot_type | 说明 |
|------|------|-----------------|------|
| 法治日报 | `https://www.legaldaily.com.cn` | social_event, judicial | 权威法治新闻 |
| 人民法院报 | `https://rmfyb.chinacourt.org` | judicial, social_event | 法院系统权威媒体 |
| 检察日报 | `https://newspaper.jcrb.com` | judicial, social_event | 检察系统权威媒体 |

### 2.4 法律数据库

| 名称 | 网址 | 适用 hotspot_type | 说明 |
|------|------|-----------------|------|
| 北大法宝 | `https://www.pkulaw.com` | legislation, judicial | 法律法规/案例数据库 |
| 无讼 | `https://www.itslaw.com` | judicial | 裁判案例检索 |

---

## Tier 3：用户扩展源（用户自定义）

> Tier 3 由用户通过 `source_extensions` 参数自行定义。
> 规则：
> - `legal_effect` 最高为 `tendency`
> - 必须标注 `source_tier = 3`
> - 单独召回的热点需标注"需人工核实"
> - 不替代内置源，仅为补充

### 用户扩展源参数格式

```json
{
  "source_extensions": [
    {
      "name": "来源名称",
      "url": "https://example.com",
      "types": ["judicial", "regulatory"],
      "note": "备注说明"
    }
  ]
}
```

---

## 来源优先级总览

```
Tier 1（权威源）     ──── 立法/司法主干召回
  ↓
Tier 2（专业源）     ──── 司法实务/监管部门/法治媒体补充召回
  ↓
Tier 3（用户扩展源）  ──── 用户自定义补充，legal_effect ≤ tendency
```
