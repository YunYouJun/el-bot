export type ChannelId = 'qq' | 'wecom' | 'macos'
export type MascotMood = 'idle' | 'thinking' | 'happy'

export interface SignalChannel {
  id: ChannelId
  label: string
  ingressTitle: string
  ingressDetail: string
  ingressMessage: string
  boundaryTitle: string
  boundaryDetail: string
  executorTitle: string
  executorDetail: string
  responseLines: string[]
  laneY: number
  expression: MascotMood
}

export interface TheaterStep {
  actor: 'user' | 'bot' | 'approval'
  speaker: string
  text: string
  traceTitle: string
  traceDetail: string
  approvalMeta?: {
    requestId: string
    command: string
    scope: string
  }
}

export interface TheaterScenario {
  id: string
  label: string
  title: string
  summary: string
  channelName: string
  executorLabel: string
  steps: TheaterStep[]
}

export interface MacosRow {
  label: string
  value: string
  tone?: 'ok' | 'warn' | 'muted'
}

export interface MacosSection {
  id: string
  group: '工作区' | '策略与资产'
  title: string
  subtitle: string
  menuState: 'running' | 'approval' | 'idle'
  menuLabel: string
  aura: boolean
  primaryLine: string
  rows: MacosRow[]
  streamLines: string[]
}

export interface CodeSample {
  id: string
  label: string
  filename: string
  code: string
  note: string
}

export const signalChannels: SignalChannel[] = [
  {
    id: 'qq',
    label: '官方 QQ',
    ingressTitle: '官方 QQ 机器人',
    ingressDetail: 'WebSocket 主动出站，无需公网 IP',
    ingressMessage: '/project my-app 排查登录回调并发问题并给出补丁',
    boundaryTitle: '主人绑定与单任务准入',
    boundaryDetail: '一次性 /pair 校验、项目白名单、持久去重',
    executorTitle: 'Codex app-server',
    executorDetail: '本机 stdio 隔离运行，支持 /approval 单次确认',
    responseLines: [
      '已锁定项目 my-app，当前分支 main',
      '定位到 refreshToken() 缺少互斥锁，已生成最小补丁',
      '验证：pnpm test 通过，等待确认是否提交变更',
    ],
    laneY: 42,
    expression: 'happy',
  },
  {
    id: 'wecom',
    label: '企业微信',
    ingressTitle: '企微智能机器人',
    ingressDetail: 'wss 长连接直连本机，零云端中转',
    ingressMessage: '把群反馈里的首页闪烁截图归档并派给 Paseo 处理',
    boundaryTitle: '本地 AES 解密与 SQLite 路由',
    boundaryDetail: '附件 0600 落盘，daemon.db 记录去重与审批策略',
    executorTitle: 'el-bot daemon + Paseo',
    executorDetail: '创建隔离 Git worktree 并调度本地 Agent',
    responseLines: [
      '已解密附件并存入 ~/.el-bot/daemon/（0600）',
      '命中规则 require_approval，已创建本地任务 T-42',
      '待确认后启动 Paseo worktree 执行，进展原路回传',
    ],
    laneY: 96,
    expression: 'thinking',
  },
  {
    id: 'macos',
    label: 'macOS 控制台',
    ingressTitle: 'ElBot.app 控制台',
    ingressDetail: 'SwiftUI 6 原生窗口与菜单栏常驻',
    ingressMessage: '查看当前 Runner 执行日志，并切换默认人物卡为小云',
    boundaryTitle: '仅监听 127.0.0.1 私有通道',
    boundaryDetail: 'Bearer Token 鉴权，拒绝跨站 Origin 与明文凭据',
    executorTitle: 'Runner · Daemon · 人物卡',
    executorDetail: '统一启停两个独立无头进程，即时预览输出',
    responseLines: [
      'Runner 运行中（空闲，已连接云待办 SSE）',
      'Daemon 已连接企业微信，2 个任务正在执行',
      '人物卡库已同步：当前激活 xiaoyun 修订版',
    ],
    laneY: 150,
    expression: 'idle',
  },
]

