export type TaskStatus =
  | 'received'
  | 'triaging'
  | 'pending_approval'
  | 'queued'
  | 'dispatched'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type ExecutionPolicy = 'todo_only' | 'require_approval' | 'auto_dispatch'

export type RiskLevel = 'low' | 'medium' | 'high'

export type ChannelName = 'wecom' | 'qq' | 'tapd' | 'smartsheet' | 'clipboard' | 'manual'

export type ExecutorType = 'paseo' | 'ssh' | 'local'

export interface LocalAttachment {
  kind: 'image' | 'file' | 'video'
  filename: string
  path: string
  sizeBytes: number
  mimeType?: string
}

export interface QuotedBlock {
  msgtype: string
  text?: string
  attachmentCount: number
}

export interface ApprovalCardPayload {
  taskId: string
  shortId: string
  title: string
  summary: string
  targetProject?: string
  riskLevel: RiskLevel
  suggestedAction: string
}

export interface ReplyHandle {
  replyText: (content: string) => Promise<void>
  sendApprovalCard?: (card: ApprovalCardPayload) => Promise<void>
  sendProactive?: (content: string) => Promise<void>
}

export interface IncomingTaskEvent {
  channel: ChannelName
  externalMessageId: string
  receivedAt: string
  sender: {
    id: string
    name?: string
  }
  chat: {
    type: 'dm' | 'group'
    id: string
  }
  text: string
  quote?: QuotedBlock
  attachments: LocalAttachment[]
  sourceUrl?: string
  sourceMeta?: Record<string, string>
  reply: ReplyHandle
}

export interface IncomingApprovalAction {
  channel: ChannelName
  taskIdOrShortId: string
  decision: 'approve' | 'todo_only' | 'cancel'
  senderId: string
  chatId: string
  reply: ReplyHandle
  updateCard?: (statusText: string) => Promise<void>
}

export interface IncomingChatCommand {
  channel: ChannelName
  kind: 'tasks' | 'status' | 'followup' | 'bind_smartsheet'
  taskIdOrShortId?: string
  project?: string
  docUrl?: string
  sheetTitle?: string
  text?: string
  senderId: string
  chatId: string
  reply: ReplyHandle
}

export interface ChannelHealth {
  channel: ChannelName
  enabled: boolean
  status: 'connected' | 'connecting' | 'disconnected' | 'error' | 'disabled'
  lastHeartbeatAt?: string
  lastEventAt?: string
  reconnectCount: number
  lastError?: string
}

export interface IngressAdapterCallbacks {
  onTaskEvent: (event: IncomingTaskEvent) => Promise<void>
  onApprovalAction: (action: IncomingApprovalAction) => Promise<void>
  onChatCommand?: (command: IncomingChatCommand) => Promise<void>
  onHealthChange: (health: ChannelHealth) => void
}

export interface TaskOutcomeEvent {
  stage: 'dispatched' | 'running' | 'completed' | 'failed'
  summary?: string
  branch?: string
  mrUrl?: string
  changedFiles?: string[]
  errorMessage?: string
}

export interface IngressAdapter {
  readonly channel: ChannelName
  start: (callbacks: IngressAdapterCallbacks) => Promise<void>
  stop: () => Promise<void>
  getHealth: () => ChannelHealth
  sendProactive?: (chatId: string, content: string) => Promise<void>
  reportOutcome?: (task: TaskRecord, outcome: TaskOutcomeEvent) => Promise<void>
}

export interface ProjectDeliveryConfig {
  mode: 'review_only' | 'create_pr_mr'
  verifyCommand?: string
  prCommand?: string
  targetBranch?: string
}

export interface ProjectSmartsheetBinding {
  id?: string
  enabled?: boolean
  docId?: string
  docUrl?: string
  sheetTitle: string
  whereSql?: string
  limit?: number
  writeback?: boolean
  fields: SmartsheetFieldMapping
  statusValues?: SmartsheetStatusValues
}

export interface SmartsheetFieldSchema {
  title: string
  type: string
  options?: string[]
}

export interface SmartsheetSheetInspection {
  title: string
  fieldCount: number
  recordCount: number
  fields: SmartsheetFieldSchema[]
  suggestedBinding: ProjectSmartsheetBinding
}

