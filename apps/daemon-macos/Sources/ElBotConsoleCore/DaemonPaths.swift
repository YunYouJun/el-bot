import Darwin
import Foundation

public struct DaemonEndpoint: Sendable, Equatable {
    public let baseURL: URL
    public let port: Int
    public let token: String
    public let pid: Int?

    public init(port: Int, token: String, pid: Int? = nil) throws {
        guard (1...65535).contains(port) else {
            throw DaemonPathsError.invalidPort(port)
        }
        guard let url = URL(string: "http://127.0.0.1:\(port)") else {
            throw DaemonPathsError.invalidPort(port)
        }
        self.baseURL = url
        self.port = port
        self.token = token
        self.pid = pid
    }
}

public enum DaemonPathsError: LocalizedError, Equatable {
    case tokenMissing(String)
    case invalidToken(String)
    case invalidPort(Int)
    case insecureHost(String)

    public var errorDescription: String? {
        switch self {
        case .tokenMissing(let path):
            "未找到本地鉴权 Token：\(path)。请先启动 el-bot daemon。"
        case .invalidToken(let path):
            "本地 Token 格式无效：\(path)"
        case .invalidPort(let port):
            "无效的本地端口：\(port)"
        case .insecureHost(let host):
            "拒绝连接非回环地址：\(host)"
        }
    }
}

public struct DaemonPaths: Sendable, Equatable {
    public let baseDir: URL
    public let configFile: URL
    public let envFile: URL
    public let dbFile: URL
    public let tokenFile: URL
    public let runtimeFile: URL
    public let logFile: URL
    public let attachmentsDir: URL
    public let todosDir: URL

    public init(baseDir: URL = DaemonPaths.defaultBaseDir()) {
        self.baseDir = baseDir
        self.configFile = baseDir.appendingPathComponent("config.json")
        self.envFile = baseDir.appendingPathComponent(".env")
        self.dbFile = baseDir.appendingPathComponent("daemon.db")
        self.tokenFile = baseDir.appendingPathComponent("auth.token")
        self.runtimeFile = baseDir.appendingPathComponent("daemon.runtime.json")
        self.logFile = baseDir.appendingPathComponent("daemon.log")
        self.attachmentsDir = baseDir.appendingPathComponent("attachments")
        self.todosDir = baseDir.appendingPathComponent("todos")
    }

    public static func defaultBaseDir() -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".el-bot", isDirectory: true)
            .appendingPathComponent("daemon", isDirectory: true)
    }

    public func readAuthToken() throws -> String {
        guard FileManager.default.fileExists(atPath: tokenFile.path) else {
            throw DaemonPathsError.tokenMissing(tokenFile.path)
        }
        let raw = try String(contentsOf: tokenFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard raw.count >= 32 else {
            throw DaemonPathsError.invalidToken(tokenFile.path)
        }
        return raw
    }

    public func readRuntimeInfo(checkProcessAlive: Bool = true) -> DaemonRuntimeInfo? {
        guard let data = try? Data(contentsOf: runtimeFile),
              let info = try? JSONDecoder().decode(DaemonRuntimeInfo.self, from: data),
              info.host == "127.0.0.1",
              (1...65535).contains(info.port),
              info.pid > 0
        else {
            return nil
        }
        if checkProcessAlive && Darwin.kill(pid_t(info.pid), 0) != 0 {
            return nil
        }
        return info
    }

    private func readConfiguredPort() -> Int? {
        struct PartialConfig: Decodable {
            struct Server: Decodable {
                let host: String?
                let port: Int?
            }
            let server: Server?
        }
        guard let data = try? Data(contentsOf: configFile),
              let cfg = try? JSONDecoder().decode(PartialConfig.self, from: data)
        else {
            return nil
        }
        if let host = cfg.server?.host, host != "127.0.0.1" {
            return nil
        }
        guard let port = cfg.server?.port, (1...65535).contains(port) else {
            return nil
        }
        return port
    }

    public func resolveEndpoint() throws -> DaemonEndpoint {
        let token = try readAuthToken()
        if let runtime = readRuntimeInfo() {
            return try DaemonEndpoint(port: runtime.port, token: token, pid: runtime.pid)
        }
        let port = readConfiguredPort() ?? 8790
        return try DaemonEndpoint(port: port, token: token, pid: nil)
    }
}
