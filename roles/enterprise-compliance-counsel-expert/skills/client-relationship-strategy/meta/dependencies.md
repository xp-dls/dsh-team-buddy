# 依赖声明 (Dependencies)

## 上游依赖

### 硬依赖
无。本技能为独立技能，不需要其他技能的输出作为输入。

### 可选依赖
- **lawyer-niche-discovery**（律师细分赛道发现）：可提供律师行业深度画像，辅助客户行业匹配分析
- **lawyer-content-generator**（律师内容生成器）：如需为客户生成专题文章作为互动素材，可调用此技能

## 下游依赖

- **lawyer-content-generator**：当互动方案建议生成文章/报告时，可作为下游消费本技能的策略建议
- **civil-consultation-outline**（律师咨询提纲生成器）：咨询场景中可引用本技能的客户偏好画像

## 协同技能

- **lawyer-niche-discovery**：律师画像构建时的行业深度维度可参考赛道发现结果
- **civil-consultation-outline**：咨询场景中与客户的互动可应用本技能的互动策略

## 外部能力依赖

- **LLM联网检索能力**：公开信息检索依赖LLM的联网搜索功能或agent-browser技能
- 无数据库/API/文件系统依赖（script_necessity: none）
