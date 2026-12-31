import Darwin
import Foundation

// MARK: - Models & Validation

public enum DSHPairingCode {
    public static func normalize(_ value: String) -> String {
        value.precomposedStringWithCompatibilityMapping.uppercased()
            .replacingOccurrences(of: "[\\s\\p{Pd}−]", with: "", options: .regularExpression)
    }

    public static func isValidFormatted(_ value: String) -> Bool {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.range(of: "^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$", options: .regularExpression) != nil
    }
}

public struct DSHEndpoint: Sendable, Equatable {
    public let origin: URL

    public init(_ value: String) throws {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !trimmed.contains(where: { $0.isWhitespace }),
              var components = URLComponents(string: trimmed),
              components.scheme?.lowercased() == "https",
              let host = components.host, !host.isEmpty,
              components.user == nil,
              components.password == nil,
              components.query == nil,
              components.fragment == nil,
              components.path.isEmpty || components.path == "/"
        else {
            throw DSHCompanionError.invalidServer
        }
        components.scheme = "https"
        components.host = host.lowercased()
        components.path = ""
        guard let url = components.url else {
            throw DSHCompanionError.invalidServer
        }
        self.origin = url
    }

    public var absoluteString: String { origin.absoluteString }
}

public enum DSHCompanionError: LocalizedError, Sendable, Equatable {
    case invalidServer
    case unauthorized
    case invalidPairing
    case rateLimited
    case unavailable
    case invalidResponse
    case invalidSSHHost
    case sshFailed(String)
    case rejected(String)

    public var errorDescription: String? {
        switch self {
        case .invalidServer:
            "服务端地址必须是有效的 HTTPS 根地址（不含路径、参数或凭据）"
        case .unauthorized:
            "设备授权已失效，请重新配对"
        case .invalidPairing:
            "配对码无效或已过期"
        case .rateLimited:
            "请求过于频繁，请稍后重试"
        case .unavailable:
            "暂时无法连接到云端 DSH 服务"
        case .invalidResponse:
            "云端 DSH 返回了无效响应"
        case .invalidSSHHost:
            "SSH 主机别名无效（仅支持字母、数字、点、下划线和连字符，且不能以 - 开头）"
        case .sshFailed(let detail):
            "SSH 配对失败：\(detail)"
        case .rejected(let code):
            switch code {
            case "session_active": "当前会话仍在运行，暂不能执行该操作"
            case "session_not_found": "会话不存在或已被删除"
            case "session_historical": "历史只读会话不支持继续发送"
            case "session_archived": "已归档会话请先恢复后再发送"
            case "restart_unavailable": "当前部署未开启远程重启"
            case "rate_limited": "请求过于频繁，请稍后重试"
            default: "云端拒绝了请求（\(code)）"
            }
        }
    }
}

public enum DSHJSON {
    public static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let value = try container.decode(String.self)
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = formatter.date(from: value) { return date }
            formatter.formatOptions = [.withInternetDateTime]
            if let date = formatter.date(from: value) { return date }
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid server timestamp")
        }
        return decoder
    }
}

public struct DSHDevice: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let createdAt: Date
    public let expiresAt: Date
}

public struct DSHPairingResult: Codable, Sendable, Equatable {
    public let token: String
    public let device: DSHDevice
}

public enum DSHSessionCategory: String, CaseIterable, Sendable, Identifiable {
    case all
    case qq
    case archived

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .all: "全部"
        case .qq: "QQ"
        case .archived: "已归档"
        }
    }

    public func includes(_ session: DSHSessionSummary) -> Bool {
        if self == .archived { return session.archived == true }
        return session.archived != true && (self == .all || session.source?.platform == "qq")
    }
}

public struct DSHSessionSource: Codable, Sendable, Hashable {
    public let platform: String
    public let kind: String?
    public let name: String?
}

public struct DSHSessionContext: Codable, Sendable, Hashable {
    public let usedTokens: Double?
    public let contextWindow: Double?

