import type { DaemonEventBus } from './events'
import type { PaseoClient } from './paseo'
import type { TaskStore } from './store'
import type {
  ChannelHealth,
  ChannelName,
  CraftHubProjectInfo,
  CraftHubSyncResult,
  DaemonConfig,
  DaemonPaths,
  DaemonSnapshot,
  IncomingApprovalAction,
  IncomingChatCommand,
  IncomingTaskEvent,
  IngressAdapter,
  PaseoHealth,
  ProjectSmartsheetBinding,
  ReplyHandle,
  RoutingConfig,
  SmartsheetInspectionResult,
  TaskOutcomeEvent,
  TaskRecord,
} from './types'
import { randomUUID } from 'node:crypto'
import { inspectSmartsheetSchema, upsertProjectSmartsheetBinding } from './adapters/smartsheet'
import { validateRoutingConfig, writeDaemonConfig } from './config'
import { listCraftHubProjects, syncProjectsWithCraftHub } from './craft-hub'
import { PaseoTaskMonitor } from './paseo'
import { redactError, safeSnippet } from './redact'
import { formatSshHostTarget, LOCAL_HOST_TARGET } from './ssh-executor'
import { writeLocalTodoMarkdown } from './store'
import { buildPaseoTaskPrompt, extractMrUrl, TriageEngine } from './triage'

export interface DaemonEngineOptions {
  config: DaemonConfig
  paths: DaemonPaths
  store: TaskStore
  eventBus: DaemonEventBus
  paseo: PaseoClient
  triage?: TriageEngine
  adapters?: IngressAdapter[]
  secrets?: () => readonly string[]
  uiEnabled?: boolean
  persistConfig?: (config: DaemonConfig) => Promise<void>
}

/** Coordinates ingress adapters, local triage, approval policy gates, Paseo dispatch, and result callbacks. */
export class DaemonEngine {
  private readonly startedAt = new Date().toISOString()
  private readonly triage: TriageEngine
  private readonly adapters: IngressAdapter[]
  private readonly adapterMap = new Map<ChannelName, IngressAdapter>()
  private readonly channelHealth = new Map<ChannelName, ChannelHealth>()
  private readonly replyHandles = new Map<string, ReplyHandle>()
  private readonly monitor: PaseoTaskMonitor
  private readonly persistConfig: (config: DaemonConfig) => Promise<void>
  private config: DaemonConfig
  private paseoHealth: PaseoHealth = {
    available: false,
    lastCheckedAt: new Date().toISOString(),
  }

  private dispatching = false
  private stopped = false
  private serverMeta?: { pid: number, port: number, url: string }

  constructor(private readonly options: DaemonEngineOptions) {
    this.config = options.config
    this.triage = options.triage ?? new TriageEngine()
    this.adapters = options.adapters ?? []
    this.persistConfig = options.persistConfig ?? (cfg => writeDaemonConfig(options.paths.config, cfg))

    for (const adapter of this.adapters) {
      this.adapterMap.set(adapter.channel, adapter)
      this.channelHealth.set(adapter.channel, adapter.getHealth())
    }

    this.monitor = new PaseoTaskMonitor(
      options.paseo,
      {
        onRunning: async (taskId, inspection) => {
          const task = this.options.store.getTask(taskId)
          if (!task || task.status === 'running')
            return
          const updated = this.options.store.transitionTask(
            taskId,
            'running',
            {
              paseoState: inspection.status,
              needsInputPrompt: null,
              ...(inspection.branch ? { paseoBranch: inspection.branch } : {}),
            },
            `Paseo Agent 开始运行（${task.paseoAgentId ?? 'unknown'}）`,
          )
          this.emitTask(updated)
          await this.reportAdapterOutcome(updated, {
            stage: 'running',
            ...(updated.paseoBranch ? { branch: updated.paseoBranch } : {}),
          })
        },
        onNeedsInput: async (taskId, inspection, prompt) => {
          const detail = prompt || 'Paseo Agent 正在等待人工权限或输入确认。'
          const updated = this.options.store.updateTaskFields(
            taskId,
            { paseoState: 'needs_input', needsInputPrompt: detail },
            `等待人工确认：${detail}`,
          )
          this.emitTask(updated)
          await this.notifyTask(
            updated,
            `⏳ **任务 #${updated.shortId} 等待确认**\n项目：${updated.targetProject ?? '未指定'}\n说明：${detail}\nPaseo Agent：\`${updated.paseoAgentId ?? ''}\``,
          )
        },
        onCompleted: async (taskId, inspection, summary, changedFiles) => {
          const mrUrl = extractMrUrl(summary)
          const updated = this.options.store.transitionTask(
            taskId,
            'completed',
            {
              paseoState: inspection.status,
              resultSummary: summary || 'Agent 已完成执行（请打开 Paseo 查看详情与改动）。',
              ...(mrUrl ? { mrUrl } : {}),
              changedFiles,
              needsInputPrompt: null,
              errorMessage: null,
            },
            `Paseo Agent 执行完成，待人工 Review。${mrUrl ? `（MR/PR: ${mrUrl}）` : ''}`,
          )
          this.emitTask(updated)
          const filesLine = changedFiles.length
            ? `\n变更文件（${changedFiles.length}）：${changedFiles.slice(0, 6).join(', ')}`
            : ''
          const mrLine = updated.mrUrl ? `\nMR/PR：${updated.mrUrl}` : ''
          await this.notifyTask(
            updated,
            [
              `✅ **任务 #${updated.shortId} 已完成（待 Review）**`,
              `标题：${updated.title}`,
              `项目：${updated.targetProject ?? '未指定'} | 分支：\`${updated.paseoBranch ?? 'worktree'}\``,
              `Paseo：workspace \`${updated.paseoWorkspaceId ?? ''}\` / agent \`${updated.paseoAgentId ?? ''}\`${mrLine}${filesLine}`,
              '',
              updated.resultSummary ?? '',
            ].join('\n'),
          )
          await this.reportAdapterOutcome(updated, {
            stage: 'completed',
            ...(updated.resultSummary ? { summary: updated.resultSummary } : {}),
            ...(updated.paseoBranch ? { branch: updated.paseoBranch } : {}),
            ...(updated.mrUrl ? { mrUrl: updated.mrUrl } : {}),
            changedFiles,
          })
          void this.drainQueue()
        },
        onFailed: async (taskId, errorMessage, inspection) => {
          const safeErr = redactError(errorMessage, this.options.secrets?.())
          const updated = this.options.store.transitionTask(
            taskId,
            'failed',
            {
              paseoState: inspection?.status ?? 'error',
              errorMessage: safeErr,
              needsInputPrompt: null,
            },
            `任务执行失败：${safeErr}`,
          )
          this.emitTask(updated)
          await this.notifyTask(
            updated,
            `❌ **任务 #${updated.shortId} 执行失败**\n标题：${updated.title}\n原因：${safeErr}\n可在本地面板查看并重试。`,
          )
          await this.reportAdapterOutcome(updated, {
            stage: 'failed',
            errorMessage: safeErr,
            ...(updated.paseoBranch ? { branch: updated.paseoBranch } : {}),
          })
          void this.drainQueue()
        },
      },
      {
        pollIntervalMs: this.config.paseo.pollIntervalMs,
        timeoutMs: this.config.paseo.timeoutMs,
      },
    )
  }

