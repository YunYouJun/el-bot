import type { ToolRuntime } from './contracts'
import type { GroupCandidate, QQGroupDirectory } from './groups'
import type { QQPolicy } from './policy'
import type { QQProjectQA } from './project-qa'
import type { ProjectQAMode } from './project-qa-repo'

const OPERATIONS = [
  'status',
  'list_groups',
  'add_project',
  'update_project',
  'remove_project',
  'bind_group',
  'unbind_group',
  'sync',
  'test',
] as const
type Operation = typeof OPERATIONS[number]

const ALLOWED_KEYS = new Set([
  'operation',
  'project',
  'projects',
  'repository',
  'ref',
  'displayName',
  'aliases',
  'description',
  'mode',
  'group',
  'question',
])
const MODES: ProjectQAMode[] = ['docs', 'hybrid', 'code']
const GROUP_ID_RE = /^[\w-]{1,128}$/u

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error(`${field} must be a non-empty string of at most ${max} characters`)
  return value.trim()
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined)
    return undefined
  if (typeof value !== 'string' || value.length > max)
    throw new Error(`${field} must be a string of at most ${max} characters`)
  return value.trim()
}

function optionalStringArray(value: unknown, field: string, maxItems: number): string[] | undefined {
  if (value === undefined)
    return undefined
  if (!Array.isArray(value) || value.length > maxItems || !value.every(item => typeof item === 'string'))
    throw new Error(`${field} must be an array of at most ${maxItems} strings`)
  return value.map(item => item.trim()).filter(Boolean)
}

/** Owner-private tool for managing read-only QQ group project Q&A bindings via natural language. */
export class QQProjectQATool {
  constructor(
    private readonly qa: QQProjectQA,
    private readonly groups: QQGroupDirectory,
    private readonly policy: QQPolicy,
  ) {}