    public var occupancy: Double? {
        guard let usedTokens, let contextWindow,
              usedTokens.isFinite, usedTokens >= 0,
              contextWindow.isFinite, contextWindow > 0 else { return nil }
        return usedTokens / contextWindow
    }
}

public struct DSHSessionSummary: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let title: String
    public let updatedAt: Date
    public let running: Bool
    public let blank: Bool?
    public let readOnly: Bool?
    public let archived: Bool?
    public let workspace: String?
    public let provider: String?
    public let model: String?
    public let source: DSHSessionSource?
    public let context: DSHSessionContext?

    public var displayTitle: String { source?.name ?? title }
}

public struct DSHModelRoute: Codable, Sendable, Hashable {
    public let provider: String
    public let model: String
    public let reasoningEffort: String?

    public init(provider: String, model: String, reasoningEffort: String? = nil) {
        self.provider = provider
        self.model = model
        self.reasoningEffort = reasoningEffort
    }
}

public struct DSHModelOption: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let description: String?
}

public struct DSHModelProviderGroup: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let models: [DSHModelOption]
}

public struct DSHModelCatalog: Codable, Sendable, Hashable {
    public let current: DSHModelRoute?
    public let groups: [DSHModelProviderGroup]

    public init(current: DSHModelRoute?, groups: [DSHModelProviderGroup]) {
        self.current = current
        self.groups = groups
    }

    public func displayName(for route: DSHModelRoute?) -> String? {
        guard let route else { return nil }
        for group in groups where group.id == route.provider {
            if let option = group.models.first(where: { $0.id == route.model }) {
                return option.name
            }
        }
        return nil
    }
}

public struct DSHChatMessage: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let role: String
    public let text: String
    public let createdAt: Date
    public let requestId: String?
}

public struct DSHConversation: Codable, Sendable {
    public let session: DSHSessionSummary
    public let messages: [DSHChatMessage]
    public let hasMore: Bool
    public let cursor: Int
}

public struct DSHBotStatus: Codable, Sendable, Equatable {
    public let name: String
    public let appId: String
    public let state: String
    public let checkedAt: Date
    public let runtime: DSHRemoteRuntimeStatus?
    public let host: DSHRemoteHostStatus?
}

public struct DSHRemoteRuntimeStatus: Codable, Sendable, Equatable {
    public let hostname: String
    public let platform: String
    public let release: String
    public let arch: String
    public let nodeVersion: String
    public let cpuCount: Int
    public let uptimeSeconds: Double
    public let memoryRSSBytes: Int64
}

public struct DSHRemoteHostStatus: Codable, Sendable, Equatable {
    public let sampledAt: Date
    public let stale: Bool
    public let hostname: String
    public let cpu: DSHHostCPUStatus
    public let memory: DSHHostCapacityStatus
    public let disks: [DSHHostDiskStatus]
}

public struct DSHHostCPUStatus: Codable, Sendable, Equatable {
    public let count: Int
    public let usagePercent: Double
    public let sampleSeconds: Double
}

public struct DSHHostCapacityStatus: Codable, Sendable, Equatable {
    public let totalBytes: Int64
    public let usedBytes: Int64
    public let availableBytes: Int64
    public let usagePercent: Double
}

public struct DSHHostDiskStatus: Codable, Sendable, Equatable, Identifiable {
    public var id: String { mountPoint }
    public let mountPoint: String
    public let totalBytes: Int64
    public let usedBytes: Int64
    public let availableBytes: Int64
    public let usagePercent: Double
}

public struct DSHDeletionConfirmation: Codable, Sendable {
    public let confirmation: String
    public let expiresAt: Date
}

public struct DSHWebLaunch: Decodable, Sendable {
    private let ticket: String
    public let expiresAt: Date
    public let launchUrl: URL

    public func request(for endpoint: DSHEndpoint, now: Date = Date()) throws -> URLRequest {
        let expected = endpoint.origin.appendingPathComponent("el-bot/mobile/v1/web/launch")
        guard launchUrl == expected,
              ticket.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              expiresAt > now,
              expiresAt.timeIntervalSince(now) <= 65 else {
            throw DSHCompanionError.invalidResponse
        }
        var request = URLRequest(url: expected)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(endpoint.origin.absoluteString, forHTTPHeaderField: "Origin")
        request.httpBody = try JSONEncoder().encode(["ticket": ticket])
        return request
    }

