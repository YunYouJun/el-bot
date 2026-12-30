import Darwin
import Foundation

public struct RunnerPaths: Sendable, Equatable {
    public let baseDir: URL
    public let configFile: URL
    public let stateFile: URL
    public let socketFile: URL
    public let logFile: URL
    public let lockFile: URL

    public init(baseDir: URL = RunnerPaths.defaultBaseDir(), configFile: URL? = nil, stateFile: URL? = nil) {
        self.baseDir = baseDir
        self.configFile = configFile ?? baseDir.appendingPathComponent("config.json")
        let resolvedState = stateFile ?? baseDir.appendingPathComponent("state.json")
        self.stateFile = resolvedState
        self.socketFile = URL(fileURLWithPath: resolvedState.path + ".sock")
        self.logFile = URL(fileURLWithPath: resolvedState.path + ".log")
        self.lockFile = URL(fileURLWithPath: resolvedState.path + ".lock")
    }

    public static func defaultBaseDir() -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".el-bot", isDirectory: true)
            .appendingPathComponent("runner", isDirectory: true)
    }
}

public struct FileFingerprint: Sendable, Equatable {
    public let modifiedAt: TimeInterval
    public let size: UInt64

    public init(modifiedAt: TimeInterval, size: UInt64) {
        self.modifiedAt = modifiedAt
        self.size = size
    }
}

public enum RunnerAgentDisplay {
    public static func isCodex(_ executor: String) -> Bool {
        let lower = executor.lowercased()
        return lower == "codex" || lower == "chatgpt" || lower == "astra"
    }

    public static func isAgy(_ executor: String) -> Bool {
        let lower = executor.lowercased()
        return lower == "agy" || lower == "antigravity" || lower == "neon"
    }

    public static func displayName(_ executor: String) -> String {
        if isCodex(executor) { return "ChatGPT (codex)" }
        if isAgy(executor) { return "Antigravity (agy)" }
        return executor
    }

    public static func shortName(_ executor: String) -> String {
        if isCodex(executor) { return "ChatGPT" }
        if isAgy(executor) { return "Antigravity" }
        return executor
    }
}

/// Non-secret summary of ~/.el-bot/runner/config.json (never stores channelId or tokens).
public struct RunnerConfigSummary: Sendable, Equatable {
    public let listTitle: String
    public let listScope: String
    public let defaultAgent: String
    public let agyAutoApprove: Bool
    public let repos: [String: String]
    public let worktreeRoot: String
    public let qqProjects: [String]
    public let qqModelProfile: String?

    public init(
        listTitle: String,
        listScope: String,
        defaultAgent: String,
        agyAutoApprove: Bool = false,
        repos: [String: String],
        worktreeRoot: String,
        qqProjects: [String],
        qqModelProfile: String?
    ) {
        self.listTitle = listTitle
        self.listScope = listScope
        self.defaultAgent = defaultAgent
        self.agyAutoApprove = agyAutoApprove
        self.repos = repos
        self.worktreeRoot = worktreeRoot
        self.qqProjects = qqProjects
        self.qqModelProfile = qqModelProfile
    }

    public static func decode(from data: Data, configDir: URL? = nil) throws -> RunnerConfigSummary {
        struct RawQQ: Decodable {
            let projects: [String]?
            let modelProfile: String?
        }
        struct RawConfig: Decodable {
            let listTitle: String?
            let listScope: String?
            let defaultAgent: String?
            let agyAutoApprove: Bool?
            let repos: [String: String]?
            let worktreeRoot: String?
            let qq: RawQQ?
        }
        let raw = try JSONDecoder().decode(RawConfig.self, from: data)
        var resolvedRepos: [String: String] = [:]
        for (name, path) in raw.repos ?? [:] {
            if path.hasPrefix("/") || configDir == nil {
                resolvedRepos[name] = path
            } else if let base = configDir {
                resolvedRepos[name] = base.appendingPathComponent(path).standardizedFileURL.path
            }
        }
        return RunnerConfigSummary(
            listTitle: raw.listTitle ?? "未命名清单",
            listScope: raw.listScope ?? "personal",
            defaultAgent: raw.defaultAgent ?? "agy",
            agyAutoApprove: raw.agyAutoApprove ?? false,
            repos: resolvedRepos,
            worktreeRoot: raw.worktreeRoot ?? "/tmp/ai-todo-worktrees",
            qqProjects: raw.qq?.projects ?? [],
            qqModelProfile: raw.qq?.modelProfile
        )
    }
}

