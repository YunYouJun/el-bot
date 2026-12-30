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
    public let customNodePath: String?
    public let customCliPath: String?

    public init(paths: DaemonPaths = DaemonPaths(), customNodePath: String? = nil, customCliPath: String? = nil) {
        self.paths = paths
        let node = customNodePath.map { GitHubRepoResolver.normalizePath($0) }
        self.customNodePath = (node?.isEmpty == false) ? node : nil
        let cli = customCliPath.map { GitHubRepoResolver.normalizePath($0) }
        self.customCliPath = (cli?.isEmpty == false) ? cli : nil
    }

    private struct Invocation: Sendable {
        let executable: String
        let prefixArgs: [String]
    }

    public static func extractCLIError(stderr: Data, stdout: Data, exitCode: Int32) -> String {
        let errText = String(data: stderr, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !errText.isEmpty {
            return errText
        }
        struct ErrorEnvelope: Decodable {
            let error: String?
        }
        if let envelope = try? JSONDecoder().decode(ErrorEnvelope.self, from: stdout),
           let message = envelope.error?.trimmingCharacters(in: .whitespacesAndNewlines),
           !message.isEmpty {
            return message
        }
        let outText = String(data: stdout, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !outText.isEmpty {
            return outText
        }
        return "exit code \(exitCode)"
    }

    private func findNodeBinary() -> String? {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment
        var candidates: [String] = []
        if let customNodePath, !customNodePath.isEmpty {
            candidates.append(customNodePath)
        }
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
        let fm = FileManager.default
        if let customCliPath, fm.fileExists(atPath: customCliPath) {
            let lower = customCliPath.lowercased()
            let isScript = lower.hasSuffix(".mjs") || lower.hasSuffix(".js") || lower.hasSuffix(".cjs")
            if !isScript, fm.isExecutableFile(atPath: customCliPath) {
                return Invocation(executable: customCliPath, prefixArgs: [])
            }
            if let node = findNodeBinary() {
                return Invocation(executable: node, prefixArgs: [customCliPath])
            }
            throw DaemonLauncherError.cliNotFound
        }
        if let script = findCliScript(), let node = findNodeBinary() {
            return Invocation(executable: node, prefixArgs: [script])
        }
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

                final class OutputBox: @unchecked Sendable {
                    var stdout = Data()
                    var stderr = Data()
                }
                let box = OutputBox()
                let group = DispatchGroup()

                do {
                    try process.run()
                } catch {
                    continuation.resume(throwing: DaemonLauncherError.failed(error.localizedDescription))
                    return
                }

                // Drain both pipes concurrently so large CLI JSON responses cannot deadlock.
                group.enter()
                DispatchQueue.global(qos: .utility).async {
                    box.stdout = stdout.fileHandleForReading.readDataToEndOfFile()
                    group.leave()
                }
                group.enter()
                DispatchQueue.global(qos: .utility).async {
                    box.stderr = stderr.fileHandleForReading.readDataToEndOfFile()
                    group.leave()
                }

                process.waitUntilExit()
                group.wait()

                if process.terminationStatus == 0 {
                    continuation.resume(returning: box.stdout)
                } else {
                    let detail = Self.extractCLIError(stderr: box.stderr, stdout: box.stdout, exitCode: process.terminationStatus)
                    continuation.resume(throwing: DaemonLauncherError.failed(detail))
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