export interface SmartsheetInspectionResult {
  docId: string
  docUrl?: string
  docName?: string
  sheets: SmartsheetSheetInspection[]
}

export interface ProjectMapping {
  name: string
  path: string
  executor?: ExecutorType
  sshHost?: string
  paseoProjectId?: string
  paseoHost?: string
  provider?: string
  mode?: string
  baseBranch?: string
  delivery?: ProjectDeliveryConfig
  smartsheets?: ProjectSmartsheetBinding[]
}

export interface RoutingRule {
  id: string
  name: string
  enabled: boolean
  priority: number
  project: string
  policy: ExecutionPolicy
  channels?: ChannelName[]
  prefixes?: string[]
  keywords?: string[]
  senderIds?: string[]
  chatIds?: string[]
  provider?: string
  mode?: string
}

export interface TriageResult {
  title: string
  summary: string
  targetProject?: string
  suggestedAction: string
  riskLevel: RiskLevel
  policy: ExecutionPolicy
  matchedRuleId?: string
  downgradedReason?: string
  provider?: string
  mode?: string
}

export interface TaskRecord {
  id: string
  shortId: string
  channel: ChannelName
  externalMessageId: string
  senderId: string
  senderName?: string
  chatType: 'dm' | 'group'
  chatId: string
  rawText: string
  quote?: QuotedBlock
  attachments: LocalAttachment[]
  status: TaskStatus
  title: string
  summary: string
  targetProject?: string
  suggestedAction: string
  riskLevel: RiskLevel
  policy: ExecutionPolicy
  matchedRuleId?: string
  downgradedReason?: string
  provider?: string
  mode?: string
  todoPath?: string
  paseoHost?: string
  paseoWorkspaceId?: string
  paseoAgentId?: string
  paseoBranch?: string
  paseoState?: string
  sourceUrl?: string
  sourceMeta?: Record<string, string>
  mrUrl?: string
  resultSummary?: string
  changedFiles: string[]
  errorMessage?: string
  needsInputPrompt?: string
  createdAt: string
  updatedAt: string
  completedAt?: string
}

export interface TaskTimelineEvent {
  id: number
  taskId: string
  type: string
  message: string
  createdAt: string
}

export interface PaseoHealth {
  available: boolean
  serverId?: string
  version?: string
  lastCheckedAt: string
  lastError?: string
}

export interface PaseoProject {
  projectId: string
  name: string
  path: string
  kind?: string
}

export interface PaseoWorkspaceResult {
  workspaceId: string
  branch?: string
  cwd?: string
}

export interface PaseoAgentInspection {
  agentId: string
  status: string
  workspaceId?: string
  cwd?: string
  branch?: string
  pendingPermissions: number
  needsInput: boolean
  lastError?: string
}

export interface DaemonLogEntry {
  timestamp: string
  level: 'info' | 'warn' | 'error'
  scope: string
  message: string
}

export type DaemonEvent =
  | { type: 'snapshot', timestamp: string, data: DaemonSnapshot }
  | { type: 'task_updated', timestamp: string, data: { task: TaskRecord } }
  | { type: 'task_event', timestamp: string, data: { event: TaskTimelineEvent } }
  | { type: 'channel_health', timestamp: string, data: { channel: ChannelHealth } }
  | { type: 'paseo_health', timestamp: string, data: { paseo: PaseoHealth } }
  | { type: 'daemon_state', timestamp: string, data: { paused: boolean } }
  | { type: 'routing_updated', timestamp: string, data: { routing: RoutingConfig } }
  | { type: 'log', timestamp: string, data: { entry: DaemonLogEntry } }

export interface DaemonSnapshot {
  startedAt: string
  paused: boolean
  pid?: number
  port?: number
  url?: string
  tokenFile?: string
  configPath?: string
  channels: ChannelHealth[]
  paseo: PaseoHealth
  tasks: TaskRecord[]
  routing: RoutingConfig
  logs: DaemonLogEntry[]
  uiEnabled: boolean
}

export interface DaemonRuntimeInfo {
  pid: number
  host: '127.0.0.1'
  port: number
  uiEnabled: boolean
  startedAt: string
}

