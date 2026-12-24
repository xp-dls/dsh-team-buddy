# vN后续方案骨架模板 (Plan vN Skeleton)

> ⚠️ **旧版 Markdown 骨架，v1.1.1 起已废弃，严禁用于输出。** 输出必须使用 HTML 模板 `templates/html/report-vn.html`。本文件仅供开发参考，保留向后兼容。

> 本模板在v1骨架基础上新增3模块（上期回溯/关系趋势/策略迭代），插入在"一、客户画像"之前。

```
# 客户关系经营方案 v{N}
**客户**：{CLIENT_NAME} | **生成日期**：{DATE} | **方案ID**：CRS-{DATE_CODE}-{SEQ}-v{N}
**上期方案ID**：CRS-{PREV_ID} | **累计迭代**：{N}次

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

## 〇、上期执行回溯 (v{N}新增)

### 行动完成情况
| # | 计划行动 | 完成状态 | 客户反应 | 效果评估 |
|---|---------|---------|---------|---------|
| 1 | {ACTION_1} | ✅已完成 / ❌未执行 / ⏳计划中 | {RESPONSE} | {EVALUATION} |
| ... | ... | ... | ... | ... |

### 偏好验证结果
| 偏好维度 | 上期推断 | 本期验证 | 变化 |
|----------|---------|---------|------|
| 沟通风格 | {PREV_INFERENCE} | ✅已验证 / 🔍仍推断 | → 高 / ↑ ↓ |
| ... | ... | ... | ... |

### 关键发现
- 🌟 {POSITIVE_DISCOVERY}
- ⚠️ {NEGATIVE_DISCOVERY}
- 🆕 {NEW_FINDING}

### 关系温度趋势 (v{N}新增)
```
v{N-1}（{PREV_DATE}）: ▮▮▮▮▮▮▮▯▯▯ {PREV_TEMP}/10
v{N}  （{DATE}）:     ▮▮▮▮▮▮▮▮▯▯ {TEMP}/10   ↑+1 / ↓-1 / →不变
                            ↑
                  主要影响：{MAIN_FACTOR}
```

### 亲密度进展
- 上期评级：{PREV_LEVEL}
- 本期评级：{CURRENT_LEVEL}（{TRANSITION_DESCRIPTION}）
- 升级信号：{UPGRADE_SIGNAL}
- 下期目标：{NEXT_TARGET}

### 风险信号变化
| 信号 | v{N-1} | v{N} | 趋势 |
|------|--------|------|------|
| {SIGNAL_1} | {PREV_STATUS} | {CURRENT_STATUS} | ↑改善 / →不变 / ↓恶化 |

### 策略迭代 (v{N}新增)

### 策略调整对照表
| 维度 | 上期策略 | 本期调整 | 调整理由 |
|------|---------|---------|---------|
| 互动频率 | {PREV_FREQ} | {NEW_FREQ} | {RATIONALE} |
| 核心方式 | {PREV_METHOD} | {NEW_METHOD} | {RATIONALE} |
| 互动渠道 | {PREV_CHANNEL} | {NEW_CHANNEL} | {RATIONALE} |

### 经营主题升级
上期："{PREV_THEME}"
本期："{CURRENT_THEME}"
- 上期成果：{PREV_ACHIEVEMENT}
- 本期方向：{CURRENT_DIRECTION}

### 下期新增尝试
| # | 尝试内容 | 理由 | 风险控制 |
|---|---------|------|---------|
| 1 | {NEW_ATTEMPT} | {RATIONALE} | {RISK_CONTROL} |

### 舒适区进展
```
v{N-1}位置：{PREV_POSITION}
v{N}  位置：{CURRENT_POSITION} → {PROGRESS_DESCRIPTION}
下阶段目标：{NEXT_STAGE_GOAL}
```

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

（以下模块与v1骨架相同：一~七模块 + 附录A/B/C）
```
