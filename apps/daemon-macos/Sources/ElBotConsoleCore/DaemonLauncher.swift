import Foundation

public enum DaemonLauncherError: LocalizedError {
    case cliNotFound
    case failed(String)

    public var errorDescription: String? {
        switch self {
        case .cliNotFound:
            "未找到可用的 el-bot CLI 或 node 运行环境，请确认已构建 packages/el-bot 或设置 EL_BOT_CLI_PATH。"
        case .failed(let detail):
            "启动后台失败：\(detail)"
        }
    }
}

public struct DaemonLauncher: Sendable {
    public let paths: DaemonPaths

    public init(paths: DaemonPaths = DaemonPaths()) {
        self.paths = paths
    }

    private struct Invocation: Sendable {
        let executable: String
        let prefixArgs: [String]
    }

    private func findNodeBinary() -> String? {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment
        var candidates: [String] = []
        if let custom = env["EL_BOT_NODE_PATH"], !custom.isEmpty {
            candidates.append(custom)
        }
        let home = fm.homeDirectoryForCurrentUser.path
        candidates.append(contentsOf: [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "\(home)/.local/share/fnm/aliases/default/bin/node",
            "\(home)/Library/Application Support/fnm/aliases/default/bin/node",
        ])
        let fnmVersionsDir = "\(home)/Library/Application Support/fnm/node-versions"
        if let versions = try? fm.contentsOfDirectory(atPath: fnmVersionsDir).sorted().reversed() {
            for version in versions {
                candidates.append("\(fnmVersionsDir)/\(version)/installation/bin/node")
            }
        }
        if let pathEnv = env["PATH"] {
            for dir in pathEnv.split(separator: ":") {
                candidates.append("\(dir)/node")
            }
        }
        return candidates.first { fm.isExecutableFile(atPath: $0) }
    }

    private func findCliScript() -> String? {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment
        if let explicit = env["EL_BOT_CLI_PATH"], fm.fileExists(atPath: explicit) {
            return explicit
        }
        if let repoRoot = Bundle.main.object(forInfoDictionaryKey: "ElBotRepoRoot") as? String {
            let bundled = URL(fileURLWithPath: repoRoot)
                .appendingPathComponent("packages/el-bot/dist/cli.mjs").path
            if fm.fileExists(atPath: bundled) {
                return bundled
            }
        }
        let cwdCandidate = URL(fileURLWithPath: fm.currentDirectoryPath)
            .appendingPathComponent("packages/el-bot/dist/cli.mjs").path
        if fm.fileExists(atPath: cwdCandidate) {
            return cwdCandidate
        }
        // Walk up from executable location (supports running from .build/ or build/*.app).
        var cursor = Bundle.main.executableURL?.deletingLastPathComponent()
        for _ in 0..<8 {
            guard let dir = cursor else { break }
            let probe = dir.appendingPathComponent("packages/el-bot/dist/cli.mjs").path
            if fm.fileExists(atPath: probe) {
                return probe
            }
            cursor = dir.deletingLastPathComponent()
        }
        return nil
    }

    private func resolveInvocation() throws -> Invocation {
        if let script = findCliScript(), let node = findNodeBinary() {
            return Invocation(executable: node, prefixArgs: [script])
        }
        let fm = FileManager.default
        let pathCandidates = [
            "/opt/homebrew/bin/el-bot",
            "/usr/local/bin/el-bot",
            "\(fm.homeDirectoryForCurrentUser.path)/.local/bin/el-bot",
        ]
        if let elBot = pathCandidates.first(where: { fm.isExecutableFile(atPath: $0) }) {
            return Invocation(executable: elBot, prefixArgs: [])
        }
        throw DaemonLauncherError.cliNotFound
    }

    private func runCommand(args: [String]) async throws -> Data {
        let invocation = try resolveInvocation()
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let process = Process()
                process.executableURL = URL(fileURLWithPath: invocation.executable)
                process.arguments = invocation.prefixArgs + args
                let stdout = Pipe()
                let stderr = Pipe()
                process.standardOutput = stdout
                process.standardError = stderr
                var env = ProcessInfo.processInfo.environment
                let extra = "/opt/homebrew/bin:/usr/local/bin:\(FileManager.default.homeDirectoryForCurrentUser.path)/.local/bin"
                env["PATH"] = env["PATH"].map { "\($0):\(extra)" } ?? extra
                process.environment = env
                do {
                    try process.run()
                    process.waitUntilExit()
                    let outData = stdout.fileHandleForReading.readDataToEndOfFile()
                    let errData = stderr.fileHandleForReading.readDataToEndOfFile()
                    if process.terminationStatus == 0 {
                        continuation.resume(returning: outData)
                    } else {
                        let detail = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                            ?? String(data: outData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                            ?? "exit code \(process.terminationStatus)"
                        continuation.resume(throwing: DaemonLauncherError.failed(detail))
                    }
                } catch {
                    continuation.resume(throwing: DaemonLauncherError.failed(error.localizedDescription))
                }
            }
        }
    }

    public func runCLI(args: [String]) async throws -> Data {
        try await runCommand(args: args)
    }

    public func ensureBackgroundDaemon(discoverPaseo: Bool = true) async throws -> DaemonEndpoint {
        var args = [
            "daemon",
            "--config", paths.configFile.path,
            "--credentials", paths.envFile.path,
            "--db", paths.dbFile.path,
            "--token-file", paths.tokenFile.path,
            "ensure",
            "--json",
        ]
        if discoverPaseo {
            args.append("--discover-paseo")
        }
        let data = try await runCommand(args: args)
        let result = try JSONDecoder().decode(EnsureDaemonResult.self, from: data)
        let token = try paths.readAuthToken()
        return try DaemonEndpoint(port: result.port, token: token, pid: result.pid)
    }
}