  register(tools: ToolRuntime): () => void {
    if (!tools.register)
      return () => {}
    return tools.register({
      name: 'qq_project_qa',
      description: 'Manage read-only QQ group project Q&A repositories and per-group multi-project bindings. Only the authenticated owner private chat may use this; group chats are chat-only.',
      parameters: {
        type: 'object',
        properties: {
          operation: {
            type: 'string',
            enum: [...OPERATIONS],
            description: 'status, list_groups, add_project, update_project, remove_project, bind_group, unbind_group, sync, or test',
          },
          project: { type: 'string', description: 'Project ID or alias' },
          projects: { type: 'array', items: { type: 'string' }, description: 'Project IDs/aliases for bind_group or unbind_group' },
          repository: { type: 'string', description: 'HTTPS Git repository URL for add_project' },
          ref: { type: 'string', description: 'Optional branch, tag, or commit ref (default HEAD)' },
          displayName: { type: 'string', description: 'Optional Chinese/display name for add_project' },
          aliases: { type: 'array', items: { type: 'string' }, description: 'Optional aliases for add_project/update_project' },
          description: { type: 'string', description: 'Optional short project description for add_project/update_project' },
          mode: { type: 'string', enum: MODES, description: 'docs (docs only), hybrid (tiered docs/code), or code (docs + code)' },
          group: { type: 'string', description: 'Target QQ group name or group OpenID' },
          question: { type: 'string', description: 'Sample question for test operation' },
        },
        required: ['operation'],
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

  private resolveGroup(query: string): GroupCandidate {
    const candidates = this.groups.candidates()
    const exactId = candidates.find(group => group.id === query)
    if (exactId)
      return exactId
    const normalized = query.toLocaleLowerCase()
    const exact = candidates.filter(group => group.name?.toLocaleLowerCase() === normalized)
    if (exact.length === 1)
      return exact[0]!
    if (exact.length > 1)
      throw new Error(`Group name is ambiguous: ${exact.map(group => `${group.name} (${group.id})`).join(', ')}`)
    const partial = candidates.filter(group => group.name?.toLocaleLowerCase().includes(normalized))
    if (partial.length === 1)
      return partial[0]!
    if (GROUP_ID_RE.test(query))
      return { id: query, membership: 'unknown' }
    const names = candidates.slice(0, 10).map(group => group.name ? `${group.name} (${group.id})` : group.id)
    throw new Error(`Group "${query}" was not found. Available groups: ${names.join(', ') || 'none'}`)
  }

  private projectList(value: Record<string, unknown>): string[] {
    const list = optionalStringArray(value.projects, 'projects', 8)
    const single = optionalText(value.project, 'project', 64)
    const merged = [...new Set([...(list ?? []), ...(single ? [single] : [])])]
    if (!merged.length)
      throw new Error('Provide project or projects')
    return merged
  }

  async execute(agent: object | undefined, args: unknown) {
    if (!this.policy.isOwnerDirect(agent))
      throw new Error('Only the authenticated QQ owner private chat may manage project Q&A. Group chats are chat-only.')
    if (this.policy.deployment?.paused || this.policy.paused('c2c', this.policy.owner))
      throw new Error('QQ project Q&A management is unavailable while paused or deploying.')
    if (this.qa.isBroken)
      throw new Error('QQ project Q&A configuration is corrupted and cannot be modified automatically.')
    if (!isObject(args))
      throw new TypeError('Arguments must be an object')
    for (const key of Object.keys(args)) {
      if (!ALLOWED_KEYS.has(key))
        throw new Error(`Unknown project Q&A argument: ${key}`)
    }
    const operation = args.operation as Operation
    if (!OPERATIONS.includes(operation))
      throw new Error(`operation must be one of ${OPERATIONS.join(', ')}`)

    if (operation === 'status')
      return this.qa.statusData()

    if (operation === 'list_groups') {
      const list = await this.groups.list()
      return {
        ok: true,
        groups: list.map(group => ({
          id: group.id,
          ...(group.source.name ? { name: group.source.name } : {}),
          membership: group.membership,
          boundProjects: this.qa.groupProjects(group.id),
        })),
      }
    }

    if (operation === 'add_project') {
      const mode = optionalText(args.mode, 'mode', 16)
      if (mode !== undefined && !MODES.includes(mode as ProjectQAMode))
        throw new Error('mode must be docs, hybrid, or code')
      return this.qa.addOrUpdateProject({
        project: requiredText(args.project, 'project', 64),
        repository: requiredText(args.repository, 'repository', 2048),
        ref: optionalText(args.ref, 'ref', 200),
        displayName: optionalText(args.displayName, 'displayName', 64),
        aliases: optionalStringArray(args.aliases, 'aliases', 16),
        description: optionalText(args.description, 'description', 240),
        mode: mode as ProjectQAMode | undefined,
      })
    }

    if (operation === 'update_project') {
      const mode = optionalText(args.mode, 'mode', 16)
      if (mode !== undefined && !MODES.includes(mode as ProjectQAMode))
        throw new Error('mode must be docs, hybrid, or code')
      return this.qa.updateProject({
        project: requiredText(args.project, 'project', 64),
        mode: mode as ProjectQAMode | undefined,
        ...(args.aliases !== undefined ? { aliases: optionalStringArray(args.aliases, 'aliases', 16) ?? [] } : {}),
        ...(args.description !== undefined ? { description: optionalText(args.description, 'description', 240) ?? '' } : {}),
      })
    }

    if (operation === 'remove_project')
      return this.qa.removeProject(requiredText(args.project, 'project', 64))

    if (operation === 'bind_group') {
      const group = this.resolveGroup(requiredText(args.group, 'group', 160))
      return this.qa.bindProjects(this.projectList(args), group.id)
    }

    if (operation === 'unbind_group') {
      const group = this.resolveGroup(requiredText(args.group, 'group', 160))
      return this.qa.unbindProjects(this.projectList(args), group.id)
    }

    if (operation === 'sync')
      return this.qa.syncProjects(optionalText(args.project, 'project', 64))

    const group = this.resolveGroup(requiredText(args.group, 'group', 160))
    return this.qa.testGroupQuestion(group.id, requiredText(args.question, 'question', 1000))
  }
}
