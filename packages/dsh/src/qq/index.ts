import type { Gateway, GroupImageMessage, QQContext, QQSettings } from './contracts'
import type { DeploymentJobs } from './deployment'
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { registerDispatchLink, unregisterDispatchLink } from '../dispatch-registry'
import { DOWNSTREAM_COMMANDS, registerBuiltinQQCommands } from '../qq-commands/builtins'
import { QQCommandRegistry } from '../qq-commands/registry'
import { QQCommandRouter } from '../qq-commands/router'
import { profileDirectory } from '../service'
import { QQCreate } from './create'
import { QQDeployment, serveQQDeployment } from './deployment'
import { QQDispatch } from './dispatch'
import { createDispatchResolver } from './dispatch-intent'
import { openDispatchLink } from './dispatch-link'
import { DispatchNotifier } from './dispatch-notify'
import { QQDispatchDraftTool } from './dispatch-tool'
import { protectGateway } from './gateway'
import { QQGroupHandoff } from './group-handoff'
import { DEFAULT_GROUP_IMAGE_CACHE, groupImageCacheOptions, QQGroupImageCache } from './group-image-cache'
import { QQGroupImageCacheControl } from './group-image-cache-control'
import { isQuote, QQGroupImages } from './group-images'
import { QQGroupDirectory } from './groups'
import { QQMemberImpressionTool } from './impression-tool'
import { QQMemberImpressions } from './impressions'
import { manualRoutes } from './manual-http'
import { manualRuntime } from './manual-runtime'
import { buildHelpMenu, buildUnknownCommandCard } from './menu'
import { QQConversationMetadataStore } from './metadata'
import { NativeQQChat } from './native-chat'
import { QQPolicy } from './policy'
import { QQProjectQA } from './project-qa'
import { QQProjectQATool } from './project-qa-tool'
import { fetchYunLeFunAppMetadata, openReleaseNotifier } from './release-notify'
import { ScheduleControl } from './schedule'
import { ownerScheduleResolver } from './schedule-activation'
import { scheduleRoutes } from './schedule-http'
import { ScheduleError } from './schedule-types'
import { QQStateStore } from './store'
import { QQTranscript } from './transcript'

export * from '../qq-commands'
export type { QQContext, QQEvents, QQGroupImageCacheSettings, QQManager, QQSettings } from './contracts'
export { protectGateway } from './gateway'
export type { GroupHandoffButton, GroupHandoffCard, GroupHandoffDecision, GroupHandoffIntent, QuoteTextLookup } from './group-handoff'
export { eligibleTextQuoteKey, groupHandoffButton, QQGroupHandoff, textQuoteKey } from './group-handoff'
export { QQMemberImpressions } from './impressions'
export { ManualControl } from './manual'
export { manualRoutes } from './manual-http'
export { manualRuntime } from './manual-runtime'
export { GROUP_CHAT_PROMPT, GROUP_QA_MAX_TOKENS, GROUP_QA_PROMPT_ADDENDUM, MAX_OUTPUT_TOKENS, QQPolicy } from './policy'
export type { GroupProjectQAContext, ProjectQABindButton, ProjectQABindCard, ProjectQAConfig, ProjectQAGroupIntent, ProjectQAOptions } from './project-qa'
export { PROJECT_QA_BUTTON_PREFIX, projectQAButton, QQProjectQA } from './project-qa'
export type { CodeExcerpt, DocChunk, DocSearchHit, ProjectQAMode, ProjectQAProjectConfig, ProjectRepoSnapshot, ProjectSyncStatus } from './project-qa-repo'
export { ProjectQARepoStore, redactSensitiveText, searchDocs, tokenizeBilingual, validateGitRef, validateProjectRepoUrl } from './project-qa-repo'
export { QQProjectQATool } from './project-qa-tool'
export type { FormattedReleaseNotification, ReleaseMessageFormat, ReleaseProductMetadata } from './release-notify'
export {
  DEFAULT_RELEASE_PLATFORMS,
  fetchYunLeFunAppMetadata,
  formatReleaseNotification,
  formatReleaseNotificationMarkdown,
  formatReleasePayload,
  loadReleaseNotifyConfig,
  openReleaseNotifier,
  QQReleaseNotifier,
  RELEASE_PLATFORMS,
  releaseNotifyButton,
  serveReleaseBridge,
  validateReleaseEvent,
} from './release-notify'
export { ScheduleControl } from './schedule'
export { ownerScheduleResolver } from './schedule-activation'
export { scheduleRoutes } from './schedule-http'
export { QQStateStore } from './store'
export { QQTranscript } from './transcript'
export const name = 'el-bot-qq'
export const inject = ['qqWorkspaceGrouping', 'tools', 'loader', 'webServer', 'connection', 'sessionController', 'llm']