export interface RoutingConfig {
  defaultPolicy: ExecutionPolicy
  defaultProject?: string
  projects: ProjectMapping[]
  rules: RoutingRule[]
}

export interface WecomChannelConfig {
  enabled: boolean
  botId: string
  secret: string
  wsUrl?: string
  heartbeatIntervalMs?: number
  allowedSenderIds?: string[]
  allowedChatIds?: string[]
}

export interface TapdWorkspaceConfig {
  workspaceId: string
  project?: string
  owners?: string[]
  statuses?: string[]
  labels?: string[]
  createdAfter?: string
  limit?: number
}

export interface TapdChannelConfig {
  enabled: boolean
  apiBaseUrl?: string
  webBaseUrl?: string
  bugUrlTemplate?: string
  apiUser?: string
  apiPassword?: string
  apiToken?: string
  tokenCommand?: string[]
  tokenCacheMs?: number
  pollIntervalMs?: number
  writeback?: boolean
  commentAuthor?: string
  resolvedStatus?: string
  workspaces: TapdWorkspaceConfig[]
}

export interface SmartsheetFieldMapping {
  title: string
  description?: string
  project?: string
  owner?: string
  status?: string
  mrUrl?: string
  result?: string
}

export interface SmartsheetStatusValues {
  dispatched?: string
  running?: string
  completed?: string
  failed?: string
}

export interface SmartsheetTargetConfig {
  id: string
  docId: string
  docUrl?: string
  sheetTitle: string
  defaultProject?: string
  whereSql?: string
  limit?: number
  writeback?: boolean
  fields: SmartsheetFieldMapping
  statusValues?: SmartsheetStatusValues
}

export interface SmartsheetChannelConfig {
  enabled: boolean
  executable?: string
  pollIntervalMs?: number
  targets: SmartsheetTargetConfig[]
}

export interface DaemonNotificationsConfig {
  wecomChatId?: string
}

export interface DaemonServerConfig {
  host: '127.0.0.1'
  port: number
}

export interface DaemonUiConfig {
  enabled: boolean
}

export interface SshExecutorConfig {
  enabled?: boolean
  defaultHost?: string
  sshExecutable?: string
  scpExecutable?: string
  remoteRunRoot?: string
  remoteWorktreeRoot?: string
  defaultProvider?: string
  defaultMode?: string
}

export interface LocalExecutorConfig {
  enabled?: boolean
  runRoot?: string
  worktreeRoot?: string
  defaultProvider?: string
  defaultMode?: string
}

export interface CraftHubIntegrationConfig {
  enabled?: boolean
  dataDir?: string
  syncOnRoutingUpdate?: boolean
  trustedOnly?: boolean
  dedupHandoffs?: boolean
}

export interface CraftHubProjectInfo {
  id: string
  name: string
  path: string
  trust: 'trusted' | 'untrusted'
  addedAt?: string
  alreadyBound: boolean
  boundProjectName?: string
}

export interface CraftHubSyncResult {
  available: boolean
  dataDir?: string
  projectsFile?: string
  imported: Array<{ name: string, path: string }>
  exported: Array<{ name: string, path: string }>
  skipped: Array<{ name: string, path: string, reason: string }>
}

export interface PaseoConfig {
  executable: string
  host?: string
  defaultProvider: string
  defaultMode?: string
  defaultBaseBranch?: string
  pollIntervalMs: number
  maxConcurrent: number
  timeoutMs: number
}

export interface DaemonConfig {
  version: 1
  server: DaemonServerConfig
  ui: DaemonUiConfig
  paseo: PaseoConfig
  ssh?: SshExecutorConfig
  local?: LocalExecutorConfig
  craftHub?: CraftHubIntegrationConfig
  wecom?: WecomChannelConfig
  tapd?: TapdChannelConfig
  smartsheet?: SmartsheetChannelConfig
  notifications?: DaemonNotificationsConfig
  routing: RoutingConfig
}

export interface DaemonPaths {
  baseDir: string
  config: string
  envFile: string
  db: string
  attachmentsDir: string
  todosDir: string
  tokenFile: string
  runtimeFile: string
  lockFile: string
  logFile: string
}