  getConfig(): DaemonConfig {
    return this.config
  }

  getRouting(): RoutingConfig {
    return structuredClone(this.config.routing)
  }

  getPaused(): boolean {
    return this.options.store.getPaused()
  }

  setServerMetadata(meta: { pid: number, port: number, url: string }): void {
    this.serverMeta = { ...meta }
  }

  getSnapshot(): DaemonSnapshot {
    return {
      startedAt: this.startedAt,
      paused: this.getPaused(),
      ...(this.serverMeta ? { pid: this.serverMeta.pid, port: this.serverMeta.port, url: this.serverMeta.url } : {}),
      tokenFile: this.options.paths.tokenFile,
      configPath: this.options.paths.config,
      channels: this.getChannelHealthList(),
      paseo: { ...this.paseoHealth },
      tasks: this.options.store.listTasks({ limit: 100 }),
      routing: this.getRouting(),
      logs: this.options.eventBus.getLogs(80),
      uiEnabled: Boolean(this.options.uiEnabled),
    }
  }

  getChannelHealthList(): ChannelHealth[] {
    return [...this.channelHealth.values()].map(item => ({ ...item }))
  }

  getPaseoHealth(): PaseoHealth {
    return { ...this.paseoHealth }
  }

  async start(): Promise<void> {
    this.stopped = false
    const recovered = this.options.store.recoverInFlightTasks()
    for (const task of recovered.reattach) {
      this.monitor.track(task)
      this.options.eventBus.log('info', 'pipeline', `Re-attached in-flight task #${task.shortId} (${task.paseoAgentId})`)
    }
    if (recovered.requeued.length)
      this.options.eventBus.log('warn', 'pipeline', `Recovered ${recovered.requeued.length} interrupted tasks on startup`)

    await this.refreshPaseoHealth()
    this.monitor.start()

    for (const adapter of this.adapters) {
      await adapter.start({
        onTaskEvent: async (event) => {
          await this.ingest(event)
        },
        onApprovalAction: action => this.handleApprovalAction(action),
        onChatCommand: command => this.handleChatCommand(command),
        onHealthChange: (health) => {
          this.channelHealth.set(health.channel, health)
          this.options.eventBus.emit({
            type: 'channel_health',
            timestamp: new Date().toISOString(),
            data: { channel: health },
          })
          if (health.lastError)
            this.options.eventBus.log('warn', health.channel, health.lastError)
        },
      })
    }

    this.options.eventBus.log('info', 'daemon', `el-bot daemon started (paused=${String(this.getPaused())})`)
    void this.drainQueue()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.monitor.stop()
    for (const adapter of this.adapters)
      await adapter.stop().catch(() => {})
    this.options.store.close()
  }

