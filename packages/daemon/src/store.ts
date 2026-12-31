import type {
  ChannelName,
  LocalAttachment,
  QuotedBlock,
  TaskRecord,
  TaskStatus,
  TaskTimelineEvent,
} from './types'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Strict allowed state transitions for the local task pipeline. */
export const ALLOWED_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  received: ['triaging', 'cancelled', 'failed'],
  triaging: ['pending_approval', 'queued', 'completed', 'cancelled', 'failed'],
  pending_approval: ['queued', 'completed', 'cancelled', 'failed'],
  queued: ['dispatched', 'pending_approval', 'completed', 'cancelled', 'failed'],
  dispatched: ['running', 'completed', 'failed', 'cancelled'],
  running: ['completed', 'failed', 'cancelled'],
  completed: ['queued', 'running'],
  failed: ['queued', 'cancelled'],
  cancelled: ['queued'],
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to)
}

interface TaskRow {
  id: string
  short_id: string
  channel: string
  external_message_id: string
  sender_id: string
  sender_name: string | null
  chat_type: string
  chat_id: string
  raw_text: string
  quote_json: string | null
  attachments_json: string
  status: string
  title: string
  summary: string
  target_project: string | null
  suggested_action: string
  risk_level: string
  policy: string
  matched_rule_id: string | null
  downgraded_reason: string | null
  provider: string | null
  mode: string | null
  todo_path: string | null
  paseo_host: string | null
  paseo_workspace_id: string | null
  paseo_agent_id: string | null
  paseo_branch: string | null
  paseo_state: string | null
  source_url: string | null
  source_meta_json: string | null
  mr_url: string | null
  result_summary: string | null
  changed_files_json: string
  error_message: string | null
  needs_input_prompt: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

interface EventRow {
  id: number
  task_id: string
  type: string
  message: string
  created_at: string
}

function rowToTask(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    shortId: row.short_id,
    channel: row.channel as ChannelName,
    externalMessageId: row.external_message_id,
    senderId: row.sender_id,
    ...(row.sender_name ? { senderName: row.sender_name } : {}),
    chatType: row.chat_type === 'group' ? 'group' : 'dm',
    chatId: row.chat_id,
    rawText: row.raw_text,
    ...(row.quote_json ? { quote: JSON.parse(row.quote_json) as QuotedBlock } : {}),
    attachments: JSON.parse(row.attachments_json) as LocalAttachment[],
    status: row.status as TaskStatus,
    title: row.title,
    summary: row.summary,
    ...(row.target_project ? { targetProject: row.target_project } : {}),
    suggestedAction: row.suggested_action,
    riskLevel: row.risk_level as TaskRecord['riskLevel'],
    policy: row.policy as TaskRecord['policy'],
    ...(row.matched_rule_id ? { matchedRuleId: row.matched_rule_id } : {}),
    ...(row.downgraded_reason ? { downgradedReason: row.downgraded_reason } : {}),
    ...(row.provider ? { provider: row.provider } : {}),
    ...(row.mode ? { mode: row.mode } : {}),
    ...(row.todo_path ? { todoPath: row.todo_path } : {}),
    ...(row.paseo_host ? { paseoHost: row.paseo_host } : {}),
    ...(row.paseo_workspace_id ? { paseoWorkspaceId: row.paseo_workspace_id } : {}),
    ...(row.paseo_agent_id ? { paseoAgentId: row.paseo_agent_id } : {}),
    ...(row.paseo_branch ? { paseoBranch: row.paseo_branch } : {}),
    ...(row.paseo_state ? { paseoState: row.paseo_state } : {}),
    ...(row.source_url ? { sourceUrl: row.source_url } : {}),
    ...(row.source_meta_json ? { sourceMeta: JSON.parse(row.source_meta_json) as Record<string, string> } : {}),
    ...(row.mr_url ? { mrUrl: row.mr_url } : {}),
    ...(row.result_summary ? { resultSummary: row.result_summary } : {}),
    changedFiles: JSON.parse(row.changed_files_json) as string[],
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    ...(row.needs_input_prompt ? { needsInputPrompt: row.needs_input_prompt } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  }
}

export interface CreateTaskInput {
  channel: ChannelName
  externalMessageId: string
  senderId: string
  senderName?: string
  chatType: 'dm' | 'group'
  chatId: string
  rawText: string
  quote?: QuotedBlock
  attachments?: LocalAttachment[]
  sourceUrl?: string
  sourceMeta?: Record<string, string>
  receivedAt?: string
}

export interface TaskFieldsPatch {
  title?: string
  summary?: string
  targetProject?: string | null
  suggestedAction?: string
  riskLevel?: TaskRecord['riskLevel']
  policy?: TaskRecord['policy']
  matchedRuleId?: string | null
  downgradedReason?: string | null
  provider?: string | null
  mode?: string | null
  todoPath?: string | null
  paseoHost?: string | null
  paseoWorkspaceId?: string | null
  paseoAgentId?: string | null
  paseoBranch?: string | null
  paseoState?: string | null
  sourceUrl?: string | null
  sourceMeta?: Record<string, string> | null
  mrUrl?: string | null
  resultSummary?: string | null
  changedFiles?: string[]
  errorMessage?: string | null
  needsInputPrompt?: string | null
  completedAt?: string | null
}

/** Persistent SQLite task store using Node's built-in `node:sqlite` module. */
export class TaskStore {
  private readonly db: DatabaseSync

