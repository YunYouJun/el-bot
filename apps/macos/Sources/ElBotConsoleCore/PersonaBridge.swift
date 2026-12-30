import Foundation

public struct PersonaMetadata: Codable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let description: String?
    public let author: String?
    public let version: String?
    public let license: String?
    public let homepage: String?

    public init(
        id: String,
        name: String,
        description: String? = nil,
        author: String? = nil,
        version: String? = nil,
        license: String? = nil,
        homepage: String? = nil
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.author = author
        self.version = version
        self.license = license
        self.homepage = homepage
    }
}

public enum PersonaSource: Codable, Sendable, Equatable {
    case file(path: String)
    case url(url: String)
    case git(repository: String, path: String, ref: String, commit: String)
    case text(name: String)

    private enum CodingKeys: String, CodingKey {
        case kind, path, url, repository, ref, commit, name
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "file":
            self = .file(path: try container.decode(String.self, forKey: .path))
        case "url":
            self = .url(url: try container.decode(String.self, forKey: .url))
        case "git":
            self = .git(
                repository: try container.decode(String.self, forKey: .repository),
                path: try container.decode(String.self, forKey: .path),
                ref: try container.decode(String.self, forKey: .ref),
                commit: try container.decode(String.self, forKey: .commit)
            )
        case "text":
            self = .text(name: try container.decode(String.self, forKey: .name))
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "Unknown persona source kind: \(kind)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .file(let path):
            try container.encode("file", forKey: .kind)
            try container.encode(path, forKey: .path)
        case .url(let url):
            try container.encode("url", forKey: .kind)
            try container.encode(url, forKey: .url)
        case .git(let repository, let path, let ref, let commit):
            try container.encode("git", forKey: .kind)
            try container.encode(repository, forKey: .repository)
            try container.encode(path, forKey: .path)
            try container.encode(ref, forKey: .ref)
            try container.encode(commit, forKey: .commit)
        case .text(let name):
            try container.encode("text", forKey: .kind)
            try container.encode(name, forKey: .name)
        }
    }

    public var label: String {
        switch self {
        case .file: "本地文件"
        case .url: "HTTPS 链接"
        case .git: "Git 仓库"
        case .text: "直接文本"
        }
    }

    public var summary: String {
        switch self {
        case .file(let path): path
        case .url(let url): url
        case .git(let repository, let path, let ref, _): "\(repository) · \(path) @ \(ref)"
        case .text(let name): name
        }
    }

    public var canUpdate: Bool {
        if case .text = self { return false }
        return true
    }
}

public struct PersonaRevision: Codable, Sendable, Equatable, Identifiable {
    public var id: String { hash }
    public let hash: String
    public let metadata: PersonaMetadata
    public let source: PersonaSource
    public let importedAt: String

    public init(hash: String, metadata: PersonaMetadata, source: PersonaSource, importedAt: String) {
        self.hash = hash
        self.metadata = metadata
        self.source = source
        self.importedAt = importedAt
    }

    public var shortHash: String { String(hash.prefix(8)) }
}

public struct PersonaCard: Codable, Sendable, Equatable, Identifiable {
    public var id: String { metadata.id }
    public let hash: String
    public let metadata: PersonaMetadata
    public let source: PersonaSource
    public let importedAt: String
    public let revisions: [PersonaRevision]

    public init(
        hash: String,
        metadata: PersonaMetadata,
        source: PersonaSource,
        importedAt: String,
        revisions: [PersonaRevision]
    ) {
        self.hash = hash
        self.metadata = metadata
        self.source = source
        self.importedAt = importedAt
        self.revisions = revisions
    }
}

public struct PersonaSelection: Codable, Sendable, Equatable {
    public let id: String
    public let hash: String

    public init(id: String, hash: String) {
        self.id = id
        self.hash = hash
    }
}

public struct PersonaLibraryState: Codable, Sendable, Equatable {
    public let version: Int
    public let cards: [PersonaCard]
    public let active: PersonaSelection?

    public init(version: Int = 1, cards: [PersonaCard] = [], active: PersonaSelection? = nil) {
        self.version = version
        self.cards = cards
        self.active = active
    }

    public static let empty = PersonaLibraryState()
}

public struct PersonaPreview: Codable, Sendable, Equatable {
    public let hash: String
    public let metadata: PersonaMetadata
    public let source: PersonaSource
    public let importedAt: String
    public let markdown: String
    public let body: String
}