  async refreshPaseoHealth(): Promise<PaseoHealth> {
    let health = await this.options.paseo.checkHealth()
    if (!health.available && this.config.ssh?.enabled && this.config.ssh.defaultHost) {
      const sshHealth = await this.options.paseo.checkHealth(formatSshHostTarget(this.config.ssh.defaultHost))
      if (sshHealth.available)
        health = sshHealth
    }
    const localEnabled = Boolean(this.config.local?.enabled)
      || this.config.routing.projects.some(p => p.executor === 'local')
    if (!health.available && localEnabled) {
      const localHealth = await this.options.paseo.checkHealth(LOCAL_HOST_TARGET)
      if (localHealth.available)
        health = localHealth
    }
    this.paseoHealth = health
    this.options.eventBus.emit({
      type: 'paseo_health',
      timestamp: new Date().toISOString(),
      data: { paseo: this.paseoHealth },
    })
    return { ...this.paseoHealth }
  }

  async pollPaseoNow(): Promise<void> {
    await this.monitor.pollOnce()
  }

  async ingest(event: IncomingTaskEvent): Promise<TaskRecord> {
    const { task, duplicate } = this.options.store.createTaskIfNew({
      channel: event.channel,
      externalMessageId: event.externalMessageId,
      senderId: event.sender.id,
      ...(event.sender.name ? { senderName: event.sender.name } : {}),
      chatType: event.chat.type,
      chatId: event.chat.id,
      rawText: event.text,
      ...(event.quote ? { quote: event.quote } : {}),
      attachments: event.attachments,
      ...(event.sourceUrl ? { sourceUrl: event.sourceUrl } : {}),
      ...(event.sourceMeta ? { sourceMeta: event.sourceMeta } : {}),
      receivedAt: event.receivedAt,
    })
    if (duplicate) {
      this.options.eventBus.log('info', event.channel, `Ignored duplicate message ${event.externalMessageId}`)
      return task
    }

    this.replyHandles.set(task.id, event.reply)
    this.options.eventBus.log('info', event.channel, `Received task #${task.shortId}: ${safeSnippet(event.text, 60, this.options.secrets?.())}`)
    this.emitTask(task)

    const triaging = this.options.store.transitionTask(task.id, 'triaging', {}, '开始本地分诊与项目路由。')
    this.emitTask(triaging)

    const result = await this.triage.triage(event, this.config.routing)
    const patch = {
      title: result.title,
      summary: result.summary,
      targetProject: result.targetProject ?? null,
      suggestedAction: result.suggestedAction,
      riskLevel: result.riskLevel,
      policy: result.policy,
      matchedRuleId: result.matchedRuleId ?? null,
      downgradedReason: result.downgradedReason ?? null,
      provider: result.provider ?? null,
      mode: result.mode ?? null,
    }

    if (result.policy === 'todo_only') {
      const updated = this.options.store.transitionTask(triaging.id, 'completed', patch, '策略为 todo_only，仅归档为本地待办。')
      const todoPath = await writeLocalTodoMarkdown(this.options.paths.todosDir, updated)
      const archived = this.options.store.updateTaskFields(updated.id, { todoPath }, `已归档到本地 Markdown：${todoPath}`)
      this.emitTask(archived)
      await event.reply.replyText(`📝 已归档为本地待办 #${archived.shortId}\n标题：${archived.title}\n项目：${archived.targetProject ?? '未指定'}`)
      return archived
    }

    if (result.policy === 'auto_dispatch') {
      const queued = this.options.store.transitionTask(
        triaging.id,
        'queued',
        patch,
        this.getPaused() ? '已命中自动派发，但当前全局暂停派单，暂存队列。' : '已命中白名单规则，进入 Paseo 派发队列。',
      )
      this.emitTask(queued)
      await event.reply.replyText(
        this.getPaused()
          ? `⏸️ 任务 #${queued.shortId} 已入队（当前全局暂停派单，恢复后自动派发）。`
          : `🚀 任务 #${queued.shortId} 已进入自动派发队列（目标：${queued.targetProject}）。`,
      )
      await this.drainQueue()
      return this.options.store.getTask(queued.id) ?? queued
    }

    const pending = this.options.store.transitionTask(
      triaging.id,
      'pending_approval',
      patch,
      result.downgradedReason ?? '已整理完成，等待人工审批后派发。',
    )
    this.emitTask(pending)
    const cardPayload = {
      taskId: pending.id,
      shortId: pending.shortId,
      title: pending.title,
      summary: pending.summary,
      ...(pending.targetProject ? { targetProject: pending.targetProject } : {}),
      riskLevel: pending.riskLevel,
      suggestedAction: pending.suggestedAction,
    }
    if (event.reply.sendApprovalCard) {
      await event.reply.sendApprovalCard(cardPayload)
    }
    else {
      const sourceLine = pending.sourceUrl ? `\n来源：${pending.sourceUrl}` : ''
      const notice = `📋 **待审批任务 #${pending.shortId}**（${pending.channel}）\n标题：${pending.title}\n目标项目：${pending.targetProject ?? '未指定'}\n建议：${pending.suggestedAction}${sourceLine}\n\n回复 \`批准 ${pending.shortId}\` 派发，回复 \`归档 ${pending.shortId}\` 仅存待办，回复 \`取消 ${pending.shortId}\` 取消。`
      await event.reply.replyText(notice)
      await this.forwardToWecomIfConfigured(pending, notice)
    }
    return pending
  }

