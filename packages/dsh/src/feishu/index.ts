import type { DispatchReceipt, DispatchRequest } from '@el-bot/commands'
import type { DispatchLink } from '../qq/dispatch-link'
import type { FeishuDraftStore } from './store'
import type {
  FeishuAttachmentsService,
  FeishuBotClient,
  FeishuCardActionEvent,
  FeishuDraft,
  FeishuGitHubAppAuth,
  FeishuImageAsset,
  FeishuLink,
  FeishuLlmService,
  FeishuReceiveEvent,
  FeishuSettings,
  FeishuStoredDraft,
} from './types'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DISPATCH_WINDOW, MAX_DISPATCH_TEXT } from '@el-bot/commands'
import * as Lark from '@larksuiteoapi/node-sdk'
import { getDispatchLink } from '../dispatch-registry'
import { buildPreviewCard, buildResultCard } from './cards'
import { collectFeishuContext, detectIntentMode, isBotMentioned } from './context'
import { createGitHubIssue, uniqueTags, uploadImagesIfConfigured, writeFeishuTodo } from './sinks'
import { createFeishuDraftStore, feishuStateDir, loadFeishuSecrets } from './store'
import { summarizeFeishuContext } from './summarize'

export { buildPreviewCard, buildResultCard } from './cards'
export { collectFeishuContext, detectIntentMode, extractMessageTextAndImages, isBotMentioned, stripMentions } from './context'
export { createGitHubAppJwt, createGitHubIssue, mintGitHubInstallationToken, uploadImagesIfConfigured, writeFeishuTodo } from './sinks'
export { createFeishuDraftStore, loadFeishuSecrets } from './store'
export { buildFallbackSummary, summarizeFeishuContext } from './summarize'
export type {
  FeishuAttachmentsService,
  FeishuBotClient,
  FeishuCardActionEvent,
  FeishuDraft,
  FeishuDraftSummary,
  FeishuGitHubAppAuth,
  FeishuImageAsset,
  FeishuLlmService,
  FeishuReceiveEvent,
  FeishuSettings,
  FeishuStoredDraft,
} from './types'

export const name = 'el-bot-dsh-feishu'
export const inject = ['llm']

interface DshPluginContext {
  llm?: FeishuLlmService
  get?: (name: string) => unknown
  logger?: {
    info?: (msg: string) => void
    warn?: (msg: string) => void
    error?: (msg: string) => void
  }
  effect: (setup: () => () => void, label?: string) => unknown
}

export interface FeishuRuntimeSecrets {
  appSecret?: string
  githubToken?: string
  githubAppId?: string
  githubAppInstallationId?: string
  githubAppPrivateKey?: string
  todoBinding?: string
  imageUploadToken?: string
}

export interface FeishuCardActionResponse {
  toast?: { type: string, content: string }
  card?: { type: 'raw', data: Record<string, unknown> }
}

export interface FeishuHandlers {
  onMessage: (event: FeishuReceiveEvent) => Promise<void>
  onCardAction: (event: FeishuCardActionEvent) => Promise<FeishuCardActionResponse>
}

export interface FeishuHandlersDeps {
  client: FeishuBotClient
  settings: FeishuSettings
  secrets: FeishuRuntimeSecrets
  store: FeishuDraftStore
  llm?: FeishuLlmService
  attachments?: FeishuAttachmentsService
  getDispatchLink?: () => DispatchLink | undefined
  botOpenId?: string
  cardActionTimeoutMs?: number
  fetchFn?: typeof fetch
  now?: () => number
  logger?: DshPluginContext['logger']
}

const MAX_IMAGE_CACHE = 30
const DEFAULT_CARD_ACTION_TIMEOUT_MS = 2200

function wrapRawCard(card: Record<string, unknown>): { type: 'raw', data: Record<string, unknown> } {
  return { type: 'raw', data: card }
}

