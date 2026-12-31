import Foundation

public enum TaskStatus: String, Codable, Sendable, CaseIterable {
    case received
    case triaging
    case pendingApproval = "pending_approval"
    case queued
    case dispatched
    case running
    case completed
    case failed
    case cancelled

    public var label: String {
        switch self {
        case .received: "已接收"
        case .triaging: "分诊中"
        case .pendingApproval: "待审批"
        case .queued: "队列中"
        case .dispatched: "已派发"
        case .running: "运行中"
        case .completed: "已完成"
        case .failed: "失败"
        case .cancelled: "已取消"
        }
    }

    public var isActive: Bool {
        switch self {
        case .received, .triaging, .queued, .dispatched, .running:
            true
        default:
            false
        }
    }

    public var canApprove: Bool {
        self == .pendingApproval
    }

    public var canArchiveTodo: Bool {
        self == .pendingApproval || self == .queued
    }

    public var canRetry: Bool {
        self == .failed || self == .cancelled
    }

    public var canCancel: Bool {
        self != .completed && self != .cancelled
    }
}

public enum ExecutionPolicy: String, Codable, Sendable, CaseIterable {
    case todoOnly = "todo_only"
    case requireApproval = "require_approval"
    case autoDispatch = "auto_dispatch"

    public var label: String {
        switch self {
        case .todoOnly: "仅存待办"
        case .requireApproval: "人工审批"
        case .autoDispatch: "自动派发"
        }
    }
}

public enum RiskLevel: String, Codable, Sendable, CaseIterable {
    case low
    case medium
    case high

    public var label: String {
        switch self {
        case .low: "低风险"
        case .medium: "中风险"
        case .high: "高风险"
        }
    }
}

public enum ChannelName: String, Codable, Sendable, CaseIterable {
    case wecom
    case qq
    case tapd
    case smartsheet
    case clipboard
    case manual

    public var label: String {
        switch self {
        case .wecom: "企业微信"
        case .qq: "QQ"
        case .tapd: "TAPD"
        case .smartsheet: "企微智能表格"
        case .clipboard: "剪贴板"
        case .manual: "本地投递"
        }
    }
}

public struct LocalAttachment: Codable, Sendable, Equatable, Identifiable {
    public var id: String { path }
    public let kind: String
    public let filename: String
    public let path: String
    public let sizeBytes: Int
    public let mimeType: String?

    public init(kind: String, filename: String, path: String, sizeBytes: Int, mimeType: String? = nil) {
        self.kind = kind
        self.filename = filename
        self.path = path
        self.sizeBytes = sizeBytes
        self.mimeType = mimeType
    }
}

public struct QuotedBlock: Codable, Sendable, Equatable {
    public let msgtype: String
    public let text: String?
    public let attachmentCount: Int

    public init(msgtype: String, text: String? = nil, attachmentCount: Int = 0) {
        self.msgtype = msgtype
        self.text = text
        self.attachmentCount = attachmentCount
    }
}

public struct TaskRecord: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let shortId: String
    public let channel: ChannelName
    public let externalMessageId: String
    public let senderId: String
    public let senderName: String?
    public let chatType: String
    public let chatId: String
    public let rawText: String
    public let quote: QuotedBlock?
    public let attachments: [LocalAttachment]
    public let status: TaskStatus
    public let title: String
    public let summary: String
    public let targetProject: String?
    public let suggestedAction: String
    public let riskLevel: RiskLevel
    public let policy: ExecutionPolicy
    public let matchedRuleId: String?
    public let downgradedReason: String?
    public let provider: String?
    public let mode: String?
    public let todoPath: String?
    public let paseoHost: String?
    public let paseoWorkspaceId: String?
    public let paseoAgentId: String?
    public let paseoBranch: String?
    public let paseoState: String?
    public let sourceUrl: String?
    public let mrUrl: String?
    public let resultSummary: String?
    public let changedFiles: [String]
    public let errorMessage: String?
    public let needsInputPrompt: String?
    public let createdAt: String
    public let updatedAt: String
    public let completedAt: String?

    public var displaySender: String {
        if let senderName, !senderName.isEmpty {
            return senderName
        }
        return senderId
    }
}

public struct TaskTimelineEvent: Codable, Sendable, Equatable, Identifiable {
    public let id: Int
    public let taskId: String
    public let type: String
    public let message: String
    public let createdAt: String
}

public struct ChannelHealth: Codable, Sendable, Equatable, Identifiable {
    public var id: String { channel.rawValue }
    public let channel: ChannelName
    public let enabled: Bool
    public let status: String
    public let lastHeartbeatAt: String?
    public let lastEventAt: String?
    public let reconnectCount: Int
    public let lastError: String?
}