  async ingestManual(input: { text: string, project?: string, senderId?: string }): Promise<TaskRecord> {
    const cleanText = input.project ? `#${input.project} ${input.text.trim()}` : input.text.trim()
    return this.ingest({
      channel: 'manual',
      externalMessageId: `manual-${randomUUID()}`,
      receivedAt: new Date().toISOString(),
      sender: { id: input.senderId ?? 'local-user', name: 'Local Console' },
      chat: { type: 'dm', id: 'local' },
      text: cleanText,
      attachments: [],
      reply: { replyText: async () => {} },
    })
  }

  private async handleApprovalAction(action: IncomingApprovalAction): Promise<void> {
    const task = this.options.store.findTaskByShortId(action.taskIdOrShortId)
    if (!task) {
      await action.reply.replyText(`未找到任务 \`${action.taskIdOrShortId}\`。`)
      return
    }
    this.replyHandles.set(task.id, action.reply)
    if (action.decision === 'approve') {
      const updated = await this.approveTask(task.id)
      await action.updateCard?.(`已批准 #${updated.shortId}`)
      await action.reply.replyText(`✅ 已批准任务 #${updated.shortId}，正在派发 Paseo（项目：${updated.targetProject ?? '未指定'}）。`)
    }
    else if (action.decision === 'todo_only') {
      const updated = await this.markTodoOnly(task.id)
      await action.updateCard?.(`已归档 #${updated.shortId}`)
      await action.reply.replyText(`📝 任务 #${updated.shortId} 已转为本地待办归档。`)
    }
    else {
      const updated = await this.cancelTask(task.id)
      await action.updateCard?.(`已取消 #${updated.shortId}`)
      await action.reply.replyText(`🛑 任务 #${updated.shortId} 已取消。`)
    }
  }

  private async handleChatCommand(command: IncomingChatCommand): Promise<void> {
    if (command.kind === 'tasks') {
      const tasks = this.options.store.listTasks({ limit: 10 })
      if (!tasks.length) {
        await command.reply.replyText('当前没有本地任务记录。直接发送消息（可带 `#项目名`）即可创建任务。')
        return
      }
      const lines = [
        `**最近任务（${tasks.length} 条）**${this.getPaused() ? ' · ⏸️ 全局暂停派单中' : ''}`,
        ...tasks.map(task => `- \`#${task.shortId}\` [${task.status}] ${task.title}（${task.targetProject ?? '未指定'}）`),
        '',
        '常用指令：`批准 <短ID>`、`状态 <短ID>`、`追问 <短ID> <内容>`、`取消 <短ID>`',
      ]
      await command.reply.replyText(lines.join('\n'))
      return
    }

    if (command.kind === 'bind_smartsheet') {
      const project = command.project?.trim() ?? ''
      const docUrl = command.docUrl?.trim() ?? ''
      if (!project || !docUrl) {
        await command.reply.replyText('用法：`绑定表格 <项目名> <企微智能表格链接> [子表名]`')
        return
      }
      try {
        const res = await this.bindProjectSmartsheet({
          project,
          docUrlOrId: docUrl,
          ...(command.sheetTitle ? { sheetTitle: command.sheetTitle } : {}),
        })
        const cols = [
          `标题列：${res.binding.fields.title}`,
          ...(res.binding.fields.status ? [`状态列：${res.binding.fields.status}`] : []),
          ...(res.binding.fields.mrUrl ? [`MR列：${res.binding.fields.mrUrl}`] : []),
          ...(res.binding.fields.result ? [`结果列：${res.binding.fields.result}`] : []),
        ]
        const lines = [
          `${res.replaced ? '🔄 已更新' : '✅ 已绑定'}项目 **${res.project}** 的智能表格并热生效`,
          ...(res.docName ? [`文档：${res.docName}`] : []),
          `子表：**${res.binding.sheetTitle}**`,
          `映射：${cols.join(' · ')}`,
          ...(res.binding.whereSql ? [`筛选：\`${res.binding.whereSql}\``] : []),
          ...(res.availableSheets.length > 1 && !command.sheetTitle
            ? ['', `检测到多个子表：${res.availableSheets.join('、')}。如需切换可发送：\`绑定表格 ${res.project} <链接> <子表名>\``]
            : []),
        ]
        await command.reply.replyText(lines.join('\n'))
      }
      catch (error) {
        await command.reply.replyText(`❌ 绑定智能表格失败：${redactError(error, this.options.secrets?.())}`)
      }
      return
    }

    const id = command.taskIdOrShortId?.trim() ?? ''
    if (command.kind === 'status') {
      const task = this.options.store.findTaskByShortId(id)
      if (!task) {
        await command.reply.replyText(`未找到任务 \`${id}\`。`)
        return
      }
      const lines = [
        `**任务 #${task.shortId} 状态：${task.status}**`,
        `标题：${task.title}`,
        `项目：${task.targetProject ?? '未指定'} | 风险：${task.riskLevel}`,
        ...(task.paseoAgentId ? [`Paseo：workspace \`${task.paseoWorkspaceId ?? ''}\` / agent \`${task.paseoAgentId}\``] : []),
        ...(task.paseoBranch ? [`分支：\`${task.paseoBranch}\``] : []),
        ...(task.needsInputPrompt ? [`待确认：${task.needsInputPrompt}`] : []),
        ...(task.resultSummary ? ['', '最新摘要：', task.resultSummary.slice(0, 600)] : []),
        ...(task.errorMessage ? [`错误：${task.errorMessage}`] : []),
      ]
      await command.reply.replyText(lines.join('\n'))
      return
    }

    const prompt = command.text?.trim() ?? ''
    if (!id || !prompt) {
      await command.reply.replyText('用法：`追问 <短ID> <追问内容>`')
      return
    }
    try {
      const updated = await this.followupTask(id, prompt)
      this.replyHandles.set(updated.id, command.reply)
      await command.reply.replyText(`💬 已将追问排队发送给任务 #${updated.shortId} 的 Paseo Agent（\`${updated.paseoAgentId ?? ''}\`），完成后将回传新摘要。`)
    }
    catch (error) {
      await command.reply.replyText(`❌ 追问失败：${redactError(error, this.options.secrets?.())}`)
    }
  }