public struct RunnerCurrentTask: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
    public let project: String
    public let action: String
    public let executor: String
    public let startedAt: String?
    public let branch: String?
    public let workdir: String?
    public let outputPreview: String?

    public var shortId: String { String(id.prefix(8)) }
}

public struct RunnerRecentRun: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(taskId)-\(finishedAt)" }
    public let taskId: String
    public let shortId: String
    public let title: String
    public let project: String
    public let action: String
    public let executor: String
    public let status: String
    public let branch: String?
    public let workdir: String?
    public let prUrl: String?
    public let startedAt: String
    public let finishedAt: String
    public let summary: String
}

public struct RunnerStatusSnapshot: Codable, Sendable, Equatable {
    public let phase: String
    public let pid: Int?
    public let startedAt: String?
    public let sse: String
    public let webhook: String
    public let qq: String?
    public let qqModelProfile: String?
    public let creatingTask: Bool?
    public let paused: Bool
    public let agyAutoApprove: Bool
    public let busy: Bool
    public let currentTask: RunnerCurrentTask?
    public let recentRuns: [RunnerRecentRun]?
    public let lastEventAt: String?
    public let lastReconcileAt: String?
    public let processedCount: Int
    public let message: String?

    public init(
        phase: String,
        pid: Int?,
        startedAt: String?,
        sse: String,
        webhook: String,
        qq: String?,
        qqModelProfile: String?,
        creatingTask: Bool?,
        paused: Bool = false,
        agyAutoApprove: Bool = false,
        busy: Bool,
        currentTask: RunnerCurrentTask?,
        recentRuns: [RunnerRecentRun]?,
        lastEventAt: String?,
        lastReconcileAt: String?,
        processedCount: Int,
        message: String?
    ) {
        self.phase = phase
        self.pid = pid
        self.startedAt = startedAt
        self.sse = sse
        self.webhook = webhook
        self.qq = qq
        self.qqModelProfile = qqModelProfile
        self.creatingTask = creatingTask
        self.paused = paused
        self.agyAutoApprove = agyAutoApprove
        self.busy = busy
        self.currentTask = currentTask
        self.recentRuns = recentRuns
        self.lastEventAt = lastEventAt
        self.lastReconcileAt = lastReconcileAt
        self.processedCount = processedCount
        self.message = message
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        phase = try container.decode(String.self, forKey: .phase)
        pid = try container.decodeIfPresent(Int.self, forKey: .pid)
        startedAt = try container.decodeIfPresent(String.self, forKey: .startedAt)
        sse = try container.decode(String.self, forKey: .sse)
        webhook = try container.decode(String.self, forKey: .webhook)
        qq = try container.decodeIfPresent(String.self, forKey: .qq)
        qqModelProfile = try container.decodeIfPresent(String.self, forKey: .qqModelProfile)
        creatingTask = try container.decodeIfPresent(Bool.self, forKey: .creatingTask)
        paused = try container.decodeIfPresent(Bool.self, forKey: .paused) ?? false
        agyAutoApprove = try container.decodeIfPresent(Bool.self, forKey: .agyAutoApprove) ?? false
        busy = try container.decode(Bool.self, forKey: .busy)
        currentTask = try container.decodeIfPresent(RunnerCurrentTask.self, forKey: .currentTask)
        recentRuns = try container.decodeIfPresent([RunnerRecentRun].self, forKey: .recentRuns)
        lastEventAt = try container.decodeIfPresent(String.self, forKey: .lastEventAt)
        lastReconcileAt = try container.decodeIfPresent(String.self, forKey: .lastReconcileAt)
        processedCount = try container.decode(Int.self, forKey: .processedCount)
        message = try container.decodeIfPresent(String.self, forKey: .message)
    }

