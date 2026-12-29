import type { Command } from 'commander'
import type { RunnerListScope } from './runner-types'
import { execFile } from 'node:child_process'
import { dirname } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { Option } from 'commander'
import {
  abortRunnerTaskBackground,
  acquireRunnerLock,
  buildSafeRunnerEnv,
  pauseRunnerBackground,
  resumeRunnerBackground,
  runnerLogs,
  RunnerService,
  runnerStatus,
  serveRunnerControl,
  setRunnerAgyAutoApproveBackground,
  startRunnerBackground,
  stoppedRunnerStatus,
  stopRunnerBackground,
} from './runner'
import {
  DEFAULT_RECONCILE_FALLBACK_MS,
  DEFAULT_TASK_TIMEOUT_MS,
  DEFAULT_WORKTREE_ROOT,
  readRunnerConfig,
  resolveRunnerPaths,
  setRunnerAgyAutoApproveConfig,
  validateRunnerConfig,
  writeRunnerConfig,
} from './runner-config'

const execFileAsync = promisify(execFile)

function collectRepoEntries(value: string, previous: string[]): string[] {
  return [...previous, value]
}

function parseKeyValueMap(entries: string[], flag: string, usage: string): Record<string, string> {
  const map: Record<string, string> = Object.create(null)
  const seen = new Set<string>()
  for (const entry of entries) {
    const eq = entry.indexOf('=')
    const key = eq > 0 ? entry.slice(0, eq).trim() : ''
    const value = eq > 0 ? entry.slice(eq + 1).trim() : ''
    if (!key || !value)
      throw new Error(`Invalid ${flag} entry "${entry}". Use ${usage}.`)
    const lower = key.toLowerCase()
    if (seen.has(lower))
      throw new Error(`Duplicate ${flag} key "${key}".`)
    seen.add(lower)
    map[key] = value
  }
  return map
}

function printOutput(json: boolean | undefined, payload: unknown, fallbackText?: string) {
  if (json || fallbackText === undefined)
    process.stdout.write(`${JSON.stringify(payload, null, json ? undefined : 2)}\n`)
  else
    process.stdout.write(`${fallbackText}\n`)
}

