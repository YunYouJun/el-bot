import type { Command } from 'commander'
import type { DaemonConfig, DaemonPaths, DaemonRuntimeInfo, IngressAdapter, TaskStatus } from './types'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, chmod, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import {
  collectEffectiveSmartsheetTargets,
  inspectSmartsheetSchema,
  upsertProjectSmartsheetBinding,
  WecomSmartsheetAdapter,
} from './adapters/smartsheet'
import { TapdIngressAdapter } from './adapters/tapd'
import { WecomIngressAdapter } from './adapters/wecom'
import {
  collectConfigSecrets,
  createDefaultDaemonConfig,
  ensureAuthToken,
  mergeEnvWithFile,
  readDaemonConfig,
  readRuntimeInfo,
  removeRuntimeInfo,
  resolveDaemonPaths,
  writeDaemonConfig,
  writeRuntimeInfo,
} from './config'
import { isWorkItemHandedOff, listCraftHubProjects, readCraftHubHandedOffKeys, syncProjectsWithCraftHub } from './craft-hub'
import { DaemonEventBus } from './events'
import { LocalCliExecutor } from './local-executor'
import { PaseoCliClient } from './paseo'
import { DaemonEngine } from './pipeline'
import { redactError, redactSensitiveText } from './redact'
import { startDaemonControlServer } from './server'
import { CompositeExecutor, formatSshHostTarget, SshCliExecutor } from './ssh-executor'
import { TaskStore } from './store'

const execFileAsync = promisify(execFile)

async function persistRoutingWithoutSecrets(configPath: string, nextConfig: DaemonConfig): Promise<void> {
  try {
    const raw = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>
    const updated = { ...raw, routing: nextConfig.routing }
    const tmp = `${configPath}.${randomBytes(6).toString('hex')}.tmp`
    await writeFile(tmp, `${JSON.stringify(updated, null, 2)}\n`, { mode: 0o600 })
    await chmod(tmp, 0o600)
    await rename(tmp, configPath)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeDaemonConfig(configPath, nextConfig)
      return
    }
    throw error
  }
}

function printOutput(json: boolean | undefined, payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload, null, json ? undefined : 2)}\n`)
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  }
  catch {
    return false
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0)
    return false
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export async function acquireLock(lockFile: string): Promise<() => Promise<void>> {
  await mkdir(dirname(lockFile), { recursive: true, mode: 0o700 })
  let handle
  try {
    handle = await open(lockFile, 'wx', 0o600)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const raw = (await readFile(lockFile, 'utf8').catch(() => '')).trim()
      if (/^\d+$/.test(raw) && !isPidAlive(Number(raw))) {
        await unlink(lockFile).catch(() => {})
        handle = await open(lockFile, 'wx', 0o600).catch(() => {
          throw new Error(`Daemon is already locked: ${lockFile}. Stop the running instance first.`)
        })
      }
      else {
        throw new Error(`Daemon is already locked: ${lockFile}. Stop the running instance first.`)
      }
    }
    else {
      throw new Error(`Daemon is already locked: ${lockFile}. Stop the running instance first.`)
    }
  }
  await handle.writeFile(String(process.pid))
  await handle.close()
  return async () => {
    await unlink(lockFile).catch(() => {})
  }
}

async function loadConfigWithEnv(paths: DaemonPaths): Promise<{ config: DaemonConfig, env: NodeJS.ProcessEnv }> {
  const env = await mergeEnvWithFile(paths.envFile)
  const config = await readDaemonConfig(paths.config, env)
  return { config, env }
}

async function resolveActivePort(paths: DaemonPaths, portOverride?: number): Promise<number> {
  if (portOverride !== undefined && portOverride > 0)
    return portOverride
  const runtime = await readRuntimeInfo(paths.runtimeFile)
  if (runtime)
    return runtime.port
  const { config } = await loadConfigWithEnv(paths)
  return config.server.port
}

async function daemonApiRequest(
  paths: DaemonPaths,
  path: string,
  init: RequestInit = {},
  portOverride?: number,
): Promise<unknown> {
  const port = await resolveActivePort(paths, portOverride)
  const token = (await readFile(paths.tokenFile, 'utf8')).trim()
  const url = `http://127.0.0.1:${port}${path}`
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(8000),
  })
  const data = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }))
  if (!response.ok || (typeof data === 'object' && data !== null && 'ok' in data && !data.ok)) {
    const errMsg = typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : `HTTP ${response.status}`
    throw new Error(errMsg)
  }
  return data
}

