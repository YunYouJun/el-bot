import Darwin
import Foundation

public struct CodexPaths: Sendable, Equatable {
    public let baseDir: URL
    public let configFile: URL
    public let credentialsFile: URL
    public let stateFile: URL
    public let lockFile: URL
    public let controlFile: URL
    public let logFile: URL
    public let personaDir: URL

    public init(
        baseDir: URL = CodexPaths.defaultBaseDir(),
        configFile: URL? = nil,
        credentialsFile: URL? = nil,
        stateFile: URL? = nil
    ) {
        self.baseDir = baseDir
        let resolvedConfig = configFile ?? baseDir.appendingPathComponent("qq-codex.json")
        let resolvedCredentials = credentialsFile ?? baseDir.appendingPathComponent("qq-codex.env")
        let resolvedState = stateFile ?? baseDir.appendingPathComponent("qq-codex-state.json")
        self.configFile = resolvedConfig
        self.credentialsFile = resolvedCredentials
        self.stateFile = resolvedState
        self.lockFile = URL(fileURLWithPath: resolvedState.path + ".lock")
        self.controlFile = URL(fileURLWithPath: resolvedState.path + ".control.json")
        self.logFile = URL(fileURLWithPath: resolvedState.path + ".log")
        self.personaDir = URL(fileURLWithPath: resolvedConfig.path + ".personas", isDirectory: true)
    }

    public static func defaultBaseDir() -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".el-bot", isDirectory: true)
    }

    public var isConfigured: Bool {
        FileManager.default.fileExists(atPath: configFile.path)
    }
}

public struct CodexRuntimeTask: Codable, Sendable, Equatable {
    public let id: String
    public let status: String

    public init(id: String, status: String) {
        self.id = id
        self.status = status
    }
}

public struct CodexStatusSnapshot: Codable, Sendable, Equatable {
    public let agent: String?
    public let phase: String
    public let pid: Int?
    public let startedAt: String?
    public let qq: String
    public let codex: String
    public let project: String?
    public let busy: Bool
    public let task: CodexRuntimeTask?
    public let message: String?

    public init(
        agent: String? = nil,
        phase: String,
        pid: Int? = nil,
        startedAt: String? = nil,
        qq: String = "disconnected",
        codex: String = "disconnected",
        project: String? = nil,
        busy: Bool = false,
        task: CodexRuntimeTask? = nil,
        message: String? = nil
    ) {
        self.agent = agent
        self.phase = phase
        self.pid = pid
        self.startedAt = startedAt
        self.qq = qq
        self.codex = codex
        self.project = project
        self.busy = busy
        self.task = task
        self.message = message
    }

    public var isRunning: Bool {
        phase == "running" || phase == "starting" || phase == "stopping"
    }

    public static let stopped = CodexStatusSnapshot(
        phase: "stopped",
        qq: "disconnected",
        codex: "disconnected",
        busy: false
    )
}

public struct CodexReplyPreferences: Codable, Sendable, Equatable {
    public let messageFormat: String
    public let imageTheme: String
    public let restartRequired: Bool

    public init(messageFormat: String, imageTheme: String, restartRequired: Bool = false) {
        self.messageFormat = messageFormat
        self.imageTheme = imageTheme
        self.restartRequired = restartRequired
    }
}

public enum CodexBridgeError: LocalizedError {
    case controlFailed(String)

    public var errorDescription: String? {
        switch self {
        case .controlFailed(let detail):
            "el-bot codex 控制失败：\(detail)"
        }
    }
}

private struct CodexControlDescriptor: Decodable, Sendable {
    let version: Int
    let pid: Int
    let token: String
    let instance: String
    let endpoint: String
}

private struct CodexControlRequest: Encodable, Sendable {
    let version: Int
    let pid: Int
    let token: String
    let instance: String
    let endpoint: String
    let operation: String
    let interrupt: Bool
}

private struct CodexCLIEnvelope<T: Decodable>: Decodable {
    let ok: Bool
    let result: T?
    let error: String?
}

public struct CodexBridge: Sendable {
    public let paths: CodexPaths
    public let launcher: DaemonLauncher

