import type { DispatchAction, DispatchAgent } from '@el-bot/commands'
import type { ToolRuntime } from './contracts'
import type { QQDispatch } from './dispatch'
import type { DispatchTaskType } from './dispatch-intent'
import type { QQPolicy } from './policy'
import { passiveDeadline } from '../qq-commands/router'

const ACTIONS: DispatchAction[] = ['ai-fix', 'ai-plan']
const AGENTS: DispatchAgent[] = ['agy', 'codex']
const TASK_TYPES: DispatchTaskType[] = ['ui', 'routine', 'debugging', 'architecture', 'review', 'general']
const ALLOWED_KEYS = new Set(['project', 'action', 'title', 'summary', 'agent', 'complex', 'taskType'])

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Arguments must be an object')
  return value as Record<string, unknown>
}

function requiredText(value: unknown, field: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error(`${field} must be a non-empty string of at most ${max} characters`)
  return value.trim()
}

/** Owner-private bridge that turns chat/screenshot synthesis into an unapproved dispatch confirmation card. */
export class QQDispatchDraftTool {
  constructor(
    private readonly dispatch: QQDispatch,
    private readonly policy: QQPolicy,
  ) {}

  register(tools: ToolRuntime) {
    if (!tools.register)
      return () => {}
    return tools.register({
      name: 'qq_dispatch_draft',
      description: 'Draft an owner confirmation card for a paired local Runner project from the authenticated owner private chat (for example after discussing requirements or reading screenshots). This never creates or runs a task directly; the owner must tap Confirm or send /dispatch confirm. Group chats cannot use this tool.',
      parameters: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'Paired project key or configured alias' },
          action: { type: 'string', enum: ACTIONS, description: 'ai-fix to implement/fix in a branch + draft PR, or ai-plan for read-only analysis' },
          title: { type: 'string', description: 'Concise Chinese task title (up to 64 characters)' },
          summary: { type: 'string', description: 'Concrete requirement summary grounded in the owner request and visible screenshots (up to 600 characters)' },
          agent: { type: 'string', enum: AGENTS, description: 'Only set when the owner explicitly requests Codex (ChatGPT/Astra) or agy (Antigravity/Neon); otherwise omit for automatic recommendation' },
          complex: { type: 'boolean', description: 'Set true for multi-platform, database migration, billing or large refactor requests so they start as ai-plan' },
          taskType: { type: 'string', enum: TASK_TYPES, description: 'Optional work classification for executor recommendation' },
        },
        required: ['project', 'action', 'title', 'summary'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
          additionalProperties: true,
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: (args, execution) => this.execute(execution.agent, args),
    })
  }

  async execute(agent: object | undefined, args: unknown) {
    if (!this.policy.isOwnerDirect(agent))
      throw new Error('Only the authenticated QQ owner private chat may draft dispatch cards. Group chats are chat-only.')
    if (this.policy.deployment?.paused || this.policy.paused('c2c', this.policy.owner))
      throw new Error('QQ dispatch drafting is unavailable while paused or deploying.')
    const value = object(args)
    if (Object.keys(value).some(key => !ALLOWED_KEYS.has(key)))
      throw new Error('Unknown dispatch draft arguments')
    const project = requiredText(value.project, 'project', 64)
    if (!ACTIONS.includes(value.action as DispatchAction))
      throw new Error('action must be ai-fix or ai-plan')
    const title = requiredText(value.title, 'title', 64)
    const summary = requiredText(value.summary, 'summary', 600)
    if (value.agent !== undefined && !AGENTS.includes(value.agent as DispatchAgent))
      throw new Error('agent must be agy or codex')
    if (value.complex !== undefined && typeof value.complex !== 'boolean')
      throw new Error('complex must be a boolean')
    if (value.taskType !== undefined && !TASK_TYPES.includes(value.taskType as DispatchTaskType))
      throw new Error('taskType is invalid')
    const active = this.policy.activeOwnerContext(agent)
    if (!active || (!this.policy.dispatchReplyStrict && !this.policy.dispatchReply)) {
      return {
        ok: false,
        reason: 'no_active_reply_window',
        message: '当前没有有效的私聊回复窗口，请让主人重新发送一条文字或使用 /fix / /plan 指令。',
      }
    }
    if (!await this.policy.admitOwnerDraft(active)) {
      return {
        ok: false,
        reason: 'duplicate_message',
        message: '该消息已触发过派单起草，未重复生成确认卡。',
      }
    }
    if (this.policy.activeOwnerContext(agent) !== active) {
      return {
        ok: false,
        reason: 'no_active_reply_window',
        message: '当前对话轮次已变更，未生成确认卡。请让主人重新发送一条文字或使用 /fix / /plan 指令。',
      }
    }
    const passiveReply = (text: string) => this.policy.dispatchPassiveReply
      ? this.policy.dispatchPassiveReply(active.ctx, text)
      : this.policy.dispatchReply!(active.ctx, text).then(() => true)
    const passiveCardReply = this.policy.dispatchPassiveCard
      ? (card: { markdown: string, keyboard?: import('./contracts').QQInlineKeyboard }) => this.policy.dispatchPassiveCard!(active.ctx, card)
      : undefined
    const drafted = this.dispatch.draftFromTool({
      project,
      action: value.action as DispatchAction,
      title,
      summary,
      ownerText: active.ctx.message.content,
      ...(value.agent !== undefined ? { agent: value.agent as DispatchAgent } : {}),
      ...(value.complex !== undefined ? { complex: value.complex } : {}),
      ...(value.taskType !== undefined ? { taskType: value.taskType as DispatchTaskType } : {}),
    }, passiveReply, passiveDeadline(active.ctx.message.timestamp, () => active.at), passiveCardReply)
    if (!drafted.ok) {
      active.allowedDispatchVersion = this.dispatch.version
      return drafted
    }
    const draftedVersion = this.dispatch.version
    const delivered = this.policy.dispatchReplyStrict
      ? await this.policy.dispatchReplyStrict(active.ctx, drafted.card)
      : await this.policy.dispatchReply!(active.ctx, drafted.card).then(() => true, () => false)
    if (!delivered) {
      if (this.dispatch.version === draftedVersion && this.dispatch.clearDraftIfCode(drafted.code))
        active.allowedDispatchVersion = this.dispatch.version
      return {
        ok: false,
        reason: 'delivery_failed',
        message: '确认卡发送失败，尚未派单。请提示主人稍后重试或直接使用 /fix / /plan 指令。',
      }
    }
    if (this.dispatch.version !== draftedVersion) {
      return {
        ok: false,
        reason: 'draft_superseded',
        message: '确认卡投递期间草稿已被新的操作更新或取消，请勿覆盖主人的最新选择。',
      }
    }
    active.allowedDispatchVersion = draftedVersion
    return {
      ok: true,
      status: 'draft_sent',
      code: drafted.code,
      project: drafted.project,
      action: drafted.action,
      agent: drafted.agent,
      recommended: drafted.recommended,
      list: drafted.list,
      note: 'Confirmation card sent to owner. Wait for the owner to click confirm or send /dispatch confirm <code>. Do not claim the task is dispatched yet.',
    }
  }
}