    public var isRunning: Bool {
        phase == "running" || phase == "starting"
    }

    public static let stopped = RunnerStatusSnapshot(
        phase: "stopped",
        pid: nil,
        startedAt: nil,
        sse: "disconnected",
        webhook: "disabled",
        qq: nil,
        qqModelProfile: nil,
        creatingTask: nil,
        paused: false,
        agyAutoApprove: false,
        busy: false,
        currentTask: nil,
        recentRuns: nil,
        lastEventAt: nil,
        lastReconcileAt: nil,
        processedCount: 0,
        message: nil
    )
}

public struct RunnerCompletionNotification: Sendable, Equatable {
    public let identifier: String
    public let title: String
    public let body: String

    public init(identifier: String, title: String, body: String) {
        self.identifier = identifier
        self.title = title
        self.body = body
    }
}

/// Tracks seen runner executions and emits privacy-safe completion alerts after initial reachable hydration.
public struct RunnerCompletionTracker: Sendable {
    private static let maxSeenCount = 200

    private var hydrated = false
    private var seenRunIDs: Set<String> = []
    private var seenOrder: [String] = []

    public init() {}

    public mutating func observe(snapshot: RunnerStatusSnapshot, reachable: Bool) -> [RunnerCompletionNotification] {
        guard reachable else { return [] }
        let runs = snapshot.recentRuns ?? []
        if !hydrated {
            hydrated = true
            for run in runs.reversed() {
                remember(run.id)
            }
            return []
        }

        var emitted: [RunnerCompletionNotification] = []
        for run in runs.reversed() {
            guard !seenRunIDs.contains(run.id) else { continue }
            remember(run.id)
            let title: String
            switch run.status {
            case "ok":
                title = "Runner 任务已完成 #\(run.shortId)"
            case "cancelled":
                title = "Runner 任务已中止 #\(run.shortId)"
            default:
                title = "Runner 任务执行失败 #\(run.shortId)"
            }
            let actionLabel = run.action == "ai-plan" ? "只读分析" : "代码实现"
            let prSuffix = (run.prUrl?.isEmpty == false) ? " · 已生成 Draft PR" : ""
            let body = "\(run.project) · \(RunnerAgentDisplay.shortName(run.executor)) · \(actionLabel)\(prSuffix)（打开控制台查看详情）"
            emitted.append(RunnerCompletionNotification(
                identifier: "runner-run-\(run.id)",
                title: title,
                body: body
            ))
        }
        return emitted
    }

    private mutating func remember(_ id: String) {
        guard seenRunIDs.insert(id).inserted else { return }
        seenOrder.append(id)
        if seenOrder.count > Self.maxSeenCount {
            let removed = seenOrder.removeFirst()
            seenRunIDs.remove(removed)
        }
    }
}

public struct RunnerStatusResult: Sendable, Equatable {
    public let snapshot: RunnerStatusSnapshot
    public let reachable: Bool

    public init(snapshot: RunnerStatusSnapshot, reachable: Bool) {
        self.snapshot = snapshot
        self.reachable = reachable
    }
}

public struct WorktreePreview: Sendable, Equatable {
    public let workdir: String
    public let branch: String?
    public let changedFiles: [String]
    public let diffStat: String
    public let inspectionError: String?

    public init(
        workdir: String,
        branch: String?,
        changedFiles: [String],
        diffStat: String,
        inspectionError: String? = nil
    ) {
        self.workdir = workdir
        self.branch = branch
        self.changedFiles = changedFiles
        self.diffStat = diffStat
        self.inspectionError = inspectionError
    }
}

public enum RunnerBridgeError: LocalizedError {
    case socketUnavailable(String)
    case controlFailed(String)

    public var errorDescription: String? {
        switch self {
        case .socketUnavailable(let path):
            "Runner 控制 socket 不可用：\(path)"
        case .controlFailed(let detail):
            "Runner 控制失败：\(detail)"
        }
    }
}

private struct ControlRequest: Encodable, Sendable {
    let op: String
    let pause: Bool?
    let taskId: String?
    let enabled: Bool?
}