    public init(paths: CodexPaths = CodexPaths(), launcher: DaemonLauncher = DaemonLauncher()) {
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

    /// Reads status via `.lock` stat + direct authenticated Unix socket (zero Node subprocesses).
    public func fetchStatus() async -> CodexStatusSnapshot {
        let lockPath = paths.lockFile.path
        let controlPath = paths.controlFile.path
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                continuation.resume(returning: Self.fetchStatusSync(lockPath: lockPath, controlPath: controlPath))
            }
        }
    }

    public func readLogTailAsync(maxLines: Int = 160, maxBytes: Int = 65_536) async -> [String] {
        guard maxLines > 0, maxBytes > 0 else { return [] }
        let url = paths.logFile
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                continuation.resume(returning: RunnerBridge.readLogTailSync(at: url, maxLines: maxLines, maxBytes: maxBytes, stripANSI: true))
            }
        }
    }

    public func startBackground() async throws -> CodexStatusSnapshot {
        let data = try await launcher.runCLI(args: baseCLIArgs() + ["start", "--background", "--json"])
        return try decodeEnvelope(CodexStatusSnapshot.self, from: data)
    }

    public func stopBackground(interrupt: Bool = false) async throws -> CodexStatusSnapshot {
        var args = baseCLIArgs() + ["stop"]
        if interrupt { args.append("--interrupt") }
        args.append("--json")
        let data = try await launcher.runCLI(args: args)
        return try decodeEnvelope(CodexStatusSnapshot.self, from: data)
    }

    public func restartBackground(interrupt: Bool = false) async throws -> CodexStatusSnapshot {
        var args = baseCLIArgs() + ["restart"]
        if interrupt { args.append("--interrupt") }
        args.append("--json")
        let data = try await launcher.runCLI(args: args)
        return try decodeEnvelope(CodexStatusSnapshot.self, from: data)
    }

    public func fetchPreferences() async throws -> CodexReplyPreferences {
        let data = try await launcher.runCLI(args: baseCLIArgs() + ["preferences", "--json"])
        return try decodeEnvelope(CodexReplyPreferences.self, from: data)
    }

    public func savePreferences(messageFormat: String, imageTheme: String) async throws -> CodexReplyPreferences {
        let data = try await launcher.runCLI(args: baseCLIArgs() + [
            "preferences",
            "--message-format", messageFormat,
            "--image-theme", imageTheme,
            "--json",
        ])
        return try decodeEnvelope(CodexReplyPreferences.self, from: data)
    }

    public static func stripANSI(_ text: String) -> String {
        guard text.contains("\u{1B}") else { return text }
        // Strip CSI and OSC VT escape sequences.
        let pattern = "\u{1B}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^\u{07}\u{1B}]*(?:\u{07}|\u{1B}\\\\))"
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: "")
    }

    private func baseCLIArgs() -> [String] {
        [
            "codex",
            "--config", paths.configFile.path,
            "--credentials", paths.credentialsFile.path,
            "--state", paths.stateFile.path,
        ]
    }

    private func decodeEnvelope<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        let decoded = try JSONDecoder().decode(CodexCLIEnvelope<T>.self, from: data)
        guard decoded.ok, let result = decoded.result else {
            throw CodexBridgeError.controlFailed(decoded.error ?? "invalid response")
        }
        return result
    }

    private static func isLowerHex(_ value: String, length: Int) -> Bool {
        guard value.count == length else { return false }
        return value.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 0x30 && scalar.value <= 0x39)
                || (scalar.value >= 0x61 && scalar.value <= 0x66)
        }
    }

    private static func unmanagedSnapshot(pid: Int? = nil) -> CodexStatusSnapshot {
        CodexStatusSnapshot(
            phase: "unmanaged",
            pid: pid,
            qq: "disconnected",
            codex: "disconnected",
            busy: false,
            message: "发现状态锁，但无法验证控制通道。"
        )
    }

    private static func fetchStatusSync(lockPath: String, controlPath: String) -> CodexStatusSnapshot {
        let fm = FileManager.default
        guard fm.fileExists(atPath: lockPath) else {
            return .stopped
        }
        guard let lockRaw = try? String(contentsOfFile: lockPath, encoding: .utf8) else {
            return unmanagedSnapshot()
        }
        let lockPid = lockRaw.trimmingCharacters(in: .whitespacesAndNewlines)
        let parsedLockPid = Int(lockPid)

        guard let controlData = try? Data(contentsOf: URL(fileURLWithPath: controlPath)),
              controlData.count <= 4096,
              let descriptor = try? JSONDecoder().decode(CodexControlDescriptor.self, from: controlData),
              descriptor.version == 1,
              descriptor.pid > 0,
              String(descriptor.pid) == lockPid,
              isLowerHex(descriptor.token, length: 64),
              isLowerHex(descriptor.instance, length: 32),
              !descriptor.endpoint.isEmpty
        else {
            return unmanagedSnapshot(pid: parsedLockPid)
        }

        let request = CodexControlRequest(
            version: descriptor.version,
            pid: descriptor.pid,
            token: descriptor.token,
            instance: descriptor.instance,
            endpoint: descriptor.endpoint,
            operation: "status",
            interrupt: false
        )

        guard let snapshot = performUnixStatus(socketPath: descriptor.endpoint, request: request) else {
            return unmanagedSnapshot(pid: descriptor.pid)
        }
        return snapshot
    }

    private static func performUnixStatus(socketPath: String, request: CodexControlRequest) -> CodexStatusSnapshot? {
        guard FileManager.default.fileExists(atPath: socketPath) else { return nil }
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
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
        guard pathBytes.count <= maxLen else { return nil }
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
        guard connectResult == 0 else { return nil }

        guard var payload = try? JSONEncoder().encode(request) else { return nil }
        payload.append(0x0A)
        let payloadBytes = Array(payload)
        var written = 0
        while written < payloadBytes.count {
            let count = payloadBytes.withUnsafeBytes { raw -> Int in
                Darwin.write(fd, raw.baseAddress!.advanced(by: written), payloadBytes.count - written)
            }
            guard count > 0 else { return nil }
            written += count
        }

        var response = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        let maxBytes = 32_768
        while response.count < maxBytes {
            let count = Darwin.read(fd, &buffer, buffer.count)
            if count > 0 {
                response.append(contentsOf: buffer.prefix(count))
            } else {
                break
            }
        }

        struct ControlReply: Decodable {
            let ok: Bool
            let status: CodexStatusSnapshot?
        }
        guard let decoded = try? JSONDecoder().decode(ControlReply.self, from: response),
              decoded.ok,
              let status = decoded.status
        else {
            return nil
        }
        return status
    }
}
