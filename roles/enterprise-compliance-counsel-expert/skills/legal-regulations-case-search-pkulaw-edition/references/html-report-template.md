# HTML 完整报告模板

**在用户请求生成 HTML 报告时使用，将全部检索结果（AI 洞察、法规清单、案例列表、覆盖说明、复核提醒）整合为自包含 HTML 文档。**

## 使用说明

1. 将下方模板中的 `reportData` 对象替换为实际检索数据
2. 所有字段来自 `data-structure.md` 的案例字段定义
3. 空字段自动隐藏（模板已内置条件渲染逻辑）
4. 生成的 HTML 无外部依赖，可直接在浏览器打开或打印

## HTML 模板

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>类案检索报告</title>
<style>
  /* token 对齐 shared-design-system（richee-tokens.css）；私有别名映射到共享 token */
  :root {
    --primary: var(--color-text-primary);
    --accent: var(--color-status-info-fg);
    --text: var(--color-text-primary);
    --muted: var(--color-text-secondary);
    --border: var(--color-border-default);
    --bg: var(--color-bg-secondary);
    --white: var(--color-bg-primary);
    --red: var(--color-status-danger-fg);
    --green-bg: var(--color-status-success-bg);
  }

  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    font-family: var(--font-sans);
    background: var(--color-bg-secondary);
    color: var(--text);
    line-height: 1.8;
    font-size: 14px;
    padding: 20px;
  }

  .report-container {
    max-width: 900px;
    margin: 0 auto;
    background: var(--white);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }

  /* ── Header（扁平，去渐变） ── */
  .report-header {
    background: var(--color-bg-secondary);
    color: var(--color-text-primary);
    border-bottom: 1px solid var(--border);
    padding: 32px 40px;
  }
  .report-header h1 {
    font-size: 22px;
    font-weight: var(--weight-medium);
    margin-bottom: 10px;
    letter-spacing: 0.5px;
  }
  .report-header .meta {
    font-size: 13px;
    opacity: 0.8;
    display: flex;
    gap: 24px;
    flex-wrap: wrap;
  }
  .report-header .meta span { white-space: nowrap; }

  /* ── Body ── */
  .report-body { padding: 32px 40px; }

  /* ── Section ── */
  .section { margin-bottom: 32px; }
  .section:last-child { margin-bottom: 0; }
  .section-title {
    font-size: 16px;
    font-weight: var(--weight-medium);
    color: var(--primary);
    padding-bottom: 10px;
    margin-bottom: 16px;
    border-bottom: 2px solid var(--accent);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .section-title .num {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px; height: 26px;
    background: var(--accent);
    color: #fff;
    border-radius: 50%;
    font-size: 13px;
    font-weight: var(--weight-medium);
  }

  /* ── Disclaimer ── */
  .disclaimer-block {
    background: #fff5f5;
    border-left: 4px solid var(--red);
    padding: 16px 20px;
    border-radius: 0 6px 6px 0;
    margin-bottom: 32px;
    font-size: 13px;
    color: #c53030;
    line-height: 1.9;
  }
  .disclaimer-block strong { display: block; margin-bottom: 4px; }

  /* ── Insight ── */
  .insight-grid { display: grid; gap: 16px; }
  .insight-card {
    background: var(--bg);
    border-radius: 8px;
    padding: 18px 20px;
    border: 1px solid var(--border);
  }
  .insight-card h3 {
    font-size: 13px;
    color: var(--accent);
    margin-bottom: 8px;
    font-weight: 600;
  }
  .insight-card p { font-size: 13px; line-height: 1.9; }

  /* ── Regulation Table ── */
  .reg-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  .reg-table th {
    background: var(--primary);
    color: #fff;
    padding: 10px 14px;
    text-align: left;
    font-weight: 600;
    font-size: 12px;
  }
  .reg-table td {
    padding: 10px 14px;
    border-bottom: 1px solid var(--border);
  }
  .reg-table tr:nth-child(even) td { background: var(--bg); }

  /* ── Case List ── */
  .case-list {}
  .case-item {
    border: 1px solid var(--border);
    border-radius: 8px;
    margin-bottom: 12px;
    overflow: hidden;
    transition: box-shadow 0.15s;
  }
  .case-item:hover { box-shadow: 0 1px 8px rgba(0,0,0,0.06); }
  .case-item.active { border-color: var(--accent); }

  .case-summary {
    display: flex;
    align-items: center;
    padding: 14px 18px;
    cursor: pointer;
    user-select: none;
    gap: 14px;
    transition: background 0.15s;
  }
  .case-summary:hover { background: #f0f4ff; }
  .case-num {
    font-size: 13px;
    font-weight: var(--weight-medium);
    color: var(--muted);
    width: 24px;
    flex-shrink: 0;
    text-align: center;
  }
  .case-info { flex: 1; min-width: 0; }
  .case-info .case-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--accent);
    margin-bottom: 3px;
  }
  .case-info .case-title a { color: var(--accent); text-decoration: none; }
  .case-info .case-title a:hover { text-decoration: underline; }
  .case-info .case-sub {
    font-size: 12px;
    color: var(--muted);
  }
  .case-arrow {
    font-size: 11px;
    color: var(--muted);
    transition: transform 0.2s;
    flex-shrink: 0;
  }
  .case-item.active .case-arrow { transform: rotate(180deg); }
  .case-link-btn {
    font-size: 11px;
    color: var(--accent);
    text-decoration: none;
    border: 1px solid var(--accent);
    padding: 3px 10px;
    border-radius: 4px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .case-link-btn:hover { background: var(--accent); color: #fff; }

  .case-relevance {
    padding: 0 18px 14px 56px;
    font-size: 12px;
    color: var(--muted);
    line-height: 1.7;
  }

  .case-detail {
    display: none;
    background: var(--bg);
    border-top: 1px solid var(--border);
    padding: 20px 24px;
  }
  .case-item.active .case-detail { display: block; }

  .detail-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-bottom: 18px;
  }
  .detail-item {
    background: #fff;
    padding: 10px 14px;
    border-radius: 6px;
    border: 1px solid var(--border);
  }
  .detail-item label {
    font-size: 11px;
    color: var(--muted);
    display: block;
    margin-bottom: 3px;
  }
  .detail-item span {
    font-size: 13px;
    font-weight: 500;
    color: var(--text);
  }
  .detail-item a { color: var(--accent); text-decoration: none; }
  .detail-item a:hover { text-decoration: underline; }

  .detail-text {
    background: #fff;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 14px 16px;
    margin-bottom: 12px;
    font-size: 13px;
    line-height: 1.9;
    white-space: pre-wrap;
  }
  .detail-text.verdict { background: var(--green-bg); border-color: #c6f6d5; }

  /* ── Coverage ── */
  .coverage-list { font-size: 13px; line-height: 2; padding-left: 20px; }
  .coverage-list li { margin-bottom: 2px; }

  /* ── Reminder ── */
  .reminder-block {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 18px 22px;
    font-size: 13px;
    line-height: 2;
  }
  .reminder-block strong { color: var(--primary); }

  /* ── Footer ── */
  .report-footer {
    background: var(--bg);
    border-top: 1px solid var(--border);
    padding: 16px 40px;
    font-size: 11px;
    color: var(--muted);
    text-align: center;
  }

  /* ── Print ── */
  @media print {
    body { background: #fff; padding: 0; }
    .report-container {
      max-width: 100%;
      box-shadow: none;
      border-radius: 0;
    }
    .report-header { padding: 20px 25mm; }
    .report-body { padding: 20px 25mm; }
    .report-footer { padding: 12px 25mm; }
    .case-arrow, .case-link-btn { display: none; }
    .case-detail { display: block !important; }
    .case-summary { cursor: default; }
    .case-summary:hover { background: transparent; }
    .section { page-break-inside: avoid; }
    .case-item { page-break-inside: avoid; }
    .detail-text { white-space: pre-wrap; word-break: break-all; }
    a { color: var(--text) !important; text-decoration: underline; }
  }
</style>
</head>
<body>

<div class="report-container">

  <!-- ═══ Header ═══ -->
  <div class="report-header">
    <h1>类案检索报告</h1>
    <div class="meta">
      <span>检索主题：{{REPORT_QUERY}}</span>
      <span>案件类型：{{CASE_TYPE}}</span>
      <span>生成时间：{{GENERATED_AT}}</span>
    </div>
  </div>

  <div class="report-body">

    <!-- ═══ Disclaimer ═══ -->
    <div class="disclaimer-block">
      <strong>[免责声明]</strong>
      以下案例检索结果由 AI 辅助生成，仅供律师工作参考，不构成正式法律意见。
      使用前应由执业律师复核，不得直接作为法律文书提交。检索结果不代表对案件结果的任何保证或预测。
    </div>

    <!-- ═══ AI 洞察 ═══ -->
    <div class="section">
      <div class="section-title"><span class="num">1</span> AI 洞察</div>
      <div class="insight-grid">
        <div class="insight-card">
          <h3>裁判趋势分析</h3>
          <p>{{TREND_ANALYSIS}}</p>
        </div>
        <div class="insight-card">
          <h3>争议焦点提炼</h3>
          <p>{{DISPUTE_FOCUS}}</p>
        </div>
        <div class="insight-card">
          <h3>法律适用分析</h3>
          <p>{{LEGAL_ANALYSIS}}</p>
        </div>
      </div>
    </div>

    <!-- ═══ 核心法规关注清单 ═══ -->
    <div class="section">
      <div class="section-title"><span class="num">2</span> 核心法规关注清单</div>
      <div id="regulationContainer"></div>
    </div>

    <!-- ═══ 类案列表 ═══ -->
    <div class="section">
      <div class="section-title"><span class="num">3</span> 类案列表（共 <span id="caseCount"></span> 条）</div>
      <div class="case-list" id="caseList"></div>
    </div>

    <!-- ═══ 检索覆盖说明 ═══ -->
    <div class="section">
      <div class="section-title"><span class="num">4</span> 检索覆盖说明</div>
      <div id="coverageContent"></div>
    </div>

    <!-- ═══ 复核提醒 ═══ -->
    <div class="section">
      <div class="section-title"><span class="num">5</span> 律师复核提醒</div>
      <div class="reminder-block">
        <strong>[提醒]</strong> 以上案例检索结果由 AI 辅助生成。案例数据的完整性和时效性以北大法宝数据库为准。<br>
        建议在正式使用前由执业律师对以下事项进行复核：<br>
        1. 案例的时效性（是否已被后续判决推翻或修正）<br>
        2. 案例对当前案件的适用性（案件事实、争议焦点是否实质相似）<br>
        3. 检索范围是否全面覆盖了相关法律问题
      </div>
    </div>

  </div>

  <!-- ═══ Footer ═══ -->
  <div class="report-footer">
    由 法规案例检索（北大法宝版） 技能生成 · 数据来源：北大法宝 MCP · {{GENERATED_AT}}
  </div>

</div>

<script>
// ── 数据注入区（替换为实际检索数据） ──
const reportData = {
  meta: {
    query: "",           // 检索查询主题
    caseType: "",        // 案件类型
    generatedAt: ""      // 生成时间（ISO 格式）
  },
  aiInsight: {
    trend: "",           // 裁判趋势分析（支持 HTML）
    disputeFocus: "",    // 争议焦点提炼（支持 HTML）
    legalAnalysis: ""    // 法律适用分析（支持 HTML）
  },
  regulationList: [
    // { theme: "合同法", laws: "《民法典》第XXX条、《合同法司法解释》第X条" }
  ],
  cases: [
    // 字段来自 data-structure.md 案例对象定义
    {
      caseTitle: "",
      caseNo: "",
      caseCause: "",
      caseType: "",
      trialDate: "",
      trialLevel: "",
      referLevel: "",
      trialCourt: { name: "", commonLevel: "" },
      litigationParticipant: "",
      disputeFocus: "",
      courtFindOut: "",
      courtThink: "",
      verdict: "",
      legalBasis: "",
      sourceContent: "",
      caseUrl: "",
      aiRelevance: ""    // AI 关联说明（30-50字）
    }
  ],
  coverage: {
    dataSource: "",      // 数据源
    methods: "",         // 检索方式
    scope: "",           // 检索范围
    uncovered: ""        // 未覆盖说明
  }
};

// ── 渲染法规清单 ──
(function renderRegulations() {
  const list = reportData.regulationList;
  const container = document.getElementById("regulationContainer");
  if (!list || list.length === 0) {
    container.innerHTML = '<p style="color:#718096;font-size:13px;">（本次检索未提取到明确的法规援引信息）</p>';
    return;
  }
  let html = '<table class="reg-table"><thead><tr><th style="width:30%">主题</th><th>涉及法律法规</th></tr></thead><tbody>';
  list.forEach(r => {
    html += `<tr><td>${esc(r.theme)}</td><td>${esc(r.laws)}</td></tr>`;
  });
  html += '</tbody></table>';
  container.innerHTML = html;
})();

// ── 渲染案例列表 ──
(function renderCases() {
  const cases = reportData.cases;
  document.getElementById("caseCount").textContent = cases.length;
  const listEl = document.getElementById("caseList");

  if (cases.length === 0) {
    listEl.innerHTML = '<p style="color:#718096;font-size:13px;">（本次检索未返回案例结果）</p>';
    return;
  }

  cases.forEach((c, i) => {
    const item = document.createElement("div");
    item.className = "case-item";

    const detailFields = [];
    if (c.caseNo) detailFields.push(`<div class="detail-item"><label>案号</label><span>${esc(c.caseNo)}</span></div>`);
    if (c.caseCause) detailFields.push(`<div class="detail-item"><label>案由</label><span>${esc(c.caseCause)}</span></div>`);
    if (c.caseType) detailFields.push(`<div class="detail-item"><label>案件类型</label><span>${esc(c.caseType)}</span></div>`);
    if (c.trialCourt.commonLevel) detailFields.push(`<div class="detail-item"><label>法院层级</label><span>${esc(c.trialCourt.commonLevel)}</span></div>`);
    if (c.trialLevel) detailFields.push(`<div class="detail-item"><label>审判层级</label><span>${esc(c.trialLevel)}</span></div>`);
    if (c.referLevel) detailFields.push(`<div class="detail-item"><label>参考级别</label><span>${esc(c.referLevel)}</span></div>`);
    if (c.caseUrl) detailFields.push(`<div class="detail-item"><label>北大法宝链接</label><span><a href="${esc(c.caseUrl)}" target="_blank">查看原文 ↗</a></span></div>`);

    const detailTexts = [];
    if (c.litigationParticipant) detailTexts.push(`<div class="detail-text"><strong>当事人</strong>\n${esc(c.litigationParticipant)}</div>`);
    if (c.disputeFocus) detailTexts.push(`<div class="detail-text"><strong>争议焦点</strong>\n${esc(c.disputeFocus)}</div>`);
    if (c.courtFindOut) detailTexts.push(`<div class="detail-text"><strong>本院查明</strong>\n${esc(c.courtFindOut)}</div>`);
    if (c.courtThink) detailTexts.push(`<div class="detail-text"><strong>本院认为</strong>\n${esc(c.courtThink)}</div>`);
    if (c.verdict) detailTexts.push(`<div class="detail-text verdict"><strong>裁判结果</strong>\n${esc(c.verdict)}</div>`);
    if (c.legalBasis) detailTexts.push(`<div class="detail-text"><strong>法律依据</strong>\n${esc(c.legalBasis)}</div>`);
    if (c.sourceContent) detailTexts.push(`<div class="detail-text"><strong>判决书全文</strong>\n${esc(c.sourceContent)}</div>`);

    item.innerHTML = `
      <div class="case-summary">
        <span class="case-num">${i + 1}</span>
        <div class="case-info">
          <div class="case-title">${c.caseUrl ? `<a href="${esc(c.caseUrl)}" target="_blank" onclick="event.stopPropagation()">${esc(c.caseTitle)}</a>` : esc(c.caseTitle)}</div>
          <div class="case-sub">${esc(c.trialCourt.name)} · ${esc(c.trialDate)}</div>
        </div>
        ${c.caseUrl ? `<a href="${esc(c.caseUrl)}" target="_blank" class="case-link-btn" onclick="event.stopPropagation()">查看原文</a>` : ""}
        <span class="case-arrow">▼</span>
      </div>
      ${c.aiRelevance ? `<div class="case-relevance">💡 ${esc(c.aiRelevance)}</div>` : ""}
      <div class="case-detail">
        ${detailFields.length ? '<div class="detail-grid">' + detailFields.join("") + '</div>' : ""}
        ${detailTexts.join("")}
      </div>`;

    item.querySelector(".case-summary").addEventListener("click", function() {
      const wasActive = item.classList.contains("active");
      document.querySelectorAll(".case-item").forEach(el => el.classList.remove("active"));
      if (!wasActive) {
        item.classList.add("active");
        item.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });

    listEl.appendChild(item);
  });
})();

// ── 渲染检索覆盖说明 ──
(function renderCoverage() {
  const cov = reportData.coverage;
  const html = [
    `<ul class="coverage-list">`,
    cov.dataSource ? `<li><strong>已检索数据源：</strong>${esc(cov.dataSource)}</li>` : "",
    cov.methods ? `<li><strong>检索方式：</strong>${esc(cov.methods)}</li>` : "",
    cov.scope ? `<li><strong>检索范围：</strong>${esc(cov.scope)}</li>` : "",
    cov.uncovered ? `<li><strong>未覆盖说明：</strong>${esc(cov.uncovered)}</li>` : "",
    `</ul>`
  ].filter(Boolean).join("");
  document.getElementById("coverageContent").innerHTML = html || '<p style="color:#718096;font-size:13px;">（检索覆盖信息未提供）</p>';
})();

// ── 工具函数 ──
function esc(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
</script>

</body>
</html>
```