export const theaterScenarios: TheaterScenario[] = [
  {
    id: 'codex',
    label: 'QQ 遥控与审批',
    title: '发一条私聊，在手机上完成编码与审批',
    summary: '无需公网回调或内网穿透。遇到需要提权的命令时，机器人先回传完整详情，等你单次批准后才会执行。',
    channelName: 'QQ 官方私聊',
    executorLabel: 'Codex app-server stdio',
    steps: [
      {
        actor: 'user',
        speaker: '你',
        text: '/project el-bot 给文档构建补上死链检查，不要直接提交。',
        traceTitle: '鉴权与去重通过',
        traceDetail: '核对主人 openid 与项目白名单，写入持久化任务队列',
      },
      {
        actor: 'bot',
        speaker: 'el-bot',
        text: '已启动任务（项目 el-bot），正在检查 vitepress 配置与现有脚本。',
        traceTitle: '本机 stdio 会话恢复',
        traceDetail: '按项目维度续聊独立线程，单任务准入防止并发改写工作区',
      },
      {
        actor: 'approval',
        speaker: '审批请求',
        text: '请求执行校验脚本以确认新增页面链接可达。',
        traceTitle: '执行前挂起等待授权',
        traceDetail: '未批准前命令不会下发；拒绝或超时均保持工作区原状',
        approvalMeta: {
          requestId: 'A-108',
          command: 'pnpm docs:build',
          scope: '单次批准，不扩大目录权限',
        },
      },
      {
        actor: 'bot',
        speaker: 'el-bot',
        text: '审批 A-108 已执行一次，构建通过，未发现死链。改动留在工作区等待审阅。',
        traceTitle: '结果回传与审计落盘',
        traceDetail: '保留 /result 查询与 /stop 终端中止能力，不会重放历史任务',
      },
    ],
  },
  {
    id: 'wecom-daemon',
    label: '企微本地闭环',
    title: '消息与附件留在本机，直连 Paseo 调度',
    summary: 'el-bot daemon 只监听 127.0.0.1，将企业微信消息、引用和 AES 解密截图保存在本机私有目录，不经过任何外部中转。',
    channelName: '企业微信智能机器人',
    executorLabel: 'daemon.db + Paseo CLI',
    steps: [
      {
        actor: 'user',
        speaker: '成员',
        text: '设置页暗色模式卡片边框太重，附一张截图。',
        traceTitle: '长连接本地直收',
        traceDetail: 'wss://openws.work.weixin.qq.com 接收帧并剔除敏感头',
      },
      {
        actor: 'bot',
        speaker: 'el-bot daemon',
        text: '已接收文本与截图附件，归档为本地任务并匹配路由策略。',
        traceTitle: '附件 AES 解密（0600）',
        traceDetail: '写入 ~/.el-bot/daemon/ 并记录 SQLite 去重键',
      },
      {
        actor: 'approval',
        speaker: '路由判定',
        text: '命中 require_approval 策略，目标项目 web-app。',
        traceTitle: '剥离凭据环境变量',
        traceDetail: '调用 Paseo CLI 前剔除 WECOM_*、QQ_BOT_* 与 auth.token',
        approvalMeta: {
          requestId: 'T-42',
          command: 'paseo worktree create web-app',
          scope: '隔离分支，支持一键打开观测',
        },
      },
      {
        actor: 'bot',
        speaker: 'el-bot daemon',
        text: '已生成修复摘要与修改文件清单，并在原企业微信会话回复。',
        traceTitle: 'SSE 实时推送控制台',
        traceDetail: 'ElBot.app 同步刷新任务状态，日志自动脱敏 Token',
      },
    ],
  },
  {
    id: 'qq-group',
    label: '群聊与 /create',
    title: '群内安全隔离，私聊用 /create 即时定制指令',
    summary: '全量群消息仅进入观察与会话上下文，普通成员无法越权执行工具；主人可在私聊通过 /create 起草快捷回复与指令。',
    channelName: 'QQ 官方群聊与私聊',
    executorLabel: 'MessageContext + @el-bot/commands',
    steps: [
      {
        actor: 'user',
        speaker: '群成员',
        text: '大家今天发版几点开始？',
        traceTitle: '全量群消息隔离（addressed: false）',
        traceDetail: '保留附件与引用在 session.raw，不触发默认命令与工具',
      },
      {
        actor: 'user',
        speaker: '你（私聊）',
        text: '/create 添加快捷指令 发版说明，回复每周四 19:00 打包测试。',
        traceTitle: '校验主人私聊身份',
        traceDetail: '生成未生效草稿，等待确认卡片核对名称与权限边界',
      },
      {
        actor: 'approval',
        speaker: '创造模式草稿',
        text: '确认启用自定义命令「发版说明」？仅返回纯文本，不执行代码。',
        traceTitle: 'CommandCatalog 冲突检查',
        traceDetail: '避免覆盖内置帮助与系统命令，支持随时停用或回滚',
        approvalMeta: {
          requestId: 'C-09',
          command: '发版说明 -> 静态文本回复',
          scope: '零任意代码执行风险',
        },
      },
      {
        actor: 'bot',
        speaker: 'el-bot',
        text: '指令已生效。在群内 @小云 发版说明 或私聊直接发送即可触发。',
        traceTitle: '跨平台路由实时更新',
        traceDetail: '命令命中后终止后续 hooks，避免重复应答',
      },
    ],
  },
  {
    id: 'multi-agent',
    label: '多程序与人物卡',
    title: '一个 CLI 管理多实例，人物卡随时预览回滚',
    summary: '通过 --profile 隔离 Codex、CodeBuddy 与 DeepSeek Harness（dsh），切换人物卡后下次会话自动生效，支持完整版本回滚。',
    channelName: 'el-bot agent CLI',
    executorLabel: 'ACP stdio + @el-bot/persona',
    steps: [
      {
        actor: 'user',
        speaker: '你（终端）',
        text: 'el-bot agent --profile dsh init --agent dsh --project /repo',
        traceTitle: '创建独立实例目录',
        traceDetail: '~/.el-bot/codex/dsh/ 隔离配置、凭据与状态锁',
      },
      {
        actor: 'bot',
        speaker: '预检报告',
        text: 'Node 版本符合要求，dsh ACP 握手通过，QQ 凭据就绪。',
        traceTitle: '只读诊断 check --all --json',
        traceDetail: '不执行模型 turn，安全验证连接与目录权限',
      },
      {
        actor: 'user',
        speaker: '你（控制台）',
        text: '导入人物卡 xiaoyun.md，预览历史修订并设为当前激活。',
        traceTitle: '内容哈希锁定修订版',
        traceDetail: '本地导入或 HTTPS 拉取不自动生效，需明确切换',
      },
      {
        actor: 'bot',
        speaker: 'el-bot',
        text: '人物卡已切换，进行中的任务继续完成，下一条新会话自动加载。',
        traceTitle: '原生端与 Web 共用同一份库',
        traceDetail: '支持随时恢复默认人设或回滚到任意历史版本',
      },
    ],
  },
]