    public static func cookie(from response: HTTPURLResponse, for endpoint: DSHEndpoint, now: Date = Date()) throws -> HTTPCookie {
        guard response.statusCode == 303,
              response.url == endpoint.origin.appendingPathComponent("el-bot/mobile/v1/web/launch"),
              response.value(forHTTPHeaderField: "Location") == "/",
              let header = response.value(forHTTPHeaderField: "Set-Cookie") else {
            throw DSHCompanionError.invalidResponse
        }
        guard header.range(of: ";\\s*SameSite=Strict(?:;|$)", options: [.regularExpression, .caseInsensitive]) != nil,
              header.range(of: "(?:^|;)\\s*Domain\\s*=", options: [.regularExpression, .caseInsensitive]) == nil else {
            throw DSHCompanionError.invalidResponse
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: endpoint.origin)
        guard cookies.count == 1,
              let cookie = cookies.first,
              cookie.name == "__Host-yun-dsh-web",
              cookie.domain == endpoint.origin.host,
              cookie.path == "/",
              cookie.isSecure,
              cookie.isHTTPOnly,
              cookie.value.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              let expires = cookie.expiresDate,
              expires > now,
              expires.timeIntervalSince(now) <= 7 * 24 * 60 * 60 + 60 else {
            throw DSHCompanionError.invalidResponse
        }
        return cookie
    }
}

// MARK: - Private File Credential Storage

public struct DSHCredentialStore: Sendable {
    public let directoryURL: URL
    public let fileURL: URL