public struct PersonaCommandResult: Codable, Sendable, Equatable {
    public let library: PersonaLibraryState
    public let preview: PersonaPreview?
}

public enum PersonaBridgeError: LocalizedError {
    case failed(String)

    public var errorDescription: String? {
        switch self {
        case .failed(let detail):
            "人物卡操作失败：\(detail)"
        }
    }
}

public struct PersonaBridge: Sendable {
    public let paths: CodexPaths
    public let launcher: DaemonLauncher

    public init(paths: CodexPaths = CodexPaths(), launcher: DaemonLauncher = DaemonLauncher()) {
        self.paths = paths
        self.launcher = launcher
    }

    public static func isValidHash(_ hash: String) -> Bool {
        guard hash.count == 64 else { return false }
        return hash.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 0x30 && scalar.value <= 0x39)
                || (scalar.value >= 0x61 && scalar.value <= 0x66)
        }
    }

    /// Reads `<personaDir>/index.json` directly without spawning a subprocess.
    public func loadLibrary() async throws -> PersonaLibraryState {
        let indexURL = paths.personaDir.appendingPathComponent("index.json")
        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                guard FileManager.default.fileExists(atPath: indexURL.path) else {
                    continuation.resume(returning: .empty)
                    return
                }
                do {
                    let data = try Data(contentsOf: indexURL)
                    guard data.count <= 1_048_576 else {
                        throw PersonaBridgeError.failed("人物卡索引文件超过 1 MiB")
                    }
                    let state = try JSONDecoder().decode(PersonaLibraryState.self, from: data)
                    continuation.resume(returning: state)
                } catch let error as PersonaBridgeError {
                    continuation.resume(throwing: error)
                } catch {
                    continuation.resume(throwing: PersonaBridgeError.failed("无法读取人物卡目录：\(error.localizedDescription)"))
                }
            }
        }
    }

    /// Reads `<personaDir>/<hash>.md` directly after validating the 64-char hex SHA-256 hash.
    public func loadMarkdown(forHash hash: String) async -> String? {
        guard Self.isValidHash(hash) else { return nil }
        let fileURL = paths.personaDir.appendingPathComponent("\(hash).md")
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                let text = try? String(contentsOf: fileURL, encoding: .utf8)
                continuation.resume(returning: text)
            }
        }
    }

    public func selectPersona(id: String, revision: String? = nil) async throws -> PersonaLibraryState {
        var args = baseCLIArgs() + ["--use", id]
        if let revision, !revision.isEmpty {
            args.append(contentsOf: ["--revision", revision])
        }
        args.append("--json")
        return try await runMutation(args: args).library
    }

    public func disablePersona() async throws -> PersonaLibraryState {
        let args = baseCLIArgs() + ["--disable", "--json"]
        return try await runMutation(args: args).library
    }

    public func importFromFile(path: String, id: String? = nil) async throws -> PersonaCommandResult {
        var args = baseCLIArgs() + ["--file", path]
        if let id, !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            args.append(contentsOf: ["--id", id.trimmingCharacters(in: .whitespacesAndNewlines)])
        }
        args.append("--json")
        return try await runMutation(args: args)
    }

    public func importFromURL(url: String, id: String? = nil) async throws -> PersonaCommandResult {
        var args = baseCLIArgs() + ["--url", url]
        if let id, !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            args.append(contentsOf: ["--id", id.trimmingCharacters(in: .whitespacesAndNewlines)])
        }
        args.append("--json")
        return try await runMutation(args: args)
    }

    public func updatePersona(id: String) async throws -> PersonaCommandResult {
        let args = baseCLIArgs() + ["--update", id, "--json"]
        return try await runMutation(args: args)
    }

    private func baseCLIArgs() -> [String] {
        [
            "codex",
            "--config", paths.configFile.path,
            "persona",
        ]
    }

    private func runMutation(args: [String]) async throws -> PersonaCommandResult {
        let data = try await launcher.runCLI(args: args)
        struct Envelope: Decodable {
            let ok: Bool
            let result: PersonaCommandResult?
            let error: String?
        }
        let decoded = try JSONDecoder().decode(Envelope.self, from: data)
        guard decoded.ok, let result = decoded.result else {
            throw PersonaBridgeError.failed(decoded.error ?? "invalid response")
        }
        return result
    }
}
