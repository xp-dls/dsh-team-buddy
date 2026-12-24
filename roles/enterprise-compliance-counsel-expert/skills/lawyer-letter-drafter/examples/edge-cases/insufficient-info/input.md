# 边界案例：信息严重不足

> **示例编号**：E-01 | **触发降级**：INPUT_INSUFFICIENT → SOFT_DEGRADED

---

## 输入参数

```json
{
  "letter_type": null,
  "client_info": {
    "name": "王某"
  },
  "recipient_info": {
    "name": "李某"
  },
  "case_facts": "他欠我钱不还",
  "legal_claims": [
    "让他还钱"
  ]
}
```

**触发条件分析**：
- `letter_type`: **null** — 用户未指定类型，需自动推断为 LT-01 催告函
- `case_facts`: 极度简略——仅"他欠我钱不还"，缺少所有关键要素（金额/时间/原因/关系）
- `legal_claims`: 仅"让他还钱"——无具体数额、无期限
- 无 evidence_list
- 无 deadline
- **质量等级判定**: **MINIMAL**

**预期行为**:
1. Phase 1: 推断 letter_type = LT-01 催告函，评定为 MINIMAL
2. Phase 2: 触发全面追问（参见 workflow-detail §2.2 MINIMAL 追问模板）
3. 若用户无法/不愿补充信息 → 触发 SOFT_DEGRADE → 输出 C+D+G 最小骨架
