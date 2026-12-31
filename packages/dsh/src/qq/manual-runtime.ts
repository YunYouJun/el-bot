import type { Gateway, QQContext, QQInlineKeyboard, Target } from './contracts'
import type { ExactOutboundPayload } from './gateway'
import type { ManualTarget } from './manual-types'
import type { QQPolicy } from './policy'
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parsePeer } from '../qq-workspaces/grouping'
import { ManualControl } from './manual'
import { ManualError } from './manual-types'

/** A private capability connects owner-confirmed sends to the existing live SDK. */
export function manualRuntime(ctx: QQContext, policy: QQPolicy, profile: string, preferencesFile = join(homedir(), '.dsh-qqbot/model-prefs.json'), captureSend?: <T>(target: Target, text: string, manual: boolean, send: () => Promise<T>) => Promise<T>) {
  const capability = new AsyncLocalStorage<string>()
  const scheduled = new AsyncLocalStorage<string>()
  const pending = new Map<string, Set<Promise<unknown>>>()
  const streams = new Map<string, Set<{ cancel: () => void }>>()
  let transport: ((target: Target, payload: ExactOutboundPayload, options?: { markdown?: boolean }) => Promise<unknown>) | undefined
  let disconnected = false
  const id = (target: Target) => policy.targetId(target.scope, target.targetId)
  const controller: ManualControl = new ManualControl(join(profile, 'el-bot-qq/manual.json'), {
    targets: async () => {
      let preferences: { sessionIds?: Record<string, unknown> }
      try {
        preferences = JSON.parse(await readFile(preferencesFile, 'utf8'))
      }
      catch { throw new ManualError(503, 'unavailable') }
      const { items } = await ctx.sessionController.list({}, AbortSignal.timeout(5000))
      return Object.entries(preferences.sessionIds ?? {}).flatMap(([key, sessionId]): ManualTarget[] => {
        const peer = parsePeer(key, policy.appId)
        if (!peer || !policy.allowed(peer.scope, peer.peerId) || typeof sessionId !== 'string' || !sessionId)
          return []
        if ((ctx.get?.('workspaceRegistry') as { archivedSessionIds: readonly string[] } | undefined)?.archivedSessionIds.includes(sessionId))
          return []
        const values = items.find(row => row.sessionId === sessionId)?.projections?.values
        const projected = values?.title
        const detail = projected && typeof projected === 'object' ? projected as Record<string, unknown> : {}
        const title = [projected, detail.title, detail.value, detail.manual, detail.generated].find(value => typeof value === 'string' && value.trim())
        const handle = policy.targetId(peer.scope, peer.peerId)
        return [{ id: handle, ...peer, sessionId, title: typeof title === 'string' ? title.slice(0, 160) : peer.scope === 'c2c' ? '主人私聊' : `QQ 群 · ${handle.slice(0, 8)}` }]
      })
    },
    drain: async (target) => {
      for (const stream of streams.get(target.id) ?? [])
        stream.cancel()
      streams.delete(target.id)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          (async () => {
            await policy.drain(target.scope, target.peerId)
            await Promise.allSettled([...(pending.get(target.id) ?? [])])
          })(),
          new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('drain timeout')), 10_000) }),
        ])
      }
      finally { clearTimeout(timer) }
    },
    quota: target => policy.manualQuota(target.scope, target.peerId),
    reserveReply: (target, msgId) => policy.manualReply(target.scope, target.peerId, msgId),
    send: async (target, text, _mode, msgId) => {
      if (policy.deployment?.paused || !transport || !policy.allowed(target.scope, target.peerId) || !controller.paused(target.id))
        throw new ManualError(503, 'unavailable')
      return capability.run(target.id, () => transport!({ scope: target.scope, targetId: target.peerId, msgId }, text))
    },
  })
  policy.manual = controller

  const hooks = {
    offline() {
      controller.online = false
      disconnected = true
      transport = undefined
      for (const entries of streams.values()) {
        for (const stream of entries)
          stream.cancel()
      }
      streams.clear()
    },
    bind(bot: Gateway, exact: (target: Target, payload: ExactOutboundPayload, options?: { markdown?: boolean }) => unknown) {
      const api = bot.messageApi
      if (!api || typeof bot.openStream !== 'function')
        throw new Error('The QQ SDK lacks manual handoff boundaries')
      disconnected = false
      transport = (target, payload, options) => Promise.resolve(exact(target, payload, options))
      for (const name of ['sendRaw', 'sendMessage', 'sendProactiveMessage', 'sendC2CStreamMessage']) {
        const original = api[name]
        if (typeof original !== 'function')
          throw new TypeError('The QQ SDK lacks a guarded sending boundary')
        api[name] = (...args: unknown[]) => {
          const stream = name === 'sendC2CStreamMessage'
          const body = (stream ? args[2] : name === 'sendRaw' ? args[3] : args[4]) as { msg_id?: string, msgId?: string, event_id?: string } | undefined
          const target: Target = {
            scope: stream ? 'c2c' : String(args[0]),
            targetId: String(args[1]),
            msgId: body?.msg_id ?? body?.msgId,
            eventId: body?.event_id,
          }
          if (capability.getStore() !== id(target))
            policy.assertAutomatic(target)
          const rawBody = name === 'sendRaw'
            ? args[3] as { content?: unknown, markdown?: { content?: unknown } } | undefined
            : undefined
          const text = name === 'sendRaw'
            ? (typeof rawBody?.content === 'string' ? rawBody.content : rawBody?.markdown?.content)
            : args[2]
          const send = () => original.apply(api, args)
          const scheduledSend = scheduled.getStore() === id(target)
          const task = Promise.resolve().then(() => target.scope === 'group' && typeof text === 'string' && captureSend
            ? captureSend(target, text, !scheduledSend && capability.getStore() === id(target), send)
            : send())
          const entries = pending.get(id(target)) ?? new Set<Promise<unknown>>()
          entries.add(task)
          pending.set(id(target), entries)
          return task.finally(() => {
            entries.delete(task)
            if (!entries.size)
              pending.delete(id(target))
          })
        }
      }
      bot.on('ready', () => {
        disconnected = false
        controller.online = true
      })
      bot.on('resumed', () => {
        disconnected = false
        controller.online = true
      })
      bot.on('disconnected', () => {
        disconnected = true
        controller.online = false
      })
    },
    stream(target: Target, stream: { cancel: () => void }) {
      policy.assertAutomatic(target)
      const key = id(target)
      const entries = streams.get(key) ?? new Set<{ cancel: () => void }>()
      entries.add(stream)
      streams.set(key, entries)
      const release = () => {
        entries.delete(stream)
        if (!entries.size && streams.get(key) === entries)
          streams.delete(key)
      }
      const cancel = stream.cancel.bind(stream)
      stream.cancel = () => {
        release()
        cancel()
      }
      const completed = stream as { complete?: () => Promise<unknown> }
      if (completed.complete) {
        const complete = completed.complete.bind(stream)
        completed.complete = async () => {
          try {
            return await complete()
          }
          finally { release() }
        }
      }
    },
  }
  return {
    active: () => pending.size > 0 || streams.size > 0,
    passiveOnline: () => !disconnected,
    controller,
    hooks,
    async sendProactive(target: Target, text: string, options?: { markdown?: boolean }) {
      if (policy.deployment?.paused || !transport || !controller.online || !policy.allowed(target.scope, target.targetId))
        throw new ManualError(503, 'unavailable')
      const targetId = id(target)
      if (controller.paused(targetId))
        throw new ManualError(409, 'manual_active')
      return scheduled.run(targetId, () => capability.run(targetId, () => transport!({ scope: target.scope, targetId: target.targetId }, text, options)))
    },
    async sendProactiveCard(target: Target, card: { markdown: string, keyboard?: QQInlineKeyboard }) {
      if (target.scope !== 'c2c' || target.targetId !== policy.owner)
        throw new ManualError(403, 'forbidden')
      if (policy.deployment?.paused || !transport || !controller.online || !policy.allowed(target.scope, target.targetId))
        throw new ManualError(503, 'unavailable')
      const targetId = id(target)
      if (controller.paused(targetId))
        throw new ManualError(409, 'manual_active')
      return scheduled.run(targetId, () => capability.run(targetId, () => transport!({ scope: target.scope, targetId: target.targetId }, {
        msgType: 2,
        markdown: { content: card.markdown },
        ...(card.keyboard ? { keyboard: card.keyboard } : {}),
      })))
    },
  }
}
