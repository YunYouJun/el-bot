import Foundation

public enum DaemonAPIError: LocalizedError {
    case httpError(status: Int, message: String)
    case invalidResponse
    case unauthorized

    public var errorDescription: String? {
        switch self {
        case .unauthorized:
            "本地 Token 校验失败（401），请重新连接后台。"
        case .invalidResponse:
            "本地后台返回了无效响应。"
        case .httpError(let status, let message):
            "请求失败（HTTP \(status)）：\(message)"
        }
    }
}

public struct DaemonAPIClient: Sendable {
    public let endpoint: DaemonEndpoint
    private let session: URLSession

    public init(endpoint: DaemonEndpoint, session: URLSession = .shared) {
        self.endpoint = endpoint
        self.session = session
    }

    private func makeRequest(path: String, method: String = "GET", body: Data? = nil, timeout: TimeInterval = 12) -> URLRequest {
        let url = URL(string: endpoint.baseURL.absoluteString + path)!
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private func perform<T: Decodable>(_ path: String, method: String = "GET", body: Data? = nil) async throws -> T {
        let request = makeRequest(path: path, method: method, body: body)
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw DaemonAPIError.invalidResponse
        }
        if http.statusCode == 401 {
            throw DaemonAPIError.unauthorized
        }
        guard (200...299).contains(http.statusCode) else {
            let errMsg = (try? JSONDecoder().decode(ApiErrorResponse.self, from: data).error)
                ?? String(data: data, encoding: .utf8)
                ?? "Unknown error"
            throw DaemonAPIError.httpError(status: http.statusCode, message: errMsg)
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private func encodeJSON<T: Encodable>(_ value: T) throws -> Data {
        try JSONEncoder().encode(value)
    }

    public func fetchHealth() async throws -> HealthResponse {
        try await perform("/api/v1/health")
    }

    public func fetchTasks(status: TaskStatus? = nil) async throws -> [TaskRecord] {
        let query = status.map { "?status=\($0.rawValue)" } ?? ""
        let response: TasksResponse = try await perform("/api/v1/tasks\(query)")
        return response.tasks
    }

    public func fetchTaskDetail(id: String) async throws -> TaskDetailResponse {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return try await perform("/api/v1/tasks/\(encoded)")
    }

    public func fetchRouting() async throws -> RoutingConfig {
        let response: RoutingResponse = try await perform("/api/v1/routing")
        return response.routing
    }

    public func fetchPaseoProjects() async throws -> [PaseoProject] {
        let response: PaseoProjectsResponse = try await perform("/api/v1/paseo/projects")
        return response.projects
    }

    public func fetchCraftHubProjects() async throws -> CraftHubProjectsResponse {
        try await perform("/api/v1/craft-hub/projects")
    }

    public func syncCraftHub(direction: String = "both", trustedOnly: Bool = true) async throws -> CraftHubSyncResponse {
        struct Body: Encodable {
            let direction: String
            let trustedOnly: Bool
        }
        return try await perform(
            "/api/v1/craft-hub/sync",
            method: "POST",
            body: try encodeJSON(Body(direction: direction, trustedOnly: trustedOnly))
        )
    }

    public func inspectSmartsheet(docUrl: String, sheetTitle: String? = nil) async throws -> SmartsheetInspectResponse {
        struct Body: Encodable {
            let docUrl: String
            let sheetTitle: String?
        }
        return try await perform(
            "/api/v1/smartsheet/inspect",
            method: "POST",
            body: try encodeJSON(Body(docUrl: docUrl, sheetTitle: sheetTitle))
        )
    }

    public func bindSmartsheet(
        project: String,
        docUrl: String,
        sheetTitle: String? = nil,
        binding: ProjectSmartsheetBinding? = nil
    ) async throws -> SmartsheetBindResponse {
        struct Body: Encodable {
            let project: String
            let docUrl: String
            let sheetTitle: String?
            let binding: ProjectSmartsheetBinding?
        }
        return try await perform(
            "/api/v1/smartsheet/bind",
            method: "POST",
            body: try encodeJSON(Body(project: project, docUrl: docUrl, sheetTitle: sheetTitle, binding: binding))
        )
    }

    public func approveTask(id: String, project: String? = nil) async throws -> TaskRecord {
        struct Body: Encodable { let project: String? }
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let body = project.map { try? encodeJSON(Body(project: $0)) } ?? nil
        let response: TaskMutationResponse = try await perform("/api/v1/tasks/\(encoded)/approve", method: "POST", body: body ?? Data("{}".utf8))
        return response.task
    }

    public func reassignTask(id: String, project: String) async throws -> TaskRecord {
        struct Body: Encodable { let project: String }
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: TaskMutationResponse = try await perform("/api/v1/tasks/\(encoded)/reassign", method: "POST", body: try encodeJSON(Body(project: project)))
        return response.task
    }

    public func markTodoOnly(id: String) async throws -> TaskRecord {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: TaskMutationResponse = try await perform("/api/v1/tasks/\(encoded)/todo-only", method: "POST")
        return response.task
    }

    public func retryTask(id: String) async throws -> TaskRecord {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: TaskMutationResponse = try await perform("/api/v1/tasks/\(encoded)/retry", method: "POST")
        return response.task
    }

    public func cancelTask(id: String) async throws -> TaskRecord {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: TaskMutationResponse = try await perform("/api/v1/tasks/\(encoded)/cancel", method: "POST")
        return response.task
    }

    public func openInPaseo(id: String) async throws -> OpenPaseoResponse {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return try await perform("/api/v1/tasks/\(encoded)/open-paseo", method: "POST")
    }

    public func sendFollowup(id: String, prompt: String) async throws -> TaskRecord {
        struct Body: Encodable { let prompt: String }
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let response: TaskMutationResponse = try await perform("/api/v1/tasks/\(encoded)/followup", method: "POST", body: try encodeJSON(Body(prompt: prompt)))
        return response.task
    }

    public func submitManualTask(text: String, project: String? = nil) async throws -> TaskRecord {
        struct Body: Encodable {
            let text: String
            let project: String?
        }
        let response: TaskMutationResponse = try await perform("/api/v1/ingress/manual", method: "POST", body: try encodeJSON(Body(text: text, project: project)))
        return response.task
    }

    public func updateRouting(_ routing: RoutingConfig) async throws -> RoutingConfig {
        let response: RoutingResponse = try await perform("/api/v1/routing", method: "PUT", body: try encodeJSON(routing))
        return response.routing
    }

    public func refreshPaseoHealth() async throws -> PaseoHealth {
        let response: PaseoRefreshResponse = try await perform("/api/v1/paseo/refresh", method: "POST")
        return response.paseo
    }

    public func setPaused(_ paused: Bool) async throws -> Bool {
        let path = paused ? "/api/v1/daemon/pause" : "/api/v1/daemon/resume"
        let response: PauseResponse = try await perform(path, method: "POST")
        return response.paused
    }

    public func shutdownDaemon() async throws {
        struct Reply: Decodable { let ok: Bool }
        let _: Reply = try await perform("/api/v1/daemon/shutdown", method: "POST")
    }

    public func streamEvents() -> AsyncThrowingStream<DaemonSSEEvent, Error> {
        let request = makeRequest(path: "/api/v1/events", method: "GET", timeout: 3600)
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await session.bytes(for: request)
                    guard let http = response as? HTTPURLResponse else {
                        throw DaemonAPIError.invalidResponse
                    }
                    if http.statusCode == 401 {
                        throw DaemonAPIError.unauthorized
                    }
                    guard (200...299).contains(http.statusCode) else {
                        throw DaemonAPIError.httpError(status: http.statusCode, message: "SSE connection rejected")
                    }
                    var parser = SSEParser()
                    let decoder = JSONDecoder()
                    for try await line in bytes.lines {
                        if Task.isCancelled { break }
                        if let message = parser.feed(line: line),
                           let data = message.data.data(using: .utf8),
                           let event = try? DaemonSSEEvent.decode(from: data, decoder: decoder)
                        {
                            continuation.yield(event)
                        }
                    }
                    continuation.finish()
                } catch {
                    if !Task.isCancelled {
                        continuation.finish(throwing: error)
                    } else {
                        continuation.finish()
                    }
                }
            }
            continuation.onTermination = { _ in
                task.cancel()
            }
        }
    }
}