export const macosSections: MacosSection[] = [
  {
    id: 'runner',
    group: '工作区',
    title: 'AI 执行预览',
    subtitle: '实时观测 Runner 正在执行的 worktree、模型与流式日志。',
    menuState: 'running',
    menuLabel: '执行中',
    aura: true,
    primaryLine: '正在处理：优化文档页动效与导航结构（el-bot）',
    rows: [
      { label: '执行引擎', value: 'codex (local worktree)', tone: 'ok' },
      { label: '来源通道', value: 'QQ 派单 / 云待办 SSE', tone: 'muted' },
      { label: '工作分支', value: 'main (工作区已隔离)', tone: 'muted' },
      { label: '当前状态', value: '正在生成组件与类型校验', tone: 'ok' },
    ],
    streamLines: [
      '[runner] picked task #184 from local queue',
      '[worktree] verified clean target directory',
      '[agent] updating HeroSignalStage.vue & custom.scss',
      '[check] pnpm typecheck:docs pending...',
    ],
  },
  {
    id: 'tasks',
    group: '工作区',
    title: '任务流水线',
    subtitle: '统一查看本机 Daemon 待审批、运行中与已完成的任务记录。',
    menuState: 'approval',
    menuLabel: '1 待审批',
    aura: false,
    primaryLine: '待确认任务 T-42：首页暗色模式边框微调（web-app）',
    rows: [
      { label: 'T-42 企微反馈', value: '等待人工批准', tone: 'warn' },
      { label: 'T-41 错别字修正', value: '已完成（自动派发）', tone: 'ok' },
      { label: 'T-40 思路记录', value: '仅归档待办', tone: 'muted' },
      { label: '并发上限', value: '2 个 worktree', tone: 'muted' },
    ],
    streamLines: [
      '[daemon] policy matched: require_approval',
      '[sqlite] stored encrypted attachment metadata (0600)',
      '[paseo] awaiting approval before worktree create',
    ],
  },
  {
    id: 'health',
    group: '工作区',
    title: '通道与健康',
    subtitle: '分别监控本机 Runner 与 Daemon 启停状态、重连次数与心跳。',
    menuState: 'idle',
    menuLabel: '通道就绪',
    aura: false,
    primaryLine: '所有官方通道运行正常，未发现凭据泄漏或越权来源。',
    rows: [
      { label: '官方 QQ 私聊/群', value: 'WebSocket 已连接', tone: 'ok' },
      { label: '企业微信智能机器人', value: 'wss 长连接已就绪', tone: 'ok' },
      { label: 'Daemon 控制接口', value: '127.0.0.1:8790 (Token)', tone: 'ok' },
      { label: 'Runner 后台进程', value: '独立运行，按需启停', tone: 'muted' },
    ],
    streamLines: [
      '[health] qq official gateway heartbeat ok (28ms)',
      '[health] wecom long-connection subscribed',
      '[security] cross-origin request guard enabled',
    ],
  },
  {
    id: 'routing',
    group: '策略与资产',
    title: '路由与策略',
    subtitle: '按项目、关键词和发送者白名单控制自动派发或人工审批。',
    menuState: 'idle',
    menuLabel: '策略生效',
    aura: false,
    primaryLine: '默认策略：require_approval（未命中规则时一律先审批）',
    rows: [
      { label: '文档小改动', value: 'auto_dispatch -> my-app', tone: 'ok' },
      { label: '灵感与建议', value: 'todo_only（仅归档）', tone: 'muted' },
      { label: '发送者校验', value: '允许名单已启用', tone: 'ok' },
      { label: '环境变量隔离', value: '已剔除 WECOM_* / QQ_BOT_*', tone: 'ok' },
    ],
    streamLines: [
      '[routing] rule #1 priority=10 matched keywords',
      '[routing] fallback defaultPolicy=require_approval',
    ],
  },
  {
    id: 'personas',
    group: '策略与资产',
    title: '人物卡',
    subtitle: '在原生界面浏览、切换和回滚便携式 Markdown 人物卡。',
    menuState: 'idle',
    menuLabel: 'xiaoyun',
    aura: false,
    primaryLine: '当前激活：小云（xiaoyun），CC-BY-NC-SA-4.0',
    rows: [
      { label: '修订摘要', value: 'sha256 已校验不可变快照', tone: 'ok' },
      { label: '导入方式', value: '本地文件 / HTTPS 原文', tone: 'muted' },
      { label: '切换时机', value: '下一次新会话生效', tone: 'muted' },
      { label: '恢复默认', value: '随时一键回退', tone: 'ok' },
    ],
    streamLines: [
      '[persona] library synced: 3 cards available',
      '[persona] active revision preserved for ongoing turn',
    ],
  },
  {
    id: 'cloud',
    group: '策略与资产',
    title: '云端 DSH',
    subtitle: '按需配对自托管 DSH，原生聊天或内嵌工作区无缝切换。',
    menuState: 'idle',
    menuLabel: '按需连接',
    aura: false,
    primaryLine: '已配对实例采用独立设备凭据，上游 Cookie 不离开服务端。',
    rows: [
      { label: '默认模式', value: '原生会话列表与聊天', tone: 'ok' },
      { label: '网页票据', value: '一次性交换，可随时撤销', tone: 'ok' },
      { label: '凭据存储', value: '本机私有 0600 文件', tone: 'ok' },
      { label: 'SSH 发现', value: '支持自定义排除规则', tone: 'muted' },
    ],
    streamLines: [
      '[dsh] device token verified via HTTPS origin',
      '[dsh] proxy ready for on-demand web workspace',
    ],
  },
]

