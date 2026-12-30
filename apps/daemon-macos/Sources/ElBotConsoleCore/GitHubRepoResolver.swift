import Foundation

public enum GitHubRepoResolver {
    private static let allowedHosts: Set<String> = ["github.com", "ssh.github.com"]
    private static let allowedSchemes: Set<String> = ["https", "http", "ssh", "git"]
    private static let maxParentWalkDepth = 8

    public static func normalizePath(_ rawPath: String) -> String {
        let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let expanded = (trimmed as NSString).expandingTildeInPath
        if expanded.hasPrefix("/") {
            return URL(fileURLWithPath: expanded).standardizedFileURL.path
        }
        return expanded
    }

    public static func repoSlug(from githubURL: String) -> String? {
        guard let components = URLComponents(string: githubURL.trimmingCharacters(in: .whitespacesAndNewlines)),
              components.scheme?.lowercased() == "https",
              components.host?.lowercased() == "github.com",
              components.user == nil,
              components.password == nil,
              components.port == nil,
              components.query == nil,
              components.fragment == nil else {
            return nil
        }
        let path = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2, isValidSegment(parts[0]), isValidSegment(parts[1]) else {
            return nil
        }
        return "\(parts[0])/\(parts[1])"
    }

    public static func parseGitHubWebURL(from remoteURL: String) -> String? {
        var trimmed = remoteURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.count >= 2, trimmed.hasPrefix("\""), trimmed.hasSuffix("\"") {
            trimmed = String(trimmed.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !trimmed.isEmpty else { return nil }

        let host: String
        let rawPath: String

        if !trimmed.contains("://") {
            // SCP-like syntax: <user>@<host>:<path>
            guard let colonIndex = trimmed.firstIndex(of: ":") else { return nil }
            let authority = trimmed[..<colonIndex]
            let pathPart = trimmed[trimmed.index(after: colonIndex)...]
            guard let atIndex = authority.lastIndex(of: "@") else { return nil }
            let extractedHost = String(authority[authority.index(after: atIndex)...])
            guard !extractedHost.isEmpty else { return nil }
            host = extractedHost
            rawPath = String(pathPart)
        } else {
            guard let components = URLComponents(string: trimmed),
                  let scheme = components.scheme?.lowercased(),
                  allowedSchemes.contains(scheme),
                  let extractedHost = components.host else {
                return nil
            }
            host = extractedHost
            rawPath = components.path
        }

        guard allowedHosts.contains(host.lowercased()) else {
            return nil
        }

        var repoPath = rawPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if repoPath.lowercased().hasSuffix(".git") {
            repoPath = String(repoPath.dropLast(4))
        }
        let segments = repoPath.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard segments.count == 2 else {
            return nil
        }
        let owner = segments[0]
        let repo = segments[1]
        guard isValidSegment(owner), isValidSegment(repo) else {
            return nil
        }
        return "https://github.com/\(owner)/\(repo)"
    }

    public static func parseGitHubWebURL(fromGitConfig content: String) -> String? {
        var remotes: [String: String] = [:]
        var currentRemote: String?

        for rawLine in content.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty, !line.hasPrefix("#"), !line.hasPrefix(";") else {
                continue
            }

            if line.hasPrefix("[") {
                currentRemote = parseRemoteSectionName(from: line)
                continue
            }

            guard let remoteName = currentRemote else { continue }
            guard let eqIndex = line.firstIndex(of: "=") else { continue }
            let key = line[..<eqIndex].trimmingCharacters(in: .whitespaces).lowercased()
            guard key == "url" else { continue }

            // Record the first url per remote name (ignoring pushurl and subsequent duplicates).
            if remotes[remoteName] != nil { continue }
            let rawValue = String(line[line.index(after: eqIndex)...])
            let value = parseConfigValue(rawValue)
            if !value.isEmpty {
                remotes[remoteName] = value
            }
        }

        if let originURL = remotes["origin"] {
            return parseGitHubWebURL(from: originURL)
        }
        if let upstreamURL = remotes["upstream"] {
            return parseGitHubWebURL(from: upstreamURL)
        }
        for name in remotes.keys.sorted() {
            if let value = remotes[name], let parsed = parseGitHubWebURL(from: value) {
                return parsed
            }
        }
        return nil
    }

    public static func resolveGitHubURL(at localPath: String) -> String? {
        let normalized = normalizePath(localPath)
        guard normalized.hasPrefix("/") else { return nil }

        let fm = FileManager.default
        var currentDir = URL(fileURLWithPath: normalized, isDirectory: true)

        for _ in 0...maxParentWalkDepth {
            let dotGitURL = currentDir.appendingPathComponent(".git")
            var isDir: ObjCBool = false
            if fm.fileExists(atPath: dotGitURL.path, isDirectory: &isDir) {
                if isDir.boolValue {
                    let configURL = dotGitURL.appendingPathComponent("config")
                    guard let content = try? String(contentsOf: configURL, encoding: .utf8) else {
                        return nil
                    }
                    return parseGitHubWebURL(fromGitConfig: content)
                } else {
                    guard let dotGitText = try? String(contentsOf: dotGitURL, encoding: .utf8),
                          let gitDir = resolveGitDir(from: dotGitText, relativeTo: currentDir) else {
                        return nil
                    }
                    if let commonDir = resolveCommonDir(for: gitDir) {
                        let commonConfig = commonDir.appendingPathComponent("config")
                        if let content = try? String(contentsOf: commonConfig, encoding: .utf8) {
                            return parseGitHubWebURL(fromGitConfig: content)
                        }
                    }
                    let localConfig = gitDir.appendingPathComponent("config")
                    guard let content = try? String(contentsOf: localConfig, encoding: .utf8) else {
                        return nil
                    }
                    return parseGitHubWebURL(fromGitConfig: content)
                }
            }

            let parent = currentDir.deletingLastPathComponent()
            if parent.path == currentDir.path {
                break
            }
            currentDir = parent
        }

        return nil
    }

    public static func resolveGitHubURLs(for paths: [String]) async -> [String: String] {
        var seen = Set<String>()
        var normalizedPaths: [String] = []
        for raw in paths {
            let normalized = normalizePath(raw)
            guard !normalized.isEmpty, seen.insert(normalized).inserted else { continue }
            normalizedPaths.append(normalized)
        }
        guard !normalizedPaths.isEmpty else { return [:] }
        let pathsToResolve = normalizedPaths

        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                var results: [String: String] = [:]
                for path in pathsToResolve {
                    if let url = resolveGitHubURL(at: path) {
                        results[path] = url
                    }
                }
                continuation.resume(returning: results)
            }
        }
    }

    private static func isValidSegment(_ segment: String) -> Bool {
        guard !segment.isEmpty, segment != ".", segment != ".." else { return false }
        return segment.unicodeScalars.allSatisfy { scalar in
            (scalar.value >= 0x41 && scalar.value <= 0x5A) // A-Z
                || (scalar.value >= 0x61 && scalar.value <= 0x7A) // a-z
                || (scalar.value >= 0x30 && scalar.value <= 0x39) // 0-9
                || scalar == "." || scalar == "_" || scalar == "-"
        }
    }

    private static func parseRemoteSectionName(from headerLine: String) -> String? {
        guard let closeIndex = headerLine.firstIndex(of: "]") else { return nil }
        let inner = headerLine[headerLine.index(after: headerLine.startIndex)..<closeIndex]
            .trimmingCharacters(in: .whitespaces)
        guard let firstQuote = inner.firstIndex(of: "\""),
              let lastQuote = inner.lastIndex(of: "\""),
              firstQuote < lastQuote else {
            return nil
        }
        let sectionKeyword = inner[..<firstQuote].trimmingCharacters(in: .whitespaces).lowercased()
        guard sectionKeyword == "remote" else { return nil }
        let name = inner[inner.index(after: firstQuote)..<lastQuote].trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? nil : name
    }

    private static func parseConfigValue(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespaces)
        if trimmed.hasPrefix("\"") {
            var result = ""
            var escaped = false
            var index = trimmed.index(after: trimmed.startIndex)
            while index < trimmed.endIndex {
                let ch = trimmed[index]
                if escaped {
                    result.append(ch)
                    escaped = false
                } else if ch == "\\" {
                    escaped = true
                } else if ch == "\"" {
                    return result.trimmingCharacters(in: .whitespaces)
                } else {
                    result.append(ch)
                }
                index = trimmed.index(after: index)
            }
            return result.trimmingCharacters(in: .whitespaces)
        }

        var result = ""
        var prevWasWhitespace = false
        for ch in trimmed {
            if prevWasWhitespace && (ch == "#" || ch == ";") {
                break
            }
            result.append(ch)
            prevWasWhitespace = ch.isWhitespace
        }
        return result.trimmingCharacters(in: .whitespaces)
    }

    private static func resolveGitDir(from dotGitContent: String, relativeTo repoDir: URL) -> URL? {
        for rawLine in dotGitContent.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            guard line.lowercased().hasPrefix("gitdir:") else { continue }
            let target = line.dropFirst("gitdir:".count).trimmingCharacters(in: .whitespaces)
            guard !target.isEmpty else { return nil }
            if target.hasPrefix("/") {
                return URL(fileURLWithPath: target, isDirectory: true).standardizedFileURL
            }
            return repoDir.appendingPathComponent(target, isDirectory: true).standardizedFileURL
        }
        return nil
    }

    private static func resolveCommonDir(for gitDir: URL) -> URL? {
        let commonDirFile = gitDir.appendingPathComponent("commondir")
        guard let text = try? String(contentsOf: commonDirFile, encoding: .utf8) else {
            return nil
        }
        let target = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !target.isEmpty else { return nil }
        if target.hasPrefix("/") {
            return URL(fileURLWithPath: target, isDirectory: true).standardizedFileURL
        }
        return gitDir.appendingPathComponent(target, isDirectory: true).standardizedFileURL
    }
}
