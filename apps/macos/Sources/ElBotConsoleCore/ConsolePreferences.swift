import Foundation

public struct ConsolePathOverrides: Codable, Sendable, Equatable {
    public static let userDefaultsKey = "elbot.pathOverrides.v1"
    public static let empty = ConsolePathOverrides()

    public var nodePath: String
    public var cliPath: String
    public var daemonDir: String
    public var runnerConfigPath: String
    public var runnerStatePath: String
    public var codexConfigPath: String
    public var codexCredentialsPath: String
    public var codexStatePath: String
    public var codexAppPath: String
    public var antigravityAppPath: String
    public var paseoAppPath: String
    public var qqAppPath: String
    public var dshServerURL: String
    public var dshSSHHost: String
    public var dshExcludedSSHHosts: String

    public init(
        nodePath: String = "",
        cliPath: String = "",
        daemonDir: String = "",
        runnerConfigPath: String = "",
        runnerStatePath: String = "",
        codexConfigPath: String = "",
        codexCredentialsPath: String = "",
        codexStatePath: String = "",
        codexAppPath: String = "",
        antigravityAppPath: String = "",
        paseoAppPath: String = "",
        qqAppPath: String = "",
        dshServerURL: String = "",
        dshSSHHost: String = "",
        dshExcludedSSHHosts: String = ""
    ) {
        self.nodePath = nodePath
        self.cliPath = cliPath
        self.daemonDir = daemonDir
        self.runnerConfigPath = runnerConfigPath
        self.runnerStatePath = runnerStatePath
        self.codexConfigPath = codexConfigPath
        self.codexCredentialsPath = codexCredentialsPath
        self.codexStatePath = codexStatePath
        self.codexAppPath = codexAppPath
        self.antigravityAppPath = antigravityAppPath
        self.paseoAppPath = paseoAppPath
        self.qqAppPath = qqAppPath
        self.dshServerURL = dshServerURL
        self.dshSSHHost = dshSSHHost
        self.dshExcludedSSHHosts = dshExcludedSSHHosts
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        nodePath = try c.decodeIfPresent(String.self, forKey: .nodePath) ?? ""
        cliPath = try c.decodeIfPresent(String.self, forKey: .cliPath) ?? ""
        daemonDir = try c.decodeIfPresent(String.self, forKey: .daemonDir) ?? ""
        runnerConfigPath = try c.decodeIfPresent(String.self, forKey: .runnerConfigPath) ?? ""
        runnerStatePath = try c.decodeIfPresent(String.self, forKey: .runnerStatePath) ?? ""
        codexConfigPath = try c.decodeIfPresent(String.self, forKey: .codexConfigPath) ?? ""
        codexCredentialsPath = try c.decodeIfPresent(String.self, forKey: .codexCredentialsPath) ?? ""
        codexStatePath = try c.decodeIfPresent(String.self, forKey: .codexStatePath) ?? ""
        codexAppPath = try c.decodeIfPresent(String.self, forKey: .codexAppPath) ?? ""
        antigravityAppPath = try c.decodeIfPresent(String.self, forKey: .antigravityAppPath) ?? ""
        paseoAppPath = try c.decodeIfPresent(String.self, forKey: .paseoAppPath) ?? ""
        qqAppPath = try c.decodeIfPresent(String.self, forKey: .qqAppPath) ?? ""
        dshServerURL = try c.decodeIfPresent(String.self, forKey: .dshServerURL) ?? ""
        dshSSHHost = try c.decodeIfPresent(String.self, forKey: .dshSSHHost) ?? ""
        dshExcludedSSHHosts = try c.decodeIfPresent(String.self, forKey: .dshExcludedSSHHosts) ?? ""
    }

    public func resolvedDaemonPaths() -> DaemonPaths {
        let dir = normalizedNonEmpty(daemonDir)
        if let dir {
            return DaemonPaths(baseDir: URL(fileURLWithPath: dir, isDirectory: true))
        }
        return DaemonPaths()
    }

    public func resolvedRunnerPaths() -> RunnerPaths {
        let configURL = normalizedNonEmpty(runnerConfigPath).map { URL(fileURLWithPath: $0) }
        let stateURL = normalizedNonEmpty(runnerStatePath).map { URL(fileURLWithPath: $0) }
        return RunnerPaths(configFile: configURL, stateFile: stateURL)
    }

    public func resolvedCodexPaths() -> CodexPaths {
        let configURL = normalizedNonEmpty(codexConfigPath).map { URL(fileURLWithPath: $0) }
        let credentialsURL = normalizedNonEmpty(codexCredentialsPath).map { URL(fileURLWithPath: $0) }
        let stateURL = normalizedNonEmpty(codexStatePath).map { URL(fileURLWithPath: $0) }
        return CodexPaths(configFile: configURL, credentialsFile: credentialsURL, stateFile: stateURL)
    }

    public func makeLauncher() -> DaemonLauncher {
        DaemonLauncher(
            paths: resolvedDaemonPaths(),
            customNodePath: normalizedNonEmpty(nodePath),
            customCliPath: normalizedNonEmpty(cliPath)
        )
    }

    public static func load(from defaults: UserDefaults = .standard) -> ConsolePathOverrides {
        guard let data = defaults.data(forKey: userDefaultsKey),
              let decoded = try? JSONDecoder().decode(ConsolePathOverrides.self, from: data)
        else {
            return .empty
        }
        return decoded
    }

    public func save(to defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) {
            defaults.set(data, forKey: Self.userDefaultsKey)
        }
    }

    private func normalizedNonEmpty(_ raw: String) -> String? {
        let normalized = GitHubRepoResolver.normalizePath(raw)
        return normalized.isEmpty ? nil : normalized
    }
}
