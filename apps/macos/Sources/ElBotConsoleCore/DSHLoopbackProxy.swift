import Foundation
import Network
import Security

public enum DSHWebNavigation {
    public static func allows(_ url: URL, origin: URL?) -> Bool {
        guard let origin else { return url.absoluteString == "about:blank" }
        return url.scheme == origin.scheme
            && url.host == origin.host
            && url.port == origin.port
            && url.user == nil
            && url.password == nil
            && URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "token" }) != true
    }

    public static func isAuthorization(_ url: URL) -> Bool {
        url.scheme == "https"
            && url.host == "platform.deepseek.com"
            && (url.port == nil || url.port == 443)
            && url.path == "/dsh/authorize"
            && url.user == nil
            && url.password == nil
            && url.fragment == nil
    }

    public static func isExternalLink(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        return (scheme == "https" || scheme == "http")
            && url.host != nil
            && url.user == nil
            && url.password == nil
    }
}

public struct DSHLoopbackSession: Sendable {
    public let origin: URL
    private let cookieName: String
    private let cookieValue: String

    init(origin: URL, cookieName: String, cookieValue: String) {
        self.origin = origin
        self.cookieName = cookieName
        self.cookieValue = cookieValue
    }

    public func browserCookie() throws -> HTTPCookie {
        let header = "\(cookieName)=\(cookieValue); Path=/; HttpOnly; SameSite=Strict"
        guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: origin).first,
              cookie.isHTTPOnly,
              !cookie.isSecure else {
            throw DSHCompanionError.invalidResponse
        }
        return cookie
    }
}

/// Loopback request/response sanitizer independent of the cloud Web credential.
public struct DSHLoopbackPolicy: Sendable {
    public let localOrigin: URL
    public let upstreamOrigin: URL
    public let localCookieName: String
    public let localCookieValue: String
    public let upstreamCookie: String

    public enum Rejection: Error, Sendable {
        case invalidRequest
        case forbidden
        case oversized
    }

    public struct Request: Sendable {
        public let header: Data
        public let isWebSocket: Bool
        public let isCallback: Bool
    }

    public init(
        localOrigin: URL,
        upstreamOrigin: URL,
        localCookieName: String,
        localCookieValue: String,
        upstreamCookie: String
    ) {
        self.localOrigin = localOrigin
        self.upstreamOrigin = upstreamOrigin
        self.localCookieName = localCookieName
        self.localCookieValue = localCookieValue
        self.upstreamCookie = upstreamCookie
    }

    public func request(_ data: Data) throws -> Request {
        guard let text = String(data: data, encoding: .utf8) else { throw Rejection.invalidRequest }
        let lines = text.components(separatedBy: "\r\n")
        let first = (lines.first ?? "").split(separator: " ", omittingEmptySubsequences: false)
        guard first.count == 3,
              first[2] == "HTTP/1.1",
              ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].contains(String(first[0])) else {
            throw Rejection.invalidRequest
        }
        let method = String(first[0])
        let path = String(first[1])
        guard path.hasPrefix("/"),
              !path.hasPrefix("//"),
              !path.contains("\\"),
              !path.contains("#"),
              let url = URL(string: path, relativeTo: localOrigin)?.absoluteURL,
              url.scheme == localOrigin.scheme,
              url.host == localOrigin.host,
              url.port == localOrigin.port else {
            throw Rejection.invalidRequest
        }