  async followupTask(id: string, prompt: string): Promise<TaskRecord> {
    const cleanPrompt = prompt.trim()
    if (!cleanPrompt)
      throw new Error('Follow-up prompt is required')
    const task = this.options.store.findTaskByShortId(id)
    if (!task)
      throw new Error('Task not found')
    if (!task.paseoAgentId)
      throw new Error('Task does not have an associated Paseo Agent')

    if (task.paseoHost)
      await this.options.paseo.sendFollowup(task.paseoAgentId, cleanPrompt, task.paseoHost)
    else
      await this.options.paseo.sendFollowup(task.paseoAgentId, cleanPrompt)
    const snippet = safeSnippet(cleanPrompt, 80, this.options.secrets?.())
    let updated: TaskRecord
    if (task.status === 'completed') {
      updated = this.options.store.transitionTask(
        task.id,
        'running',
        {
          paseoState: 'running',
          needsInputPrompt: null,
          errorMessage: null,
          completedAt: null,
        },
        `发送追问并恢复监控：${snippet}`,
      )
    }
    else {
      updated = this.options.store.updateTaskFields(
        task.id,
        { needsInputPrompt: null, errorMessage: null },
        `发送追问：${snippet}`,
      )
    }
    this.monitor.untrack(updated.id)
    this.monitor.track(updated)
    this.emitTask(updated)
    return updated
  }

  async approveTask(id: string, overrideProject?: string): Promise<TaskRecord> {
    const task = this.options.store.findTaskByShortId(id)
    if (!task)
      throw new Error('Task not found')
    const targetProject = overrideProject ?? task.targetProject
    if (!targetProject)
      throw new Error('Task has no target project; specify one before approving')
    if (!this.config.routing.projects.some(project => project.name === targetProject))
      throw new Error(`Unknown project "${targetProject}"`)

    const updated = this.options.store.transitionTask(
      task.id,
      'queued',
      { targetProject, errorMessage: null },
      `人工批准并加入派发队列（目标项目：${targetProject}）。`,
    )
    this.emitTask(updated)
    await this.drainQueue()
    return this.options.store.getTask(updated.id) ?? updated
  }

  async reassignTask(id: string, projectName: string): Promise<TaskRecord> {
    const task = this.options.store.findTaskByShortId(id)
    if (!task)
      throw new Error('Task not found')
    if (!this.config.routing.projects.some(project => project.name === projectName))
      throw new Error(`Unknown project "${projectName}"`)
    const updated = this.options.store.updateTaskFields(
      task.id,
      { targetProject: projectName },
      `改派目标项目为 ${projectName}。`,
    )
    this.emitTask(updated)
    return updated
  }

  async markTodoOnly(id: string): Promise<TaskRecord> {
    const task = this.options.store.findTaskByShortId(id)
    if (!task)
      throw new Error('Task not found')
    const completed = this.options.store.transitionTask(
      task.id,
      'completed',
      { policy: 'todo_only' },
      '人工转为仅归档本地待办。',
    )
    const todoPath = await writeLocalTodoMarkdown(this.options.paths.todosDir, completed)
    const updated = this.options.store.updateTaskFields(completed.id, { todoPath }, `已写入本地待办：${todoPath}`)
    this.emitTask(updated)
    return updated
  }

  async retryTask(id: string): Promise<TaskRecord> {
    const task = this.options.store.findTaskByShortId(id)
    if (!task)
      throw new Error('Task not found')
    if (!task.targetProject)
      throw new Error('Task has no target project')
    const updated = this.options.store.transitionTask(
      task.id,
      'queued',
      {
        errorMessage: null,
        needsInputPrompt: null,
        paseoAgentId: null,
        paseoWorkspaceId: null,
        paseoState: null,
      },
      '人工触发重试，重新加入派发队列。',
    )
    this.emitTask(updated)
    await this.drainQueue()
    return this.options.store.getTask(updated.id) ?? updated
  }