public struct RunnerBridge: Sendable {
    public let paths: RunnerPaths
    public let launcher: DaemonLauncher

    public init(paths: RunnerPaths = RunnerPaths(), launcher: DaemonLauncher = DaemonLauncher()) {
        self.paths = paths
        self.launcher = launcher
    }

    public func fileFingerprint(at url: URL) -> FileFingerprint? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path) else {
            return nil
        }
        let modified = (attrs[.modificationDate] as? Date)?.timeIntervalSinceReferenceDate ?? 0
        let size = (attrs[.size] as? NSNumber)?.uint64Value ?? 0
        return FileFingerprint(modifiedAt: modified, size: size)
    }

    public func readConfigSummary() -> RunnerConfigSummary? {
        guard let data = try? Data(contentsOf: paths.configFile) else { return nil }
        return try? RunnerConfigSummary.decode(from: data, configDir: paths.configFile.deletingLastPathComponent())
    }

    public func readConfigSummaryAsync() async -> RunnerConfigSummary? {
        let url = paths.configFile
        let dir = url.deletingLastPathComponent()
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                guard let data = try? Data(contentsOf: url) else {
                    continuation.resume(returning: nil)
                    return
                }
                continuation.resume(returning: try? RunnerConfigSummary.decode(from: data, configDir: dir))
            }
        }
    }

    public func readLogTail(maxLines: Int = 120, maxBytes: Int = 65_536) -> [String] {
        guard maxLines > 0, maxBytes > 0 else { return [] }
        return Self.readLogTailSync(at: paths.logFile, maxLines: maxLines, maxBytes: maxBytes)
    }

    public func readLogTailAsync(maxLines: Int = 120, maxBytes: Int = 65_536) async -> [String] {
        guard maxLines > 0, maxBytes > 0 else { return [] }
        let url = paths.logFile
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                continuation.resume(returning: Self.readLogTailSync(at: url, maxLines: maxLines, maxBytes: maxBytes))
            }
        }
    }

    public static func readLogTailSync(at url: URL, maxLines: Int, maxBytes: Int, stripANSI: Bool = false) -> [String] {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return [] }
        defer { try? handle.close() }
        guard let fileSize = try? handle.seekToEnd(), fileSize > 0 else { return [] }
        let offset = fileSize > UInt64(maxBytes) ? fileSize - UInt64(maxBytes) : 0
        do {
            try handle.seek(toOffset: offset)
            guard let data = try handle.readToEnd(), !data.isEmpty else { return [] }
            let slice: Data
            if offset > 0, let newlineIndex = data.firstIndex(of: 0x0A) {
                let nextIndex = data.index(after: newlineIndex)
                slice = nextIndex < data.endIndex ? data[nextIndex...] : Data()
            } else {
                slice = data
            }
            let rawText = String(decoding: slice, as: UTF8.self)
            let text = stripANSI ? CodexBridge.stripANSI(rawText) : rawText
            let lines = text.split(whereSeparator: \.isNewline).map(String.init)
            return Array(lines.suffix(maxLines))
        } catch {
            return []
        }
    }

    public func fetchStatusResult() async -> RunnerStatusResult {
        do {
            return RunnerStatusResult(snapshot: try await sendControl(op: "status"), reachable: true)
        } catch {
            return RunnerStatusResult(snapshot: .stopped, reachable: false)
        }
    }

    public func fetchStatus() async -> RunnerStatusSnapshot {
        await fetchStatusResult().snapshot
    }

    public func triggerReconcile() async throws -> RunnerStatusSnapshot {
        try await sendControl(op: "reconcile")
    }

    public func pauseRunner() async throws -> RunnerStatusSnapshot {
        try await sendControl(op: "pause")
    }

    public func resumeRunner() async throws -> RunnerStatusSnapshot {
        try await sendControl(op: "resume")
    }

    public func abortRunnerTask(taskId: String? = nil, pauseAfter: Bool) async throws -> RunnerStatusSnapshot {
        try await sendControl(op: "abort", pause: pauseAfter ? true : nil, taskId: taskId)
    }

    public func setAgyAutoApprove(_ enabled: Bool) async throws -> RunnerStatusSnapshot {
        do {
            return try await sendControl(op: "set_auto_approve", enabled: enabled)
        } catch RunnerBridgeError.socketUnavailable {
            let data = try await launcher.runCLI(args: [
                "runner",
                "--config", paths.configFile.path,
                "--state", paths.stateFile.path,
                "auto-approve",
                enabled ? "on" : "off",
                "--json",
            ])
            struct Envelope: Decodable {
                let ok: Bool
                let result: RunnerStatusSnapshot?
                let error: String?
            }
            let decoded = try JSONDecoder().decode(Envelope.self, from: data)
            if !decoded.ok {
                throw RunnerBridgeError.controlFailed(decoded.error ?? "auto-approve failed")
            }
            return decoded.result ?? .stopped
        }
    }

    public func startRunner() async throws -> RunnerStatusSnapshot {
        let data = try await launcher.runCLI(args: [
            "runner",
            "--config", paths.configFile.path,
            "--state", paths.stateFile.path,
            "start",
            "--background",
            "--json",
        ])
        struct Envelope: Decodable {
            let ok: Bool
            let result: RunnerStatusSnapshot?
            let error: String?
        }
        let decoded = try JSONDecoder().decode(Envelope.self, from: data)
        if !decoded.ok {
            throw RunnerBridgeError.controlFailed(decoded.error ?? "start failed")
        }
        if let result = decoded.result {
            return result
        }
        return await fetchStatus()
    }

    public func stopRunner() async throws -> RunnerStatusSnapshot {
        let data = try await launcher.runCLI(args: [
            "runner",
            "--config", paths.configFile.path,
            "--state", paths.stateFile.path,
            "stop",
            "--json",
        ])
        struct Envelope: Decodable {
            let ok: Bool
            let result: RunnerStatusSnapshot?
            let error: String?
        }
        let decoded = try JSONDecoder().decode(Envelope.self, from: data)
        if !decoded.ok {
            throw RunnerBridgeError.controlFailed(decoded.error ?? "stop failed")
        }
        return decoded.result ?? .stopped
    }

    public func inspectWorktree(at path: String) async -> WorktreePreview? {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                var isDir: ObjCBool = false
                guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue else {
                    continuation.resume(returning: nil)
                    return
                }
                guard let statusOut = Self.runGit(args: ["-C", path, "status", "--porcelain=v1", "--branch"]) else {
                    continuation.resume(returning: WorktreePreview(
                        workdir: path,
                        branch: nil,
                        changedFiles: [],
                        diffStat: "",
                        inspectionError: "无法读取 Git 状态（目录可能不是 Git 仓库或命令超时）"
                    ))
                    return
                }
                let parsed = Self.parsePorcelainStatus(statusOut)
                let diffStat: String
                if parsed.changedFiles.isEmpty {
                    diffStat = ""
                } else {
                    diffStat = Self.runGit(args: ["-C", path, "diff", "--stat"])?
                        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                }
                continuation.resume(returning: WorktreePreview(
                    workdir: path,
                    branch: parsed.branch,
                    changedFiles: parsed.changedFiles,
                    diffStat: diffStat
                ))
            }
        }
    }

    public static func parsePorcelainStatus(_ raw: String) -> (branch: String?, changedFiles: [String]) {
        var branch: String?
        var files: [String] = []
        for line in raw.split(whereSeparator: \.isNewline) {
            let str = String(line)
            if str.hasPrefix("## ") {
                let header = String(str.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                if header.hasPrefix("HEAD ") {
                    branch = nil
                } else if header.hasPrefix("No commits yet on ") {
                    branch = String(header.dropFirst("No commits yet on ".count))
                } else if let range = header.range(of: "...") {
                    branch = String(header[..<range.lowerBound])
                } else if !header.isEmpty {
                    branch = header.split(separator: " ", maxSplits: 1).first.map(String.init)
                }
            } else if !str.trimmingCharacters(in: .whitespaces).isEmpty {
                files.append(str)
            }
        }
        return (branch?.isEmpty == true ? nil : branch, files)
    }

    private static func runGit(args: [String], timeoutSeconds: TimeInterval = 5.0) -> String? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = args
        let stdout = Pipe()
        process.standardOutput = stdout
        process.standardError = FileHandle.nullDevice

        final class DataBox: @unchecked Sendable {
            var data = Data()
            var timedOut = false
        }
        let box = DataBox()
        let readDone = DispatchSemaphore(value: 0)
        let exitDone = DispatchSemaphore(value: 0)

        process.terminationHandler = { _ in
            exitDone.signal()
        }
        do {
            try process.run()
        } catch {
            return nil
        }

        // Drain stdout concurrently while git runs so large output cannot fill the pipe and deadlock.
        DispatchQueue.global(qos: .utility).async {
            box.data = stdout.fileHandleForReading.readDataToEndOfFile()
            readDone.signal()
        }

        let deadline = DispatchTime.now() + timeoutSeconds
        if exitDone.wait(timeout: deadline) == .timedOut {
            box.timedOut = true
            process.terminate()
            _ = exitDone.wait(timeout: .now() + 1.0)
        }
        if readDone.wait(timeout: .now() + 1.0) == .timedOut {
            try? stdout.fileHandleForReading.close()
            return nil
        }
        guard !box.timedOut, process.terminationStatus == 0 else { return nil }
        return String(data: box.data, encoding: .utf8)
    }

    private func sendControl(op: String, pause: Bool? = nil, taskId: String? = nil, enabled: Bool? = nil) async throws -> RunnerStatusSnapshot {
        let socketPath = paths.socketFile.path
        let request = ControlRequest(op: op, pause: pause, taskId: taskId, enabled: enabled)
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                do {
                    let snapshot = try Self.performUnixRequest(socketPath: socketPath, request: request)
                    continuation.resume(returning: snapshot)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    private static func performUnixRequest(socketPath: String, request: ControlRequest) throws -> RunnerStatusSnapshot {
        guard FileManager.default.fileExists(atPath: socketPath) else {
            throw RunnerBridgeError.socketUnavailable(socketPath)
        }
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw RunnerBridgeError.socketUnavailable(socketPath)
        }
        defer { Darwin.close(fd) }

        var timeout = timeval(tv_sec: 2, tv_usec: 0)
        _ = withUnsafePointer(to: &timeout) { ptr in
            setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, ptr, socklen_t(MemoryLayout<timeval>.size))
        }
        _ = withUnsafePointer(to: &timeout) { ptr in
            setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, ptr, socklen_t(MemoryLayout<timeval>.size))
        }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(socketPath.utf8)
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path) - 1
        guard pathBytes.count <= maxLen else {
            throw RunnerBridgeError.socketUnavailable(socketPath)
        }
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            raw.initializeMemory(as: UInt8.self, repeating: 0)
            for (index, byte) in pathBytes.enumerated() {
                raw[index] = byte
            }
        }
        let connectResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard connectResult == 0 else {
            throw RunnerBridgeError.socketUnavailable(socketPath)
        }

        var payload = try JSONEncoder().encode(request)
        payload.append(0x0A)
        let payloadBytes = Array(payload)
        var written = 0
        while written < payloadBytes.count {
            let count = payloadBytes.withUnsafeBytes { raw -> Int in
                Darwin.write(fd, raw.baseAddress!.advanced(by: written), payloadBytes.count - written)
            }
            guard count > 0 else {
                throw RunnerBridgeError.controlFailed("write failed")
            }
            written += count
        }

        var response = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        let maxBytes = 512 * 1024
        while response.count < maxBytes {
            let count = Darwin.read(fd, &buffer, buffer.count)
            if count > 0 {
                response.append(contentsOf: buffer.prefix(count))
            } else {
                break
            }
        }
        struct ControlEnvelope: Decodable {
            let ok: Bool
            let status: RunnerStatusSnapshot?
            let error: String?
        }
        let decoded = try JSONDecoder().decode(ControlEnvelope.self, from: response)
        guard decoded.ok, let status = decoded.status else {
            throw RunnerBridgeError.controlFailed(decoded.error ?? "invalid response")
        }
        return status
    }
}