        var fields: [(String, String)] = []
        for line in lines.dropFirst() where !line.isEmpty {
            guard !line.hasPrefix(" "), !line.hasPrefix("\t"), let colon = line.firstIndex(of: ":") else {
                throw Rejection.invalidRequest
            }
            let name = String(line[..<colon]).lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty,
                  name.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }),
                  !value.unicodeScalars.contains(where: { ($0.value < 32 && $0.value != 9) || $0.value == 127 }) else {
                throw Rejection.invalidRequest
            }
            fields.append((name, value))
        }

        func values(_ name: String) -> [String] {
            fields.filter { $0.0 == name }.map(\.1)
        }

        guard values("host") == [authority(localOrigin)],
              values("content-length").count <= 1,
              values("transfer-encoding").count <= 1,
              values("expect").isEmpty else {
            throw Rejection.invalidRequest
        }

        if let length = values("content-length").first {
            guard !length.isEmpty,
                  length.utf8.allSatisfy({ (48...57).contains($0) }),
                  let size = Int(length),
                  size <= 32 * 1024 * 1024 else {
                throw Rejection.oversized
            }
            guard values("transfer-encoding").isEmpty else { throw Rejection.invalidRequest }
        }
        if let encoding = values("transfer-encoding").first, encoding.lowercased() != "chunked" {
            throw Rejection.invalidRequest
        }

        let callback = method == "GET" && url.path == "/oauth/callback"
        if callback {
            guard values("transfer-encoding").isEmpty,
                  values("content-length").allSatisfy({ $0 == "0" }) else {
                throw Rejection.invalidRequest
            }
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            for name in ["code", "state"] {
                let matches = query.filter { $0.name == name }
                guard matches.count == 1,
                      let value = matches.first?.value,
                      !value.isEmpty,
                      value.utf8.count <= 4096,
                      !value.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else {
                    throw Rejection.invalidRequest
                }
            }
        } else {
            let cookies = values("cookie").flatMap { $0.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) } }
            let matchingCookies = cookies.filter { $0.hasPrefix(localCookieName + "=") }
            guard matchingCookies.count == 1,
                  constantTimeEqual(matchingCookies[0], localCookieName + "=" + localCookieValue),
                  values("origin").allSatisfy({ $0 == localOrigin.absoluteString }),
                  !values("sec-fetch-site").contains("cross-site") else {
                throw Rejection.forbidden
            }
        }

        let webSocket = values("upgrade").map { $0.lowercased() } == ["websocket"]
        guard !webSocket || (method == "GET" && url.path.hasPrefix("/api/") && !callback) else {
            throw Rejection.forbidden
        }

        let omitted: Set<String> = [
            "host", "cookie", "authorization", "proxy-authorization", "x-dsh-auth-token",
            "origin", "connection", "proxy-connection", "forwarded", "upgrade",
        ]
        var output = ["\(method) \(path) HTTP/1.1", "Host: \(authority(upstreamOrigin))", "Cookie: \(upstreamCookie)"]
        for (name, value) in fields where !omitted.contains(name) && !name.hasPrefix("sec-fetch-") && !name.hasPrefix("x-forwarded-") {
            output.append("\(name): \(value)")
        }
        if !callback {
            output.append("Origin: \(upstreamOrigin.absoluteString)")
        }
        output.append(webSocket ? "Connection: Upgrade\r\nUpgrade: websocket" : "Connection: close")
        return Request(
            header: Data((output.joined(separator: "\r\n") + "\r\n\r\n").utf8),
            isWebSocket: webSocket,
            isCallback: callback
        )
    }

    public func response(_ data: Data, callback: Bool = false) throws -> (header: Data, completedAuthorization: Bool, interim: Bool) {
        guard let text = String(data: data, encoding: .utf8) else { throw Rejection.invalidRequest }
        let lines = text.components(separatedBy: "\r\n")
        guard let first = lines.first,
              first.hasPrefix("HTTP/1."),
              let status = Int(first.split(separator: " ").dropFirst().first ?? "") else {
            throw Rejection.invalidRequest
        }
        var output = [first]
        var completed = false
        var locations: [URL] = []

        for line in lines.dropFirst() where !line.isEmpty {
            guard let colon = line.firstIndex(of: ":") else { throw Rejection.invalidRequest }
            let name = line[..<colon].lowercased()
            let value = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            if name == "set-cookie" || name == "strict-transport-security" { continue }
            if name == "location", let url = URL(string: value, relativeTo: upstreamOrigin)?.absoluteURL {
                locations.append(url)
                if url.scheme == upstreamOrigin.scheme && url.host == upstreamOrigin.host && url.port == upstreamOrigin.port,
                   var local = URLComponents(url: url, resolvingAgainstBaseURL: false) {
                    local.scheme = localOrigin.scheme
                    local.host = localOrigin.host
                    local.port = localOrigin.port
                    if let rewritten = local.url {
                        output.append("Location: \(rewritten.absoluteString)")
                        continue
                    }
                }
                completed = status == 302
                    && url.scheme == "https"
                    && url.host == "platform.deepseek.com"
                    && (url.port == nil || url.port == 443)
                    && url.path == "/dsh/authorized"
                    && url.user == nil
                    && url.password == nil
                    && url.fragment == nil
            }
            output.append(line)
        }

        let interim = (100..<200).contains(status) && status != 101
        if callback && !interim {
            guard completed, locations.count == 1, let location = locations.first else {
                throw Rejection.forbidden
            }
            let safe = "HTTP/1.1 302 Found\r\nLocation: \(location.absoluteString)\r\nContent-Length: 0\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\r\n"
            return (Data(safe.utf8), true, false)
        }
        return (Data((output.joined(separator: "\r\n") + "\r\n\r\n").utf8), completed && locations.count == 1, interim)
    }

    private func authority(_ url: URL) -> String {
        (url.host ?? "") + (url.port.map { ":\($0)" } ?? "")
    }

    private func constantTimeEqual(_ lhs: String, _ rhs: String) -> Bool {
        let left = Array(lhs.utf8)
        let right = Array(rhs.utf8)
        guard left.count == right.count else { return false }
        return zip(left, right).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }
}