public struct PaseoHealth: Codable, Sendable, Equatable {
    public let available: Bool
    public let serverId: String?
    public let version: String?
    public let lastCheckedAt: String
    public let lastError: String?

    public init(available: Bool, serverId: String? = nil, version: String? = nil, lastCheckedAt: String = "", lastError: String? = nil) {
        self.available = available
        self.serverId = serverId
        self.version = version
        self.lastCheckedAt = lastCheckedAt
        self.lastError = lastError
    }
}

public struct PaseoProject: Codable, Sendable, Equatable, Identifiable {
    public var id: String { projectId }
    public let projectId: String
    public let name: String
    public let path: String
    public let kind: String?
}

public struct DaemonLogEntry: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(timestamp)-\(scope)-\(message.hashValue)" }
    public let timestamp: String
    public let level: String
    public let scope: String
    public let message: String
}

public struct ProjectDeliveryConfig: Codable, Sendable, Equatable {
    public var mode: String
    public var verifyCommand: String?
    public var prCommand: String?
    public var targetBranch: String?

    public init(
        mode: String = "review_only",
        verifyCommand: String? = nil,
        prCommand: String? = nil,
        targetBranch: String? = nil
    ) {
        self.mode = mode
        self.verifyCommand = verifyCommand
        self.prCommand = prCommand
        self.targetBranch = targetBranch
    }
}

public struct SmartsheetFieldMapping: Codable, Sendable, Equatable {
    public var title: String
    public var description: String?
    public var project: String?
    public var owner: String?
    public var status: String?
    public var mrUrl: String?
    public var result: String?

    public init(
        title: String = "问题描述",
        description: String? = "补充说明",
        project: String? = nil,
        owner: String? = nil,
        status: String? = "状态",
        mrUrl: String? = "MR链接",
        result: String? = "处理结果"
    ) {
        self.title = title
        self.description = description
        self.project = project
        self.owner = owner
        self.status = status
        self.mrUrl = mrUrl
        self.result = result
    }
}

public struct SmartsheetStatusValues: Codable, Sendable, Equatable {
    public var dispatched: String?
    public var running: String?
    public var completed: String?
    public var failed: String?

    public init(
        dispatched: String? = "处理中",
        running: String? = "处理中",
        completed: String? = "待验收",
        failed: String? = "处理失败"
    ) {
        self.dispatched = dispatched
        self.running = running
        self.completed = completed
        self.failed = failed
    }
}

public struct ProjectSmartsheetBinding: Codable, Sendable, Equatable, Identifiable {
    public var id: String?
    public var enabled: Bool?
    public var docId: String?
    public var docUrl: String?
    public var sheetTitle: String
    public var whereSql: String?
    public var limit: Int?
    public var writeback: Bool?
    public var fields: SmartsheetFieldMapping
    public var statusValues: SmartsheetStatusValues?

    public var stableID: String {
        id ?? "\(docUrl ?? docId ?? "")::\(sheetTitle)"
    }

    public init(
        id: String? = nil,
        enabled: Bool? = true,
        docId: String? = nil,
        docUrl: String? = nil,
        sheetTitle: String = "走查问题",
        whereSql: String? = nil,
        limit: Int? = nil,
        writeback: Bool? = true,
        fields: SmartsheetFieldMapping = SmartsheetFieldMapping(),
        statusValues: SmartsheetStatusValues? = SmartsheetStatusValues()
    ) {
        self.id = id
        self.enabled = enabled
        self.docId = docId
        self.docUrl = docUrl
        self.sheetTitle = sheetTitle
        self.whereSql = whereSql
        self.limit = limit
        self.writeback = writeback
        self.fields = fields
        self.statusValues = statusValues
    }
}

public struct ProjectMapping: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(name)::\(path)" }
    public var name: String
    public var path: String
    public var executor: String?
    public var sshHost: String?
    public var paseoProjectId: String?
    public var paseoHost: String?
    public var provider: String?
    public var mode: String?
    public var baseBranch: String?
    public var delivery: ProjectDeliveryConfig?
    public var smartsheets: [ProjectSmartsheetBinding]?

    public init(
        name: String,
        path: String,
        executor: String? = nil,
        sshHost: String? = nil,
        paseoProjectId: String? = nil,
        paseoHost: String? = nil,
        provider: String? = nil,
        mode: String? = nil,
        baseBranch: String? = nil,
        delivery: ProjectDeliveryConfig? = nil,
        smartsheets: [ProjectSmartsheetBinding]? = nil
    ) {
        self.name = name
        self.path = path
        self.executor = executor
        self.sshHost = sshHost
        self.paseoProjectId = paseoProjectId
        self.paseoHost = paseoHost
        self.provider = provider
        self.mode = mode
        self.baseBranch = baseBranch
        self.delivery = delivery
        self.smartsheets = smartsheets
    }
}