export const codeSamples: CodeSample[] = [
  {
    id: 'qq',
    label: '官方 QQ',
    filename: 'el-bot.config.ts',
    note: 'WebSocket 主动出站，同时支持 C2C 私聊、群 @ 与全量群消息。',
    code: `import process from 'node:process'
import { qqPlugin } from '@el-bot/plugin-qq'
import { defineConfig } from 'el-bot'

export default defineConfig({
  bot: {
    name: '小云',
    plugins: [
      qqPlugin({
        appId: process.env.QQ_BOT_APP_ID!,
        secret: process.env.QQ_BOT_SECRET!,
      }),
    ],
  },
})`,
  },
  {
    id: 'wecom',
    label: '企业微信',
    filename: 'el-bot.config.ts',
    note: '官方智能机器人长连接收发，也可切换 botType: "webhook" 做群通知推送。',
    code: `import process from 'node:process'
import { wecomPlugin } from '@el-bot/plugin-wecom'
import { defineConfig } from 'el-bot'

export default defineConfig({
  bot: {
    name: '小云',
    plugins: [
      wecomPlugin({
        id: 'work',
        botId: process.env.WECOM_BOT_ID!,
        secret: process.env.WECOM_BOT_SECRET!,
      }),
    ],
  },
})`,
  },
  {
    id: 'plugin',
    label: '自定义插件',
    filename: 'plugins/ping.ts',
    note: '一套命令和 MessageContext 钩子同时运行在官方 QQ 与企业微信上。',
    code: `import { defineBotPlugin, onSession } from 'el-bot'

export default defineBotPlugin({
  pkg: { name: 'ping', description: '检查机器人在线状态' },
  setup(bot) {
    bot.command('ping')
      .description('回复 pong')
      .action(() => 'pong')

    onSession(async (session) => {
      if (session.text === '你好')
        await session.reply('你好，我已在线。')
    })
  },
})`,
  },
  {
    id: 'cli',
    label: 'CLI 接入',
    filename: 'terminal',
    note: '用统一 CLI 初始化独立 profile，先做只读诊断，再启动官方连接。',
    code: `pnpm add -g el-bot@next
el-bot agent --profile work init --agent codex --project /path/to/repo
el-bot agent --profile work check --all
el-bot agent --profile work start`,
  },
]