/// A single-origin TLS loopback proxy confined to its serial DispatchQueue.
public final class DSHLoopbackProxy: @unchecked Sendable {
    private let queue = DispatchQueue(label: "cn.elpsy.el-bot.dsh-loopback")
    private let upstream: URL
    private let cookie: String
    private let cookieName = "yun_dsh_loopback"
    private let preferredPort: UInt16
    private let connectionFactory: @Sendable () -> NWConnection
    private let authorizationCompleted: @Sendable () -> Void
    private var listener: NWListener?
    private var pipes: [UUID: DSHLoopbackPipe] = [:]
    private var starting: CheckedContinuation<DSHLoopbackSession, any Error>?
    private var stopping: [CheckedContinuation<Void, Never>] = []

    public convenience init(
        origin: URL,
        cookie: HTTPCookie,
        preferredPort: UInt16 = 0,
        authorizationCompleted: @escaping @Sendable () -> Void = {}
    ) throws {
        guard origin.scheme == "https",
              let host = origin.host,
              origin.user == nil,
              origin.password == nil,
              origin.query == nil,
              origin.fragment == nil,
              origin.path.isEmpty || origin.path == "/",
              cookie.name == "__Host-yun-dsh-web",
              cookie.domain == host,
              cookie.isSecure,
              cookie.isHTTPOnly,
              cookie.value.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              let port = NWEndpoint.Port(rawValue: UInt16(origin.port ?? 443)) else {
            throw DSHCompanionError.invalidResponse
        }
        self.init(
            origin: origin,
            upstreamCookie: cookie.name + "=" + cookie.value,
            preferredPort: preferredPort,
            connectionFactory: { NWConnection(host: NWEndpoint.Host(host), port: port, using: .tls) },
            authorizationCompleted: authorizationCompleted
        )
    }

    init(
        origin: URL,
        upstreamCookie: String,
        preferredPort: UInt16 = 0,
        connectionFactory: @escaping @Sendable () -> NWConnection,
        authorizationCompleted: @escaping @Sendable () -> Void = {}
    ) {
        self.upstream = origin
        self.cookie = upstreamCookie
        self.preferredPort = preferredPort
        self.connectionFactory = connectionFactory
        self.authorizationCompleted = authorizationCompleted
    }

