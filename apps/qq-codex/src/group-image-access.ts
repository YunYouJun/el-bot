import type { QQGroupMention } from 'qq-sdk/official'
import type { GroupImageBindings, RemoteConfig, RemoteState } from './types'
import { randomBytes } from 'node:crypto'
import { isRecord } from 'qq-sdk/official'
import { pages } from './text'

const PROBE_TTL = 5 * 60 * 1000
export const MAX_MANAGED_GROUPS = 20
const usage = '群聊读图：/group-images list [页码] 查看权限，/group-images probe 查找会话，/group-images allow 群OpenID 成员OpenID 登记，/group-images revoke 群OpenID 撤销。'

export function isGroupOpenId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
}

export function isGroupImageBindings(value: unknown): value is GroupImageBindings {
  return isRecord(value) && isGroupOpenId(value.ownerOpenId) && isRecord(value.members)
    && Object.entries(value.members).every(([id, member]) => isGroupOpenId(id) && isGroupOpenId(member))
}

/** Discovery is temporary and read-only; only the verified private owner can change grants. */
export class GroupImageAccess {
  private probe?: {
    owner: string
    code: string
    expiresAt: number
    candidate?: { group: string, member: string }
    ambiguous?: boolean
  }

  constructor(private config: RemoteConfig, private state: RemoteState) {}

  private bound(binding: GroupImageBindings | undefined): Record<string, string> | undefined {
    return binding && binding.ownerOpenId === this.state.owner ? binding.members : undefined
  }

  hasGroup(group: string): boolean {
    const members = this.bound(this.config.groupImages)
    if (members && Object.hasOwn(members, group))
      return true
    const managed = this.bound(this.state.groupImageBindings)
    return !!managed && Object.hasOwn(managed, group)
  }

  allows(group: string, member: string): boolean {
    const members = this.bound(this.config.groupImages)
    if (members && Object.hasOwn(members, group))
      return members[group] === member
    const managed = this.bound(this.state.groupImageBindings)
    return !!managed && Object.hasOwn(managed, group) && managed[group] === member
  }

  private activeProbe() {
    if (this.probe && (this.probe.owner !== this.state.owner || Date.now() >= this.probe.expiresAt))
      this.probe = undefined
    return this.probe
  }

  capture(message: QQGroupMention, text: string): boolean {
    if (!text.startsWith('/group-images '))
      return false
    const probe = this.activeProbe()
    const group = message.group_openid
    const member = message.author.member_openid
    if (probe && text === `/group-images capture ${probe.code}` && !message.images.length && isGroupOpenId(group) && isGroupOpenId(member)) {
      if (!probe.candidate)
        probe.candidate = { group, member }
      else if (probe.candidate.group !== group || probe.candidate.member !== member)
        probe.ambiguous = true
    }
    // No group command can disclose candidate IDs or change a grant.
    return true
  }

  command(owner: string, [action = 'list', ...args]: string[]): { text: string, changed?: boolean } {
    if (!this.state.owner || owner !== this.state.owner)
      return { text: '请先在私聊绑定主人。' }
    const config = this.bound(this.config.groupImages)
    const managed = this.bound(this.state.groupImageBindings)
    if (action === 'list' && args.length <= 1) {
      const lines = [
        ...Object.entries(config ?? {}).map(([id, member]) => `${id} → ${member}（本机配置）`),
        ...Object.entries(managed ?? {}).filter(([id]) => !config || !Object.hasOwn(config, id)).map(([id, member]) => `${id} → ${member}（私聊登记）`),
      ]
      if (!lines.length)
        return { text: `还没有登记群聊读图权限。\n${usage}` }
      const entries = pages(lines.join('\n'))
      const page = Number(args[0] ?? 1)
      return { text: Number.isInteger(page) && entries[page - 1] ? `群聊读图权限 ${page}/${entries.length}\n${entries[page - 1]}` : `页码无效，共 ${entries.length} 页。` }
    }
    if (action === 'probe' && !args.length) {
      const code = randomBytes(12).toString('hex')
      this.probe = { owner, code, expiresAt: Date.now() + PROBE_TTL }
      return { text: `请在可信的目标群 @ 本机器人，并在同一条消息中发送：\n/group-images capture ${code}\n5 分钟内回私聊发送 /group-images pending 核对。群里不会回复，采集不会授权。` }
    }
    if (action === 'pending' && !args.length) {
      const probe = this.activeProbe()
      if (probe?.ambiguous)
        return { text: '发现多个发送者或群使用了同一个码。请重新发起采集，并核对发起身份。' }
      const candidate = probe?.candidate
      return { text: candidate
        ? `候选群 OpenID：${candidate.group}\n候选成员 OpenID：${candidate.member}\n确认来自你本人在目标群发送的消息后，在私聊登记：\n/group-images allow ${candidate.group} ${candidate.member}`
        : '没有可核对的群会话。请先发送 /group-images probe，再到目标群按提示操作。' }
    }
    if (action === 'cancel' && !args.length) {
      this.probe = undefined
      return { text: '已结束群会话采集。' }
    }
    const [group, member] = args
    if (action === 'allow' && args.length === 2 && isGroupOpenId(group) && isGroupOpenId(member)) {
      const probe = this.activeProbe()
      if (probe && (probe.ambiguous || !probe.candidate || probe.candidate.group !== group || probe.candidate.member !== member))
        return { text: '登记与本次采集不一致。请重新采集；如果已有可信的 OpenID，请先 /group-images cancel。' }
      if (config && Object.hasOwn(config, group))
        return { text: '该群由本机配置管理；请在本机修改后重启。' }
      if (managed && Object.hasOwn(managed, group))
        return { text: managed[group] === member ? '该群已登记。' : '该群已登记其他成员身份，请先核对并撤销旧登记。' }
      if (Object.keys(managed ?? {}).length >= MAX_MANAGED_GROUPS)
        return { text: `最多登记 ${MAX_MANAGED_GROUPS} 个群，请先撤销不使用的群。` }
      this.state.groupImageBindings = { ownerOpenId: owner, members: { ...managed, [group]: member } }
      this.probe = undefined
      return { text: '群聊读图权限已登记。现在可在该群 @ 机器人并附图。', changed: true }
    }
    if (action === 'revoke' && args.length === 1 && isGroupOpenId(group)) {
      if (config && Object.hasOwn(config, group))
        return { text: '该群由本机配置管理；请在本机移除后重启。' }
      if (!managed || !Object.hasOwn(managed, group))
        return { text: '未找到该群的私聊登记。' }
      delete managed[group]
      return { text: '已撤销该群读图权限，新消息不会再触发读图。', changed: true }
    }
    return { text: usage }
  }
}
