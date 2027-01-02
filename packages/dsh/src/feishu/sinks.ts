import type {
  FeishuDraft,
  FeishuGitHubAppAuth,
  FeishuGitHubConfig,
  FeishuImageAsset,
  FeishuImageUploadConfig,
  FeishuLink,
  FeishuStoredDraft,
  FeishuTodoConfig,
} from './types'
import { Buffer } from 'node:buffer'
import { createSign } from 'node:crypto'
import { request } from 'node:http'
import { join } from 'node:path'

function formatTodoText(draft: FeishuDraft | FeishuStoredDraft, imageLinks: FeishuLink[]): string {
  const sections: string[] = [draft.summary.summary]
  if (draft.summary.imageNotes.length > 0)
    sections.push(`【图片要点】\n${draft.summary.imageNotes.map(n => `- ${n}`).join('\n')}`)
  if (imageLinks.length > 0)
    sections.push(`【参考图片】\n${imageLinks.map(l => `- ${l.title}: ${l.url}`).join('\n')}`)
  else if (draft.imageCount > 0)
    sections.push(`【说明】原飞书讨论包含 ${draft.imageCount} 张图片（未配置外链图床，请回飞书原消息查看）。`)
  return sections.join('\n\n').slice(0, 3900)
}

function formatIssueMarkdown(draft: FeishuDraft | FeishuStoredDraft, imageLinks: FeishuLink[]): string {
  const sections: string[] = [draft.summary.summary]
  if (draft.summary.steps.length > 0)
    sections.push(`## 拆解步骤\n${draft.summary.steps.map(s => `- [ ] ${s}`).join('\n')}`)
  if (draft.summary.imageNotes.length > 0)
    sections.push(`## 图片要点\n${draft.summary.imageNotes.map(n => `- ${n}`).join('\n')}`)
  if (imageLinks.length > 0)
    sections.push(`## 截图 / 参考图\n${imageLinks.map(l => `![${l.title}](${l.url})`).join('\n\n')}`)
  else if (draft.imageCount > 0)
    sections.push(`> 原飞书讨论包含 ${draft.imageCount} 张图片（未配置外链图床，请回飞书原消息查看）。`)
  sections.push(`---\n_由飞书「云待办助手」整理生成（message_id: \`${draft.messageId}\`）_`)
  return sections.join('\n\n')
}

export function uniqueTags(base: string[] | undefined, extra: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of [...(base ?? []), ...extra]) {
    const tag = raw.trim()
    if (!tag || !/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,31}$/u.test(tag))
      continue
    const key = tag.toLowerCase()
    if (seen.has(key))
      continue
    seen.add(key)
    out.push(tag)
    if (out.length >= 5)
      break
  }
  return out
}

export interface TodoWriteResult {
  id: string
  url?: string
}

/** Write a draft to YunLeFun Todo via the existing `todo-inbox` Unix socket (`/record-feishu`). */
export async function writeFeishuTodo(
  profileDirectory: string,
  config: FeishuTodoConfig,
  binding: string,
  draft: FeishuDraft | FeishuStoredDraft,
  imageLinks: FeishuLink[],
): Promise<TodoWriteResult> {
  if (!binding)
    throw new Error('未配置云待办桥接 binding')
  const socketPath = config.socketPath ?? join(profileDirectory, 'el-bot-qq', 'inbox-bridge', 'write.sock')
  const scope = config.defaultScope ?? (config.sharedListId ? 'shared' : 'inbox')
  if (scope === 'shared' && !config.sharedListId)
    throw new Error('未配置目标共享清单 ID')

  const payload: Record<string, unknown> = {
    binding,
    id: draft.id,
    scope,
    ...(scope === 'shared' ? { listId: config.sharedListId } : {}),
    title: draft.summary.title.replace(/\p{C}/gu, ' ').trim().slice(0, 140),
    text: formatTodoText(draft, imageLinks),
    ...(draft.summary.steps.length > 0 ? { steps: draft.summary.steps.slice(0, 10) } : {}),
    ...(imageLinks.length > 0 ? { links: imageLinks.slice(0, 5) } : {}),
  }
  const tags = uniqueTags(config.defaultTags, draft.summary.suggestedTags)
  if (tags.length > 0)
    payload.tags = tags

  const result = await new Promise<{ status: number, id?: string }>((resolve, reject) => {
    const req = request({
      socketPath,
      method: 'POST',
      path: '/record-feishu',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    }, (res) => {
      let body = ''
      res.on('data', chunk => body += chunk)
      res.on('end', () => {
        const headerId = typeof res.headers['x-task-id'] === 'string' ? res.headers['x-task-id'] : undefined
        let parsedId = headerId
        if (!parsedId && body) {
          try {
            const data = JSON.parse(body) as { id?: string }
            if (typeof data.id === 'string')
              parsedId = data.id
          }
          catch {
            // ignore
          }
        }
        resolve({ status: res.statusCode ?? 0, id: parsedId })
      })
    })
    req.on('error', reject)
    req.end(JSON.stringify(payload))
  })

  if (result.status !== 201 || !result.id)
    throw new Error(`写入云待办失败（HTTP ${result.status}）`)

  let url: string | undefined
  if (config.webOrigin && /^https:\/\//i.test(config.webOrigin)) {
    const origin = config.webOrigin.replace(/\/+$/, '')
    url = scope === 'shared'
      ? `${origin}/?scope=shared&listId=${encodeURIComponent(config.sharedListId!)}&taskId=${encodeURIComponent(result.id)}`
      : `${origin}/?scope=personal&taskId=${encodeURIComponent(result.id)}`
  }
  return { id: result.id, url }
}