    public func start() async throws -> DSHLoopbackSession {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                guard self.listener == nil else {
                    continuation.resume(throwing: DSHCompanionError.invalidResponse)
                    return
                }
                do {
                    var bytes = [UInt8](repeating: 0, count: 32)
                    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
                        throw DSHCompanionError.invalidResponse
                    }
                    let token = Data(bytes)
                        .base64EncodedString()
                        .replacingOccurrences(of: "+", with: "-")
                        .replacingOccurrences(of: "/", with: "_")
                        .replacingOccurrences(of: "=", with: "")
                    let parameters = NWParameters.tcp
                    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: self.preferredPort)!)
                    let listener = try NWListener(using: parameters)
                    self.listener = listener
                    self.starting = continuation
                    listener.newConnectionHandler = { [weak weakSelf = self, weak listener] local in
                        guard let self = weakSelf, let port = listener?.port, self.pipes.count < 64 else {
                            local.cancel()
                            return
                        }
                        let localOrigin = URL(string: "http://127.0.0.1:\(port.rawValue)")!
                        let policy = DSHLoopbackPolicy(
                            localOrigin: localOrigin,
                            upstreamOrigin: self.upstream,
                            localCookieName: self.cookieName,
                            localCookieValue: token,
                            upstreamCookie: self.cookie
                        )
                        let id = UUID()
                        let pipe = DSHLoopbackPipe(
                            local: local,
                            policy: policy,
                            queue: self.queue,
                            upstream: self.connectionFactory(),
                            completed: self.authorizationCompleted
                        ) { [weak self] in
                            self?.pipes.removeValue(forKey: id)
                        }
                        self.pipes[id] = pipe
                        pipe.start()
                    }
                    listener.stateUpdateHandler = { [weak weakSelf = self, weak listener] state in
                        guard let self = weakSelf, let listener else { return }
                        switch state {
                        case .ready:
                            guard let port = listener.port else {
                                self.failStart()
                                return
                            }
                            let localOrigin = URL(string: "http://127.0.0.1:\(port.rawValue)")!
                            self.starting?.resume(returning: DSHLoopbackSession(
                                origin: localOrigin,
                                cookieName: self.cookieName,
                                cookieValue: token
                            ))
                            self.starting = nil
                        case .failed:
                            self.failStart()
                            listener.cancel()
                        case .cancelled:
                            self.failStart()
                            self.listener = nil
                            self.stopping.forEach { $0.resume() }
                            self.stopping.removeAll()
                        default:
                            break
                        }
                    }
                    listener.start(queue: self.queue)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    public func stop() async {
        await withCheckedContinuation { continuation in
            queue.async {
                Array(self.pipes.values).forEach { $0.close() }
                self.pipes.removeAll()
                guard let listener = self.listener else {
                    continuation.resume()
                    return
                }
                self.stopping.append(continuation)
                listener.cancel()
            }
        }
    }

    private func failStart() {
        starting?.resume(throwing: DSHCompanionError.invalidResponse)
        starting = nil
    }

    deinit {
        let activeListener = listener
        let activePipes = Array(pipes.values)
        queue.async {
            activeListener?.cancel()
            activePipes.forEach { $0.close() }
        }
    }
}

private final class DSHLoopbackPipe: @unchecked Sendable {
    private let local: NWConnection
    private let upstream: NWConnection
    private let policy: DSHLoopbackPolicy
    private let queue: DispatchQueue
    private let completed: @Sendable () -> Void
    private let closed: @Sendable () -> Void
    private var requestHeader = Data()
    private var responseHeader = Data()
    private var callback = false
    private var isClosed = false
    private var interimResponses = 0
    private var responseStarted = false
    private var deadline: DispatchWorkItem?
    private var deadlineGeneration = 0
    private static let boundary = Data("\r\n\r\n".utf8)

    init(
        local: NWConnection,
        policy: DSHLoopbackPolicy,
        queue: DispatchQueue,
        upstream: NWConnection,
        completed: @escaping @Sendable () -> Void,
        closed: @escaping @Sendable () -> Void
    ) {
        self.local = local
        self.upstream = upstream
        self.policy = policy
        self.queue = queue
        self.completed = completed
        self.closed = closed
    }

    func start() {
        local.stateUpdateHandler = { [weak self] state in
            switch state {
            case .failed, .cancelled: self?.close()
            default: break
            }
        }
        upstream.stateUpdateHandler = { [weak self] state in
            if case .failed = state { self?.reject(502) }
        }
        local.start(queue: queue)
        expire(after: 10, status: 408)
        receiveRequestHeader()
    }

    func close() {
        guard !isClosed else { return }
        isClosed = true
        cancelDeadline()
        local.cancel()
        upstream.cancel()
        closed()
    }