  async cancelTask(id: string): Promise<TaskRecord> {
    const task = this.options.store.findTaskByShortId(id)
    if (!task)
      throw new Error('Task not found')
    if (task.paseoAgentId && (task.status === 'dispatched' || task.status === 'running')) {
      this.monitor.untrack(task.id)
      const stopPromise = task.paseoHost
        ? this.options.paseo.stopAgent(task.paseoAgentId, task.paseoHost)
        : this.options.paseo.stopAgent(task.paseoAgentId)
      await stopPromise.catch(() => {})
    }
    const updated = this.options.store.transitionTask(
      task.id,
      'cancelled',
      { needsInputPrompt: null },
      '任务已取消。',
    )
    this.emitTask(updated)
    return updated
  }

  async openInPaseo(id: string): Promise<{ opened: true, agentId: string }> {
    const task = this.options.store.findTaskByShortId(id)
    if (!task || !task.paseoAgentId)
      throw new Error('Task does not have an associated Paseo Agent')
    if (task.paseoHost)
      await this.options.paseo.openAgent(task.paseoAgentId, task.paseoHost)
    else
      await this.options.paseo.openAgent(task.paseoAgentId)
    return { opened: true, agentId: task.paseoAgentId }
  }

  setPaused(paused: boolean): boolean {
    this.options.store.setPaused(paused)
    this.options.eventBus.emit({
      type: 'daemon_state',
      timestamp: new Date().toISOString(),
      data: { paused },
    })
    this.options.eventBus.log('info', 'daemon', paused ? 'Dispatching paused globally' : 'Dispatching resumed globally')
    if (!paused)
      void this.drainQueue()
    return paused
  }

  async updateRouting(routing: RoutingConfig): Promise<RoutingConfig> {
    const nextConfig: DaemonConfig = { ...this.config, routing }
    await this.persistConfig(nextConfig)
    this.config = nextConfig
    this.options.eventBus.emit({
      type: 'routing_updated',
      timestamp: new Date().toISOString(),
      data: { routing: this.getRouting() },
    })
    this.options.eventBus.log('info', 'routing', `Updated routing config (${routing.projects.length} projects, ${routing.rules.length} rules)`)
    const smartsheetAdapter = this.adapterMap.get('smartsheet')
    if (smartsheetAdapter && 'syncTargets' in smartsheetAdapter && typeof smartsheetAdapter.syncTargets === 'function')
      smartsheetAdapter.syncTargets()
    if (this.config.craftHub?.enabled !== false && this.config.craftHub?.syncOnRoutingUpdate !== false) {
      await syncProjectsWithCraftHub({
        routing,
        direction: 'export',
        dataDir: this.config.craftHub?.dataDir,
      })
        .then(({ summary }) => {
          if (summary.exported.length > 0)
            this.options.eventBus.log('info', 'craft-hub', `Exported ${summary.exported.length} local project(s) to Craft Hub (untrusted)`)
        })
        .catch((error) => {
          this.options.eventBus.log('warn', 'craft-hub', `Craft Hub export skipped: ${redactError(error, this.options.secrets?.())}`)
        })
    }
    return this.getRouting()
  }

  async listCraftHubProjects(): Promise<{ available: boolean, dataDir: string, projectsFile: string, projects: CraftHubProjectInfo[] }> {
    return listCraftHubProjects(this.config.routing, { dataDir: this.config.craftHub?.dataDir })
  }

  async inspectSmartsheet(input: { docUrlOrId: string, sheetTitle?: string }): Promise<SmartsheetInspectionResult> {
    return inspectSmartsheetSchema({
      docUrlOrId: input.docUrlOrId,
      sheetTitle: input.sheetTitle,
      executable: this.config.smartsheet?.executable,
    })
  }

  async bindProjectSmartsheet(input: {
    project: string
    docUrlOrId: string
    sheetTitle?: string
    whereSql?: string
    writeback?: boolean
    binding?: ProjectSmartsheetBinding
  }): Promise<{
    routing: RoutingConfig
    project: string
    binding: ProjectSmartsheetBinding
    replaced: boolean
    docName?: string
    availableSheets: string[]
  }> {
    if (!this.config.routing.projects.some(p => p.name === input.project))
      throw new Error(`未找到项目「${input.project}」，可用项目：${this.config.routing.projects.map(p => p.name).join('、') || '（无）'}`)

    let docName: string | undefined
    let availableSheets: string[] = []
    let binding: ProjectSmartsheetBinding
    if (input.binding) {
      binding = {
        ...input.binding,
        ...(input.sheetTitle ? { sheetTitle: input.sheetTitle } : {}),
        ...(input.whereSql !== undefined ? { whereSql: input.whereSql || undefined } : {}),
        ...(input.writeback !== undefined ? { writeback: input.writeback } : {}),
      }
      availableSheets = [binding.sheetTitle]
    }
    else {
      const inspection = await this.inspectSmartsheet({
        docUrlOrId: input.docUrlOrId,
        sheetTitle: input.sheetTitle,
      })
      docName = inspection.docName
      availableSheets = inspection.sheets.map(s => s.title)
      const picked = inspection.sheets[0]
      if (!picked)
        throw new Error('该智能表格中没有可绑定的数据子表')
      binding = {
        ...picked.suggestedBinding,
        ...(input.whereSql !== undefined ? { whereSql: input.whereSql || undefined } : {}),
        ...(input.writeback !== undefined ? { writeback: input.writeback } : {}),
      }
    }

    const { routing: nextRouting, replaced } = upsertProjectSmartsheetBinding(this.config.routing, input.project, binding)
    const validated = validateRoutingConfig(nextRouting)
    const savedRouting = await this.updateRouting(validated)
    const savedProject = savedRouting.projects.find(p => p.name === input.project)
    const savedBinding = savedProject?.smartsheets?.find(
      item => item.docId === binding.docId && item.sheetTitle === binding.sheetTitle,
    ) ?? binding
    return {
      routing: savedRouting,
      project: input.project,
      binding: savedBinding,
      replaced,
      ...(docName ? { docName } : {}),
      availableSheets,
    }
  }