    public init(directory: URL? = nil) {
        let dir = directory ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".el-bot", isDirectory: true)
            .appendingPathComponent("dsh", isDirectory: true)
        self.directoryURL = dir
        self.fileURL = dir.appendingPathComponent("connections.json")
    }

    public func load(origin: String) throws -> Data? {
        guard let map = try readMap() else { return nil }
        guard let encoded = map[origin] else { return nil }
        guard let data = Data(base64Encoded: encoded) else {
            throw DSHCompanionError.rejected("invalid_credential_encoding")
        }
        return data
    }

    public func save(_ data: Data, origin: String) throws {
        try ensureSecureDirectory()
        var map = try readMap() ?? [:]
        map[origin] = data.base64EncodedString()
        try writeMapAtomically(map)
    }

    public func remove(origin: String) {
        guard var map = try? readMap() else { return }
        guard map.removeValue(forKey: origin) != nil else { return }
        if map.isEmpty {
            _ = Darwin.unlink(fileURL.path)
        } else {
            try? writeMapAtomically(map)
        }
    }

    private func ensureSecureDirectory() throws {
        let fm = FileManager.default
        var st = stat()
        if Darwin.lstat(directoryURL.path, &st) == 0 {
            guard (st.st_mode & S_IFMT) == S_IFDIR else {
                throw DSHCompanionError.rejected("insecure_credential_dir")
            }
            if (st.st_mode & 0o777) != 0o700 {
                guard Darwin.chmod(directoryURL.path, 0o700) == 0 else {
                    throw DSHCompanionError.rejected("credential_dir_chmod_\(errno)")
                }
            }
            return
        }
        guard errno == ENOENT else {
            throw DSHCompanionError.rejected("credential_dir_stat_\(errno)")
        }
        do {
            try fm.createDirectory(
                at: directoryURL,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        } catch {
            throw DSHCompanionError.rejected("credential_dir_create_failed")
        }
        guard Darwin.lstat(directoryURL.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFDIR else {
            throw DSHCompanionError.rejected("insecure_credential_dir")
        }
        _ = Darwin.chmod(directoryURL.path, 0o700)
    }

    private func verifyFileIfPresent() throws -> Bool {
        var st = stat()
        if Darwin.lstat(fileURL.path, &st) != 0 {
            if errno == ENOENT { return false }
            throw DSHCompanionError.rejected("credential_file_stat_\(errno)")
        }
        guard (st.st_mode & S_IFMT) == S_IFREG else {
            throw DSHCompanionError.rejected("insecure_credential_file")
        }
        return true
    }

    private func readMap() throws -> [String: String]? {
        guard try verifyFileIfPresent() else { return nil }
        let fd = Darwin.open(fileURL.path, O_RDONLY | O_NOFOLLOW)
        guard fd >= 0 else {
            if errno == ENOENT { return nil }
            if errno == ELOOP {
                throw DSHCompanionError.rejected("insecure_credential_file")
            }
            throw DSHCompanionError.rejected("credential_file_open_\(errno)")
        }
        defer { Darwin.close(fd) }

        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = Darwin.read(fd, &buffer, buffer.count)
            if count > 0 {
                data.append(buffer, count: count)
                if data.count > 1024 * 1024 {
                    throw DSHCompanionError.rejected("credential_file_too_large")
                }
            } else if count == 0 {
                break
            } else if errno == EINTR {
                continue
            } else {
                throw DSHCompanionError.rejected("credential_file_read_\(errno)")
            }
        }
        guard !data.isEmpty else { return [:] }
        do {
            return try JSONDecoder().decode([String: String].self, from: data)
        } catch {
            throw DSHCompanionError.rejected("credential_file_decode_failed")
        }
    }

    private func writeMapAtomically(_ map: [String: String]) throws {
        _ = try verifyFileIfPresent()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let payload = try encoder.encode(map)

        let tmpURL = directoryURL.appendingPathComponent(".connections.json.\(UUID().uuidString).tmp")
        let fd = Darwin.open(tmpURL.path, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0o600)
        guard fd >= 0 else {
            throw DSHCompanionError.rejected("credential_tmp_open_\(errno)")
        }
        var closed = false
        defer {
            if !closed { Darwin.close(fd) }
        }
        let writeError: Int32? = payload.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return nil }
            var offset = 0
            while offset < raw.count {
                let written = Darwin.write(fd, base.advanced(by: offset), raw.count - offset)
                if written > 0 {
                    offset += written
                } else if written < 0 && errno == EINTR {
                    continue
                } else {
                    return errno
                }
            }
            return nil
        }
        if let writeError {
            _ = Darwin.close(fd)
            closed = true
            _ = Darwin.unlink(tmpURL.path)
            throw DSHCompanionError.rejected("credential_tmp_write_\(writeError)")
        }
        if Darwin.fchmod(fd, 0o600) != 0 {
            let err = errno
            _ = Darwin.close(fd)
            closed = true
            _ = Darwin.unlink(tmpURL.path)
            throw DSHCompanionError.rejected("credential_tmp_chmod_\(err)")
        }
        if Darwin.fsync(fd) != 0 {
            let err = errno
            _ = Darwin.close(fd)
            closed = true
            _ = Darwin.unlink(tmpURL.path)
            throw DSHCompanionError.rejected("credential_tmp_fsync_\(err)")
        }
        _ = Darwin.close(fd)
        closed = true

        guard Darwin.rename(tmpURL.path, fileURL.path) == 0 else {
            let err = errno
            _ = Darwin.unlink(tmpURL.path)
            throw DSHCompanionError.rejected("credential_rename_\(err)")
        }
    }
}

// MARK: - Network Client

private struct DSHPairRequest: Encodable {
    let code: String
    let deviceName: String
}

private struct DSHSessionListEnvelope: Decodable, Sendable {
    let items: [DSHSessionSummary]
}

private struct DSHCreateSessionBody: Encodable {
    let requestId: String
}

private struct DSHCreatedSessionEnvelope: Decodable, Sendable {
    let sessionId: String
}

private struct DSHPromptBody: Encodable {
    let text: String
    let requestId: String
}

private struct DSHSelectModelBody: Encodable {
    let provider: String
    let model: String
    let reasoningEffort: String?
}