public struct RoutingRule: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    public var enabled: Bool
    public var priority: Double
    public var project: String
    public var policy: ExecutionPolicy
    public var channels: [ChannelName]?
    public var prefixes: [String]?
    public var keywords: [String]?
    public var senderIds: [String]?
    public var chatIds: [String]?
    public var provider: String?
    public var mode: String?

    public init(
        id: String,
        name: String,
        enabled: Bool = true,
        priority: Double = 100,
        project: String,
        policy: ExecutionPolicy = .requireApproval,
        channels: [ChannelName]? = nil,
        prefixes: [String]? = nil,
        keywords: [String]? = nil,
        senderIds: [String]? = nil,
        chatIds: [String]? = nil,
        provider: String? = nil,
        mode: String? = nil
    ) {
        self.id = id
        self.name = name
        self.enabled = enabled
        self.priority = priority
        self.project = project
        self.policy = policy
        self.channels = channels
        self.prefixes = prefixes
        self.keywords = keywords
        self.senderIds = senderIds
        self.chatIds = chatIds
        self.provider = provider
        self.mode = mode
    }
}

public struct RoutingConfig: Codable, Sendable, Equatable {
    public var defaultPolicy: ExecutionPolicy
    public var defaultProject: String?
    public var projects: [ProjectMapping]
    public var rules: [RoutingRule]

    public init(
        defaultPolicy: ExecutionPolicy = .requireApproval,
        defaultProject: String? = nil,
        projects: [ProjectMapping] = [],
        rules: [RoutingRule] = []
    ) {
        self.defaultPolicy = defaultPolicy
        self.defaultProject = defaultProject
        self.projects = projects
        self.rules = rules
    }
}

public struct DaemonSnapshot: Codable, Sendable, Equatable {
    public let startedAt: String
    public let paused: Bool
    public let pid: Int?
    public let port: Int?
    public let url: String?
    public let tokenFile: String?
    public let configPath: String?
    public let channels: [ChannelHealth]
    public let paseo: PaseoHealth
    public let tasks: [TaskRecord]
    public let routing: RoutingConfig
    public let logs: [DaemonLogEntry]
    public let uiEnabled: Bool
}

public struct DaemonRuntimeInfo: Codable, Sendable, Equatable {
    public let pid: Int
    public let host: String
    public let port: Int
    public let uiEnabled: Bool
    public let startedAt: String

    public init(pid: Int, host: String, port: Int, uiEnabled: Bool, startedAt: String) {
        self.pid = pid
        self.host = host
        self.port = port
        self.uiEnabled = uiEnabled
        self.startedAt = startedAt
    }
}

// MARK: - API Envelopes

public struct HealthResponse: Codable, Sendable, Equatable {
    public let ok: Bool
    public let startedAt: String
    public let paused: Bool
    public let pid: Int?
    public let port: Int?
    public let url: String?
    public let tokenFile: String?
    public let configPath: String?
    public let uiEnabled: Bool
    public let channels: [ChannelHealth]
    public let paseo: PaseoHealth
    public let logs: [DaemonLogEntry]
}

public struct TasksResponse: Codable, Sendable {
    public let ok: Bool
    public let tasks: [TaskRecord]
}

public struct TaskDetailResponse: Codable, Sendable {
    public let ok: Bool
    public let task: TaskRecord
    public let events: [TaskTimelineEvent]
}

public struct TaskMutationResponse: Codable, Sendable {
    public let ok: Bool
    public let task: TaskRecord
}

public struct RoutingResponse: Codable, Sendable {
    public let ok: Bool
    public let routing: RoutingConfig
}

public struct PaseoProjectsResponse: Codable, Sendable {
    public let ok: Bool
    public let projects: [PaseoProject]
}

public struct PaseoRefreshResponse: Codable, Sendable {
    public let ok: Bool
    public let paseo: PaseoHealth
}

public struct PauseResponse: Codable, Sendable {
    public let ok: Bool
    public let paused: Bool
}

public struct OpenPaseoResponse: Codable, Sendable {
    public let ok: Bool
    public let opened: Bool
    public let agentId: String
}

public struct CraftHubProject: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let path: String
    public let trust: String
    public let addedAt: String?
    public let alreadyBound: Bool
    public let boundProjectName: String?
}