  constructor(readonly dbPath: string) {
    if (dbPath !== ':memory:')
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(dbPath)
    if (dbPath !== ':memory:') {
      try {
        chmodSync(dbPath, 0o600)
      }
      catch {
        // Best-effort on filesystems without POSIX permissions.
      }
    }
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        short_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        external_message_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT,
        chat_type TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        raw_text TEXT NOT NULL,
        quote_json TEXT,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        target_project TEXT,
        suggested_action TEXT NOT NULL DEFAULT '',
        risk_level TEXT NOT NULL DEFAULT 'medium',
        policy TEXT NOT NULL DEFAULT 'require_approval',
        matched_rule_id TEXT,
        downgraded_reason TEXT,
        provider TEXT,
        mode TEXT,
        todo_path TEXT,
        paseo_host TEXT,
        paseo_workspace_id TEXT,
        paseo_agent_id TEXT,
        paseo_branch TEXT,
        paseo_state TEXT,
        source_url TEXT,
        source_meta_json TEXT,
        mr_url TEXT,
        result_summary TEXT,
        changed_files_json TEXT NOT NULL DEFAULT '[]',
        error_message TEXT,
        needs_input_prompt TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_dedup
        ON tasks (channel, external_message_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_status
        ON tasks (status, updated_at DESC);
      CREATE TABLE IF NOT EXISTS task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_task_events_task
        ON task_events (task_id, id ASC);
      CREATE TABLE IF NOT EXISTS daemon_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
    this.ensureColumns()
  }

  private ensureColumns(): void {
    const existing = new Set(
      (this.db.prepare('PRAGMA table_info(tasks)').all() as unknown as Array<{ name: string }>)
        .map(col => col.name),
    )
    const migrations: Array<[string, string]> = [
      ['paseo_host', 'TEXT'],
      ['source_url', 'TEXT'],
      ['source_meta_json', 'TEXT'],
      ['mr_url', 'TEXT'],
    ]
    for (const [name, type] of migrations) {
      if (!existing.has(name))
        this.db.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${type};`)
    }
  }

  createTaskIfNew(input: CreateTaskInput): { task: TaskRecord, duplicate: boolean } {
    const existing = this.db
      .prepare('SELECT * FROM tasks WHERE channel = ? AND external_message_id = ?')
      .get(input.channel, input.externalMessageId) as TaskRow | undefined
    if (existing)
      return { task: rowToTask(existing), duplicate: true }

    const id = randomUUID()
    const shortId = id.slice(0, 8)
    const now = input.receivedAt ?? new Date().toISOString()
    const fallbackTitle = input.rawText.replace(/\s+/g, ' ').trim().slice(0, 48)
      || (input.quote?.text ? input.quote.text.replace(/\s+/g, ' ').trim().slice(0, 48) : '')
      || `来自 ${input.channel} 的附件消息`
    this.db.prepare(`
      INSERT INTO tasks (
        id, short_id, channel, external_message_id, sender_id, sender_name,
        chat_type, chat_id, raw_text, quote_json, attachments_json,
        source_url, source_meta_json,
        status, title, summary, suggested_action, risk_level, policy,
        changed_files_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, '', '', 'medium', 'require_approval', '[]', ?, ?)
    `).run(
      id,
      shortId,
      input.channel,
      input.externalMessageId,
      input.senderId,
      input.senderName ?? null,
      input.chatType,
      input.chatId,
      input.rawText,
      input.quote ? JSON.stringify(input.quote) : null,
      JSON.stringify(input.attachments ?? []),
      input.sourceUrl ?? null,
      input.sourceMeta ? JSON.stringify(input.sourceMeta) : null,
      fallbackTitle,
      now,
      now,
    )
    this.appendEvent(id, 'received', `收到来自 ${input.channel} 的任务消息（${shortId}）`)
    const created = this.getTask(id)
    if (!created)
      throw new Error('Failed to load newly created task')
    return { task: created, duplicate: false }
  }

  getTask(id: string): TaskRecord | undefined {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
    return row ? rowToTask(row) : undefined
  }

  findTaskByShortId(idOrPrefix: string): TaskRecord | undefined {
    const trimmed = idOrPrefix.trim()
    if (!trimmed)
      return undefined
    const exact = this.getTask(trimmed)
    if (exact)
      return exact
    const row = this.db
      .prepare('SELECT * FROM tasks WHERE short_id = ? OR id LIKE ? ORDER BY created_at DESC LIMIT 1')
      .get(trimmed, `${trimmed}%`) as TaskRow | undefined
    return row ? rowToTask(row) : undefined
  }

  listTasks(options: { status?: TaskStatus, limit?: number } = {}): TaskRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 100, 500))
    const rows = options.status
      ? this.db
        .prepare('SELECT * FROM tasks WHERE status = ? ORDER BY created_at DESC LIMIT ?')
        .all(options.status, limit) as unknown as TaskRow[]
      : this.db
        .prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?')
        .all(limit) as unknown as TaskRow[]
    return rows.map(rowToTask)
  }

  transitionTask(id: string, nextStatus: TaskStatus, patch: TaskFieldsPatch = {}, eventMessage?: string): TaskRecord {
    const current = this.getTask(id)
    if (!current)
      throw new Error(`Task not found: ${id}`)
    if (current.status !== nextStatus && !canTransitionTask(current.status, nextStatus))
      throw new Error(`Illegal task transition: ${current.status} -> ${nextStatus}`)
    const now = new Date().toISOString()
    const mergedPatch: TaskFieldsPatch = {
      ...patch,
      ...((nextStatus === 'completed' || nextStatus === 'failed' || nextStatus === 'cancelled') && patch.completedAt === undefined
        ? { completedAt: now }
        : {}),
      ...(nextStatus === 'queued' && patch.completedAt === undefined ? { completedAt: null } : {}),
    }
    this.applyUpdate(id, nextStatus, mergedPatch, now)
    if (eventMessage)
      this.appendEvent(id, nextStatus, eventMessage)
    const updated = this.getTask(id)
    if (!updated)
      throw new Error(`Task disappeared after update: ${id}`)
    return updated
  }

  updateTaskFields(id: string, patch: TaskFieldsPatch, eventMessage?: string): TaskRecord {
    const current = this.getTask(id)
    if (!current)
      throw new Error(`Task not found: ${id}`)
    this.applyUpdate(id, current.status, patch, new Date().toISOString())
    if (eventMessage)
      this.appendEvent(id, 'updated', eventMessage)
    const updated = this.getTask(id)
    if (!updated)
      throw new Error(`Task disappeared after update: ${id}`)
    return updated
  }

  private applyUpdate(id: string, status: TaskStatus, patch: TaskFieldsPatch, now: string): void {
    const sets: string[] = ['status = ?', 'updated_at = ?']
    const values: Array<string | null> = [status, now]
    const map: Record<keyof TaskFieldsPatch, string> = {
      title: 'title',
      summary: 'summary',
      targetProject: 'target_project',
      suggestedAction: 'suggested_action',
      riskLevel: 'risk_level',
      policy: 'policy',
      matchedRuleId: 'matched_rule_id',
      downgradedReason: 'downgraded_reason',
      provider: 'provider',
      mode: 'mode',
      todoPath: 'todo_path',
      paseoHost: 'paseo_host',
      paseoWorkspaceId: 'paseo_workspace_id',
      paseoAgentId: 'paseo_agent_id',
      paseoBranch: 'paseo_branch',
      paseoState: 'paseo_state',
      sourceUrl: 'source_url',
      sourceMeta: 'source_meta_json',
      mrUrl: 'mr_url',
      resultSummary: 'result_summary',
      changedFiles: 'changed_files_json',
      errorMessage: 'error_message',
      needsInputPrompt: 'needs_input_prompt',
      completedAt: 'completed_at',
    }
    for (const [key, column] of Object.entries(map) as Array<[keyof TaskFieldsPatch, string]>) {
      if (!Object.hasOwn(patch, key))
        continue
      const value = patch[key]
      sets.push(`${column} = ?`)
      if (key === 'changedFiles')
        values.push(JSON.stringify(Array.isArray(value) ? value : []))
      else if (key === 'sourceMeta')
        values.push(value === null || value === undefined ? null : JSON.stringify(value))
      else
        values.push(value === null || value === undefined ? null : String(value))
    }
    values.push(id)
    this.db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...values)
  }

  appendEvent(taskId: string, type: string, message: string): TaskTimelineEvent {
    const createdAt = new Date().toISOString()
    const result = this.db
      .prepare('INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)')
      .run(taskId, type, message, createdAt)
    return {
      id: Number(result.lastInsertRowid),
      taskId,
      type,
      message,
      createdAt,
    }
  }

  listEvents(taskId: string, limit = 100): TaskTimelineEvent[] {
    const rows = this.db
      .prepare('SELECT id, task_id, type, message, created_at FROM task_events WHERE task_id = ? ORDER BY id ASC LIMIT ?')
      .all(taskId, Math.max(1, Math.min(limit, 500))) as unknown as EventRow[]
    return rows.map(row => ({
      id: row.id,
      taskId: row.task_id,
      type: row.type,
      message: row.message,
      createdAt: row.created_at,
    }))
  }

  getPaused(): boolean {
    const row = this.db.prepare('SELECT value FROM daemon_meta WHERE key = ?').get('paused') as { value: string } | undefined
    return row?.value === '1'
  }

  setPaused(paused: boolean): void {
    this.db.prepare(`
      INSERT INTO daemon_meta (key, value) VALUES ('paused', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(paused ? '1' : '0')
  }

  /**
   * Recover transient tasks after an unclean daemon restart.
   * Tasks already bound to a Paseo agent are returned for monitor re-attachment.
   */
  recoverInFlightTasks(): { reattach: TaskRecord[], requeued: TaskRecord[] } {
    const triaging = this.listTasks({ status: 'triaging', limit: 200 })
    const requeued: TaskRecord[] = []
    for (const task of triaging) {
      requeued.push(this.transitionTask(
        task.id,
        'pending_approval',
        { errorMessage: '守护进程重启，分诊未完成，已转为待审批。' },
        '守护进程重启后已恢复为待审批状态。',
      ))
    }
    const dispatched = this.listTasks({ status: 'dispatched', limit: 200 })
    const running = this.listTasks({ status: 'running', limit: 200 })
    const reattach: TaskRecord[] = []
    for (const task of [...dispatched, ...running]) {
      if (task.paseoAgentId) {
        reattach.push(task)
      }
      else {
        requeued.push(this.transitionTask(
          task.id,
          'failed',
          { errorMessage: '守护进程重启前尚未拿到 Paseo Agent ID，请手动重试。' },
          '未检测到 Paseo Agent ID，已标记为失败等待重试。',
        ))
      }
    }
    return { reattach, requeued }
  }

  close(): void {
    this.db.close()
  }
}

/** Write a sanitized local Markdown todo file (0600) for `todo_only` tasks. */
export async function writeLocalTodoMarkdown(todoDir: string, task: TaskRecord): Promise<string> {
  await mkdir(todoDir, { recursive: true, mode: 0o700 })
  const datePrefix = task.createdAt.slice(0, 10)
  const slug = task.title
    .toLowerCase()
    .replace(/[^a-z0-9\u4E00-\u9FA5]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'task'
  const filename = `${datePrefix}-${task.shortId}-${slug}.md`
  const filePath = join(todoDir, filename)
  const lines = [
    `# ${task.title}`,
    '',
    `- 任务 ID: \`${task.id}\``,
    `- 短 ID: \`${task.shortId}\``,
    `- 来源渠道: \`${task.channel}\``,
    `- 发送者: \`${task.senderName ?? task.senderId}\``,
    `- 目标项目: \`${task.targetProject ?? '未指定'}\``,
    `- 风险级别: \`${task.riskLevel}\``,
    `- 创建时间: \`${task.createdAt}\``,
    '',
    '## 摘要',
    '',
    task.summary || task.rawText || '（无文字摘要）',
    '',
    '## 建议动作',
    '',
    task.suggestedAction || '人工确认后再决定是否派发 Paseo Agent。',
    '',
    '## 原始消息',
    '',
    task.rawText || '（空）',
    ...(task.quote?.text ? ['', '## 引用上下文', '', task.quote.text] : []),
    ...(task.attachments.length
      ? [
          '',
          '## 本地附件',
          '',
          ...task.attachments.map(att => `- [${att.kind}] \`${att.filename}\` (${att.path})`),
        ]
      : []),
    '',
  ]
  await writeFile(filePath, lines.join('\n'), { mode: 0o600 })
  await chmod(filePath, 0o600)
  return filePath
}