private struct DSHSelectedModelEnvelope: Decodable, Sendable {
    let selected: DSHModelRoute
}

private struct DSHAcceptedEnvelope: Decodable, Sendable {
    let accepted: Bool
}

private struct DSHOKEnvelope: Decodable, Sendable {
    let ok: Bool
}

private struct DSHRestartBody: Encodable {
    let force: Bool
}

private struct DSHServerErrorBody: Decodable {
    let error: String
}

private final class SameOriginRedirectBlocker: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public actor DSHCompanionClient {
    public nonisolated let endpoint: DSHEndpoint
    private var token: String?
    private let session: URLSession

    public init(endpoint: DSHEndpoint, token: String? = nil, session: URLSession? = nil) {
        self.endpoint = endpoint
        self.token = token
        self.session = session ?? Self.makeEphemeralSession()
    }

    public func invalidate() {
        session.invalidateAndCancel()
        token = nil
    }

    public func pair(code: String, deviceName: String) async throws -> DSHPairingResult {
        let body = try JSONEncoder().encode(DSHPairRequest(code: DSHPairingCode.normalize(code), deviceName: deviceName))
        let result: DSHPairingResult = try await perform("POST", path: ["pair"], body: body)
        guard result.token.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              result.device.expiresAt > Date() else {
            throw DSHCompanionError.invalidResponse
        }
        token = result.token
        return result
    }

    public func sessions() async throws -> [DSHSessionSummary] {
        let list: DSHSessionListEnvelope = try await perform("GET", path: ["sessions"])
        return list.items
    }

    public func createSession(requestId: String) async throws -> String {
        let body = try JSONEncoder().encode(DSHCreateSessionBody(requestId: requestId))
        let created: DSHCreatedSessionEnvelope = try await perform("POST", path: ["sessions"], body: body)
        return created.sessionId
    }

    public func conversation(id: String, before: Int? = nil) async throws -> DSHConversation {
        try await perform("GET", path: ["sessions", id], before: before)
    }

    public func sendMessage(text: String, to id: String, requestId: String) async throws {
        let body = try JSONEncoder().encode(DSHPromptBody(text: text, requestId: requestId))
        let accepted: DSHAcceptedEnvelope = try await perform("POST", path: ["sessions", id, "messages"], body: body)
        guard accepted.accepted else {
            throw DSHCompanionError.invalidResponse
        }
    }

    public func models(for id: String) async throws -> DSHModelCatalog {
        try await perform("GET", path: ["sessions", id, "models"])
    }

    public func selectModel(_ route: DSHModelRoute, in id: String) async throws -> DSHModelRoute {
        let body = try JSONEncoder().encode(DSHSelectModelBody(
            provider: route.provider,
            model: route.model,
            reasoningEffort: route.reasoningEffort
        ))
        let reply: DSHSelectedModelEnvelope = try await perform("PUT", path: ["sessions", id, "model"], body: body)
        return reply.selected
    }

    public func archiveSession(id: String, archived: Bool) async throws {
        let body = try JSONEncoder().encode(["archived": archived])
        let _: DSHOKEnvelope = try await perform("PUT", path: ["sessions", id, "archive"], body: body)
    }

    public func prepareDeletion(id: String) async throws -> DSHDeletionConfirmation {
        try await perform("POST", path: ["sessions", id, "deletion"])
    }

    public func deleteSession(id: String, confirmation: String) async throws {
        let body = try JSONEncoder().encode(["confirmation": confirmation])
        let _: DSHOKEnvelope = try await perform("DELETE", path: ["sessions", id], body: body)
    }

    public func botStatus() async throws -> DSHBotStatus {
        try await perform("GET", path: ["status"])
    }

    public func restartBot(force: Bool = true) async throws {
        let body = try JSONEncoder().encode(DSHRestartBody(force: force))
        let reply: DSHOKEnvelope = try await perform("POST", path: ["system", "restart"], body: body)
        guard reply.ok else {
            throw DSHCompanionError.invalidResponse
        }
    }

