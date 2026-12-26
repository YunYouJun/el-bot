/**
 * Self-contained, offline, zero-CDN local management Dashboard for `el-bot daemon --ui`.
 * Never embeds the local auth token in HTML; reads `#token=...` into sessionStorage and clears the hash.
 */
export function renderDaemonConsoleHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>el-bot 本地控制台</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f4f6f9;
      --panel: #ffffff;
      --panel-2: #f8fafc;
      --border: #dfe4ec;
      --text: #161e29;
      --muted: #5b6778;
      --accent: #2563eb;
      --accent-soft: rgba(37, 99, 235, 0.1);
      --ok: #15803d;
      --ok-soft: rgba(21, 128, 61, 0.12);
      --warn: #b45309;
      --warn-soft: rgba(180, 83, 9, 0.12);
      --err: #b91c1c;
      --err-soft: rgba(185, 28, 28, 0.12);
      --radius: 10px;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0c1016;
        --panel: #141a22;
        --panel-2: #1a222d;
        --border: #283240;
        --text: #e6ecf4;
        --muted: #93a1b5;
        --accent: #60a5fa;
        --accent-soft: rgba(96, 165, 250, 0.15);
        --ok: #4ade80;
        --ok-soft: rgba(74, 222, 128, 0.14);
        --warn: #fbbf24;
        --warn-soft: rgba(251, 191, 36, 0.14);
        --err: #f87171;
        --err-soft: rgba(248, 113, 113, 0.14);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      font-size: 14px;
      line-height: 1.5;
    }
    header {
      position: sticky;
      top: 0;
      z-index: 20;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      padding: 12px 20px;
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
      justify-content: space-between;
    }
    .brand { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .brand h1 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 500;
      border: 1px solid var(--border);
      color: var(--muted);
      background: var(--panel-2);
      white-space: nowrap;
    }
    .badge.ok { color: var(--ok); border-color: transparent; background: var(--ok-soft); }
    .badge.warn { color: var(--warn); border-color: transparent; background: var(--warn-soft); }
    .badge.err { color: var(--err); border-color: transparent; background: var(--err-soft); }
    .badge.info { color: var(--accent); border-color: transparent; background: var(--accent-soft); }
    .controls { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    button, select, input, textarea {
      font: inherit;
      color: var(--text);
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 7px;
      padding: 6px 10px;
      outline: none;
    }
    button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
      border-color: var(--accent);
      box-shadow: 0 0 0 2px var(--accent-soft);
    }
    button { cursor: pointer; font-weight: 500; transition: opacity .15s, background .15s; }
    button:hover:not(:disabled) { background: var(--panel-2); }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    button.primary:hover:not(:disabled) { opacity: 0.92; background: var(--accent); }
    button.danger { color: var(--err); border-color: var(--err-soft); background: var(--err-soft); }
    button.small { padding: 4px 8px; font-size: 12px; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    main { max-width: 1280px; margin: 0 auto; padding: 18px 20px 36px; display: grid; gap: 16px; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
    .kpi {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
      display: grid;
      gap: 4px;
    }
    .kpi .label { font-size: 12px; color: var(--muted); }
    .kpi .value { font-size: 24px; font-weight: 700; letter-spacing: -0.02em; }
    .kpi .sub { font-size: 12px; color: var(--muted); }
    .nav-tabs {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      border-bottom: 1px solid var(--border);
      padding-bottom: 10px;
    }
    .nav-tabs button { border-color: transparent; background: transparent; color: var(--muted); }
    .nav-tabs button.active { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
    }
    .card h2 { margin: 0 0 10px; font-size: 15px; font-weight: 600; }
    .card h3 { margin: 14px 0 8px; font-size: 13px; font-weight: 600; color: var(--muted); }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .meta { font-size: 12px; color: var(--muted); }
    .split { display: grid; grid-template-columns: minmax(320px, 1.05fr) minmax(320px, 1fr); gap: 16px; align-items: start; }
    @media (max-width: 920px) { .split { grid-template-columns: 1fr; } }
    .task-list { display: grid; gap: 8px; max-height: 68vh; overflow-y: auto; padding-right: 2px; }
    .task-card {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 11px 12px;
      background: var(--panel);
      cursor: pointer;
      display: grid;
      gap: 6px;
      text-align: left;
      width: 100%;
    }
    .task-card:hover { background: var(--panel-2); }
    .task-card.selected { border-color: var(--accent); background: var(--accent-soft); }
    .task-title { font-weight: 600; font-size: 13px; word-break: break-word; }
    .inspector { position: sticky; top: 76px; display: grid; gap: 10px; }
    .filters { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
    .filters button.active { background: var(--accent); color: #fff; border-color: var(--accent); }
    pre {
      margin: 0;
      padding: 10px 12px;
      border-radius: 7px;
      background: var(--panel-2);
      border: 1px solid var(--border);
      font-family: var(--mono);
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
      overflow-x: auto;
    }
    code { font-family: var(--mono); font-size: 12px; background: var(--panel-2); padding: 1px 5px; border-radius: 4px; }
    .timeline { display: grid; gap: 6px; max-height: 220px; overflow-y: auto; }
    .timeline-item { font-size: 12px; border-left: 2px solid var(--border); padding: 2px 0 2px 10px; }
    .timeline-item .ts { color: var(--muted); font-family: var(--mono); font-size: 11px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
    .health-card { border: 1px solid var(--border); border-radius: 8px; padding: 12px; background: var(--panel-2); display: grid; gap: 6px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 7px 6px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th { font-size: 12px; color: var(--muted); font-weight: 600; }
    td input, td select { width: 100%; padding: 4px 6px; font-size: 12px; }
    textarea.code { width: 100%; min-height: 220px; font-family: var(--mono); font-size: 12px; }
    .cmd-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel-2); }
    .cmd-row code { background: transparent; padding: 0; font-size: 12px; word-break: break-all; }
    .toast {
      position: fixed;
      bottom: 20px;
      right: 20px;
      padding: 9px 14px;
      border-radius: 8px;
      background: var(--text);
      color: var(--bg);
      font-size: 13px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
      z-index: 50;
    }
    .hidden { display: none !important; }
    .auth-box { max-width: 480px; margin: 90px auto; }
  </style>
</head>
<body>
  <div id="authView" class="auth-box card hidden">
    <h2>连接 el-bot 本地后台</h2>
    <p class="meta">控制接口严格绑定 <code>127.0.0.1</code>，页面 HTML 不内嵌密钥。请输入 <code>~/.el-bot/daemon/auth.token</code> 内容，或直接运行 <code>el-bot daemon dashboard</code> 自动带入。</p>
    <div class="actions" style="margin-top:12px">
      <input id="tokenInput" type="password" placeholder="粘贴 64 位本地 Token" style="flex:1" />
      <button id="tokenSubmit" class="primary">连接</button>
    </div>
    <p id="authError" class="meta" style="color:var(--err);margin-top:8px"></p>
  </div>

  <div id="appView" class="hidden">
    <header>
      <div class="brand">
        <h1>el-bot 本地控制台</h1>
        <span id="sseStatus" class="badge">SSE 连接中</span>
        <span id="pauseBadge" class="badge ok">派单运行中</span>
        <span id="daemonMeta" class="badge">PID -</span>
      </div>
      <div class="controls">
        <button id="pauseToggle">暂停派单</button>
        <button id="shutdownBtn" class="danger small">停止后台</button>
      </div>
    </header>

    <main>
      <section class="kpis">
        <div class="kpi"><span class="label">待审批</span><span id="kpiPending" class="value">0</span><span class="sub">等待企微或面板确认</span></div>
        <div class="kpi"><span class="label">派发 / 运行中</span><span id="kpiRunning" class="value">0</span><span class="sub">Paseo worktree 执行中</span></div>
        <div class="kpi"><span class="label">已完成</span><span id="kpiCompleted" class="value">0</span><span class="sub">含归档本地待办</span></div>
        <div class="kpi"><span class="label">通道与调度</span><span id="kpiHealth" class="value" style="font-size:15px;margin-top:6px">-</span><span id="kpiHealthSub" class="sub">-</span></div>
      </section>

      <nav class="nav-tabs">
        <button data-tab="tasks" class="active">任务流水线</button>
        <button data-tab="health">通道与健康</button>
        <button data-tab="routing">路由与策略</button>
        <button data-tab="ai">AI / CLI 接入</button>
      </nav>

      <section id="tab-tasks">
        <div class="card" style="margin-bottom:14px">
          <div class="row">
            <div class="actions" style="flex:1;min-width:260px">
              <input id="manualText" placeholder="本地投递任务（例如：#my-app 修复登录页按钮错位）" style="flex:1;min-width:220px" />
              <button id="manualSubmit" class="primary">投递任务</button>
            </div>
            <input id="searchInput" placeholder="搜索标题 / 短ID / 项目" style="min-width:200px" />
          </div>
          <div id="statusFilters" class="filters" style="margin:12px 0 0">
            <button data-filter="all" class="small active">全部</button>
            <button data-filter="pending_approval" class="small">待审批</button>
            <button data-filter="active" class="small">执行中</button>
            <button data-filter="completed" class="small">已完成</button>
            <button data-filter="failed" class="small">失败</button>
            <button data-filter="cancelled" class="small">已取消</button>
          </div>
        </div>

        <div class="split">
          <div id="taskList" class="task-list"></div>
          <div id="taskInspector" class="card inspector">
            <p class="meta" style="margin:0">选择左侧任务查看详情、时间线、操作与追问 Paseo Agent。</p>
          </div>
        </div>
      </section>

      <section id="tab-health" class="hidden">
        <div class="card" style="margin-bottom:14px">
          <div class="row" style="margin-bottom:10px">
            <h2 style="margin:0">通道与后台健康</h2>
            <button id="refreshPaseoBtn" class="small">刷新 Paseo 状态</button>
          </div>
          <div id="healthGrid" class="grid"></div>
        </div>
        <div class="card">
          <div class="row" style="margin-bottom:10px">
            <h2 style="margin:0">脱敏日志</h2>
            <div class="actions">
              <select id="logLevelFilter">
                <option value="all">全部级别</option>
                <option value="info">info</option>
                <option value="warn">warn</option>
                <option value="error">error</option>
              </select>
            </div>
          </div>
          <pre id="logView" style="max-height:420px;overflow-y:auto">暂无日志</pre>
        </div>
      </section>

      <section id="tab-routing" class="hidden">
        <div class="card">
          <div class="row" style="margin-bottom:12px">
            <div>
              <h2 style="margin:0">路由与策略配置</h2>
              <span class="meta">保存后立即写入本机 <code>config.json</code>（高风险或未匹配项目会自动降级为人工审批）。</span>
            </div>
            <div class="actions">
              <button id="loadPaseoProjects">从 Paseo 同步项目</button>
              <button id="saveRouting" class="primary">保存配置</button>
            </div>
          </div>

          <div class="actions" style="margin-bottom:12px">
            <label class="meta">默认策略：
              <select id="defaultPolicySelect">
                <option value="require_approval">require_approval（人工审批）</option>
                <option value="todo_only">todo_only（仅存待办）</option>
                <option value="auto_dispatch">auto_dispatch（命中即派发）</option>
              </select>
            </label>
            <label class="meta">默认项目：
              <select id="defaultProjectSelect"></select>
            </label>
          </div>

          <div class="row">
            <h3>项目映射（Projects）</h3>
            <button id="addProjectRow" class="small">+ 添加项目</button>
          </div>
          <div style="overflow-x:auto">
            <table>
              <thead><tr><th>名称</th><th>本地路径</th><th>Paseo Project ID</th><th>Provider</th><th></th></tr></thead>
              <tbody id="projectsTableBody"></tbody>
            </table>
          </div>

          <div class="row" style="margin-top:16px">
            <h3>路由规则（Rules，priority 越小越优先）</h3>
            <button id="addRuleRow" class="small">+ 添加规则</button>
          </div>
          <div style="overflow-x:auto">
            <table>
              <thead><tr><th>启用</th><th>ID</th><th>优先级</th><th>项目</th><th>策略</th><th>前缀（逗号分隔）</th><th>关键词（逗号分隔）</th><th></th></tr></thead>
              <tbody id="rulesTableBody"></tbody>
            </table>
          </div>

          <details style="margin-top:16px">
            <summary class="meta" style="cursor:pointer">高级 JSON 编辑（与上方表单双向同步）</summary>
            <textarea id="routingJson" class="code" style="margin-top:8px"></textarea>
          </details>
          <p id="routingStatus" class="meta" style="margin-top:8px"></p>
        </div>
      </section>

      <section id="tab-ai" class="hidden">
        <div class="card">
          <h2>AI / CLI 联动接入</h2>
          <p class="meta">同一套后台守护进程与 <code>127.0.0.1</code> HTTP + SSE API 同时服务人类 Dashboard 和本机 AI/自动化工具。命令不会把密钥或 Token 明文打印到日志。</p>
          <div id="aiMeta" class="grid" style="margin:12px 0"></div>
          <h3>常用命令（点击复制）</h3>
          <div id="aiCommands" style="display:grid;gap:8px"></div>
        </div>
      </section>
    </main>
  </div>

  <div id="toast" class="toast hidden"></div>

  <script type="module">
    const TOKEN_KEY = 'elbot_daemon_token'
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''))
    const hashToken = hashParams.get('token')
    if (hashToken) {
      sessionStorage.setItem(TOKEN_KEY, hashToken)
      history.replaceState(null, '', location.pathname + location.search)
    }

    let token = sessionStorage.getItem(TOKEN_KEY) || ''
    let state = { paused: false, channels: [], paseo: { available: false }, tasks: [], routing: { defaultPolicy: 'require_approval', projects: [], rules: [] }, logs: [] }
    let selectedTaskId = ''
    let selectedDetail = null
    let filterStatus = 'all'
    let searchQuery = ''
    let logLevel = 'all'
    let routingDraft = null
    let streamAbort = null
    let toastTimer = null

    const el = (id) => document.getElementById(id)
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))

    function notify(msg) {
      const node = el('toast')
      node.textContent = msg
      node.classList.remove('hidden')
      clearTimeout(toastTimer)
      toastTimer = setTimeout(() => node.classList.add('hidden'), 2600)
    }

    async function api(path, options = {}) {
      const res = await fetch(path, {
        ...options,
        headers: {
          'Authorization': 'Bearer ' + token,
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {}),
        },
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 401) {
        sessionStorage.removeItem(TOKEN_KEY)
        token = ''
        showAuth('Token 无效或已失效，请重新输入。')
        throw new Error('unauthorized')
      }
      if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status))
      return data
    }

    function showAuth(msg = '') {
      el('appView').classList.add('hidden')
      el('authView').classList.remove('hidden')
      el('authError').textContent = msg
    }

    function statusClass(status) {
      if (status === 'completed' || status === 'connected') return 'ok'
      if (status === 'pending_approval' || status === 'queued' || status === 'connecting' || status === 'running' || status === 'dispatched') return 'warn'
      if (status === 'failed' || status === 'error' || status === 'disconnected') return 'err'
      return ''
    }

    function matchesFilter(task) {
      if (filterStatus === 'active' && !['queued', 'dispatched', 'running', 'triaging', 'received'].includes(task.status)) return false
      if (filterStatus !== 'all' && filterStatus !== 'active' && task.status !== filterStatus) return false
      if (searchQuery) {
        const q = searchQuery.toLowerCase()
        const hay = (task.shortId + ' ' + task.title + ' ' + (task.targetProject || '') + ' ' + (task.rawText || '')).toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    }

    async function selectTask(id) {
      selectedTaskId = id
      renderTasks()
      try {
        const detail = await api('/api/v1/tasks/' + encodeURIComponent(id))
        if (selectedTaskId === id) {
          selectedDetail = detail
          renderInspector()
        }
      } catch (err) {
        notify('读取任务详情失败：' + err.message)
      }
    }

    function renderKpis() {
      const tasks = state.tasks || []
      el('kpiPending').textContent = String(tasks.filter((t) => t.status === 'pending_approval').length)
      el('kpiRunning').textContent = String(tasks.filter((t) => t.status === 'running' || t.status === 'dispatched' || t.status === 'queued').length)
      el('kpiCompleted').textContent = String(tasks.filter((t) => t.status === 'completed').length)
      const wecom = (state.channels || []).find((c) => c.channel === 'wecom')
      const paseoOk = Boolean(state.paseo && state.paseo.available)
      const wecomLabel = wecom ? wecom.status : 'disabled'
      el('kpiHealth').textContent = (paseoOk ? 'Paseo 在线' : 'Paseo 离线') + ' · 企微 ' + wecomLabel
      el('kpiHealthSub').textContent = state.paseo && state.paseo.version ? ('Paseo v' + state.paseo.version) : (state.paseo && state.paseo.lastError || '等待检测')

      const pauseBadge = el('pauseBadge')
      pauseBadge.textContent = state.paused ? '已暂停派单' : '派单运行中'
      pauseBadge.className = 'badge ' + (state.paused ? 'warn' : 'ok')
      el('pauseToggle').textContent = state.paused ? '恢复派单' : '暂停派单'
      el('daemonMeta').textContent = 'PID ' + (state.pid || '-') + ' · :' + (state.port || location.port || '-')
    }

    function renderTasks() {
      const filtered = (state.tasks || []).filter(matchesFilter)
      const list = el('taskList')
      if (!filtered.length) {
        list.innerHTML = '<div class="card"><p class="meta" style="margin:0">没有匹配的任务。可直接在企微发送消息（支持 #项目名 与截图），或在上方手动投递。</p></div>'
        return
      }
      list.innerHTML = filtered.map((t) => {
        const active = t.id === selectedTaskId ? ' selected' : ''
        return '<button class="task-card' + active + '" data-select-id="' + esc(t.id) + '">' +
          '<div class="row">' +
            '<span class="task-title">#' + esc(t.shortId) + ' ' + esc(t.title) + '</span>' +
            '<span class="badge ' + statusClass(t.status) + '">' + esc(t.status) + '</span>' +
          '</div>' +
          '<div class="row meta">' +
            '<span>' + esc(t.channel) + ' · ' + esc(t.targetProject || '未指定') + ' · ' + esc(t.riskLevel) + '</span>' +
            '<span>' + esc((t.updatedAt || '').slice(11, 19)) + '</span>' +
          '</div>' +
          (t.needsInputPrompt ? '<div class="meta" style="color:var(--warn)">⏳ 等待确认：' + esc(t.needsInputPrompt) + '</div>' : '') +
        '</button>'
      }).join('')
    }

    function renderInspector() {
      const box = el('taskInspector')
      const live = (state.tasks || []).find((t) => t.id === selectedTaskId)
      if (!live) {
        box.innerHTML = '<p class="meta" style="margin:0">选择左侧任务查看详情、时间线、操作与追问 Paseo Agent。</p>'
        return
      }
      const projects = (state.routing && state.routing.projects) || []
      const opts = projects.map((p) => '<option value="' + esc(p.name) + '"' + (p.name === live.targetProject ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('')
      const events = selectedDetail && selectedDetail.task && selectedDetail.task.id === live.id ? (selectedDetail.events || []) : []
      const attachments = live.attachments || []
      box.innerHTML =
        '<div class="row">' +
          '<h2 style="margin:0">#' + esc(live.shortId) + ' ' + esc(live.title) + '</h2>' +
          '<span class="badge ' + statusClass(live.status) + '">' + esc(live.status) + '</span>' +
        '</div>' +
        '<div class="meta">渠道：' + esc(live.channel) + ' · 发送者：' + esc(live.senderName || live.senderId) + ' · 项目：<code>' + esc(live.targetProject || '未指定') + '</code> · 策略：<code>' + esc(live.policy) + '</code> · 风险：<code>' + esc(live.riskLevel) + '</code></div>' +
        (live.downgradedReason ? '<div class="meta" style="color:var(--warn)">安全降级：' + esc(live.downgradedReason) + '</div>' : '') +
        (live.paseoAgentId ? '<div class="meta">Paseo：workspace <code>' + esc(live.paseoWorkspaceId || '') + '</code> / agent <code>' + esc(live.paseoAgentId) + '</code>' + (live.paseoBranch ? ' / 分支 <code>' + esc(live.paseoBranch) + '</code>' : '') + '</div>' : '') +
        (live.needsInputPrompt ? '<pre style="border-color:var(--warn)">⏳ 等待确认：' + esc(live.needsInputPrompt) + '</pre>' : '') +
        (live.errorMessage ? '<pre style="border-color:var(--err)">错误：' + esc(live.errorMessage) + '</pre>' : '') +
        '<div class="actions">' +
          (projects.length ? '<select id="inspReassign">' + opts + '</select><button class="small" data-insp="reassign">改派</button>' : '') +
          (live.status === 'pending_approval' ? '<button class="primary small" data-insp="approve">批准派发</button>' : '') +
          (live.status === 'pending_approval' || live.status === 'queued' ? '<button class="small" data-insp="todo-only">仅存待办</button>' : '') +
          (live.status === 'failed' || live.status === 'cancelled' ? '<button class="small" data-insp="retry">重试</button>' : '') +
          (live.paseoAgentId ? '<button class="small" data-insp="open-paseo">跳转 Paseo</button>' : '') +
          (live.status !== 'completed' && live.status !== 'cancelled' ? '<button class="danger small" data-insp="cancel">终止</button>' : '') +
        '</div>' +
        (live.paseoAgentId ? '<div><h3>向该 Agent 发送追问</h3><div class="actions"><input id="followupInput" placeholder="例如：补充一个单元测试并重新运行检查" style="flex:1" /><button class="primary small" data-insp="followup">发送追问</button></div></div>' : '') +
        (live.resultSummary ? '<div><h3>最新结果摘要</h3><pre>' + esc(live.resultSummary) + '</pre></div>' : '') +
        (live.changedFiles && live.changedFiles.length ? '<div><h3>变更文件</h3><pre>' + esc(live.changedFiles.join('\\n')) + '</pre></div>' : '') +
        '<div><h3>原始消息</h3><pre>' + esc(live.rawText || '（无文字正文）') + '</pre></div>' +
        (live.quote && live.quote.text ? '<div><h3>引用上下文</h3><pre>' + esc(live.quote.text) + '</pre></div>' : '') +
        (attachments.length ? '<div><h3>本地附件</h3><pre>' + esc(attachments.map((a) => '[' + a.kind + '] ' + a.filename + ' (' + a.sizeBytes + 'B)').join('\\n')) + '</pre></div>' : '') +
        '<div><h3>状态时间线</h3><div class="timeline">' + (events.length ? events.map((ev) => '<div class="timeline-item"><div class="ts">' + esc((ev.createdAt || '').slice(11, 19)) + ' · ' + esc(ev.type) + '</div><div>' + esc(ev.message) + '</div></div>').join('') : '<span class="meta">暂无事件</span>') + '</div></div>'
    }

    function renderHealth() {
      const cards = [
        '<div class="health-card"><div class="row"><strong>Paseo Daemon</strong><span class="badge ' + (state.paseo && state.paseo.available ? 'ok' : 'err') + '">' + (state.paseo && state.paseo.available ? '在线' : '离线') + '</span></div><div class="meta">版本：' + esc(state.paseo && state.paseo.version || '-') + '</div><div class="meta">Server ID：' + esc(state.paseo && state.paseo.serverId || '-') + '</div><div class="meta">最近检查：' + esc(state.paseo && state.paseo.lastCheckedAt || '-') + '</div><div class="meta">错误：' + esc(state.paseo && state.paseo.lastError || '无') + '</div></div>',
        ...(state.channels || []).map((ch) =>
          '<div class="health-card"><div class="row"><strong>通道：' + esc(ch.channel) + '</strong><span class="badge ' + statusClass(ch.status) + '">' + esc(ch.status) + '</span></div><div class="meta">最近心跳：' + esc(ch.lastHeartbeatAt || '-') + '</div><div class="meta">最近消息：' + esc(ch.lastEventAt || '-') + '</div><div class="meta">重连次数：' + esc(ch.reconnectCount) + '</div><div class="meta">错误：' + esc(ch.lastError || '无') + '</div></div>'
        ),
      ]
      el('healthGrid').innerHTML = cards.join('')
      const logs = (state.logs || []).filter((l) => logLevel === 'all' || l.level === logLevel).slice(-80)
      el('logView').textContent = logs.map((l) => '[' + l.timestamp + '] [' + l.level + '] [' + l.scope + '] ' + l.message).join('\\n') || '暂无匹配日志'
    }

    function ensureRoutingDraft() {
      if (!routingDraft) routingDraft = JSON.parse(JSON.stringify(state.routing || { defaultPolicy: 'require_approval', projects: [], rules: [] }))
    }

    function renderRouting() {
      ensureRoutingDraft()
      el('defaultPolicySelect').value = routingDraft.defaultPolicy || 'require_approval'
      const projNames = (routingDraft.projects || []).map((p) => p.name).filter(Boolean)
      el('defaultProjectSelect').innerHTML = '<option value="">（无）</option>' + projNames.map((n) => '<option value="' + esc(n) + '"' + (n === routingDraft.defaultProject ? ' selected' : '') + '>' + esc(n) + '</option>').join('')

      el('projectsTableBody').innerHTML = (routingDraft.projects || []).map((p, idx) =>
        '<tr>' +
          '<td><input data-p-idx="' + idx + '" data-p-key="name" value="' + esc(p.name) + '" /></td>' +
          '<td><input data-p-idx="' + idx + '" data-p-key="path" value="' + esc(p.path) + '" /></td>' +
          '<td><input data-p-idx="' + idx + '" data-p-key="paseoProjectId" value="' + esc(p.paseoProjectId || '') + '" /></td>' +
          '<td><input data-p-idx="' + idx + '" data-p-key="provider" value="' + esc(p.provider || '') + '" placeholder="默认" /></td>' +
          '<td><button class="danger small" data-del-p="' + idx + '">删</button></td>' +
        '</tr>'
      ).join('')

      el('rulesTableBody').innerHTML = (routingDraft.rules || []).map((r, idx) =>
        '<tr>' +
          '<td><input type="checkbox" data-r-idx="' + idx + '" data-r-key="enabled"' + (r.enabled ? ' checked' : '') + ' /></td>' +
          '<td><input data-r-idx="' + idx + '" data-r-key="id" value="' + esc(r.id) + '" /></td>' +
          '<td><input type="number" data-r-idx="' + idx + '" data-r-key="priority" value="' + esc(r.priority) + '" style="width:72px" /></td>' +
          '<td><input data-r-idx="' + idx + '" data-r-key="project" value="' + esc(r.project) + '" /></td>' +
          '<td><select data-r-idx="' + idx + '" data-r-key="policy">' +
            ['require_approval', 'todo_only', 'auto_dispatch'].map((pol) => '<option value="' + pol + '"' + (r.policy === pol ? ' selected' : '') + '>' + pol + '</option>').join('') +
          '</select></td>' +
          '<td><input data-r-idx="' + idx + '" data-r-key="prefixes" value="' + esc((r.prefixes || []).join(', ')) + '" placeholder="#todo" /></td>' +
          '<td><input data-r-idx="' + idx + '" data-r-key="keywords" value="' + esc((r.keywords || []).join(', ')) + '" placeholder="错别字, 文档" /></td>' +
          '<td><button class="danger small" data-del-r="' + idx + '">删</button></td>' +
        '</tr>'
      ).join('')

      if (document.activeElement !== el('routingJson')) {
        el('routingJson').value = JSON.stringify(routingDraft, null, 2)
      }
    }

    function renderAiPanel() {
      const url = state.url || location.origin
      el('aiMeta').innerHTML =
        '<div class="health-card"><span class="meta">本地控制 API</span><code>' + esc(url) + '</code></div>' +
        '<div class="health-card"><span class="meta">配置文件路径</span><code>' + esc(state.configPath || '~/.el-bot/daemon/config.json') + '</code></div>' +
        '<div class="health-card"><span class="meta">Token 文件路径（Bearer 鉴权）</span><code>' + esc(state.tokenFile || '~/.el-bot/daemon/auth.token') + '</code></div>'
      const cmds = [
        ['AI 一键确保后台运行（幂等）', 'el-bot daemon ensure --ui --discover-paseo --json'],
        ['人类一键打开 Dashboard', 'el-bot daemon dashboard'],
        ['查询健康状态', 'el-bot daemon status --json'],
        ['查看任务列表', 'el-bot daemon tasks --json'],
        ['批准任务', 'el-bot daemon approve <shortId> --json'],
        ['向任务的 Agent 追问', 'el-bot daemon send <shortId> "补充测试并重新校验" --json'],
        ['查看脱敏日志', 'el-bot daemon logs --lines 80'],
        ['生成 macOS launchd 常驻配置', 'el-bot daemon launchd'],
      ]
      el('aiCommands').innerHTML = cmds.map(([label, cmd]) =>
        '<div class="cmd-row"><div><div class="meta">' + esc(label) + '</div><code>' + esc(cmd) + '</code></div><button class="small" data-copy="' + esc(cmd) + '">复制</button></div>'
      ).join('')
    }

    function renderAll() {
      renderKpis()
      renderTasks()
      renderInspector()
      renderHealth()
      renderRouting()
      renderAiPanel()
    }

    function applyEvent(event) {
      if (event.type === 'snapshot') {
        state = event.data
        routingDraft = null
      } else if (event.type === 'task_updated') {
        const task = event.data.task
        const idx = state.tasks.findIndex((t) => t.id === task.id)
        if (idx >= 0) state.tasks[idx] = task
        else state.tasks.unshift(task)
        if (task.id === selectedTaskId) {
          api('/api/v1/tasks/' + encodeURIComponent(task.id)).then((d) => { selectedDetail = d; renderInspector() }).catch(() => {})
        }
      } else if (event.type === 'channel_health') {
        const ch = event.data.channel
        const idx = state.channels.findIndex((c) => c.channel === ch.channel)
        if (idx >= 0) state.channels[idx] = ch
        else state.channels.push(ch)
      } else if (event.type === 'paseo_health') {
        state.paseo = event.data.paseo
      } else if (event.type === 'daemon_state') {
        state.paused = event.data.paused
      } else if (event.type === 'routing_updated') {
        state.routing = event.data.routing
        routingDraft = null
      } else if (event.type === 'log') {
        state.logs.push(event.data.entry)
        if (state.logs.length > 200) state.logs.shift()
      }
      renderAll()
    }

    async function connectSSE() {
      if (streamAbort) streamAbort.abort()
      streamAbort = new AbortController()
      const badge = el('sseStatus')
      try {
        const res = await fetch('/api/v1/events', {
          headers: { 'Authorization': 'Bearer ' + token },
          signal: streamAbort.signal,
        })
        if (res.status === 401) {
          sessionStorage.removeItem(TOKEN_KEY)
          showAuth('Token 校验失败。')
          return
        }
        badge.textContent = 'SSE 实时'
        badge.className = 'badge ok'
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buf = ''
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          const parts = buf.split('\\n\\n')
          buf = parts.pop() || ''
          for (const part of parts) {
            const dataLine = part.split('\\n').find((line) => line.startsWith('data:'))
            if (!dataLine) continue
            try { applyEvent(JSON.parse(dataLine.slice(5).trim())) } catch {}
          }
        }
      } catch {}
      if (streamAbort && streamAbort.signal.aborted) return
      badge.textContent = 'SSE 重连中'
      badge.className = 'badge err'
      setTimeout(() => { if (token) connectSSE() }, 2500)
    }

    async function boot() {
      if (!token) { showAuth(); return }
      el('authView').classList.add('hidden')
      el('appView').classList.remove('hidden')
      try {
        const [health, tasks, routing] = await Promise.all([
          api('/api/v1/health'),
          api('/api/v1/tasks'),
          api('/api/v1/routing'),
        ])
        state = { ...health, tasks: tasks.tasks, routing: routing.routing }
        routingDraft = null
        if (!selectedTaskId && state.tasks.length) {
          void selectTask(state.tasks[0].id)
        }
        renderAll()
        connectSSE()
      } catch {}
    }

    document.querySelectorAll('.nav-tabs button').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.nav-tabs button').forEach((b) => b.classList.remove('active'))
        btn.classList.add('active')
        const target = btn.getAttribute('data-tab')
        ;['tasks', 'health', 'routing', 'ai'].forEach((id) => {
          el('tab-' + id).classList.toggle('hidden', id !== target)
        })
      })
    })

    el('statusFilters').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-filter]')
      if (!btn) return
      filterStatus = btn.getAttribute('data-filter')
      el('statusFilters').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn))
      renderTasks()
    })

    el('searchInput').addEventListener('input', (ev) => {
      searchQuery = ev.target.value.trim()
      renderTasks()
    })

    el('logLevelFilter').addEventListener('change', (ev) => {
      logLevel = ev.target.value
      renderHealth()
    })

    el('tokenSubmit').addEventListener('click', () => {
      token = el('tokenInput').value.trim()
      if (!token) return
      sessionStorage.setItem(TOKEN_KEY, token)
      boot()
    })

    el('pauseToggle').addEventListener('click', async () => {
      try {
        await api(state.paused ? '/api/v1/daemon/resume' : '/api/v1/daemon/pause', { method: 'POST' })
        notify(state.paused ? '已暂停全局派单' : '已恢复全局派单')
      } catch (err) { notify(err.message) }
    })

    el('shutdownBtn').addEventListener('click', async () => {
      if (!confirm('确认优雅停止 el-bot 后台守护进程？')) return
      try {
        await api('/api/v1/daemon/shutdown', { method: 'POST' })
        notify('后台正在优雅停止…')
      } catch (err) { notify(err.message) }
    })

    el('refreshPaseoBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/v1/paseo/refresh', { method: 'POST' })
        state.paseo = res.paseo
        renderAll()
        notify(res.paseo.available ? 'Paseo 在线' : 'Paseo 离线')
      } catch (err) { notify(err.message) }
    })

    el('manualSubmit').addEventListener('click', async () => {
      const text = el('manualText').value.trim()
      if (!text) return
      try {
        const res = await api('/api/v1/ingress/manual', { method: 'POST', body: JSON.stringify({ text }) })
        el('manualText').value = ''
        notify('已投递任务 #' + res.task.shortId)
        void selectTask(res.task.id)
      } catch (err) { notify(err.message) }
    })

    el('taskList').addEventListener('click', (ev) => {
      const card = ev.target.closest('button[data-select-id]')
      if (card) void selectTask(card.getAttribute('data-select-id'))
    })

    el('taskInspector').addEventListener('click', async (ev) => {
      const btn = ev.target.closest('button[data-insp]')
      if (!btn || !selectedTaskId) return
      const act = btn.getAttribute('data-insp')
      try {
        if (act === 'reassign') {
          await api('/api/v1/tasks/' + encodeURIComponent(selectedTaskId) + '/reassign', {
            method: 'POST',
            body: JSON.stringify({ project: el('inspReassign').value }),
          })
          notify('已改派目标项目')
        } else if (act === 'followup') {
          const prompt = el('followupInput').value.trim()
          if (!prompt) return
          await api('/api/v1/tasks/' + encodeURIComponent(selectedTaskId) + '/followup', {
            method: 'POST',
            body: JSON.stringify({ prompt }),
          })
          el('followupInput').value = ''
          notify('追问已发送至 Paseo Agent')
        } else {
          await api('/api/v1/tasks/' + encodeURIComponent(selectedTaskId) + '/' + act, { method: 'POST' })
          notify('操作成功：' + act)
        }
      } catch (err) {
        notify('操作失败：' + err.message)
      }
    })

    el('defaultPolicySelect').addEventListener('change', (ev) => {
      ensureRoutingDraft()
      routingDraft.defaultPolicy = ev.target.value
      renderRouting()
    })
    el('defaultProjectSelect').addEventListener('change', (ev) => {
      ensureRoutingDraft()
      if (ev.target.value) routingDraft.defaultProject = ev.target.value
      else delete routingDraft.defaultProject
      renderRouting()
    })
    el('addProjectRow').addEventListener('click', () => {
      ensureRoutingDraft()
      routingDraft.projects.push({ name: 'new-project', path: '/Users/you/repos/new-project' })
      renderRouting()
    })
    el('addRuleRow').addEventListener('click', () => {
      ensureRoutingDraft()
      const defaultProj = (routingDraft.projects[0] && routingDraft.projects[0].name) || ''
      routingDraft.rules.push({ id: 'rule-' + (routingDraft.rules.length + 1), name: '新规则', enabled: true, priority: 100, project: defaultProj, policy: 'require_approval' })
      renderRouting()
    })
    el('projectsTableBody').addEventListener('input', (ev) => {
      const idx = ev.target.getAttribute('data-p-idx')
      const key = ev.target.getAttribute('data-p-key')
      if (idx === null || !key) return
      ensureRoutingDraft()
      const val = ev.target.value.trim()
      if (val || key === 'name' || key === 'path') routingDraft.projects[Number(idx)][key] = val
      else delete routingDraft.projects[Number(idx)][key]
      el('routingJson').value = JSON.stringify(routingDraft, null, 2)
    })
    el('projectsTableBody').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-del-p]')
      if (!btn) return
      ensureRoutingDraft()
      routingDraft.projects.splice(Number(btn.getAttribute('data-del-p')), 1)
      renderRouting()
    })
    el('rulesTableBody').addEventListener('input', (ev) => {
      const idx = ev.target.getAttribute('data-r-idx')
      const key = ev.target.getAttribute('data-r-key')
      if (idx === null || !key) return
      ensureRoutingDraft()
      const rule = routingDraft.rules[Number(idx)]
      if (key === 'enabled') rule.enabled = Boolean(ev.target.checked)
      else if (key === 'priority') rule.priority = Number(ev.target.value) || 0
      else if (key === 'prefixes' || key === 'keywords') {
        const arr = ev.target.value.split(',').map((s) => s.trim()).filter(Boolean)
        if (arr.length) rule[key] = arr
        else delete rule[key]
      } else rule[key] = ev.target.value.trim()
      el('routingJson').value = JSON.stringify(routingDraft, null, 2)
    })
    el('rulesTableBody').addEventListener('change', (ev) => {
      if (ev.target.matches('select[data-r-key], input[type="checkbox"][data-r-key]')) {
        el('rulesTableBody').dispatchEvent(new Event('input', { bubbles: true }))
        const idx = ev.target.getAttribute('data-r-idx')
        const key = ev.target.getAttribute('data-r-key')
        if (idx !== null && key === 'enabled') routingDraft.rules[Number(idx)].enabled = Boolean(ev.target.checked)
        if (idx !== null && key === 'policy') routingDraft.rules[Number(idx)].policy = ev.target.value
        el('routingJson').value = JSON.stringify(routingDraft, null, 2)
      }
    })
    el('rulesTableBody').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-del-r]')
      if (!btn) return
      ensureRoutingDraft()
      routingDraft.rules.splice(Number(btn.getAttribute('data-del-r')), 1)
      renderRouting()
    })
    el('routingJson').addEventListener('input', () => {
      try {
        routingDraft = JSON.parse(el('routingJson').value)
        el('routingStatus').textContent = ''
      } catch {
        el('routingStatus').textContent = 'JSON 格式有误'
      }
    })
    el('loadPaseoProjects').addEventListener('click', async () => {
      try {
        ensureRoutingDraft()
        const data = await api('/api/v1/paseo/projects')
        const existing = new Set((routingDraft.projects || []).map((p) => p.name))
        const added = (data.projects || []).filter((p) => !existing.has(p.name)).map((p) => ({ name: p.name, path: p.path, paseoProjectId: p.projectId }))
        routingDraft.projects = [...(routingDraft.projects || []), ...added]
        renderRouting()
        el('routingStatus').textContent = '已同步 ' + added.length + ' 个 Paseo 项目，点击「保存配置」生效。'
      } catch (err) {
        el('routingStatus').textContent = '同步失败：' + err.message
      }
    })
    el('saveRouting').addEventListener('click', async () => {
      try {
        const parsed = JSON.parse(el('routingJson').value)
        await api('/api/v1/routing', { method: 'PUT', body: JSON.stringify(parsed) })
        el('routingStatus').textContent = '保存成功。'
        notify('路由配置已保存')
      } catch (err) {
        el('routingStatus').textContent = '保存失败：' + err.message
      }
    })
    el('aiCommands').addEventListener('click', async (ev) => {
      const btn = ev.target.closest('button[data-copy]')
      if (!btn) return
      const cmd = btn.getAttribute('data-copy')
      try {
        await navigator.clipboard.writeText(cmd)
        notify('已复制命令')
      } catch {
        notify('请手动复制：' + cmd)
      }
    })

    boot()
  </script>
</body>
</html>`
}