async function initializeIfMissing(paths: DaemonPaths, discoverPaseo: boolean): Promise<{ created: boolean, projectsImported: number }> {
  await ensureAuthToken(paths.tokenFile)
  if (await fileExists(paths.config))
    return { created: false, projectsImported: 0 }
  let projects: DaemonConfig['routing']['projects'] = []
  if (discoverPaseo) {
    const paseo = new PaseoCliClient({ executable: 'paseo' })
    const list = await paseo.listProjects().catch(() => [])
    projects = list.map(project => ({
      name: project.name,
      path: project.path,
      paseoProjectId: project.projectId,
    }))
  }
  await writeDaemonConfig(paths.config, createDefaultDaemonConfig(projects), { overwrite: false })
  return { created: true, projectsImported: projects.length }
}

async function probeRunningDaemon(paths: DaemonPaths): Promise<{ runtime: DaemonRuntimeInfo, health: Record<string, unknown> } | undefined> {
  const runtime = await readRuntimeInfo(paths.runtimeFile)
  if (!runtime)
    return undefined
  try {
    const health = await daemonApiRequest(paths, '/api/v1/health', {}, runtime.port) as Record<string, unknown>
    return { runtime, health }
  }
  catch {
    return undefined
  }
}

async function startDaemonInBackground(
  paths: DaemonPaths,
  options: { uiEnabled: boolean, port: number },
): Promise<{ runtime: DaemonRuntimeInfo, health: Record<string, unknown> }> {
  await mkdir(dirname(paths.logFile), { recursive: true, mode: 0o700 })
  const logHandle = await open(paths.logFile, 'a', 0o600)
  const args = [
    ...process.execArgv,
    process.argv[1],
    'daemon',
    'start',
    '--config',
    paths.config,
    '--credentials',
    paths.envFile,
    '--db',
    paths.db,
    '--token-file',
    paths.tokenFile,
    '--port',
    String(options.port),
  ]
  if (options.uiEnabled)
    args.push('--ui')
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logHandle.fd, logHandle.fd],
  })
  child.unref()
  await logHandle.close()

  for (let i = 0; i < 60; i++) {
    await delay(100)
    const active = await probeRunningDaemon(paths)
    if (active)
      return active
  }
  throw new Error('Background daemon did not become healthy in time; inspect daemon.log')
}

async function stopDaemonAndWait(paths: DaemonPaths): Promise<void> {
  const active = await probeRunningDaemon(paths)
  if (!active)
    return
  await daemonApiRequest(paths, '/api/v1/daemon/shutdown', { method: 'POST' }, active.runtime.port).catch(() => {})
  for (let i = 0; i < 40; i++) {
    await delay(100)
    if (!(await probeRunningDaemon(paths)))
      return
  }
}

function openUrlInBrowser(url: string): void {
  const command = process.platform === 'darwin'
    ? 'open'
    : process.platform === 'win32'
      ? 'cmd'
      : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.unref()
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&apos;')
}