    public func webLaunch() async throws -> DSHWebLaunch {
        let body = try JSONEncoder().encode(["access": "owner-web"])
        return try await perform("POST", path: ["web", "ticket"], body: body)
    }

    public func webCookie() async throws -> HTTPCookie {
        let launch = try await webLaunch()
        let (bytes, response) = try await session.bytes(for: launch.request(for: endpoint))
        var count = 0
        for try await _ in bytes {
            count += 1
            guard count <= 4096 else { throw DSHCompanionError.invalidResponse }
        }
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else {
            throw DSHCompanionError.invalidResponse
        }
        return try DSHWebLaunch.cookie(from: http, for: endpoint)
    }

    public func revoke() async throws {
        let _: DSHOKEnvelope = try await perform("DELETE", path: ["device"])
        token = nil
    }

    private func perform<Value: Decodable & Sendable>(
        _ method: String,
        path: [String],
        body: Data? = nil,
        before: Int? = nil
    ) async throws -> Value {
        var url = endpoint.origin.appending(path: "el-bot/mobile/v1")
        for segment in path {
            url.appendPathComponent(segment)
        }
        if let before {
            url.append(queryItems: [URLQueryItem(name: "before", value: String(before))])
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }

        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw DSHCompanionError.invalidResponse
        }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 8 * 1024 * 1024 else {
                throw DSHCompanionError.invalidResponse
            }
            data.append(byte)
        }
        if http.statusCode == 429 { throw DSHCompanionError.rateLimited }
        if http.statusCode == 401 {
            throw path == ["pair"] ? DSHCompanionError.invalidPairing : DSHCompanionError.unauthorized
        }
        guard (200..<300).contains(http.statusCode) else {
            if let error = try? JSONDecoder().decode(DSHServerErrorBody.self, from: data) {
                throw DSHCompanionError.rejected(error.error)
            }
            throw DSHCompanionError.unavailable
        }
        do {
            return try DSHJSON.decoder().decode(Value.self, from: data)
        } catch {
            throw DSHCompanionError.invalidResponse
        }
    }

    private static func makeEphemeralSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config, delegate: SameOriginRedirectBlocker(), delegateQueue: nil)
    }
}

// MARK: - On-demand SSH Pairing

public struct DSHSSHPairingCode: Codable, Sendable, Equatable {
    public let code: String
    public let expiresAt: Date

    public init(code: String, expiresAt: Date) {
        self.code = code
        self.expiresAt = expiresAt
    }
}

public enum DSHSSHPairing {
    private static let remotePairCommand = "sudo -n docker exec --user node el-bot-dsh node /opt/dsh-runtime/node_modules/@el-bot/mobile/dist/cli.mjs --profile cloud --pair"
    private static let maxOutputBytes = 4096
    private static let maxSSHConfigBytes = 256 * 1024
    private static let defaultExcludedHosts: Set<String> = [
        "github.com",
        "ssh.github.com",
        "gitlab.com",
        "bitbucket.org",
        "gitee.com",
        "codeberg.org",
        "sr.ht",
    ]