function buildDispatchPayload(draft: FeishuStoredDraft): { title?: string, text: string } {
  const cleanTitle = Array.from(
    draft.summary.title.replace(/[\p{C}<>@#/]/gu, ' ').replace(/\s+/gu, ' ').trim(),
  ).slice(0, 64).join('')
  const lines: string[] = [draft.summary.summary]
  if (draft.summary.steps.length > 0) {
    lines.push('拆解步骤：')
    draft.summary.steps.forEach((step, idx) => lines.push(`${idx + 1}. ${step}`))
  }
  if (draft.summary.imageNotes.length > 0) {
    lines.push('图片要点：')
    draft.summary.imageNotes.forEach(note => lines.push(`- ${note}`))
  }
  const normalizedLines = lines
    .join('\n')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/gu, ' ').trim())
    .filter(Boolean)
  const text = (normalizedLines.join('\n') || cleanTitle || '飞书讨论待办').slice(0, MAX_DISPATCH_TEXT).trim()
  return {
    ...(cleanTitle ? { title: cleanTitle } : {}),
    text,
  }
}

function receiptCardPresentation(receipt: DispatchReceipt): { title: string, template: string, urlLabel?: string } {
  switch (receipt.stage) {
    case 'queued':
      return { template: 'indigo', title: '🚀 已入队 · 等待 AI 领单' }
    case 'running':
      return { template: 'blue', title: '⚙️ AI 正在推进中' }
    case 'review':
      return { template: 'green', title: '✅ AI 推进完成 · 待验收', urlLabel: '查看 PR' }
    case 'failed':
      return { template: 'red', title: '⚠️ AI 执行失败' }
    case 'cancelled':
      return { template: 'grey', title: '已取消 AI 执行' }
    case 'unconfirmed':
      return { template: 'orange', title: '⏳ 建单回执待确认' }
    case 'claim_failed':
      return { template: 'orange', title: '⏳ 任务领取失败 · 等待重试' }
    case 'write_failed':
      return { template: 'red', title: '⚠️ AI 回写待办失败' }
    default:
      return { template: 'indigo', title: '🚀 已派发给 AI 推进' }
  }
}