export function buildLaunchdPlist(
  paths: DaemonPaths,
  options: { nodePath?: string, entryPath?: string, homeDir?: string } = {},
): string {
  const nodePath = options.nodePath ?? process.execPath
  const entry = options.entryPath ?? process.argv[1]
  const homeDir = options.homeDir ?? homedir()
  const pathEntries = [
    dirname(nodePath),
    join(homeDir, '.local', 'bin'),
    join(homeDir, '.opencode', 'bin'),
    join(homeDir, '.npm-global', 'bin'),
    join(homeDir, 'Library', 'pnpm'),
    join(homeDir, 'Library', 'pnpm', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ]
  const uniquePath = [...new Set(pathEntries.filter(Boolean))].join(':')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>fun.elbot.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodePath)}</string>
    <string>${escapeXml(entry)}</string>
    <string>daemon</string>
    <string>start</string>
    <string>--config</string>
    <string>${escapeXml(paths.config)}</string>
    <string>--credentials</string>
    <string>${escapeXml(paths.envFile)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${escapeXml(homeDir)}</string>
    <key>PATH</key>
    <string>${escapeXml(uniquePath)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${escapeXml(paths.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(paths.logFile)}</string>
</dict>
</plist>
`
}

/** Register the headless-first local daemon CLI (`el-bot daemon`). */
export function registerDaemonCommand(program: Command): Command {
  program
    .description('无头优先的本地守护进程：企微/QQ 本地接入 → 分诊与审批 → Paseo worktree 派发')
    .option('-c, --config <path>', 'daemon JSON 配置文件（默认 ~/.el-bot/daemon/config.json）')
    .option('--credentials <path>', '私有环境变量凭据文件（默认 ~/.el-bot/daemon/.env）')
    .option('--db <path>', 'SQLite 任务数据库路径（默认 ~/.el-bot/daemon/daemon.db）')
    .option('--token-file <path>', '本地 API 鉴权 Token 文件（默认 ~/.el-bot/daemon/auth.token）')
    .showHelpAfterError()

  const pathsOf = (cmd: Command) => {
    const opts = cmd.optsWithGlobals<{ config?: string, credentials?: string, db?: string, tokenFile?: string }>()
    return resolveDaemonPaths({
      config: opts.config,
      envFile: opts.credentials,
      db: opts.db,
      tokenFile: opts.tokenFile,
    })
  }

  program.command('paths')
    .description('显示 daemon 配置、凭据文件、数据库、附件、待办与 Token 路径（不显示密钥）')
    .option('--json', '输出 JSON')
    .action((opts: { json?: boolean }, cmd: Command) => {
      printOutput(opts.json, pathsOf(cmd))
    })

  program.command('init')
    .description('初始化本地 daemon 配置文件与鉴权 Token')
    .option('--discover-paseo', '从本机 paseo project ls 自动导入项目映射')
    .option('--force', '覆盖已有配置文件')
    .option('--json', '输出 JSON')
    .action(async (opts: { discoverPaseo?: boolean, force?: boolean, json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      const token = await ensureAuthToken(paths.tokenFile)
      let projects: DaemonConfig['routing']['projects'] = []
      if (opts.discoverPaseo) {
        const paseo = new PaseoCliClient({ executable: 'paseo' })
        const list = await paseo.listProjects().catch(() => [])
        projects = list.map(project => ({
          name: project.name,
          path: project.path,
          paseoProjectId: project.projectId,
        }))
      }
      const config = createDefaultDaemonConfig(projects)
      await writeDaemonConfig(paths.config, config, { overwrite: Boolean(opts.force) })
      printOutput(opts.json, {
        ok: true,
        config: paths.config,
        envFile: paths.envFile,
        tokenFile: paths.tokenFile,
        tokenReady: Boolean(token),
        projectsImported: projects.length,
      })
    })

  program.command('check')
    .description('只读检查配置、Token 文件权限与本机 Paseo daemon 连接（不启动模型任务）')
    .option('--json', '输出 JSON')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      const checks: Array<{ id: string, status: 'pass' | 'fail' | 'warn', summary: string }> = []
      let config: DaemonConfig | undefined
      try {
        const loaded = await loadConfigWithEnv(paths)
        config = loaded.config
        checks.push({
          id: 'config',
          status: 'pass',
          summary: `配置有效（${config.routing.projects.length} 个项目，${config.routing.rules.length} 条规则，监听 ${config.server.host}:${config.server.port}）。`,
        })
      }
      catch (error) {
        checks.push({ id: 'config', status: 'fail', summary: redactError(error) })
      }
      try {
        await ensureAuthToken(paths.tokenFile)
        checks.push({ id: 'token', status: 'pass', summary: `本地 Token 文件有效且权限受控（${paths.tokenFile}）。` })
      }
      catch (error) {
        checks.push({ id: 'token', status: 'fail', summary: redactError(error) })
      }
      if (config) {
        const sshHosts = new Set<string>()
        if (config.ssh?.enabled && config.ssh.defaultHost)
          sshHosts.add(config.ssh.defaultHost)
        for (const project of config.routing.projects) {
          if (project.sshHost)
            sshHosts.add(project.sshHost)
        }
        const localEnabled = Boolean(config.local?.enabled) || config.routing.projects.some(p => p.executor === 'local')
        const requiresPaseo = (sshHosts.size === 0 && !localEnabled) || config.routing.projects.some(p => p.executor === 'paseo' || Boolean(p.paseoHost) || Boolean(p.paseoProjectId))

        const paseo = new PaseoCliClient({ executable: config.paseo.executable, host: config.paseo.host })
        const health = await paseo.checkHealth()
        checks.push({
          id: 'paseo',
          status: health.available ? 'pass' : (requiresPaseo ? 'fail' : 'warn'),
          summary: health.available
            ? `Paseo daemon 在线${config.paseo.host ? `（${config.paseo.host}）` : ''}（v${health.version ?? 'unknown'}）。`
            : `Paseo daemon 不可用${config.paseo.host ? `（${config.paseo.host}）` : ''}：${health.lastError ?? 'unknown'}${requiresPaseo ? '' : '（已启用直连执行器，可忽略）'}`,
        })

        if (localEnabled) {
          const localExecutor = new LocalCliExecutor(config.local)
          const localHealth = await localExecutor.checkHealth()
          checks.push({
            id: 'local',
            status: localHealth.available ? 'pass' : 'fail',
            summary: localHealth.available
              ? `本机直连就绪（${localHealth.serverId ?? 'localhost'}，${localHealth.version ?? 'local'}）。`
              : `本机直连不可用：${localHealth.lastError ?? 'unknown'}`,
          })
        }

        if (sshHosts.size > 0) {
          const sshExecutor = new SshCliExecutor(config.ssh)
          for (const sshHost of sshHosts) {
            const sshHealth = await sshExecutor.checkHealth(formatSshHostTarget(sshHost))
            checks.push({
              id: `ssh:${sshHost}`,
              status: sshHealth.available ? 'pass' : 'fail',
              summary: sshHealth.available
                ? `SSH 直连就绪（${sshHost} / ${sshHealth.serverId ?? 'unknown'}，${sshHealth.version ?? 'ssh'}）。`
                : `SSH 直连不可用（${sshHost}）：${sshHealth.lastError ?? 'unknown'}`,
            })
          }
        }
        if (config.craftHub?.enabled !== false) {
          const craftHub = await listCraftHubProjects(config.routing, { dataDir: config.craftHub?.dataDir }).catch(() => undefined)
          if (craftHub?.available) {
            const trusted = craftHub.projects.filter(p => p.trust === 'trusted').length
            const bound = craftHub.projects.filter(p => p.alreadyBound).length
            checks.push({
              id: 'craft-hub',
              status: 'pass',
              summary: `Craft Hub 已发现 ${craftHub.projects.length} 个项目（已信任 ${trusted} 个，已绑定 ${bound} 个）。`,
            })
          }
          else {
            checks.push({
              id: 'craft-hub',
              status: 'warn',
              summary: '未检测到本地 Craft Hub projects.json（不影响独立运行）。',
            })
          }
        }
        const wecomReady = Boolean(config.wecom?.enabled && config.wecom.botId && config.wecom.secret)
        checks.push({
          id: 'wecom',
          status: wecomReady ? 'pass' : 'warn',
          summary: wecomReady
            ? '企微智能机器人长连接凭据已就绪（未实际建立连接）。'
            : `企微长连接未启用或缺少 WECOM_BOT_ID / WECOM_BOT_SECRET（可写入环境变量或 ${paths.envFile}）。`,
        })
        if (config.tapd) {
          const hasAuth = Boolean(config.tapd.apiToken || (config.tapd.apiUser && config.tapd.apiPassword) || config.tapd.tokenCommand?.length)
          const ready = config.tapd.enabled && hasAuth && config.tapd.workspaces.length > 0
          checks.push({
            id: 'tapd',
            status: !config.tapd.enabled ? 'warn' : (ready ? 'pass' : 'fail'),
            summary: !config.tapd.enabled
              ? 'TAPD 轮询通道未启用。'
              : (ready
                  ? `TAPD 鉴权与 ${config.tapd.workspaces.length} 个工作空间配置就绪（未实际拉取）。`
                  : `TAPD 已启用但缺少凭据（TAPD_API_TOKEN、TAPD_API_USER/TAPD_API_PASSWORD 或 tokenCommand）或 workspaces。`),
          })
        }
        const effectiveTargets = collectEffectiveSmartsheetTargets(config)
        if (config.smartsheet || effectiveTargets.length > 0) {
          const exe = config.smartsheet?.executable || 'wecom-cli'
          let cliVersion = ''
          let cliOk = false
          try {
            const { stdout } = await execFileAsync(exe, ['--version'], { timeout: 5000 })
            cliVersion = stdout.trim()
            cliOk = true
          }
          catch {
            cliOk = false
          }
          const enabled = Boolean(config.smartsheet?.enabled || effectiveTargets.length > 0)
          const ready = enabled && cliOk && effectiveTargets.length > 0
          checks.push({
            id: 'smartsheet',
            status: !enabled ? 'warn' : (ready ? 'pass' : 'fail'),
            summary: !enabled
              ? '企微智能表格轮询通道未启用。'
              : (ready
                  ? `${exe} 可用（${cliVersion || 'ok'}），已生效 ${effectiveTargets.length} 个智能表格目标（含项目级绑定，未实际读取）。`
                  : `企微智能表格已启用，但 ${exe} 不可用或未配置 targets / 项目级智能表格。`),
          })
        }
      }
      const ok = checks.every(item => item.status !== 'fail')
      printOutput(opts.json, { ok, checks })
      if (!ok)
        process.exitCode = 1
    })

  program.command('start')
    .description('启动无头本地 daemon（默认不开启 Web UI；传 --ui 开启本地控制台）')
    .option('--ui', '开启 127.0.0.1 轻量本地 Web 控制台')
    .option('-p, --port <port>', '覆盖本地控制 API 端口')
    .option('--background', '分离到后台运行，日志写入 daemon.log')
    .option('--json', '输出 JSON')
    .action(async (opts: { ui?: boolean, port?: string, background?: boolean, json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      const { config } = await loadConfigWithEnv(paths)
      const authToken = await ensureAuthToken(paths.tokenFile)
      const port = opts.port !== undefined ? Number(opts.port) : config.server.port
      if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw new Error('Invalid --port value')
      const uiEnabled = Boolean(opts.ui || config.ui.enabled)

      if (opts.background) {
        const started = await startDaemonInBackground(paths, { uiEnabled, port })
        printOutput(opts.json, { ok: true, runtime: started.runtime, result: started.health })
        return
      }

      const unlock = await acquireLock(paths.lockFile)
      let currentConfig: DaemonConfig = config
      const secrets = (): string[] => collectConfigSecrets(currentConfig, authToken)
      const eventBus = new DaemonEventBus(secrets)
      const store = new TaskStore(paths.db)
      const paseoCli = new PaseoCliClient({
        executable: config.paseo.executable,
        ...(config.paseo.host ? { host: config.paseo.host } : {}),
        timeoutMs: config.paseo.timeoutMs,
      })
      const sshExecutor = new SshCliExecutor(config.ssh)
      const localExecutor = new LocalCliExecutor(config.local)
      const paseo = new CompositeExecutor(paseoCli, sshExecutor, localExecutor)
      const adapters: IngressAdapter[] = []
      if (config.wecom) {
        adapters.push(new WecomIngressAdapter({
          config: config.wecom,
          attachmentsDir: paths.attachmentsDir,
          secrets,
        }))
      }
      if (config.tapd?.enabled) {
        const dedupCraftHub = config.craftHub?.enabled !== false && config.craftHub?.dedupHandoffs !== false
        adapters.push(new TapdIngressAdapter({
          config: config.tapd,
          secrets,
          ...(dedupCraftHub
            ? {
                shouldSkipBug: async ({ bugId, sourceUrl }) => {
                  const keys = await readCraftHubHandedOffKeys({ dataDir: config.craftHub?.dataDir })
                  return isWorkItemHandedOff(keys, { sourceUrl, bugId })
                },
              }
            : {}),
        }))
      }
      adapters.push(new WecomSmartsheetAdapter({
        config: config.smartsheet ?? {
          enabled: collectEffectiveSmartsheetTargets(config).length > 0,
          executable: 'wecom-cli',
          pollIntervalMs: 60_000,
          targets: [],
        },
        getTargets: () => collectEffectiveSmartsheetTargets(currentConfig),
        secrets,
      }))
      const engine = new DaemonEngine({
        config,
        paths,
        store,
        eventBus,
        paseo,
        adapters,
        secrets,
        uiEnabled,
        persistConfig: async (nextConfig) => {
          await persistRoutingWithoutSecrets(paths.config, nextConfig)
          currentConfig = nextConfig
        },
      })

      let shuttingDown = false
      let closeServer: () => Promise<void> = async () => {}
      const shutdown = async () => {
        if (shuttingDown)
          return
        shuttingDown = true
        await removeRuntimeInfo(paths.runtimeFile)
        await closeServer().catch(() => {})
        await engine.stop().catch(() => {})
        await unlock()
      }

      const server = await startDaemonControlServer({
        host: config.server.host,
        port,
        authToken,
        uiEnabled,
        engine,
        store,
        eventBus,
        paseo,
        secrets,
        onShutdown: () => {
          void shutdown()
        },
      })
      closeServer = server.close
      await writeRuntimeInfo(paths.runtimeFile, {
        pid: process.pid,
        host: '127.0.0.1',
        port: server.port,
        uiEnabled,
        startedAt: new Date().toISOString(),
      })

      process.once('SIGINT', () => {
        void shutdown()
      })
      process.once('SIGTERM', () => {
        void shutdown()
      })

      await engine.start()
      process.stdout.write(`el-bot daemon listening at ${server.url} (headless=${String(!uiEnabled)})\n`)
      if (uiEnabled)
        process.stdout.write(`Web console: ${server.url}/#token=<contents of ${paths.tokenFile}>\n`)

      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (shuttingDown) {
            clearInterval(timer)
            resolve()
          }
        }, 250)
      })
    })

  program.command('ensure')
    .description('幂等启动后台 daemon（供 AI / 自动化调用；自动初始化缺失配置，不输出 Token 明文）')
    .option('--ui', '如新启动后台，同时开启本地 Web 控制台')
    .option('-p, --port <port>', '覆盖本地控制 API 端口')
    .option('--discover-paseo', '首次初始化时自动发现本机 Paseo 项目')
    .option('--json', '输出 JSON')
    .action(async (opts: { ui?: boolean, port?: string, discoverPaseo?: boolean, json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      const initResult = await initializeIfMissing(paths, Boolean(opts.discoverPaseo))
      const existing = await probeRunningDaemon(paths)
      if (existing) {
        printOutput(opts.json, {
          ok: true,
          alreadyRunning: true,
          configCreated: initResult.created,
          pid: existing.runtime.pid,
          port: existing.runtime.port,
          url: `http://127.0.0.1:${existing.runtime.port}`,
          uiEnabled: existing.runtime.uiEnabled,
          tokenFile: paths.tokenFile,
          config: paths.config,
          envFile: paths.envFile,
          health: existing.health,
        })
        return
      }
      const { config } = await loadConfigWithEnv(paths)
      const port = opts.port !== undefined ? Number(opts.port) : config.server.port
      if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw new Error('Invalid --port value')
      const started = await startDaemonInBackground(paths, { uiEnabled: Boolean(opts.ui || config.ui.enabled), port })
      printOutput(opts.json, {
        ok: true,
        alreadyRunning: false,
        configCreated: initResult.created,
        projectsImported: initResult.projectsImported,
        pid: started.runtime.pid,
        port: started.runtime.port,
        url: `http://127.0.0.1:${started.runtime.port}`,
        uiEnabled: started.runtime.uiEnabled,
        tokenFile: paths.tokenFile,
        config: paths.config,
        envFile: paths.envFile,
        health: started.health,
      })
    })

  program.command('dashboard')
    .description('一键拉起带 UI 的本地后台并在浏览器打开控制台（自动带入本地 Token）')
    .option('-p, --port <port>', '覆盖本地控制 API 端口')
    .option('--no-open', '仅确保后台运行并输出信息，不自动打开浏览器')
    .option('--restart', '若后台当前以无头模式运行，自动重启为 UI 模式')
    .option('--discover-paseo', '首次初始化时自动发现本机 Paseo 项目')
    .option('--json', '输出 JSON（不包含 Token 明文）')
    .action(async (opts: { port?: string, open?: boolean, restart?: boolean, discoverPaseo?: boolean, json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      await initializeIfMissing(paths, Boolean(opts.discoverPaseo ?? true))
      let active = await probeRunningDaemon(paths)
      if (active && !active.runtime.uiEnabled) {
        if (!opts.restart) {
          throw new Error('后台当前以纯无头模式运行（未启用 UI）。请加 --restart 重启为控制台模式，或先执行 el-bot daemon stop。')
        }
        await stopDaemonAndWait(paths)
        active = undefined
      }
      if (!active) {
        const { config } = await loadConfigWithEnv(paths)
        const port = opts.port !== undefined ? Number(opts.port) : config.server.port
        if (!Number.isInteger(port) || port < 0 || port > 65535)
          throw new Error('Invalid --port value')
        active = await startDaemonInBackground(paths, { uiEnabled: true, port })
      }
      const baseUrl = `http://127.0.0.1:${active.runtime.port}`
      const shouldOpen = opts.open !== false && !opts.json
      if (shouldOpen) {
        const token = (await readFile(paths.tokenFile, 'utf8')).trim()
        openUrlInBrowser(`${baseUrl}/#token=${token}`)
      }
      printOutput(opts.json, {
        ok: true,
        pid: active.runtime.pid,
        port: active.runtime.port,
        url: baseUrl,
        uiEnabled: active.runtime.uiEnabled,
        tokenFile: paths.tokenFile,
        opened: shouldOpen,
      })
    })

  program.command('status')
    .description('查看运行中 daemon 的通道与 Paseo 健康状态')
    .option('--json', '输出 JSON')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      try {
        const data = await daemonApiRequest(pathsOf(cmd), '/api/v1/health')
        printOutput(opts.json, data)
      }
      catch (error) {
        printOutput(opts.json, { ok: false, error: redactError(error) })
        process.exitCode = 1
      }
    })

  program.command('stop')
    .description('优雅停止运行中的 daemon')
    .option('--json', '输出 JSON')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      try {
        const data = await daemonApiRequest(pathsOf(cmd), '/api/v1/daemon/shutdown', { method: 'POST' })
        printOutput(opts.json, data)
      }
      catch (error) {
        printOutput(opts.json, { ok: false, error: redactError(error) })
        process.exitCode = 1
      }
    })

  for (const op of ['pause', 'resume'] as const) {
    program.command(op)
      .description(op === 'pause' ? '全局暂停自动与队列派单' : '恢复全局派单')
      .option('--json', '输出 JSON')
      .action(async (opts: { json?: boolean }, cmd: Command) => {
        const data = await daemonApiRequest(pathsOf(cmd), `/api/v1/daemon/${op}`, { method: 'POST' })
        printOutput(opts.json, data)
      })
  }

  program.command('tasks')
    .description('查看本地任务流水线')
    .option('--status <status>', '按状态过滤')
    .option('--json', '输出 JSON')
    .action(async (opts: { status?: TaskStatus, json?: boolean }, cmd: Command) => {
      const query = opts.status ? `?status=${encodeURIComponent(opts.status)}` : ''
      const data = await daemonApiRequest(pathsOf(cmd), `/api/v1/tasks${query}`)
      printOutput(opts.json, data)
    })

  program.command('approve <id>')
    .description('批准指定任务并派发至 Paseo worktree')
    .option('--project <name>', '批准时覆盖目标项目')
    .option('--json', '输出 JSON')
    .action(async (id: string, opts: { project?: string, json?: boolean }, cmd: Command) => {
      const data = await daemonApiRequest(pathsOf(cmd), `/api/v1/tasks/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
        body: JSON.stringify(opts.project ? { project: opts.project } : {}),
      })
      printOutput(opts.json, data)
    })

  program.command('send <id> <prompt...>')
    .description('向指定任务关联的 Paseo Agent 发送追问')
    .option('--json', '输出 JSON')
    .action(async (id: string, promptParts: string[], opts: { json?: boolean }, cmd: Command) => {
      const prompt = promptParts.join(' ').trim()
      const data = await daemonApiRequest(pathsOf(cmd), `/api/v1/tasks/${encodeURIComponent(id)}/followup`, {
        method: 'POST',
        body: JSON.stringify({ prompt }),
      })
      printOutput(opts.json, data)
    })

  program.command('cancel <id>')
    .description('取消或终止指定任务')
    .option('--json', '输出 JSON')
    .action(async (id: string, opts: { json?: boolean }, cmd: Command) => {
      const data = await daemonApiRequest(pathsOf(cmd), `/api/v1/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
      printOutput(opts.json, data)
    })

  program.command('logs')
    .description('查看最近的脱敏后台日志')
    .option('-n, --lines <n>', '显示末尾行数', '80')
    .option('--json', '输出 JSON')
    .action(async (opts: { lines?: string, json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      const limit = Math.max(1, Math.min(Number(opts.lines) || 80, 500))
      let secrets: string[] = []
      try {
        const { config } = await loadConfigWithEnv(paths)
        const token = (await readFile(paths.tokenFile, 'utf8').catch(() => '')).trim()
        secrets = collectConfigSecrets(config, token || undefined)
      }
      catch {
        // Still allow inspecting logs before config is valid.
      }
      let lines: string[] = []
      try {
        const raw = await readFile(paths.logFile, 'utf8')
        lines = raw
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-limit)
          .map(line => redactSensitiveText(line, secrets))
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw error
      }
      if (opts.json)
        printOutput(true, { ok: true, logFile: paths.logFile, lines })
      else
        process.stdout.write(`${lines.join('\n')}${lines.length ? '\n' : ''}`)
    })

  program.command('sync-craft-hub')
    .description('双向同步 Craft Hub 与 el-bot 的项目目录绑定（反向导出保持 untrusted）')
    .option('--direction <direction>', '同步方向：both | import | export', 'both')
    .option('--all', '导入时包含 untrusted 项目（默认仅导入 trusted）')
    .option('--json', '输出 JSON')
    .action(async (opts: { direction?: string, all?: boolean, json?: boolean }, cmd: Command) => {
      const direction = opts.direction === 'import' || opts.direction === 'export' || opts.direction === 'both'
        ? opts.direction
        : undefined
      if (!direction)
        throw new Error('--direction must be "both", "import", or "export"')
      const paths = pathsOf(cmd)
      const trustedOnly = !opts.all
      const active = await probeRunningDaemon(paths)
      if (active) {
        const data = await daemonApiRequest(paths, '/api/v1/craft-hub/sync', {
          method: 'POST',
          body: JSON.stringify({ direction, trustedOnly }),
        }, active.runtime.port)
        printOutput(opts.json, data)
        return
      }
      const { config } = await loadConfigWithEnv(paths)
      const { routing, summary } = await syncProjectsWithCraftHub({
        routing: config.routing,
        direction,
        trustedOnly,
        defaultExecutor: 'local',
        dataDir: config.craftHub?.dataDir,
      })
      if (summary.imported.length > 0)
        await persistRoutingWithoutSecrets(paths.config, { ...config, routing })
      printOutput(opts.json, { ok: true, ...summary, routing })
    })

  program.command('bind-smartsheet <project> <docUrl>')
    .description('自动识别企微智能表格子表与列名，并快捷绑定到指定项目（运行中热生效）')
    .option('--sheet <title>', '指定要绑定的子表名称（默认选首个数据子表）')
    .option('--where <sql>', '覆盖自动推断的 SQL 筛选条件')
    .option('--no-writeback', '禁用完成后自动回写状态/MR/摘要')
    .option('--dry-run', '仅识别并预览推断结果，不写入配置')
    .option('--json', '输出 JSON')
    .action(async (
      project: string,
      docUrl: string,
      opts: { sheet?: string, where?: string, writeback?: boolean, dryRun?: boolean, json?: boolean },
      cmd: Command,
    ) => {
      const paths = pathsOf(cmd)
      const active = await probeRunningDaemon(paths)
      if (opts.dryRun) {
        if (active) {
          const data = await daemonApiRequest(paths, '/api/v1/smartsheet/inspect', {
            method: 'POST',
            body: JSON.stringify({ docUrl, ...(opts.sheet ? { sheetTitle: opts.sheet } : {}) }),
          }, active.runtime.port)
          printOutput(opts.json, data)
          return
        }
        const { config } = await loadConfigWithEnv(paths)
        const inspected = await inspectSmartsheetSchema({
          docUrlOrId: docUrl,
          sheetTitle: opts.sheet,
          executable: config.smartsheet?.executable,
        })
        printOutput(opts.json, { ok: true, ...inspected })
        return
      }

      if (active) {
        const data = await daemonApiRequest(paths, '/api/v1/smartsheet/bind', {
          method: 'POST',
          body: JSON.stringify({
            project,
            docUrl,
            ...(opts.sheet ? { sheetTitle: opts.sheet } : {}),
            ...(opts.where !== undefined ? { whereSql: opts.where } : {}),
            ...(opts.writeback === false ? { writeback: false } : {}),
          }),
        }, active.runtime.port)
        printOutput(opts.json, data)
        return
      }

      const { config } = await loadConfigWithEnv(paths)
      const inspected = await inspectSmartsheetSchema({
        docUrlOrId: docUrl,
        sheetTitle: opts.sheet,
        executable: config.smartsheet?.executable,
      })
      const picked = inspected.sheets[0]
      if (!picked)
        throw new Error('该智能表格中没有可绑定的数据子表')
      const binding = {
        ...picked.suggestedBinding,
        ...(opts.where !== undefined ? { whereSql: opts.where || undefined } : {}),
        ...(opts.writeback === false ? { writeback: false } : {}),
      }
      const { routing, replaced } = upsertProjectSmartsheetBinding(config.routing, project, binding)
      await persistRoutingWithoutSecrets(paths.config, { ...config, routing })
      printOutput(opts.json, {
        ok: true,
        project,
        replaced,
        ...(inspected.docName ? { docName: inspected.docName } : {}),
        availableSheets: inspected.sheets.map(s => s.title),
        binding,
      })
    })

  program.command('launchd')
    .description('输出 macOS 无头常驻 launchd plist 模板')
    .action((_opts: unknown, cmd: Command) => {
      process.stdout.write(buildLaunchdPlist(pathsOf(cmd)))
    })

  return program
}