    public static func parseExcludedPatterns(_ raw: String) -> [String] {
        var seen = Set<String>()
        var patterns: [String] = []
        let delimiters = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ",;"))
        for part in raw.components(separatedBy: delimiters) {
            let normalized = part.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !normalized.isEmpty, seen.insert(normalized).inserted else { continue }
            patterns.append(normalized)
        }
        return patterns
    }

    public static func matchesHostPattern(_ host: String, pattern: String) -> Bool {
        let target = Array(host.lowercased().unicodeScalars)
        let pat = Array(pattern.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().unicodeScalars)
        guard !pat.isEmpty else { return false }
        if !pat.contains("*") && !pat.contains("?") {
            return target == pat
        }
        var t = 0
        var p = 0
        var starIdx: Int?
        var matchIdx = 0
        while t < target.count {
            if p < pat.count && (pat[p] == "?" || pat[p] == target[t]) {
                t += 1
                p += 1
            } else if p < pat.count && pat[p] == "*" {
                starIdx = p
                matchIdx = t
                p += 1
            } else if let s = starIdx {
                p = s + 1
                matchIdx += 1
                t = matchIdx
            } else {
                return false
            }
        }
        while p < pat.count && pat[p] == "*" {
            p += 1
        }
        return p == pat.count
    }

    public static func discoverSSHHosts(
        configURL: URL? = nil,
        additionalExcludedPatterns: [String] = []
    ) -> [String] {
        let url = configURL ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".ssh", isDirectory: true)
            .appendingPathComponent("config")
        guard let data = try? Data(contentsOf: url),
              data.count <= maxSSHConfigBytes,
              let content = String(data: data, encoding: .utf8) else {
            return []
        }
        return parseSSHConfigHosts(content, additionalExcludedPatterns: additionalExcludedPatterns)
    }

    public static func parseSSHConfigHosts(
        _ content: String,
        additionalExcludedPatterns: [String] = []
    ) -> [String] {
        let customPatterns = additionalExcludedPatterns
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        var seen = Set<String>()
        var rawAliases: [(alias: String, order: Int)] = []
        var activeAliases: [String] = []
        var gitUserAliases = Set<String>()
        var order = 0

        for rawLine in content.split(whereSeparator: \.isNewline) {
            let uncommented = rawLine.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
            let line = uncommented.trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty, let directive = parseSSHConfigDirective(line) else { continue }

            switch directive.key {
            case "host":
                activeAliases = []
                for token in directive.value.split(whereSeparator: \.isWhitespace) {
                    let alias = String(token)
                    guard validateSSHHost(alias), !isIPv4Literal(alias) else { continue }
                    activeAliases.append(alias)
                    if seen.insert(alias).inserted {
                        rawAliases.append((alias: alias, order: order))
                        order += 1
                    }
                }
            case "match":
                activeAliases = []
            case "user":
                var userValue = directive.value.trimmingCharacters(in: .whitespaces)
                if userValue.count >= 2,
                   ((userValue.hasPrefix("\"") && userValue.hasSuffix("\""))
                       || (userValue.hasPrefix("'") && userValue.hasSuffix("'"))) {
                    userValue = String(userValue.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
                }
                if userValue.lowercased() == "git" {
                    for alias in activeAliases {
                        gitUserAliases.insert(alias.lowercased())
                    }
                }
            default:
                continue
            }
        }

        let candidates: [(alias: String, rank: Int, order: Int)] = rawAliases.compactMap { entry in
            let lower = entry.alias.lowercased()
            guard !isDefaultExcludedHost(lower),
                  !gitUserAliases.contains(lower),
                  !customPatterns.contains(where: { matchesHostPattern(lower, pattern: $0) }) else {
                return nil
            }
            let rank: Int
            if lower == "yunlefun" {
                rank = 0
            } else if lower.contains("yunle") || lower.contains("dsh") {
                rank = 1
            } else {
                rank = 2
            }
            return (alias: entry.alias, rank: rank, order: entry.order)
        }

        return candidates
            .sorted { lhs, rhs in
                if lhs.rank != rhs.rank { return lhs.rank < rhs.rank }
                return lhs.order < rhs.order
            }
            .map(\.alias)
    }

    private static func isDefaultExcludedHost(_ lower: String) -> Bool {
        defaultExcludedHosts.contains(lower)
            || lower.hasPrefix("git.")
            || lower.hasPrefix("gitlab.")
            || lower.hasPrefix("gerrit.")
            || lower.hasSuffix("-deploy")
    }

    private static func parseSSHConfigDirective(_ line: String) -> (key: String, value: String)? {
        var keyEnd = line.startIndex
        while keyEnd < line.endIndex && !line[keyEnd].isWhitespace && line[keyEnd] != "=" {
            keyEnd = line.index(after: keyEnd)
        }
        guard keyEnd > line.startIndex else { return nil }
        let key = line[..<keyEnd].lowercased()
        var rest = line[keyEnd...].drop(while: { $0.isWhitespace })
        if rest.first == "=" {
            rest = rest.dropFirst().drop(while: { $0.isWhitespace })
        }
        let value = rest.trimmingCharacters(in: .whitespaces)
        guard !value.isEmpty else { return nil }
        return (key, value)
    }

    public static func preferredSSHHost(from hosts: [String], savedOverride: String = "") -> String {
        let trimmed = savedOverride.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty && validateSSHHost(trimmed) {
            return trimmed
        }
        return hosts.first ?? ""
    }

    private static func isIPv4Literal(_ value: String) -> Bool {
        let octets = value.split(separator: ".", omittingEmptySubsequences: false)
        guard octets.count == 4 else { return false }
        return octets.allSatisfy { part in
            guard !part.isEmpty, let num = Int(part), (0...255).contains(num) else { return false }
            return true
        }
    }

    public static func validateSSHHost(_ host: String) -> Bool {
        let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 128, !trimmed.hasPrefix("-") else {
            return false
        }
        return trimmed.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 0x41 && scalar.value <= 0x5A)
                || (scalar.value >= 0x61 && scalar.value <= 0x7A)
                || (scalar.value >= 0x30 && scalar.value <= 0x39)
                || scalar == "." || scalar == "_" || scalar == "-"
        }
    }

    public static func parsePairingOutput(_ data: Data) throws -> DSHSSHPairingCode {
        guard data.count <= maxOutputBytes else {
            throw DSHCompanionError.invalidResponse
        }
        let decoded = try DSHJSON.decoder().decode(DSHSSHPairingCode.self, from: data)
        guard DSHPairingCode.isValidFormatted(decoded.code) else {
            throw DSHCompanionError.invalidResponse
        }
        return decoded
    }

    public static func requestPairingCode(sshHost: String, timeoutSeconds: TimeInterval = 20.0) async throws -> DSHSSHPairingCode {
        let trimmed = sshHost.trimmingCharacters(in: .whitespacesAndNewlines)
        guard validateSSHHost(trimmed) else {
            throw DSHCompanionError.invalidSSHHost
        }
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let process = Process()
                process.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
                process.arguments = [
                    "-o", "BatchMode=yes",
                    "-o", "StrictHostKeyChecking=yes",
                    "-o", "ConnectTimeout=10",
                    "--",
                    trimmed,
                    remotePairCommand,
                ]
                let stdout = Pipe()
                let stderr = Pipe()
                process.standardOutput = stdout
                process.standardError = stderr

                final class OutputBox: @unchecked Sendable {
                    var stdout = Data()
                    var stderr = Data()
                    var timedOut = false
                }
                let box = OutputBox()
                let readGroup = DispatchGroup()
                let exitDone = DispatchSemaphore(value: 0)

                process.terminationHandler = { _ in
                    exitDone.signal()
                }
                do {
                    try process.run()
                } catch {
                    continuation.resume(throwing: DSHCompanionError.sshFailed(error.localizedDescription))
                    return
                }

                readGroup.enter()
                DispatchQueue.global(qos: .utility).async {
                    box.stdout = stdout.fileHandleForReading.readDataToEndOfFile()
                    readGroup.leave()
                }
                readGroup.enter()
                DispatchQueue.global(qos: .utility).async {
                    box.stderr = stderr.fileHandleForReading.readDataToEndOfFile()
                    readGroup.leave()
                }

                if exitDone.wait(timeout: .now() + timeoutSeconds) == .timedOut {
                    box.timedOut = true
                    process.terminate()
                    _ = exitDone.wait(timeout: .now() + 1.0)
                }
                readGroup.wait()

                if box.timedOut {
                    continuation.resume(throwing: DSHCompanionError.sshFailed("连接超时"))
                    return
                }
                guard process.terminationStatus == 0 else {
                    let detail = DaemonLauncher.extractCLIError(stderr: box.stderr, stdout: box.stdout, exitCode: process.terminationStatus)
                    continuation.resume(throwing: DSHCompanionError.sshFailed(detail))
                    return
                }
                do {
                    let pairing = try parsePairingOutput(box.stdout)
                    continuation.resume(returning: pairing)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }
}