public struct CraftHubSyncItem: Codable, Sendable, Equatable {
    public let name: String
    public let path: String
}

public struct CraftHubSkippedItem: Codable, Sendable, Equatable {
    public let name: String
    public let path: String
    public let reason: String
}

public struct CraftHubProjectsResponse: Codable, Sendable {
    public let ok: Bool
    public let available: Bool
    public let dataDir: String?
    public let projectsFile: String?
    public let projects: [CraftHubProject]
}

public struct CraftHubSyncResponse: Codable, Sendable {
    public let ok: Bool
    public let available: Bool
    public let dataDir: String?
    public let projectsFile: String?
    public let imported: [CraftHubSyncItem]
    public let exported: [CraftHubSyncItem]
    public let skipped: [CraftHubSkippedItem]
    public let routing: RoutingConfig
}

public struct SmartsheetFieldSchema: Codable, Sendable, Equatable {
    public let title: String
    public let type: String
    public let options: [String]?
}

public struct SmartsheetSheetInspection: Codable, Sendable, Equatable, Identifiable {
    public var id: String { title }
    public let title: String
    public let fieldCount: Int
    public let recordCount: Int
    public let fields: [SmartsheetFieldSchema]
    public let suggestedBinding: ProjectSmartsheetBinding
}

public struct SmartsheetInspectResponse: Codable, Sendable, Equatable {
    public let ok: Bool
    public let docId: String
    public let docUrl: String?
    public let docName: String?
    public let sheets: [SmartsheetSheetInspection]
}

public struct SmartsheetBindResponse: Codable, Sendable, Equatable {
    public let ok: Bool
    public let project: String
    public let replaced: Bool
    public let docName: String?
    public let availableSheets: [String]
    public let binding: ProjectSmartsheetBinding
    public let routing: RoutingConfig
}

public struct ApiErrorResponse: Codable, Sendable {
    public let ok: Bool
    public let error: String
}

public struct EnsureDaemonResult: Codable, Sendable {
    public let ok: Bool
    public let alreadyRunning: Bool
    public let pid: Int
    public let port: Int
    public let url: String
    public let uiEnabled: Bool
    public let tokenFile: String
    public let config: String
}

// MARK: - SSE Events

public enum DaemonSSEEvent: Sendable, Equatable {
    case snapshot(DaemonSnapshot)
    case taskUpdated(TaskRecord)
    case taskEvent(TaskTimelineEvent)
    case channelHealth(ChannelHealth)
    case paseoHealth(PaseoHealth)
    case daemonState(paused: Bool)
    case routingUpdated(RoutingConfig)
    case log(DaemonLogEntry)

    private struct Envelope<T: Decodable>: Decodable {
        let type: String
        let data: T
    }

    private struct TypeOnly: Decodable {
        let type: String
    }

    private struct TaskWrapper: Decodable { let task: TaskRecord }
    private struct EventWrapper: Decodable { let event: TaskTimelineEvent }
    private struct ChannelWrapper: Decodable { let channel: ChannelHealth }
    private struct PaseoWrapper: Decodable { let paseo: PaseoHealth }
    private struct PauseWrapper: Decodable { let paused: Bool }
    private struct RoutingWrapper: Decodable { let routing: RoutingConfig }
    private struct LogWrapper: Decodable { let entry: DaemonLogEntry }

    public static func decode(from data: Data, decoder: JSONDecoder = JSONDecoder()) throws -> DaemonSSEEvent? {
        let head = try decoder.decode(TypeOnly.self, from: data)
        switch head.type {
        case "snapshot":
            return .snapshot(try decoder.decode(Envelope<DaemonSnapshot>.self, from: data).data)
        case "task_updated":
            return .taskUpdated(try decoder.decode(Envelope<TaskWrapper>.self, from: data).data.task)
        case "task_event":
            return .taskEvent(try decoder.decode(Envelope<EventWrapper>.self, from: data).data.event)
        case "channel_health":
            return .channelHealth(try decoder.decode(Envelope<ChannelWrapper>.self, from: data).data.channel)
        case "paseo_health":
            return .paseoHealth(try decoder.decode(Envelope<PaseoWrapper>.self, from: data).data.paseo)
        case "daemon_state":
            return .daemonState(paused: try decoder.decode(Envelope<PauseWrapper>.self, from: data).data.paused)
        case "routing_updated":
            return .routingUpdated(try decoder.decode(Envelope<RoutingWrapper>.self, from: data).data.routing)
        case "log":
            return .log(try decoder.decode(Envelope<LogWrapper>.self, from: data).data.entry)
        default:
            return nil
        }
    }
}