export async function apply(ctx: QQContext, settings: QQSettings) {
  const profile = profileDirectory(settings.profileDirectory)
  const directory = join(profile, 'el-bot-qq')
  const require = createRequire(join(profile, 'package.json'))
  if (!['0.2.1-rc.5', '0.2.2-rc.1'].includes(require(require.resolve('@deepseek-ai/dsh/package.json')).version))
    throw new Error('QQ integration requires DSH 0.2.1-rc.5 or 0.2.2-rc.1')
  const manifest = require.resolve('@tencent-connect/dsh-qqbot/package.json')
  if (require(manifest).version !== '0.5.5')
    throw new Error('QQ integration requires dsh-qqbot 0.5.5')
  const pluginRequire = createRequire(manifest)
  // The SDK exports only its ESM entry, not package.json or a require condition.
  const sdkCandidate = (pluginRequire.resolve.paths('@tencent-connect/qqbot-nodejs') ?? [])
    .map(root => join(root, '@tencent-connect/qqbot-nodejs/package.json'))
    .find(path => existsSync(path))
  if (!sdkCandidate)
    throw new Error('The official QQ SDK is not installed')
  const sdkManifest = realpathSync(sdkCandidate)
  if (require(sdkManifest).version !== '1.0.5')
    throw new Error('QQ integration requires qqbot-nodejs 1.0.5')
  if (typeof ctx.tools.guard !== 'function')
    throw new TypeError('The DSH host cannot enforce monotonic tool guards')
  const groupDirectory = join(homedir(), '.dsh-qqbot/workspaces', settings.appId, 'groups')
  const policy = new QQPolicy(settings, new QQStateStore(join(directory, 'state.json')), groupDirectory)
  const commands = new QQCommandRegistry({ catalog: DOWNSTREAM_COMMANDS })
  const metadata = new QQConversationMetadataStore(settings.appId, join(directory, 'conversations.json'), join(homedir(), '.dsh-qqbot/model-prefs.json'), (scope, peer) => policy.allowed(scope, peer))
  let cacheOptions: ReturnType<typeof groupImageCacheOptions>
  try {
    cacheOptions = groupImageCacheOptions(settings.groupImageCache)
  }
  catch (error) {
    ctx.logger?.warn?.(`QQ group image cache disabled: ${(error as Error).message}`)
    cacheOptions = { ...DEFAULT_GROUP_IMAGE_CACHE, enabled: false }
  }
  const groupImageCache = new QQGroupImageCache(join(directory, 'group-image-cache'), cacheOptions)
  const cacheControl = new QQGroupImageCacheControl(join(directory, 'group-image-cache-settings.json'), policy.appId, policy.owner, groupImageCache)
  await cacheControl.load(() => ctx.logger?.warn?.('QQ group image cache overrides could not be loaded'))
  const groupImages = new QQGroupImages(
    join(directory, 'group-images.json'),
    policy.appId,
    policy.owner,
    ctx,
    Date.now,
    async group => metadata.groupName(group) ?? (await metadata.groupProfile(group)).name,
    groupImageCache,
    cacheControl,
  )
  await groupImages.load()
  ctx.effect(() => groupImageCache.start(() => ctx.logger?.warn?.('QQ group image cache cleanup failed')), 'el-bot.qq-group-image-cache')
  policy.groupImages = groupImages
  const disposeGroupImages = commands.command('group-images')
    .description('在主人私聊管理群读图权限与缓存，查看私聊读图结果。')
    .usage('list | probe | pending | allow 群ID 成员ID [group|private] | confirm 确认码 | revoke 群ID 成员ID | quote-others 群ID on|off | result | cache [show|set 参数 值]')
    .action(args => groupImages.commandReply(args))
    .dispose
  let restarting = false
  const builtinCommandDisposers = registerBuiltinQQCommands(commands, {
    helpReply: query => buildHelpMenu({
      registry: commands,
      dispatch: () => policy.dispatch?.menuSummary(),
      hasRestart: true,
      query,
    }),
    restart: async (force, reply) => {
      const exit = ctx.get('appExit')
      const supervised = process.env.DSH_RESTART_SUPERVISED === '1' || existsSync('/.dockerenv')
      if (typeof exit !== 'function' || !supervised) {
        await reply('当前运行方式不支持自重启，请在服务器执行 docker compose restart el-bot-dsh。')
        return
      }
      if (restarting) {
        await reply('已经在重启中，请稍候。')
        return
      }
      let running = 0
      try {
        const { items } = await ctx.sessionController.list({}, AbortSignal.timeout(5000))
        running = items.filter(item => item.running === true).length
      }
      catch {
        await reply('无法确认运行中的任务，重启已取消。请稍后重试。')
        return
      }
      if (running > 0 && !force) {
        await reply(`当前还有 ${running} 个任务在运行。发送 /restart force 确认中断并重启。`)
        return
      }
      restarting = true
      await reply(running > 0
        ? `正在中断 ${running} 个任务并重启，约 10–30 秒后恢复。`
        : '正在重启，约 10–30 秒后恢复。')
      setTimeout(exit as (code: number) => void, 750, 0)
    },
  })
  const creator = new QQCreate(join(directory, 'shortcuts.json'), policy.appId, policy.owner, commands, cacheControl)
  await creator.load(() => ctx.logger?.warn?.('QQ owner shortcuts could not be loaded'))
  policy.creator = creator
  const disposeCreate = commands.command('create')
    .description('在主人私聊起草快捷指令和群图缓存设置，确认后生效。')
    .usage('create [status|list|exit|remove 指令]')
    .action((args, { message }) => message.senderIsBot || isQuote(message) ? '请直接发送 /create。' : creator.command(args))
    .dispose
  const disposeShortcuts = commands.command('shortcuts')
    .description('查看并快捷调用主人自定义指令')
    .usage('shortcuts')
    .action((args, { message }) => message.senderIsBot || isQuote(message) || args.length
      ? '请直接发送 /shortcuts。'
      : creator.command(['list']))
    .dispose
  let releaseNotifier: Awaited<ReturnType<typeof openReleaseNotifier>>
  let projectQARef: QQProjectQA | undefined
  let groupsRef: QQGroupDirectory | undefined
  let metadataRef: QQConversationMetadataStore | undefined
  const disposeReleases = commands.command('releases')
    .alias('release')
    .description('查看或管理产品发版群通知')
    .usage('status | groups | pending | confirm 确认码 | cancel 确认码 | bind <product> <group_openid> [显示名] | unbind <product> <group_openid> | flush [product] | preview <product> | test <product> [group_openid]')
    .scope('c2c')
    .permission('owner')
    .action(async (args, { message }) => {
      const sub = (args[0] ?? 'status').toLowerCase()
      if (sub === 'groups') {
        if (!groupsRef)
          return '群目录暂不可用。'
        const list = await groupsRef.list()
        if (!list.length)
          return '暂无已记录的 QQ 群。'
        const lines = list.map((group) => {
          const name = group.source.name ?? `QQ 群 ${group.id.slice(-6)}`
          const proactive = group.source.bot?.allowProactive === true
            ? '允许主动发送'
            : group.source.bot?.allowProactive === false
              ? '未开启主动发送'
              : '待回执核验'
          return `- ${name}\n  ID：${group.id}（${proactive}）`
        })
        return ['已记录的 QQ 群：', ...lines].join('\n')
      }
      if (!releaseNotifier)
        return '发版通知尚未启用。请在私有 profile 的 el-bot-qq/release-notify.json 中配置产品与目标群（可先发送 /releases groups 查看群 OpenID）。'
      if (sub === 'pending')
        return releaseNotifier.notifier.pendingReply()
      if ((sub === 'confirm' || sub === 'cancel') && args[1]) {
        if (message.senderIsBot || isQuote(message))
          return '请直接私聊发送确认指令。'
        const decision = await releaseNotifier.notifier.resolvePending(sub, args[1])
        return decision.text
      }
      if (sub === 'bind' || sub === 'unbind') {
        if (message.senderIsBot || isQuote(message))
          return '请直接私聊发送绑定指令。'
        const [, product, groupOpenid, ...rest] = args
        if (!product || !groupOpenid)
          return sub === 'bind' ? '用法：/releases bind <product> <group_openid> [显示名]' : '用法：/releases unbind <product> <group_openid>'
        return releaseNotifier.notifier.directBind(sub, product, groupOpenid, rest.join(' ').trim() || undefined)
      }
      if (sub === 'status') {
        const names = new Map<string, string>()
        if (groupsRef && metadataRef) {
          for (const candidate of groupsRef.candidates()) {
            const name = candidate.name ?? metadataRef.groupName(candidate.id)
            if (name)
              names.set(candidate.id, name)
          }
        }
        return releaseNotifier.notifier.statusSummary(names)
      }
      if (sub === 'flush') {
        const product = args[1]
        const { flushed, skipped } = await releaseNotifier.notifier.flushNow(product)
        return flushed || skipped
          ? `已触发 ${flushed} 个批次投递${skipped ? `（跳过 ${skipped} 个进行中批次）` : ''}。`
          : product ? `产品「${product}」当前无待发送批次。` : '当前无待发送批次。'
      }
      if (sub === 'preview') {
        const product = args[1]
        if (!product)
          return '用法：/releases preview <product>'
        return releaseNotifier.notifier.previewReply(product)
      }
      if (sub === 'test') {
        if (message.senderIsBot || isQuote(message))
          return '请直接私聊发送测试指令。'
        const product = args[1]
        if (!product)
          return '用法：/releases test <product> [group_openid]'
        return releaseNotifier.notifier.sendTestNotification(product, args[2])
      }
      return '用法：/releases status | groups | pending | confirm 确认码 | cancel 确认码 | bind | unbind | flush [product] | preview <product> | test <product> [group_openid]'
    })
    .dispose
  const disposeProjectQA = commands.command('qa')
    .alias('project-qa')
    .description('管理群聊项目答疑（只读文档与源码仓库）')
    .usage('status | projects | groups | add <标识> <HTTPS仓库> [ref] [显示名] | remove <标识> | mode <标识> <docs|hybrid|code> | alias <标识> <别名|clear> | desc <标识> <简介|clear> | bind <项目> <群OpenID> | unbind <项目> <群OpenID> | sync [项目] | pending | confirm <码> | cancel <码> | test <群OpenID> <问题>')
    .scope('c2c')
    .permission('owner')
    .action(async (args, { message }) => {
      if (!projectQARef)
        return '项目答疑尚未就绪。'
      return projectQARef.commandReply(args, { mutatingAllowed: !message.senderIsBot && !isQuote(message) })
    })
    .dispose
  ctx.effect(() => () => {
    disposeProjectQA()
    disposeReleases()
    disposeShortcuts()
    disposeCreate()
    disposeGroupImages()
    for (const dispose of builtinCommandDisposers)
      dispose()
  }, 'el-bot.qq-commands')
  ctx.provide('qqCommands', commands)
  let manualRef: { passiveOnline: () => boolean } | undefined
  const commandRouter = new QQCommandRouter(commands, {
    owner: policy.owner,
    isPaused: () => Boolean(policy.deployment?.paused) || policy.paused('c2c', policy.owner),
    isOnline: () => manualRef?.passiveOnline() ?? true,
    onError: (command, error) => ctx.logger?.error?.(`QQ command /${command} failed: ${error instanceof Error ? error.message : 'unknown error'}`),
    markdown: settings.commandMarkdown !== false,
    shortcut: name => creator.shortcut(name),
    unknownReply: name => buildUnknownCommandCard(name, () => policy.dispatch?.menuSummary()),
  })
  policy.command = ctx => commandRouter.handle(ctx)
  policy.groupImageCommand = async (ctx, args) => commandRouter.sendReply(ctx, await groupImages.commandReply(args))
  policy.createReply = async (ctx, args) => commandRouter.sendReply(ctx, await creator.command(args))
  await metadata.load()
  const groups = new QQGroupDirectory(settings.appId, join(directory, 'groups.json'), join(homedir(), '.dsh-qqbot/model-prefs.json'), policy, metadata)
  groupsRef = groups
  metadataRef = metadata
  await groups.load()
  policy.observeGroup = message => groups.observe(message)
  groups.isArchived = id => (ctx.get('workspaceRegistry') as { archivedSessionIds: readonly string[] } | undefined)?.archivedSessionIds.includes(id) ?? false
  policy.beforeSession = (scope, peer) => groups.beforeOpen(scope, peer)
  ctx.provide('qqGroupDirectory', groups)
  const loadModule = (path: string) => ctx.loader?.internal
    ? ctx.loader.internal.import(path, ctx.baseUrl ?? pathToFileURL(join(profile, 'cordis.yml')).href, {})
    : import(path)
  if (groupImages.enabled) {
    try {
      const [messages, replyCache] = await Promise.all([
        loadModule(pathToFileURL(pluginRequire.resolve('@deepseek-ai/dsh-llm')).href) as Promise<{
          createUserMessage?: (input: GroupImageMessage) => unknown
        }>,
        loadModule(pathToFileURL(join(dirname(manifest), 'lib/transport/msgid-cache.js')).href) as Promise<{
          cacheMsgId?: (scope: 'group', group: string, messageId: string) => void
        }>,
      ])
      const { createUserMessage } = messages
      const { cacheMsgId } = replyCache
      if (typeof createUserMessage !== 'function' || typeof cacheMsgId !== 'function')
        throw new TypeError('Missing DSH message factory or QQ passive reply cache')
      policy.groupImageTransport = {
        createMessage: createUserMessage,
        rememberReply: (group, messageId) => cacheMsgId('group', group, messageId),
      }
    }
    catch { ctx.logger?.warn?.('QQ group vision context is unavailable: DSH message factory or QQ passive reply cache not found') }
  }
  const history = await loadModule(pathToFileURL(join(dirname(manifest), 'lib/features/history-store.js')).href) as {
    getHistoryStore: () => { clear: (key: string) => void }
    historyGroupKey: (appId: string, groupId: string) => string
  }
  groups.clearHistory = peer => history.getHistoryStore().clear(history.historyGroupKey(settings.appId, peer))
  ctx.effect(() => () => groups.close(), 'el-bot.qq-group-directory')
  policy.observeMetadata = message => metadata.observe(message)
  ctx.provide('qqConversationMetadata', metadata)
  ctx.effect(() => () => metadata.close(), 'el-bot.qq-conversation-metadata')
  const transcript = new QQTranscript(join(directory, 'qq-transcript'), peer => policy.allowed('group', peer))
  await transcript.load()
  transcript.isArchived = id => groups.isArchived?.(id) ?? false
  const impressions = new QQMemberImpressions(join(directory, 'member-impressions.json'))
  await impressions.load()
  ctx.effect(() => () => impressions.close(), 'el-bot.qq-member-impressions')
  policy.captureInbound = (message, quoteKeys, textQuoteKey) => transcript.inbound(message, quoteKeys, textQuoteKey)
  policy.lookupQuotedGroupImage = (...args) => transcript.quotedImage(...args)
  policy.afterSession = (record, anchor) => record.scope === 'group' ? transcript.bind(record.peerId, record.sessionId, anchor) : Promise.resolve()
  const manual = manualRuntime(ctx, policy, profile, undefined, async (target, text, handoff, send) => {
    const peer = target.targetId
    const current = await groups.currentSession(peer)
    if (current && !transcript.isArchived(current))
      await transcript.bind(peer, current)
    return transcript.send(peer, text, handoff, send, Boolean(target.msgId))
  })
  manualRef = manual
  ctx.provide('qqNativeChat', new NativeQQChat(transcript, manual.controller, groups, policy, impressions))
  const impressionTool = new QQMemberImpressionTool(impressions, transcript, groups, policy)
  ctx.effect(() => impressionTool.register(ctx.tools), 'el-bot.qq-member-impression-tool')
  ctx.effect(() => () => transcript.close(), 'el-bot.qq-transcript')
  await manual.controller.initialize()
  ctx.effect(() => manualRoutes(ctx, manual.controller), 'el-bot.qq-manual-http')
  ctx.effect(() => () => manual.controller.close(), 'el-bot.qq-manual-control')
  const timezone = settings.timezone ?? 'Asia/Shanghai'
  try {
    const formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone })
    formatter.format(0)
  }
  catch {
    throw new Error('QQ scheduled messages require a valid IANA timezone')
  }
  let deployment: QQDeployment | undefined
  const schedule = new ScheduleControl(join(directory, 'scheduled.json'), {
    online: () => manual.controller.online,
    targets: () => manual.controller.targets(),
    model: (target) => {
      const route = policy.effectiveModel('group', target.peerId)
      if (route?.provider && route.model)
        return route
      if (settings.summary?.provider && settings.summary.model) {
        return {
          provider: settings.summary.provider,
          model: settings.summary.model,
          ...(settings.summary.reasoningEffort ? { reasoningEffort: settings.summary.reasoningEffort } : {}),
        }
      }
    },
    recent: (target, since, until, maxMessages) => transcript.recent(target.peerId, since, until, maxMessages),
    send: async (target, text) => {
      if (!await policy.manualQuota('group', target.peerId)) {
        throw new ScheduleError(429, 'rate_limited')
      }
      await transcript.bind(target.peerId, target.sessionId)
      const response = await manual.sendProactive({ scope: 'group', targetId: target.peerId }, text)
      return typeof response === 'object' && response ? response as { id?: string } : {}
    },
  }, {
    timezone,
    paused: () => deployment?.paused ?? false,
    llm: ctx.llm,
    ...(settings.summary?.maxTokens ? { summaryMaxTokens: settings.summary.maxTokens } : {}),
    ...(settings.summary?.timeoutMs ? { summaryTimeoutMs: settings.summary.timeoutMs } : {}),
  })
  if (process.env.DSH_RESTART_SUPERVISED === '1' && process.platform !== 'win32') {
    const active = new Set<object>()
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'running')
        active.add(agent)
      else
        active.delete(agent)
    }, { global: true, prepend: true })
    deployment = new QQDeployment(
      ctx.sessionController,
      () => active.size > 0 || schedule.active || manual.active() || !!policy.dispatch?.busy || Boolean(policy.groupHandoff?.busy) || Boolean(releaseNotifier?.notifier.active) || Boolean(policy.projectQA?.active),
      undefined,
      Date.now,
      () => ctx.get('jobs') as DeploymentJobs | undefined,
    )
    policy.deployment = deployment
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const close = await serveQQDeployment(join(directory, 'deploy.sock'), deployment)
    ctx.effect(() => close, 'el-bot.qq-deployment')
  }
  await schedule.initialize()
  ctx.effect(() => scheduleRoutes(ctx, schedule), 'el-bot.qq-schedule-http')
  ctx.effect(() => () => schedule.close(), 'el-bot.qq-schedule-control')
  try {
    releaseNotifier = await openReleaseNotifier(directory, policy.appId, policy.owner, {
      online: () => manual.controller.online,
      isDeploymentPaused: () => Boolean(policy.deployment?.paused),
      isGroupTakeoverPaused: groupOpenid => policy.paused('group', groupOpenid),
      canChatGroup: groupOpenid => groups.canChat(groupOpenid),
      reserveGroupQuota: groupOpenid => policy.manualQuota('group', groupOpenid),
      sendGroup: async (groupOpenid, text) => {
        let sessionId = await groups.currentSession(groupOpenid)
        if (!sessionId || transcript.isArchived(sessionId))
          sessionId = await groups.open(groupOpenid)
        await transcript.bind(groupOpenid, sessionId)
        return manual.sendProactive({ scope: 'group', targetId: groupOpenid }, text)
      },
      sendGroupMarkdown: async (groupOpenid, markdown) => {
        let sessionId = await groups.currentSession(groupOpenid)
        if (!sessionId || transcript.isArchived(sessionId))
          sessionId = await groups.open(groupOpenid)
        await transcript.bind(groupOpenid, sessionId)
        return manual.sendProactive({ scope: 'group', targetId: groupOpenid }, markdown, { markdown: true })
      },
      sendOwner: text => manual.sendProactive({ scope: 'c2c', targetId: policy.owner }, text),
      resolveGroupName: groupOpenid => metadata.groupName(groupOpenid),
      lookupGroupName: async groupOpenid => metadata.groupName(groupOpenid) ?? (await metadata.groupProfile(groupOpenid)).name,
      lookupProductMetadata: product => fetchYunLeFunAppMetadata(product),
      onWarn: message => ctx.logger?.warn?.(message),
    }, timezone)
  }
  catch (error) {
    ctx.logger?.warn?.(`QQ release notifications disabled: ${error instanceof Error ? error.message : 'invalid configuration'}`)
  }
  if (releaseNotifier) {
    policy.releaseNotify = releaseNotifier.notifier
    const activeReleaseNotifier = releaseNotifier
    ctx.effect(() => () => activeReleaseNotifier.close(), 'el-bot.qq-release-notify')
  }
  const projectQA = new QQProjectQA({
    file: join(directory, 'project-qa.json'),
    reposDir: join(directory, 'project-qa-repos'),
    appId: policy.appId,
    owner: policy.owner,
    llm: ctx.llm,
    resolveModel: (group) => {
      const route = policy.effectiveModel('group', group)
      if (route?.provider && route.model)
        return route
      if (settings.summary?.provider && settings.summary.model) {
        return {
          provider: settings.summary.provider,
          model: settings.summary.model,
          ...(settings.summary.reasoningEffort ? { reasoningEffort: settings.summary.reasoningEffort } : {}),
        }
      }
      return undefined
    },
    lookupQuotedText: (...args) => transcript.quotedText(...args),
    reserveCodeQuota: group => policy.reserveProjectQACodeQuota(group),
    listGroups: () => groups.list(),
    resolveGroupName: groupOpenid => metadata.groupName(groupOpenid),
    lookupGroupName: async groupOpenid => metadata.groupName(groupOpenid) ?? (await metadata.groupProfile(groupOpenid)).name,
    isDeploymentPaused: () => Boolean(policy.deployment?.paused),
    onWarn: message => ctx.logger?.warn?.(message),
  })
  await projectQA.load().catch((error) => {
    ctx.logger?.warn?.(`QQ project QA disabled: ${error instanceof Error ? error.message : 'invalid configuration'}`)
  })
  projectQA.start()
  projectQARef = projectQA
  policy.projectQA = projectQA
  const projectQATool = new QQProjectQATool(projectQA, groups, policy)
  ctx.effect(() => projectQATool.register(ctx.tools), 'el-bot.qq-project-qa-tool')
  ctx.effect(() => () => projectQA.close(), 'el-bot.qq-project-qa')
  const channel = await openDispatchLink(directory, policy.appId, policy.owner).catch(() => {
    ctx.logger?.warn?.('QQ runner disabled: check the private dispatch configuration and socket')
  })
  if (channel) {
    registerDispatchLink(profile, channel.link)
    const notifier = new DispatchNotifier({
      file: join(directory, 'dispatch-notifications.json'),
      appId: policy.appId,
      owner: policy.owner,
      config: channel.link.notifications ?? { proactiveOwner: false, directTodo: false, monthlyLimit: 60 },
      timezone,
      bridge: {
        online: () => manual.controller.online,
        passiveOnline: () => manual.passiveOnline(),
        isDeploymentPaused: () => Boolean(policy.deployment?.paused),
        isTakeoverPaused: () => policy.paused('c2c', policy.owner),
        reserveQuota: () => policy.manualQuota('c2c', policy.owner),
        sendProactive: text => manual.sendProactive({ scope: 'c2c', targetId: policy.owner }, text),
        ...(settings.commandMarkdown !== false
          ? { sendProactiveCard: card => manual.sendProactiveCard({ scope: 'c2c', targetId: policy.owner }, card) }
          : {}),
        onWarn: message => ctx.logger?.warn?.(message),
      },
    })
    await notifier.load()
    const resolver = ctx.llm ? createDispatchResolver(ctx.llm, () => policy.effectiveModel('c2c', policy.owner)) : undefined
    const dispatch = new QQDispatch(channel.link, Date.now, resolver, notifier)
    policy.dispatch = dispatch
    if (channel.link.inbox) {
      const groupHandoff = new QQGroupHandoff({
        appId: policy.appId,
        owner: policy.owner,
        enabled: () => Boolean(channel.link.inbox),
        lookupQuotedText: (...args) => transcript.quotedText(...args),
        saveFeedback: (feedback, source) => dispatch.saveFeedback(feedback, source),
        resolveGroupName: groupOpenid => metadata.groupName(groupOpenid),
        lookupGroupName: async groupOpenid => metadata.groupName(groupOpenid) ?? (await metadata.groupProfile(groupOpenid)).name,
        onWarn: message => ctx.logger?.warn?.(message),
      })
      policy.groupHandoff = groupHandoff
      dispatch.attachGroupHandoff(groupHandoff)
    }
    const unregister = dispatch.register(commands)
    const dispatchTool = new QQDispatchDraftTool(dispatch, policy)
    const unregisterTool = dispatchTool.register(ctx.tools)
    policy.dispatchReply = async (context, result) => {
      if (!policy.deployment?.paused)
        await commandRouter.sendReply(context, result)
    }
    policy.dispatchReplyStrict = async (context, result) => policy.deployment?.paused ? false : commandRouter.sendReplyStrict(context, result)
    policy.dispatchPassiveReply = async (context, text) => policy.deployment?.paused ? false : commandRouter.sendStrict(context, text)
    if (settings.commandMarkdown !== false) {
      policy.dispatchPassiveCard = async (context, card) => policy.deployment?.paused ? false : commandRouter.sendCardStrict(context, card)
    }
    ctx.effect(() => () => {
      unregisterDispatchLink(profile, channel.link)
      notifier.close()
      policy.groupHandoff?.clear()
      dispatch.clear()
      channel.close()
      unregisterTool()
      unregister()
    }, 'el-bot.qq-dispatch')
  }
  // Resolve through the same Loader realm as the official entry and cloud health adapter.
  const entry = pathToFileURL(join(dirname(sdkManifest), 'dist/index.js')).href
  const loaded = await (ctx.loader?.internal
    ? ctx.loader.internal.import(entry, ctx.baseUrl ?? pathToFileURL(join(profile, 'cordis.yml')).href, {})
    : import(entry)) as { QQBot: { prototype: Gateway } }
  const rawListeners: (() => void)[] = []
  const bound = new WeakSet<Gateway>()
  const restore = protectGateway(loaded.QQBot.prototype, policy, (bot) => {
    if (!bound.has(bot)) {
      bound.add(bot)
      const listener: import('./contracts').InteractionHandler = (context) => {
        const event = context as { eventType?: string, data?: unknown }
        if (event.eventType)
          groups.event(event.eventType, event.data)
      }
      bot.on('rawEvent', listener)
      rawListeners.push(() => {
        bot.off('rawEvent', listener)
      })
    }
    if (bot.api) {
      const api = bot.api
      metadata.bind(async path => bot.apiClient && api.getToken
        ? bot.apiClient.request(await api.getToken(), 'GET', path, undefined, { timeoutMs: 4000 })
        : api.get(path))
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, 'runtime.json')
    writeFileSync(`${path}.tmp`, `${JSON.stringify({
      mode: 'chat-only',
      groupMode: 'open',
      ownerPinned: true,
      manualEnabled: true,
      scheduledEnabled: true,
      ownerRemindersEnabled: true,
      groupImagesEnabled: groupImages.enabled,
      groupImageCache: { ...groupImageCache.settings, enabled: groupImages.caching },
      commandsEnabled: true,
      dispatchEnabled: !!policy.dispatch,
      dispatchInboxEnabled: !!channel?.link.inbox,
      groupHandoffEnabled: Boolean(policy.groupHandoff),
      dispatchClassifierEnabled: !!policy.dispatch && !!ctx.llm?.stream,
      dispatchProactiveOwner: Boolean(channel?.link.notifications?.proactiveOwner),
      dispatchDirectTodoNotices: Boolean(channel?.link.notifications?.directTodo),
      releaseNotifyEnabled: Boolean(releaseNotifier),
      projectQAEnabled: Boolean(policy.projectQA && !policy.projectQA.isBroken),
      commandMarkdown: settings.commandMarkdown !== false,
      commandCount: commands.all().length + DOWNSTREAM_COMMANDS.length,
      middlewareInstalled: true,
      toolGuardInstalled: true,
      pid: process.pid,
      updatedAt: Date.now(),
    })}\n`, { mode: 0o600 })
    renameSync(`${path}.tmp`, path)
  }, manual.hooks)
  ctx.effect(() => () => {
    for (const remove of rawListeners) remove()
    restore()
  }, 'el-bot.qq-gateway')
  const unguard = ctx.tools.guard(policy.guard)
  ctx.effect(() => unguard, 'el-bot.qq-tools')
  let detach: (() => void) | undefined
  let qqManager: import('./contracts').QQManager | undefined
  const stop = ctx.qqWorkspaceGrouping.watchManager((manager) => {
    qqManager = manager
    groups.manager = manager
    detach = policy.attach(manager)
  })
  ctx.effect(() => () => {
    qqManager = undefined
    stop()
    detach?.()
  }, 'el-bot.qq-admission')
  ctx.on('schedule/resolve-agent', ownerScheduleResolver(() => qqManager, policy))
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => policy.prompt(context.agent, await next()), { prepend: true })
  ctx.on('agent/pre-step', async (payload, next) => (deployment?.frozen ? { kind: 'reject' } : policy.preStep(payload)) ?? await next(), { global: true, prepend: true })
  ctx.on('agent/request', async (payload, next) => policy.request(payload, await next()), { global: true, prepend: true })
  ctx.provide('qqRuntime', { mode: 'chat-only', groupMode: 'open' })
}