/** Build decoupled Feishu receive and card-action handlers for runtime use and unit testing. */
export function createFeishuHandlers(deps: FeishuHandlersDeps): FeishuHandlers {
  const { client, settings, secrets, store, llm, attachments, fetchFn, logger } = deps
  const now = deps.now ?? Date.now
  const inFlight = new Set<string>()
  const imageCache = new Map<string, FeishuImageAsset[]>()

  const todoBinding = settings.todo?.binding ?? secrets.todoBinding ?? ''
  const todoEnabled = Boolean(settings.todo && todoBinding && (settings.todo.defaultScope === 'inbox' || settings.todo.sharedListId))
  const todoTargetLabel = settings.todo?.defaultScope === 'inbox'
    ? '个人收件箱'
    : (settings.todo?.sharedListTitle || '共享清单')
  const githubToken = settings.github?.token ?? secrets.githubToken ?? ''
  const githubAppId = settings.github?.appId ?? secrets.githubAppId
  const githubAppInstallationId = settings.github?.installationId ?? secrets.githubAppInstallationId
  const githubAppPrivateKey = secrets.githubAppPrivateKey
  const githubAppAuth: FeishuGitHubAppAuth | undefined = githubAppId && githubAppPrivateKey
    ? {
        appId: String(githubAppId),
        ...(githubAppInstallationId ? { installationId: String(githubAppInstallationId) } : {}),
        privateKeyPem: githubAppPrivateKey,
      }
    : undefined
  const githubEnabled = Boolean(settings.github?.repo && (githubAppAuth || githubToken))
  const dispatchEnabled = Boolean(
    settings.dispatch?.project
    && Array.isArray(settings.dispatch.allowedUsers)
    && settings.dispatch.allowedUsers.length > 0,
  )
  const imageUploadToken = settings.imageUpload?.token ?? secrets.imageUploadToken

  const cardOptions = {
    todoEnabled,
    todoTargetLabel,
    defaultTags: settings.todo?.defaultTags,
    githubEnabled,
    githubRepo: settings.github?.repo,
    dispatchEnabled,
    dispatchProject: settings.dispatch?.project,
  }

  function rememberImages(draftId: string, images: FeishuImageAsset[]): void {
    if (images.length === 0)
      return
    imageCache.set(draftId, images)
    if (imageCache.size > MAX_IMAGE_CACHE) {
      const oldest = imageCache.keys().next().value
      if (oldest)
        imageCache.delete(oldest)
    }
  }

  async function replyCard(messageId: string, card: Record<string, unknown>): Promise<void> {
    await client.im.message.reply({
      path: { message_id: messageId },
      data: {
        msg_type: 'interactive',
        content: JSON.stringify(card),
      },
    })
  }

  async function executeWrite(
    target: 'todo' | 'issue',
    draft: FeishuStoredDraft,
  ): Promise<{ toast: { type: string, content: string }, card: Record<string, unknown> }> {
    const cachedImages = imageCache.get(draft.id) ?? []
    let imageLinks: FeishuLink[] = []
    if (cachedImages.length > 0)
      imageLinks = await uploadImagesIfConfigured(settings.imageUpload, imageUploadToken, cachedImages, fetchFn)

    const summarySnippet = draft.summary.summary.length > 180
      ? `${draft.summary.summary.slice(0, 180)}…`
      : draft.summary.summary

    if (target === 'todo') {
      if (!todoEnabled)
        throw new Error('当前实例尚未启用云待办写入')
      const saved = await writeFeishuTodo(settings.profileDirectory, settings.todo!, todoBinding, draft, imageLinks)
      const mergedTags = uniqueTags(settings.todo?.defaultTags, draft.summary.suggestedTags)
      const updated = await store.update(draft.id, {
        status: 'todo_saved',
        resultUrl: saved.url,
        resultLabel: '在云待办中打开',
        errorMessage: undefined,
      }) ?? { ...draft, status: 'todo_saved' as const }
      imageCache.delete(draft.id)
      return {
        toast: { type: 'success', content: '已写入云待办' },
        card: buildResultCard(updated, 'todo_saved', {
          message: summarySnippet,
          targetLabel: todoTargetLabel,
          referenceId: saved.id.slice(0, 8),
          tags: mergedTags,
          stepCount: draft.summary.steps.length,
          url: saved.url,
          urlLabel: '在云待办中打开',
        }),
      }
    }

    if (!githubEnabled)
      throw new Error('当前实例尚未启用 GitHub Issue 写入')
    const issue = await createGitHubIssue(settings.github!, githubAppAuth ?? githubToken, draft, imageLinks, fetchFn)
    const mergedLabels = uniqueTags(settings.github?.defaultLabels, draft.summary.suggestedTags)
    const updated = await store.update(draft.id, {
      status: 'issue_created',
      resultUrl: issue.url,
      resultLabel: '查看 GitHub Issue',
      errorMessage: undefined,
    }) ?? { ...draft, status: 'issue_created' as const }
    imageCache.delete(draft.id)
    return {
      toast: { type: 'success', content: `已创建 Issue #${issue.number}` },
      card: buildResultCard(updated, 'issue_created', {
        message: summarySnippet,
        targetLabel: settings.github!.repo,
        referenceId: `#${issue.number}`,
        tags: mergedLabels,
        stepCount: draft.summary.steps.length,
        url: issue.url,
        urlLabel: '查看 GitHub Issue',
      }),
    }
  }

  return {
    async onMessage(event: FeishuReceiveEvent) {
      const msg = event.message
      if (!msg?.message_id || !msg.chat_id)
        return
      if (event.sender?.sender_type === 'app')
        return
      if (settings.allowedChats?.length && !settings.allowedChats.includes(msg.chat_id))
        return
      if (!isBotMentioned(event, deps.botOpenId))
        return

      const dedupKey = event.event_id ? `evt:${event.event_id}` : `msg:${msg.message_id}`
      if (!(await store.markSeen(dedupKey)))
        return

      const ctxData = await collectFeishuContext(client, event, {
        contextLimit: settings.contextLimit,
        maxImages: settings.maxImages,
        logger,
      })
      const summary = await summarizeFeishuContext(
        { messages: ctxData.messages, images: ctxData.images, triggerText: ctxData.triggerText },
        { llm, attachments, model: settings.model },
      )

      const timestamp = now()
      const draft: FeishuDraft = {
        id: randomUUID(),
        chatId: msg.chat_id,
        chatType: msg.chat_type ?? 'group',
        messageId: msg.message_id,
        rootId: msg.root_id || undefined,
        senderId: event.sender?.sender_id?.open_id,
        triggerText: ctxData.triggerText,
        summary,
        imageCount: ctxData.images.length,
        imageAssets: ctxData.images,
        status: 'pending',
        createdAt: timestamp,
        updatedAt: timestamp,
      }
      await store.put(draft)
      rememberImages(draft.id, ctxData.images)

      const intentMode = detectIntentMode(ctxData.triggerText)
      const senderOpenId = event.sender?.sender_id?.open_id
      const userAllowed = !settings.allowedUsers?.length || (!!senderOpenId && settings.allowedUsers.includes(senderOpenId))
      if ((intentMode === 'todo' || intentMode === 'issue') && userAllowed) {
        try {
          const result = await executeWrite(intentMode, draft)
          await replyCard(msg.message_id, result.card)
          return
        }
        catch (err) {
          const message = err instanceof Error ? err.message : '操作失败'
          logger?.warn?.(`Feishu fast-path ${intentMode} failed: ${message}`)
          const failed = await store.update(draft.id, { status: 'failed', errorMessage: message }) ?? draft
          await replyCard(msg.message_id, buildResultCard(failed, 'failed', { message }))
          return
        }
      }

      await replyCard(msg.message_id, buildPreviewCard(draft, cardOptions))
    },

    async onCardAction(event: FeishuCardActionEvent) {
      const value = event.action?.value
      const action = typeof value?.action === 'string' ? value.action : ''
      const draftId = typeof value?.draftId === 'string' ? value.draftId : ''
      if (!draftId || !['create_todo', 'create_issue', 'dispatch_plan', 'dispatch_fix', 'cancel'].includes(action))
        return { toast: { type: 'warning', content: '无效的卡片操作' } }

      const operatorId = event.operator?.open_id
      if (settings.allowedUsers?.length && (!operatorId || !settings.allowedUsers.includes(operatorId)))
        return { toast: { type: 'warning', content: '无权操作该待办卡片' } }

      await store.load()
      const draft = store.get(draftId)
      if (!draft)
        return { toast: { type: 'warning', content: '该草稿已过期，请重新 @ 机器人总结' } }
      if (draft.status !== 'pending')
        return { toast: { type: 'info', content: '该草稿已处理' } }
      if (inFlight.has(draftId))
        return { toast: { type: 'info', content: '正在处理中，请稍候' } }

      if (action === 'cancel') {
        const updated = await store.update(draftId, { status: 'cancelled' }) ?? draft
        imageCache.delete(draftId)
        return {
          toast: { type: 'info', content: '已取消' },
          card: wrapRawCard(buildResultCard(updated, 'cancelled', { message: '已取消本次待办整理，草稿已丢弃。' })),
        }
      }

      const messageId = event.context?.open_message_id

      if (action === 'dispatch_plan' || action === 'dispatch_fix') {
        if (!dispatchEnabled || !operatorId || !settings.dispatch!.allowedUsers.includes(operatorId))
          return { toast: { type: 'warning', content: '仅项目负责人可触发 AI 自动推进' } }
        const link = deps.getDispatchLink?.()
        const hello = link?.hello
        if (!link?.sendExternal || !hello)
          return { toast: { type: 'warning', content: '本机 el-bot runner 未连接，请先确认 Mac 在线并启动 runner' } }
        const project = settings.dispatch!.project
        if (!link.projects.includes(project) || !hello.projects.includes(project))
          return { toast: { type: 'warning', content: `Runner 尚未配对项目 ${project}` } }
        const dispatchAction: 'ai-plan' | 'ai-fix' = action === 'dispatch_fix' ? 'ai-fix' : 'ai-plan'
        const dispatchAgent = settings.dispatch!.defaultAgent ?? hello.agent
        const payload = buildDispatchPayload(draft)
        const request: DispatchRequest = {
          type: 'create',
          id: randomUUID(),
          project,
          action: dispatchAction,
          agent: dispatchAgent,
          ...(hello.modelProfile ? { modelProfile: hello.modelProfile } : {}),
          ...(payload.title ? { title: payload.title } : {}),
          text: payload.text,
          expiresAt: now() + DISPATCH_WINDOW,
        }
        const summarySnippet = draft.summary.summary.length > 180
          ? `${draft.summary.summary.slice(0, 180)}…`
          : draft.summary.summary
        const targetLabel = `${project} (${dispatchAction === 'ai-fix' ? '代码实现' : '只读分析'})`
        const sent = link.sendExternal(request, (receipt) => {
          if (!messageId || typeof client.im.message.patch !== 'function')
            return
          const view = receiptCardPresentation(receipt)
          const patchedCard = buildResultCard(draft, 'dispatched', {
            message: summarySnippet,
            targetLabel,
            referenceId: request.id.slice(0, 8),
            tags: [project, dispatchAction, dispatchAgent],
            stepCount: draft.summary.steps.length,
            ...(receipt.prUrl ? { url: receipt.prUrl, urlLabel: view.urlLabel ?? '查看 PR' } : {}),
            titleOverride: view.title,
            templateOverride: view.template,
          })
          void client.im.message.patch({
            path: { message_id: messageId },
            data: { content: JSON.stringify(patchedCard) },
          }).catch((err) => {
            logger?.warn?.(`Feishu dispatch card patch failed: ${err instanceof Error ? err.message : String(err)}`)
          })
        })
        if (!sent)
          return { toast: { type: 'warning', content: '派单通道暂不可用，请稍后重试' } }

        const updated = await store.update(draftId, {
          status: 'dispatched',
          dispatchId: request.id,
          dispatchProject: project,
          dispatchAction,
          dispatchAgent,
          errorMessage: undefined,
        }) ?? {
          ...draft,
          status: 'dispatched' as const,
          dispatchId: request.id,
          dispatchProject: project,
          dispatchAction,
          dispatchAgent,
        }
        imageCache.delete(draftId)
        return {
          toast: { type: 'success', content: dispatchAction === 'ai-fix' ? '已派发给 AI 实现' : '已派发给 AI 分析' },
          card: wrapRawCard(buildResultCard(updated, 'dispatched', {
            message: summarySnippet,
            targetLabel,
            referenceId: request.id.slice(0, 8),
            tags: [project, dispatchAction, dispatchAgent],
            stepCount: draft.summary.steps.length,
          })),
        }
      }

      if (action === 'create_issue' && settings.github?.allowedUsers?.length && (!operatorId || !settings.github.allowedUsers.includes(operatorId)))
        return { toast: { type: 'warning', content: '仅授权成员可创建 GitHub Issue' } }

      const target: 'todo' | 'issue' = action === 'create_todo' ? 'todo' : 'issue'
      const timeoutMs = deps.cardActionTimeoutMs ?? DEFAULT_CARD_ACTION_TIMEOUT_MS
      inFlight.add(draftId)

      const runTask = (async (): Promise<FeishuCardActionResponse> => {
        try {
          const result = await executeWrite(target, draft)
          return { toast: result.toast, card: wrapRawCard(result.card) }
        }
        catch (err) {
          const message = err instanceof Error ? err.message : '操作失败'
          logger?.warn?.(`Feishu card action ${action} failed: ${message}`)
          const failed = await store.update(draftId, { status: 'failed', errorMessage: message }) ?? draft
          return {
            toast: { type: 'error', content: message.slice(0, 60) },
            card: wrapRawCard(buildResultCard(failed, 'failed', { message })),
          }
        }
        finally {
          inFlight.delete(draftId)
        }
      })()

      let timer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      const timeoutPromise = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          resolve('timeout')
        }, timeoutMs)
      })

      const outcome = await Promise.race([runTask, timeoutPromise])
      if (timer)
        clearTimeout(timer)

      if (outcome === 'timeout' || timedOut) {
        if (messageId && typeof client.im.message.patch === 'function') {
          void runTask.then(async (finalRes) => {
            if (!finalRes.card?.data)
              return
            await client.im.message.patch!({
              path: { message_id: messageId },
              data: { content: JSON.stringify(finalRes.card.data) },
            })
          }).catch((err) => {
            logger?.warn?.(`Feishu card patch failed: ${err instanceof Error ? err.message : String(err)}`)
          })
        }
        return { toast: { type: 'info', content: '正在写入，请稍候…' } }
      }

      return outcome
    },
  }
}