  async syncCraftHubProjects(options: { direction?: 'import' | 'export' | 'both', trustedOnly?: boolean } = {}): Promise<{ routing: RoutingConfig } & CraftHubSyncResult> {
    const direction = options.direction ?? 'both'
    const trustedOnly = options.trustedOnly ?? this.config.craftHub?.trustedOnly ?? true
    const { routing, summary } = await syncProjectsWithCraftHub({
      routing: this.config.routing,
      direction,
      trustedOnly,
      defaultExecutor: 'local',
      dataDir: this.config.craftHub?.dataDir,
    })
    if (summary.imported.length > 0) {
      const nextConfig: DaemonConfig = { ...this.config, routing }
      await this.persistConfig(nextConfig)
      this.config = nextConfig
      this.options.eventBus.emit({
        type: 'routing_updated',
        timestamp: new Date().toISOString(),
        data: { routing: this.getRouting() },
      })
    }
    this.options.eventBus.log(
      'info',
      'craft-hub',
      `Synced Craft Hub (${direction}): imported=${summary.imported.length}, exported=${summary.exported.length}, skipped=${summary.skipped.length}`,
    )
    return {
      routing: this.getRouting(),
      ...summary,
    }
  }

  async drainQueue(): Promise<void> {
    if (this.stopped || this.dispatching || this.getPaused())
      return
    this.dispatching = true
    try {
      while (!this.stopped && !this.getPaused()) {
        const activeCount = this.options.store.listTasks({ status: 'dispatched' }).length
          + this.options.store.listTasks({ status: 'running' }).length
        if (activeCount >= this.config.paseo.maxConcurrent)
          break
        const queued = this.options.store.listTasks({ status: 'queued', limit: 10 }).reverse()
        const next = queued[0]
        if (!next)
          break
        await this.dispatchOne(next)
      }
    }
    finally {
      this.dispatching = false
    }
  }