    private func receiveRequestHeader() {
        local.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, done, error in
            guard let self, !self.isClosed else { return }
            if let data { self.requestHeader.append(data) }
            guard self.requestHeader.count <= 64 * 1024 else {
                self.reject(431)
                return
            }
            if let boundary = self.requestHeader.range(of: Self.boundary) {
                do {
                    let request = try self.policy.request(self.requestHeader[..<boundary.lowerBound])
                    self.callback = request.isCallback
                    self.expire(after: 120, status: 504)
                    var initial = request.header
                    initial.append(self.requestHeader[boundary.upperBound...])
                    self.requestHeader.removeAll()
                    self.upstream.start(queue: self.queue)
                    self.upstream.send(content: initial, completion: .contentProcessed { [weak self] error in
                        guard let self else { return }
                        if error != nil {
                            self.reject(502)
                            return
                        }
                        self.copyRequestBody()
                    })
                    self.receiveResponseHeader()
                } catch DSHLoopbackPolicy.Rejection.forbidden {
                    self.reject(403)
                } catch {
                    self.reject(400)
                }
            } else if done || error != nil {
                self.close()
            } else {
                self.receiveRequestHeader()
            }
        }
    }

    private func copyRequestBody() {
        local.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, done, error in
            guard let self, !self.isClosed else { return }
            guard error == nil, !done else {
                self.close()
                return
            }
            self.upstream.send(content: data, completion: .contentProcessed { [weak self] error in
                guard let self else { return }
                if error != nil {
                    self.close()
                } else {
                    self.copyRequestBody()
                }
            })
        }
    }

    private func receiveResponseHeader() {
        upstream.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, done, error in
            guard let self, !self.isClosed else { return }
            guard error == nil else {
                self.reject(502)
                return
            }
            if let data { self.responseHeader.append(data) }
            guard self.responseHeader.count <= 64 * 1024 else {
                self.reject(502)
                return
            }
            self.processBufferedResponse(done: done)
        }
    }

    private func processBufferedResponse(done: Bool) {
        guard let boundary = responseHeader.range(of: Self.boundary) else {
            if done { reject(502) } else { receiveResponseHeader() }
            return
        }
        do {
            let response = try policy.response(responseHeader[..<boundary.lowerBound], callback: callback)
            if response.interim {
                interimResponses += 1
                guard interimResponses <= 8 else {
                    reject(502)
                    return
                }
                responseHeader = responseHeader[boundary.upperBound...]
                if responseHeader.range(of: Self.boundary) != nil {
                    processBufferedResponse(done: done)
                } else if done {
                    reject(502)
                } else {
                    receiveResponseHeader()
                }
                return
            }
            var initial = response.header
            if !callback {
                initial.append(responseHeader[boundary.upperBound...])
            }
            responseHeader.removeAll()
            responseStarted = true
            cancelDeadline()
            local.send(content: initial, completion: .contentProcessed { [weak self] error in
                guard let self else { return }
                if error != nil {
                    self.close()
                    return
                }
                if self.callback && response.completedAuthorization {
                    self.completed()
                    self.close()
                    return
                }
                if done {
                    self.close()
                } else {
                    self.copyResponseBody()
                }
            })
        } catch {
            reject(callback ? 400 : 502)
        }
    }

    private func copyResponseBody() {
        upstream.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, done, error in
            guard let self, !self.isClosed else { return }
            guard error == nil else {
                self.close()
                return
            }
            self.local.send(content: data, completion: .contentProcessed { [weak self] error in
                guard let self else { return }
                if error != nil || done {
                    self.close()
                } else {
                    self.copyResponseBody()
                }
            })
        }
    }

    private func reject(_ code: Int) {
        guard !isClosed else { return }
        guard !responseStarted else {
            close()
            return
        }
        let response = Data("HTTP/1.1 \(code) Rejected\r\nContent-Length: 0\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n".utf8)
        local.send(content: response, completion: .contentProcessed { [weak self] _ in self?.close() })
    }

    private func cancelDeadline() {
        deadlineGeneration += 1
        deadline?.cancel()
        deadline = nil
    }

    private func expire(after seconds: Double, status: Int) {
        cancelDeadline()
        let current = deadlineGeneration
        let timer = DispatchWorkItem { [weak self] in
            guard let self, self.deadlineGeneration == current else { return }
            self.reject(status)
        }
        deadline = timer
        queue.asyncAfter(deadline: .now() + seconds, execute: timer)
    }
}