/** DSH Cordis plugin connecting Feishu WSClient to DSH's configured LLM, Todo bridge, and GitHub Issues. */
export function apply(ctx: DshPluginContext, settings: FeishuSettings): void {
  if (!settings?.appId || !settings?.profileDirectory)
    throw new Error('el-bot-dsh-feishu requires appId and profileDirectory')

  let stopped = false
  let wsClient: { close?: (params?: { force?: boolean }) => void } | undefined

  const start = async () => {
    const secrets = await loadFeishuSecrets(settings.profileDirectory)
    if (!secrets.githubAppPrivateKey && settings.github?.privateKeyPath) {
      try {
        const pem = (await readFile(settings.github.privateKeyPath, 'utf8')).trim()
        if (pem)
          secrets.githubAppPrivateKey = pem
      }
      catch (err) {
        ctx.logger?.warn?.(`el-bot-dsh-feishu could not read github.privateKeyPath: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    const appSecret = settings.appSecret ?? secrets.appSecret
    if (!appSecret) {
      ctx.logger?.warn?.('el-bot-dsh-feishu disabled: missing appSecret (inline or el-bot-feishu/secrets.json)')
      return
    }
    if (stopped)
      return

    const store = createFeishuDraftStore(settings.profileDirectory)
    await store.load()

    const larkClient = new Lark.Client({
      appId: settings.appId,
      appSecret,
      domain: Lark.Domain.Feishu,
    })

    const clientAdapter = larkClient as unknown as FeishuBotClient
    let botOpenId: string | undefined
    if (typeof clientAdapter.request === 'function') {
      try {
        const botInfo = await clientAdapter.request<{ bot?: { open_id?: string } }>({
          method: 'GET',
          url: 'https://open.feishu.cn/open-apis/bot/v3/info',
        })
        if (typeof botInfo?.bot?.open_id === 'string' && botInfo.bot.open_id.trim())
          botOpenId = botInfo.bot.open_id.trim()
      }
      catch (err) {
        ctx.logger?.warn?.(`el-bot-dsh-feishu could not resolve bot open_id: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    const llm = ctx.llm ?? (ctx.get?.('llm') as FeishuLlmService | undefined)
    const attachments = ctx.get?.('attachments') as FeishuAttachmentsService | undefined
    const handlers = createFeishuHandlers({
      client: clientAdapter,
      settings,
      secrets,
      store,
      llm,
      attachments,
      getDispatchLink: () => getDispatchLink(settings.profileDirectory),
      botOpenId,
      logger: ctx.logger,
    })

    const dispatcher = new Lark.EventDispatcher({}).register({
      'im.message.receive_v1': async (data: unknown) => {
        await handlers.onMessage(data as FeishuReceiveEvent)
      },
      'card.action.trigger': async (data: unknown) => {
        return await handlers.onCardAction(data as FeishuCardActionEvent)
      },
    })

    const client = new Lark.WSClient({
      appId: settings.appId,
      appSecret,
      domain: Lark.Domain.Feishu,
      loggerLevel: Lark.LoggerLevel.warn,
    })
    wsClient = client as unknown as { close?: (params?: { force?: boolean }) => void }
    await client.start({ eventDispatcher: dispatcher })

    const todoBinding = settings.todo?.binding ?? secrets.todoBinding ?? ''
    const todoEnabled = Boolean(settings.todo && todoBinding && (settings.todo.defaultScope === 'inbox' || settings.todo.sharedListId))
    const githubAppId = settings.github?.appId ?? secrets.githubAppId
    const githubHasApp = Boolean(githubAppId && secrets.githubAppPrivateKey)
    const githubHasPat = Boolean(settings.github?.token ?? secrets.githubToken)
    const githubEnabled = Boolean(settings.github?.repo && (githubHasApp || githubHasPat))
    const githubAuthMode = githubHasApp ? 'app' : (githubHasPat ? 'pat' : 'none')
    const dispatchEnabled = Boolean(
      settings.dispatch?.project
      && Array.isArray(settings.dispatch.allowedUsers)
      && settings.dispatch.allowedUsers.length > 0,
    )
    const statusDir = feishuStateDir(settings.profileDirectory)
    await mkdir(statusDir, { recursive: true, mode: 0o700 })
    await writeFile(join(statusDir, 'status.json'), JSON.stringify({
      appId: settings.appId,
      botOpenId: botOpenId ?? null,
      wsReady: true,
      llmAvailable: Boolean(llm?.stream),
      attachmentsAvailable: Boolean(attachments?.saveImage),
      todoEnabled,
      githubEnabled,
      githubAuthMode,
      dispatchEnabled,
      dispatchProject: settings.dispatch?.project ?? null,
      startedAt: new Date().toISOString(),
    }, null, 2), { encoding: 'utf8', mode: 0o600 })

    ctx.logger?.info?.(`el-bot-dsh-feishu WSClient started for ${settings.appId}`)
  }

  ctx.effect(() => {
    void start().catch((err) => {
      const msg = err instanceof Error ? err.message : String(err)
      ctx.logger?.error?.(`el-bot-dsh-feishu failed to start: ${msg}`)
    })
    return () => {
      stopped = true
      wsClient?.close?.({ force: true })
      wsClient = undefined
    }
  }, 'el-bot-dsh-feishu')
}