  private async dispatchOne(task: TaskRecord): Promise<void> {
    const project = this.config.routing.projects.find(item => item.name === task.targetProject)
    if (!project) {
      const failed = this.options.store.transitionTask(
        task.id,
        'failed',
        { errorMessage: `未找到项目映射：${task.targetProject ?? '未指定'}` },
        '派发失败：目标项目未配置映射。',
      )
      this.emitTask(failed)
      return
    }

    const branchName = `bot/${project.name}-${task.shortId}`
    const title = `[#${task.shortId}] ${task.title}`
    const useLocal = project.executor === 'local'
    const useSsh = !useLocal && (
      project.executor === 'ssh'
      || Boolean(project.sshHost)
      || (!project.executor && !project.paseoHost && !project.paseoProjectId && Boolean(this.config.ssh?.enabled && this.config.ssh.defaultHost))
    )
    let executionHost: string | undefined
    if (useLocal) {
      executionHost = LOCAL_HOST_TARGET
    }
    else if (useSsh) {
      const sshHost = project.sshHost ?? this.config.ssh?.defaultHost
      if (!sshHost) {
        const failed = this.options.store.transitionTask(
          task.id,
          'failed',
          { errorMessage: `项目 ${project.name} 已选择 SSH 直连，但未配置 sshHost 或 ssh.defaultHost。` },
          '派发失败：缺少 SSH 主机配置。',
        )
        this.emitTask(failed)
        return
      }
      executionHost = formatSshHostTarget(sshHost)
    }
    else {
      executionHost = project.paseoHost ?? this.config.paseo.host
    }
    const runnerLabel = useLocal ? 'Local' : (useSsh ? 'SSH' : 'Paseo')
    try {
      const workspace = await this.options.paseo.createWorktreeWorkspace({
        ...(!useSsh && !useLocal && project.paseoProjectId ? { projectId: project.paseoProjectId } : {}),
        path: project.path,
        branchName,
        ...(project.baseBranch ?? this.config.paseo.defaultBaseBranch
          ? { baseBranch: project.baseBranch ?? this.config.paseo.defaultBaseBranch }
          : {}),
        title,
        ...(executionHost ? { host: executionHost } : {}),
      })
      const provider = task.provider
        ?? project.provider
        ?? (useLocal ? this.config.local?.defaultProvider : undefined)
        ?? (useSsh ? this.config.ssh?.defaultProvider : undefined)
        ?? this.config.paseo.defaultProvider
      const mode = task.mode
        ?? project.mode
        ?? (useLocal ? this.config.local?.defaultMode : undefined)
        ?? (useSsh ? this.config.ssh?.defaultMode : undefined)
        ?? this.config.paseo.defaultMode
      const images = task.attachments.filter(att => att.kind === 'image').map(att => att.path)
      const dispatched = await this.options.paseo.dispatchAgent({
        workspaceId: workspace.workspaceId,
        provider,
        ...(mode ? { mode } : {}),
        title,
        prompt: buildPaseoTaskPrompt({ ...task, ...(executionHost ? { paseoHost: executionHost } : {}) }, project),
        ...(images.length ? { images } : {}),
        labels: {
          'el-bot.task-id': task.id,
          'el-bot.short-id': task.shortId,
          'el-bot.channel': task.channel,
        },
        ...(executionHost ? { host: executionHost } : {}),
      })

      const updated = this.options.store.transitionTask(
        task.id,
        'dispatched',
        {
          paseoHost: executionHost ?? null,
          paseoWorkspaceId: dispatched.workspaceId,
          paseoAgentId: dispatched.agentId,
          paseoBranch: workspace.branch ?? branchName,
          paseoState: 'dispatched',
          provider,
          ...(mode ? { mode } : {}),
        },
        `已派发至 ${runnerLabel} worktree${executionHost ? ` (${executionHost})` : ''}（workspace: ${dispatched.workspaceId}, agent: ${dispatched.agentId}）`,
      )
      this.emitTask(updated)
      this.monitor.track(updated)
      await this.notifyTask(
        updated,
        `🚀 **任务 #${updated.shortId} 已派发至 ${runnerLabel}${executionHost ? ` (${executionHost})` : ''}**\n项目：${project.name} | 分支：\`${updated.paseoBranch}\`\nWorkspace：\`${updated.paseoWorkspaceId}\`\nAgent：\`${updated.paseoAgentId}\``,
      )
      await this.reportAdapterOutcome(updated, {
        stage: 'dispatched',
        ...(updated.paseoBranch ? { branch: updated.paseoBranch } : {}),
      })
    }
    catch (error) {
      const message = redactError(error, this.options.secrets?.())
      const failed = this.options.store.transitionTask(
        task.id,
        'failed',
        { errorMessage: `${runnerLabel} 派发失败：${message}` },
        `${runnerLabel} 派发失败：${message}`,
      )
      this.emitTask(failed)
      await this.notifyTask(failed, `❌ **任务 #${failed.shortId} 派发失败**\n原因：${message}`)
    }
  }

  private emitTask(task: TaskRecord): void {
    this.options.eventBus.emit({
      type: 'task_updated',
      timestamp: new Date().toISOString(),
      data: { task },
    })
  }

  private async notifyTask(task: TaskRecord, content: string): Promise<void> {
    let delivered = false
    const cached = this.replyHandles.get(task.id)
    if (cached?.sendProactive) {
      await cached.sendProactive(content)
        .then(() => {
          delivered = true
        })
        .catch((error) => {
          this.options.eventBus.log('warn', task.channel, `Proactive notification failed for #${task.shortId}: ${redactError(error, this.options.secrets?.())}`)
        })
    }
    if (!delivered) {
      const adapter = this.adapterMap.get(task.channel)
      if (adapter?.sendProactive) {
        await adapter.sendProactive(task.chatId, content)
          .then(() => {
            delivered = true
          })
          .catch((error) => {
            this.options.eventBus.log('warn', task.channel, `Adapter notification failed for #${task.shortId}: ${redactError(error, this.options.secrets?.())}`)
          })
      }
    }
    if (!delivered || task.channel !== 'wecom')
      await this.forwardToWecomIfConfigured(task, content)
  }

  private async forwardToWecomIfConfigured(task: TaskRecord, content: string): Promise<void> {
    if (task.channel === 'wecom')
      return
    const targetChatId = this.config.notifications?.wecomChatId
    if (!targetChatId)
      return
    const wecom = this.adapterMap.get('wecom')
    if (!wecom?.sendProactive)
      return
    await wecom.sendProactive(targetChatId, content).catch((error) => {
      this.options.eventBus.log('warn', 'wecom', `Cross-channel notification failed for #${task.shortId}: ${redactError(error, this.options.secrets?.())}`)
    })
  }

  private async reportAdapterOutcome(task: TaskRecord, outcome: TaskOutcomeEvent): Promise<void> {
    const adapter = this.adapterMap.get(task.channel)
    if (!adapter?.reportOutcome)
      return
    try {
      await adapter.reportOutcome(task, outcome)
      const detail = outcome.mrUrl ? `：${outcome.mrUrl}` : ''
      this.options.store.appendEvent(task.id, 'writeback', `已回写 ${task.channel} 状态（${outcome.stage}）${detail}`)
    }
    catch (error) {
      const safeErr = redactError(error, this.options.secrets?.())
      this.options.eventBus.log('warn', task.channel, `Outcome writeback failed for #${task.shortId}: ${safeErr}`)
      this.options.store.appendEvent(task.id, 'writeback', `回写 ${task.channel} 失败：${safeErr}`)
    }
  }
}