export interface GitHubIssueResult {
  number: number
  url: string
}

/** Sign a short-lived RS256 JWT for GitHub App authentication using only `node:crypto`. */
export function createGitHubAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const cleanAppId = appId.trim()
  const cleanPem = privateKeyPem.trim()
  if (!cleanAppId || !cleanPem)
    throw new Error('GitHub App appId and privateKeyPem are required')
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({
    iat: nowSec - 60,
    exp: nowSec + 540,
    iss: cleanAppId,
  })).toString('base64url')
  const unsigned = `${header}.${payload}`
  const signer = createSign('RSA-SHA256')
  signer.update(unsigned)
  signer.end()
  const signature = signer.sign(cleanPem, 'base64url')
  return `${unsigned}.${signature}`
}

/** Mint a short-lived GitHub App installation token scoped strictly to `issues: write` on the target repository. */
export async function mintGitHubInstallationToken(
  auth: FeishuGitHubAppAuth,
  repo: string,
  apiOrigin = 'https://api.github.com',
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error('无效的 GitHub 仓库名')
  const cleanOrigin = apiOrigin.replace(/\/+$/, '')
  const jwt = createGitHubAppJwt(auth.appId, auth.privateKeyPem)
  const baseHeaders = {
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${jwt}`,
    'User-Agent': 'el-bot-feishu',
    'X-GitHub-Api-Version': '2022-11-28',
  }

  let installationId = auth.installationId?.trim()
  if (!installationId) {
    const installRes = await fetchFn(`${cleanOrigin}/repos/${repo}/installation`, {
      method: 'GET',
      headers: baseHeaders,
      signal: AbortSignal.timeout(15_000),
    })
    if (!installRes.ok)
      throw new Error(`查询 GitHub App 安装信息失败（HTTP ${installRes.status}）`)
    const installData = await installRes.json() as { id?: number | string }
    if (typeof installData.id === 'number' && Number.isSafeInteger(installData.id))
      installationId = String(installData.id)
    else if (typeof installData.id === 'string' && /^\d+$/.test(installData.id))
      installationId = installData.id
    else
      throw new TypeError('GitHub App 安装信息缺少有效 ID')
  }

  const repoName = repo.split('/')[1]!
  const tokenRes = await fetchFn(`${cleanOrigin}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: {
      ...baseHeaders,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      repositories: [repoName],
      permissions: { issues: 'write' },
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!tokenRes.ok)
    throw new Error(`签发 GitHub App 安装令牌失败（HTTP ${tokenRes.status}）`)
  const tokenData = await tokenRes.json() as { token?: string }
  if (typeof tokenData.token !== 'string' || !tokenData.token.trim())
    throw new TypeError('GitHub App 返回缺少安装令牌')
  return tokenData.token
}

/** Create a GitHub Issue on the configured repository using either a fine-grained PAT or a GitHub App installation token. */
export async function createGitHubIssue(
  config: FeishuGitHubConfig,
  auth: string | FeishuGitHubAppAuth,
  draft: FeishuDraft | FeishuStoredDraft,
  imageLinks: FeishuLink[],
  fetchFn: typeof fetch = fetch,
): Promise<GitHubIssueResult> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(config.repo))
    throw new Error('无效的 GitHub 仓库名')
  const apiOrigin = (config.apiOrigin ?? 'https://api.github.com').replace(/\/+$/, '')
  const token = typeof auth === 'string'
    ? auth.trim()
    : await mintGitHubInstallationToken(auth, config.repo, apiOrigin, fetchFn)
  if (!token)
    throw new Error('未配置 GitHub Token 或 GitHub App 凭据')
  const labels = uniqueTags(config.defaultLabels, draft.summary.suggestedTags)

  const response = await fetchFn(`${apiOrigin}/repos/${config.repo}/issues`, {
    method: 'POST',
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'el-bot-feishu',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({
      title: draft.summary.title.slice(0, 140),
      body: formatIssueMarkdown(draft, imageLinks),
      ...(labels.length > 0 ? { labels } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok)
    throw new Error(`创建 GitHub Issue 失败（HTTP ${response.status}）`)
  const data = await response.json() as { number?: number, html_url?: string }
  if (typeof data.number !== 'number' || typeof data.html_url !== 'string')
    throw new TypeError('GitHub 返回缺少 Issue 链接')
  return { number: data.number, url: data.html_url }
}

/** Upload captured Feishu images to an optional HTTPS image host/webhook; returns [] when unconfigured. */
export async function uploadImagesIfConfigured(
  config: FeishuImageUploadConfig | undefined,
  token: string | undefined,
  images: FeishuImageAsset[],
  fetchFn: typeof fetch = fetch,
): Promise<FeishuLink[]> {
  if (!config?.endpointUrl || !/^https:\/\//i.test(config.endpointUrl) || images.length === 0)
    return []
  const links: FeishuLink[] = []
  for (let i = 0; i < images.length; i++) {
    const img = images[i]!
    try {
      const response = await fetchFn(config.endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          filename: `feishu-${img.imageKey}`,
          mimeType: img.mimeType,
          dataBase64: Buffer.from(img.bytes).toString('base64'),
        }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok)
        continue
      const data = await response.json() as { url?: string }
      if (typeof data.url === 'string' && /^https:\/\//i.test(data.url))
        links.push({ url: data.url, title: `群图片 ${i + 1}` })
    }
    catch {
      // Skip failed uploads so task/issue creation still succeeds.
    }
  }
  return links
}