/** Register the event-driven Cloud Todo SSE / Webhook local runner CLI (`el-bot runner`). */
export function registerRunnerCommand(program: Command): Command {
  program
    .description('监听云待办 SSE 事件流（可选签名 Webhook），自动派发 #ai-fix / #ai-plan 到本机 agy / codex')
    .option('-c, --config <path>', 'runner JSON 配置文件（默认 ~/.el-bot/runner/config.json）')
    .option('--state <path>', 'runner 状态与锁文件（默认 ~/.el-bot/runner/state.json）')
    .showHelpAfterError()

  const pathsOf = (cmd: Command) => {
    const opts = cmd.optsWithGlobals<{ config?: string, state?: string }>()
    return resolveRunnerPaths(opts)
  }

  program.command('paths')
    .description('显示 runner 配置、状态、日志与 socket 路径')
    .action((_opts: unknown, cmd: Command) => {
      process.stdout.write(`${JSON.stringify(pathsOf(cmd), null, 2)}\n`)
    })

  program.command('init')
    .description('创建 runner 配置文件（不会覆盖已有文件，除非传 --force）')
    .requiredOption('--list <id>', '云待办清单 ID')
    .addOption(new Option('--scope <scope>', '清单类型').choices(['personal', 'shared']).default('personal'))
    .option('--list-title <title>', '清单展示名称', 'AI 自动化')
    .addOption(new Option('--agent <agent>', '默认执行器').choices(['agy', 'codex']).default('agy'))
    .option('--repo <name=path>', '仓库映射（可重复传入，如 todo=/abs/path）', collectRepoEntries, [])
    .option('--repo-alias <alias=repo>', '仓库标签别名（可重复传入，如 ylf-todo=todo）', collectRepoEntries, [])
    .option('--todo-bin <path>', 'ylf-todo 可执行文件路径', 'ylf-todo')
    .option('--agy-bin <path>', 'agy 可执行文件路径', 'agy')
    .option('--codex-bin <path>', 'codex 可执行文件路径', 'codex')
    .option('--webhook-port <port>', '可选：启用本地 HMAC Webhook 监听端口')
    .option('--webhook-secret-env <name>', 'Webhook 签名密钥环境变量名', 'EL_BOT_RUNNER_WEBHOOK_SECRET')
    .option('--notify-url <url>', '可选：任务完成后 POST 通知 URL')
    .option('--agy-auto-approve', '允许个人专用清单在 #ai-fix 中跳过 agy 工具审批（默认关闭，共享清单禁止）', false)
    .option('--force', '覆盖已有配置文件')
    .action(async (opts: {
      list: string
      scope: RunnerListScope
      listTitle: string
      agent: 'agy' | 'codex'
      repo: string[]
      repoAlias: string[]
      todoBin: string
      agyBin: string
      codexBin: string
      webhookPort?: string
      webhookSecretEnv: string
      notifyUrl?: string
      agyAutoApprove?: boolean
      force?: boolean
    }, cmd: Command) => {
      if (opts.agyAutoApprove && opts.scope !== 'personal')
        throw new Error('agyAutoApprove 仅允许个人专用清单开启')
      const repos = parseKeyValueMap(opts.repo, '--repo', 'name=/absolute/path')
      if (!Object.keys(repos).length)
        throw new Error('请至少传入一个 --repo name=/absolute/path')
      const repoAliases = parseKeyValueMap(opts.repoAlias, '--repo-alias', 'alias=repo')
      const paths = pathsOf(cmd)
      const config: Record<string, unknown> = {
        listId: opts.list,
        listTitle: opts.listTitle,
        listScope: opts.scope,
        defaultAgent: opts.agent,
        repos,
        ...(Object.keys(repoAliases).length ? { repoAliases } : {}),
        todoExecutable: opts.todoBin,
        agyExecutable: opts.agyBin,
        codexExecutable: opts.codexBin,
        ...(opts.agyAutoApprove ? { agyAutoApprove: true } : {}),
        worktreeRoot: DEFAULT_WORKTREE_ROOT,
        taskTimeoutMs: DEFAULT_TASK_TIMEOUT_MS,
        reconcileFallbackMs: DEFAULT_RECONCILE_FALLBACK_MS,
        ...(opts.webhookPort
          ? {
              webhook: {
                enabled: true,
                host: '127.0.0.1',
                port: Number(opts.webhookPort),
                secretEnv: opts.webhookSecretEnv,
              },
            }
          : {}),
        ...(opts.notifyUrl ? { notify: { url: opts.notifyUrl } } : {}),
      }
      await validateRunnerConfig(config, dirname(paths.config))
      await writeRunnerConfig(paths.config, config, Boolean(opts.force))
      process.stdout.write(`${JSON.stringify({ ok: true, config: paths.config }, null, 2)}\n`)
    })

  program.command('check')
    .description('只读预检 runner 配置、云待办鉴权与本机 agy/codex 可用性（不执行模型任务）')
    .option('--json', '输出 JSON 格式诊断')
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      const checks: Array<{ id: string, status: 'pass' | 'fail', summary: string }> = []
      let config
      try {
        config = await readRunnerConfig(paths.config)
        const repoCount = Object.keys(config.repos).length
        const aliasCount = config.repoAliases ? Object.keys(config.repoAliases).length : 0
        checks.push({
          id: 'config',
          status: 'pass',
          summary: aliasCount
            ? `配置有效，共映射 ${repoCount} 个仓库（${aliasCount} 个别名）。`
            : `配置有效，共映射 ${repoCount} 个仓库。`,
        })
      }
      catch (error) {
        checks.push({ id: 'config', status: 'fail', summary: error instanceof Error ? error.message : String(error) })
        printOutput(opts.json, { ok: false, checks })
        process.exitCode = 1
        return
      }
      const env = buildSafeRunnerEnv(config)
      try {
        const { stdout } = await execFileAsync(config.todoExecutable, ['whoami', '--json'], { env, timeout: 15_000 })
        const whoami = JSON.parse(stdout) as { uid?: string }
        checks.push({ id: 'todo-auth', status: 'pass', summary: `ylf-todo 登录有效（UID: ${whoami.uid ?? 'unknown'}）。` })
      }
      catch (error) {
        checks.push({ id: 'todo-auth', status: 'fail', summary: `ylf-todo 鉴权失败：${error instanceof Error ? error.message : String(error)}` })
      }
      try {
        const scopeFlag = config.listScope === 'shared' ? '--shared' : '--personal'
        const { stdout } = await execFileAsync(config.todoExecutable, ['tasks', scopeFlag, '--list', config.listId, '--json'], { env, timeout: 15_000 })
        const list = JSON.parse(stdout) as { tasks?: unknown[] }
        checks.push({ id: 'todo-list', status: 'pass', summary: `目标清单可读取（当前活跃任务 ${Array.isArray(list.tasks) ? list.tasks.length : 0} 条）。` })
      }
      catch (error) {
        checks.push({ id: 'todo-list', status: 'fail', summary: `目标清单读取失败：${error instanceof Error ? error.message : String(error)}` })
      }
      const agents = config.qq?.modelProfile ? ['agy', 'codex'] : [config.defaultAgent]
      for (const agent of agents) {
        try {
          const exe = agent === 'codex' ? config.codexExecutable : config.agyExecutable
          const { stdout } = await execFileAsync(exe, ['--version'], { env, timeout: 10_000 })
          checks.push({ id: `agent-${agent}`, status: 'pass', summary: `${agent} 可用：${stdout.trim().split('\n')[0]}` })
        }
        catch (error) {
          checks.push({ id: `agent-${agent}`, status: 'fail', summary: `${agent} 不可用：${error instanceof Error ? error.message : String(error)}` })
        }
      }
      const ok = checks.every(check => check.status === 'pass')
      printOutput(opts.json, { ok, checks })
      if (!ok)
        process.exitCode = 1
    })

  program.command('once')
    .description('立即执行一次对账（--dry-run 仅检测匹配任务，不启动 Agent）')
    .option('--dry-run', '只输出匹配结果，不调用执行器')
    .option('--json', '输出 JSON 结果')
    .action(async (opts: { dryRun?: boolean, json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      const config = await readRunnerConfig(paths.config)
      const service = new RunnerService(config, { receiptPath: `${paths.state}.dispatch.json` })
      const onSignal = () => {
        service.abortCurrentTask({ pause: true })
      }
      process.once('SIGINT', onSignal)
      process.once('SIGTERM', onSignal)
      try {
        const result = await service.reconcile({ dryRun: opts.dryRun })
        printOutput(opts.json, { ok: true, result })
      }
      finally {
        process.off('SIGINT', onSignal)
        process.off('SIGTERM', onSignal)
      }
    })

  program.command('start')
    .description('启动实时 SSE 事件监听 runner（支持 --background 后台常驻）')
    .option('--background', '分离到后台运行，日志写入 state.json.log')
    .option('--json', '输出 JSON 结果')
    .action(async (opts: { background?: boolean, json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      await readRunnerConfig(paths.config)
      if (opts.background) {
        const status = await startRunnerBackground(paths)
        printOutput(opts.json, { ok: true, result: status })
        return
      }
      const config = await readRunnerConfig(paths.config)
      const unlock = await acquireRunnerLock(paths)
      const service = new RunnerService(config, { receiptPath: `${paths.state}.dispatch.json` })
      let stopControl: () => Promise<void> = async () => {}
      let shuttingDown = false
      const shutdown = async () => {
        if (shuttingDown)
          return
        shuttingDown = true
        await service.stop()
        await stopControl()
        await unlock()
      }
      stopControl = await serveRunnerControl(paths, () => service.status, shutdown, {
        onReconcile: () => service.scheduleReconcile(),
        onPause: () => service.pause(),
        onResume: () => service.resume(),
        onAbort: options => service.abortCurrentTask(options),
        onSetAutoApprove: async (enabled) => {
          await setRunnerAgyAutoApproveConfig(paths.config, enabled)
          return service.setAgyAutoApprove(enabled)
        },
      })
      process.once('SIGINT', () => {
        void shutdown()
      })
      process.once('SIGTERM', () => {
        void shutdown()
      })
      try {
        await service.start()
      }
      catch (error) {
        await shutdown()
        throw error
      }
      await new Promise<void>((resolve) => {
        const check = setInterval(() => {
          if (shuttingDown) {
            clearInterval(check)
            resolve()
          }
        }, 250)
      })
    })

  for (const op of ['status', 'stop', 'pause', 'resume', 'logs'] as const) {
    program.command(op)
      .description({
        status: '查看 runner 实时状态',
        stop: '正常停止后台 runner',
        pause: '暂停自动领单（保持 SSE 与 QQ 在线，进入人工接管）',
        resume: '恢复自动领单并触发一次对账',
        logs: '查看最近的 runner 日志',
      }[op])
      .option('--json', '输出 JSON 结果')
      .action(async (opts: { json?: boolean }, cmd: Command) => {
        const paths = pathsOf(cmd)
        try {
          const result = op === 'status'
            ? await runnerStatus(paths)
            : op === 'stop'
              ? await stopRunnerBackground(paths)
              : op === 'pause'
                ? await pauseRunnerBackground(paths)
                : op === 'resume'
                  ? await resumeRunnerBackground(paths)
                  : await runnerLogs(paths)
          printOutput(opts.json, { ok: true, result })
        }
        catch (error) {
          printOutput(opts.json, { ok: false, error: error instanceof Error ? error.message : String(error) })
          process.exitCode = 1
        }
      })
  }

  program.command('auto-approve')
    .description('开关个人专用清单下 agy #ai-fix 无人值守模式（热生效，#ai-plan 始终保持沙箱）')
    .argument('<mode>', 'on 或 off')
    .option('--json', '输出 JSON 结果')
    .action(async (mode: string, opts: { json?: boolean }, cmd: Command) => {
      if (mode !== 'on' && mode !== 'off') {
        printOutput(opts.json, { ok: false, error: 'mode must be on or off' })
        process.exitCode = 1
        return
      }
      const enabled = mode === 'on'
      const paths = pathsOf(cmd)
      try {
        const current = await runnerStatus(paths)
        if (current.phase === 'running' || current.phase === 'starting') {
          const result = await setRunnerAgyAutoApproveBackground(paths, enabled)
          printOutput(opts.json, { ok: true, result })
        }
        else if (current.phase === 'stopped') {
          await setRunnerAgyAutoApproveConfig(paths.config, enabled)
          printOutput(opts.json, { ok: true, result: { ...stoppedRunnerStatus, agyAutoApprove: enabled } })
        }
        else {
          throw new Error(current.message || `Runner is currently ${current.phase}; cannot safely update agyAutoApprove.`)
        }
      }
      catch (error) {
        printOutput(opts.json, { ok: false, error: error instanceof Error ? error.message : String(error) })
        process.exitCode = 1
      }
    })

  program.command('abort')
    .description('中止当前正在执行的 Agent 任务（保持 Runner、SSE 和 QQ 在线）')
    .option('--pause', '中止同时暂停自动领单（退出 Agent 接管模式）')
    .option('--task <id>', '仅当当前运行任务 ID 匹配时才中止')
    .option('--json', '输出 JSON 结果')
    .action(async (opts: { pause?: boolean, task?: string, json?: boolean }, cmd: Command) => {
      const paths = pathsOf(cmd)
      try {
        const result = await abortRunnerTaskBackground(paths, { pause: opts.pause, taskId: opts.task })
        printOutput(opts.json, { ok: true, result })
      }
      catch (error) {
        printOutput(opts.json, { ok: false, error: error instanceof Error ? error.message : String(error) })
        process.exitCode = 1
      }
    })

  return program
}
