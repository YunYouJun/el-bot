import Foundation
import Testing
@testable import ElBotConsoleCore

@Suite("ElBotConsoleCore")
struct ElBotConsoleCoreTests {
    @Test("SSEParser handles comments, event names, and multiline data")
    func sseParser() {
        var parser = SSEParser()
        #expect(parser.feed(line: ": keepalive") == nil)
        #expect(parser.feed(line: "") == nil)
        #expect(parser.feed(line: "event: task_updated") == nil)
        #expect(parser.feed(line: "data: {\"a\":1,") == nil)
        #expect(parser.feed(line: "data: \"b\":2}") == nil)
        let msg = parser.feed(line: "")
        #expect(msg == SSEMessage(event: "task_updated", data: "{\"a\":1,\n\"b\":2}"))
    }

    @Test("Decodes snapshot and mutation SSE events from daemon JSON")
    func decodeSSEEvents() throws {
        let snapshotJSON = """
        {
          "type": "snapshot",
          "timestamp": "2026-12-26T00:00:00.000Z",
          "data": {
            "startedAt": "2026-12-26T00:00:00.000Z",
            "paused": false,
            "pid": 1234,
            "port": 8790,
            "url": "http://127.0.0.1:8790",
            "channels": [
              { "channel": "wecom", "enabled": true, "status": "connected", "reconnectCount": 0 }
            ],
            "paseo": { "available": true, "version": "0.22.4", "lastCheckedAt": "2026-12-26T00:00:00.000Z" },
            "tasks": [
              {
                "id": "12345678-1111-2222-3333-444455556666",
                "shortId": "12345678",
                "channel": "wecom",
                "externalMessageId": "m1",
                "senderId": "alice",
                "chatType": "dm",
                "chatId": "alice",
                "rawText": "修复登录异常",
                "attachments": [],
                "status": "pending_approval",
                "title": "修复登录异常",
                "summary": "摘要",
                "targetProject": "crm",
                "suggestedAction": "派发 Paseo",
                "riskLevel": "medium",
                "policy": "require_approval",
                "changedFiles": [],
                "createdAt": "2026-12-26T00:00:00.000Z",
                "updatedAt": "2026-12-26T00:00:00.000Z"
              }
            ],
            "routing": {
              "defaultPolicy": "require_approval",
              "defaultProject": "crm",
              "projects": [{ "name": "crm", "path": "/tmp/crm" }],
              "rules": []
            },
            "logs": [
              { "timestamp": "2026-12-26T00:00:00.000Z", "level": "info", "scope": "daemon", "message": "ready" }
            ],
            "uiEnabled": true
          }
        }
        """.data(using: .utf8)!

        let event = try DaemonSSEEvent.decode(from: snapshotJSON)
        guard case .snapshot(let snapshot) = event else {
            Issue.record("Expected snapshot event")
            return
        }
        #expect(snapshot.pid == 1234)
        #expect(snapshot.tasks.count == 1)
        #expect(snapshot.tasks[0].status == .pendingApproval)
        #expect(snapshot.tasks[0].status.canApprove)
        #expect(snapshot.paseo.available)

        let pauseJSON = """
        {"type":"daemon_state","timestamp":"2026-12-26T00:00:00.000Z","data":{"paused":true}}
        """.data(using: .utf8)!
        #expect(try DaemonSSEEvent.decode(from: pauseJSON) == .daemonState(paused: true))
    }

    @Test("DaemonPaths reads token and live runtime metadata")
    func daemonPathsResolution() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("elbot-console-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let paths = DaemonPaths(baseDir: dir)
        let fakeToken = String(repeating: "a", count: 64)
        try fakeToken.write(to: paths.tokenFile, atomically: true, encoding: .utf8)

        let info = DaemonRuntimeInfo(
            pid: Int(getpid()),
            host: "127.0.0.1",
            port: 9123,
            uiEnabled: false,
            startedAt: "2026-12-26T00:00:00.000Z"
        )
        try JSONEncoder().encode(info).write(to: paths.runtimeFile)

        let endpoint = try paths.resolveEndpoint()
        #expect(endpoint.port == 9123)
        #expect(endpoint.baseURL.absoluteString == "http://127.0.0.1:9123")
        #expect(endpoint.token == fakeToken)
        #expect(endpoint.pid == Int(getpid()))
    }

    @Test("Decodes RunnerStatusSnapshot with live output preview and recent runs")
    func decodeRunnerStatusSnapshot() throws {
        let json = """
        {
          "phase": "running",
          "pid": 4321,
          "sse": "connected",
          "webhook": "disabled",
          "qq": "connected",
          "qqModelProfile": "neon-astra-medium",
          "busy": true,
          "processedCount": 1,
          "currentTask": {
            "id": "aaaa1111-2222-4333-8444-555566667777",
            "title": "Android 返回防闪烁",
            "project": "todo",
            "action": "ai-fix",
            "executor": "agy",
            "branch": "fix/todo-aaaa1111",
            "workdir": "/tmp/ai-todo-worktrees/todo-aaaa1111",
            "outputPreview": "running gradle test..."
          },
          "recentRuns": [
            {
              "taskId": "bbbb2222-3333-4444-8555-666677778888",
              "shortId": "bbbb2222",
              "title": "叮音效方案",
              "project": "todo",
              "action": "ai-plan",
              "executor": "codex",
              "status": "ok",
              "startedAt": "2026-12-29T05:08:34.000Z",
              "finishedAt": "2026-12-29T05:09:55.000Z",
              "summary": "已完成只读方案调研"
            }
          ]
        }
        """.data(using: .utf8)!
        let snapshot = try JSONDecoder().decode(RunnerStatusSnapshot.self, from: json)
        #expect(snapshot.isRunning)
        #expect(snapshot.busy)
        #expect(snapshot.currentTask?.shortId == "aaaa1111")
        #expect(snapshot.currentTask?.outputPreview == "running gradle test...")
        #expect(snapshot.recentRuns?.count == 1)
        #expect(snapshot.recentRuns?[0].status == "ok")
    }

    @Test("Decodes non-secret RunnerConfigSummary while ignoring channelId")
    func decodeRunnerConfigSummary() throws {
        let json = """
        {
          "listId": "00000000-0000-4000-8000-000000000001",
          "listTitle": "AI 自动化",
          "listScope": "personal",
          "defaultAgent": "agy",
          "repos": { "todo": "/Users/test/todo" },
          "worktreeRoot": "/tmp/wt",
          "qq": {
            "sshHost": "example-host",
            "channelId": "secret-uuid-should-be-ignored",
            "projects": ["todo"],
            "modelProfile": "neon-astra-medium"
          }
        }
        """.data(using: .utf8)!
        let summary = try RunnerConfigSummary.decode(from: json)
        #expect(summary.listTitle == "AI 自动化")
        #expect(summary.defaultAgent == "agy")
        #expect(summary.agyAutoApprove == false)
        #expect(summary.repos["todo"] == "/Users/test/todo")
        #expect(summary.qqProjects == ["todo"])
        #expect(summary.qqModelProfile == "neon-astra-medium")

        let autoJSON = """
        {
          "listId": "00000000-0000-4000-8000-000000000001",
          "agyAutoApprove": true,
          "repos": { "todo": "/Users/test/todo" }
        }
        """.data(using: .utf8)!
        #expect(try RunnerConfigSummary.decode(from: autoJSON).agyAutoApprove == true)

        let relativeJSON = """
        {
          "listId": "00000000-0000-4000-8000-000000000001",
          "repos": { "todo": "../../repos/todo" }
        }
        """.data(using: .utf8)!
        let configDir = URL(fileURLWithPath: "/Users/test/.el-bot/runner", isDirectory: true)
        let relativeSummary = try RunnerConfigSummary.decode(from: relativeJSON, configDir: configDir)
        #expect(relativeSummary.repos["todo"] == "/Users/test/repos/todo")
    }

    @Test("Decodes RunnerStatusSnapshot paused flag with backwards compatibility")
    func decodeRunnerPausedFlag() throws {
        let withPaused = """
        {
          "phase": "running",
          "sse": "connected",
          "webhook": "disabled",
          "paused": true,
          "agyAutoApprove": true,
          "busy": false,
          "processedCount": 2
        }
        """.data(using: .utf8)!
        let decodedPaused = try JSONDecoder().decode(RunnerStatusSnapshot.self, from: withPaused)
        #expect(decodedPaused.paused == true)
        #expect(decodedPaused.agyAutoApprove == true)

        let legacyWithoutPaused = """
        {
          "phase": "running",
          "sse": "connected",
          "webhook": "disabled",
          "busy": false,
          "processedCount": 2
        }
        """.data(using: .utf8)!
        let decodedLegacy = try JSONDecoder().decode(RunnerStatusSnapshot.self, from: legacyWithoutPaused)
        #expect(decodedLegacy.paused == false)
        #expect(decodedLegacy.agyAutoApprove == false)
    }

    @Test("RunnerBridge.readLogTail slices tail bytes without partial first line")
    func readLogTailSlicesCleanly() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("elbot-log-tail-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let paths = RunnerPaths(baseDir: dir)
        var lines: [String] = []
        for idx in 0..<1500 {
            lines.append("line-\(String(format: "%04d", idx))-\(String(repeating: "x", count: 60))")
        }
        let content = lines.joined(separator: "\n") + "\n"
        #expect(content.utf8.count > 80_000)
        try content.write(to: paths.logFile, atomically: true, encoding: .utf8)

        let bridge = RunnerBridge(paths: paths)
        let tail = bridge.readLogTail(maxLines: 5, maxBytes: 4096)
        #expect(tail.count == 5)
        #expect(tail.first?.hasPrefix("line-1495-") == true)
        #expect(tail.last?.hasPrefix("line-1499-") == true)
    }

    @Test("RunnerAgentDisplay maps codex and agy aliases consistently")
    func runnerAgentDisplayMapping() {
        #expect(RunnerAgentDisplay.displayName("codex") == "ChatGPT (codex)")
        #expect(RunnerAgentDisplay.shortName("chatgpt") == "ChatGPT")
        #expect(RunnerAgentDisplay.displayName("agy") == "Antigravity (agy)")
        #expect(RunnerAgentDisplay.shortName("neon") == "Antigravity")
        #expect(RunnerAgentDisplay.displayName("custom-agent") == "custom-agent")
    }

    @Test("RunnerBridge.parsePorcelainStatus extracts branch and changed files accurately")
    func parsePorcelainStatus() {
        let output = """
        ## fix/todo-aaaa1111...origin/fix/todo-aaaa1111
         M Sources/Foo.swift
        ?? Sources/Bar.swift
        """
        let parsed = RunnerBridge.parsePorcelainStatus(output)
        #expect(parsed.branch == "fix/todo-aaaa1111")
        #expect(parsed.changedFiles == [" M Sources/Foo.swift", "?? Sources/Bar.swift"])
    }

    @Test("RunnerBridge.inspectWorktree reports inspectionError for non-git directories")
    func inspectNonGitDirectory() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("elbot-nongit-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let bridge = RunnerBridge()
        let preview = await bridge.inspectWorktree(at: dir.path)
        #expect(preview != nil)
        #expect(preview?.inspectionError != nil)
        #expect(preview?.changedFiles.isEmpty == true)
    }

    @Test("RunnerCompletionTracker suppresses initial hydration, ignores unreachable polls, and emits privacy-safe alerts oldest-first")
    func runnerCompletionTracker() {
        func makeRun(taskId: String, finishedAt: String, status: String, title: String, prUrl: String? = nil) -> RunnerRecentRun {
            RunnerRecentRun(
                taskId: taskId,
                shortId: String(taskId.prefix(8)),
                title: title,
                project: "todo",
                action: "ai-fix",
                executor: "codex",
                status: status,
                branch: "fix/todo",
                workdir: "/tmp/private-worktree",
                prUrl: prUrl,
                startedAt: "2026-12-29T08:00:00.000Z",
                finishedAt: finishedAt,
                summary: "secret summary text"
            )
        }
        func makeSnapshot(runs: [RunnerRecentRun]) -> RunnerStatusSnapshot {
            RunnerStatusSnapshot(
                phase: "running",
                pid: 123,
                startedAt: nil,
                sse: "connected",
                webhook: "disabled",
                qq: "connected",
                qqModelProfile: nil,
                creatingTask: false,
                paused: false,
                agyAutoApprove: false,
                busy: false,
                currentTask: nil,
                recentRuns: runs,
                lastEventAt: nil,
                lastReconcileAt: nil,
                processedCount: runs.count,
                message: nil
            )
        }

        var tracker = RunnerCompletionTracker()
        // Unreachable initial poll must NOT hydrate the baseline.
        #expect(tracker.observe(snapshot: .stopped, reachable: false).isEmpty)

        // First reachable poll seeds existing history silently.
        let existing = makeRun(taskId: "aaaa1111-0000-4000-8000-000000000001", finishedAt: "2026-12-29T08:01:00.000Z", status: "ok", title: "旧任务")
        #expect(tracker.observe(snapshot: makeSnapshot(runs: [existing]), reachable: true).isEmpty)

        // Transient disconnect preserves baseline without replaying existing runs.
        #expect(tracker.observe(snapshot: .stopped, reachable: false).isEmpty)

        let olderNew = makeRun(
            taskId: "aaaa1111-0000-4000-8000-000000000001",
            finishedAt: "2026-12-29T08:05:00.000Z",
            status: "cancelled",
            title: "敏感标题不应出现"
        )
        let newerNew = makeRun(
            taskId: "bbbb2222-0000-4000-8000-000000000002",
            finishedAt: "2026-12-29T08:06:00.000Z",
            status: "ok",
            title: "另一敏感标题",
            prUrl: "https://github.com/example/todo/pull/9"
        )
        // Runner returns newest-first; tracker emits oldest-first.
        let alerts = tracker.observe(snapshot: makeSnapshot(runs: [newerNew, olderNew, existing]), reachable: true)
        #expect(alerts.count == 2)
        #expect(alerts[0].title == "Runner 任务已中止 #aaaa1111")
        #expect(alerts[1].title == "Runner 任务已完成 #bbbb2222")
        #expect(alerts[1].body.contains("ChatGPT"))
        #expect(alerts[1].body.contains("Draft PR"))
        #expect(!alerts[0].body.contains("敏感标题"))
        #expect(!alerts[0].body.contains("secret summary"))
        #expect(!alerts[0].body.contains("/tmp/private-worktree"))
        #expect(!alerts[1].body.contains("另一敏感标题"))

        // Re-observing the same snapshot emits nothing.
        #expect(tracker.observe(snapshot: makeSnapshot(runs: [newerNew, olderNew, existing]), reachable: true).isEmpty)
    }

    @Test("MenuBarIconState.resolve covers all states and preserves priority order")
    func menuBarIconStateResolution() {
        #expect(MenuBarIconState.resolve(
            runnerPaused: true,
            isAIOperating: true,
            isDaemonConnected: false,
            isRunnerRunning: false,
            daemonPaused: true,
            pendingApprovalCount: 3
        ) == .paused)

        #expect(MenuBarIconState.resolve(
            runnerPaused: false,
            isAIOperating: true,
            isDaemonConnected: false,
            isRunnerRunning: false,
            daemonPaused: true,
            pendingApprovalCount: 2
        ) == .operating)

        #expect(MenuBarIconState.resolve(
            runnerPaused: false,
            isAIOperating: false,
            isDaemonConnected: false,
            isRunnerRunning: false,
            daemonPaused: true,
            pendingApprovalCount: 5
        ) == .offline)

        #expect(MenuBarIconState.resolve(
            runnerPaused: false,
            isAIOperating: false,
            isDaemonConnected: true,
            isRunnerRunning: false,
            daemonPaused: true,
            pendingApprovalCount: 4
        ) == .paused)

        #expect(MenuBarIconState.resolve(
            runnerPaused: false,
            isAIOperating: false,
            isDaemonConnected: false,
            isRunnerRunning: true,
            daemonPaused: false,
            pendingApprovalCount: 1
        ) == .pendingApproval)

        #expect(MenuBarIconState.resolve(
            runnerPaused: false,
            isAIOperating: false,
            isDaemonConnected: true,
            isRunnerRunning: false,
            daemonPaused: false,
            pendingApprovalCount: 0
        ) == .idle)

        #expect(MenuBarIconState.resolve(
            runnerPaused: false,
            isAIOperating: false,
            isDaemonConnected: false,
            isRunnerRunning: true,
            daemonPaused: false,
            pendingApprovalCount: 0
        ) == .idle)
    }

    @Test("GitHubRepoResolver.parseGitHubWebURL supports common GitHub formats and rejects invalid ones")
    func parseGitHubWebURL() {
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://github.com/YunYouJun/el-bot.git") == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://github.com/YunYouJun/el-bot") == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://github.com/YunYouJun/el-bot/") == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "http://github.com/YunYouJun/el-bot.git") == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://x-access-token:ghp_secret@github.com/YunYouJun/el-bot.git?tab=readme#top") == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "git@github.com:YunYouJun/el-bot.git") == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "ssh://git@ssh.github.com:443/YunYouJun/el-bot.git") == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "git://github.com/YunYouJun/el-bot.git") == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "git@github.com:YunLeFun/www.yunle.fun.git") == "https://github.com/YunLeFun/www.yunle.fun")
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://github.com/YunLeFun/www.yunle.fun.GIT") == "https://github.com/YunLeFun/www.yunle.fun")

        // Rejections
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://gitlab.com/owner/repo.git") == nil)
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://evilgithub.com/owner/repo.git") == nil)
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "git@evilgithub.com:owner/repo.git") == nil)
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://github.com/only-owner") == nil)
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://github.com/owner/repo/extra") == nil)
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://github.com/owner/../repo") == nil)
        #expect(GitHubRepoResolver.parseGitHubWebURL(from: "https://github.com/owner/.") == nil)
    }

    @Test("GitHubRepoResolver.parseGitHubWebURL(fromGitConfig:) respects remote priority and ignores pushurl")
    func parseGitConfigRemotes() {
        let originConfig = """
        [core]
            repositoryformatversion = 0
        [remote "origin"]
            pushurl = https://gitlab.com/other/mirror.git
            url = git@github.com:YunYouJun/el-bot.git
            fetch = +refs/heads/*:refs/remotes/origin/*
        """
        #expect(GitHubRepoResolver.parseGitHubWebURL(fromGitConfig: originConfig) == "https://github.com/YunYouJun/el-bot")

        let nonGitHubOriginConfig = """
        [remote "origin"]
            url = https://gitlab.com/company/internal.git
        [remote "upstream"]
            url = https://github.com/YunYouJun/el-bot.git
        """
        #expect(GitHubRepoResolver.parseGitHubWebURL(fromGitConfig: nonGitHubOriginConfig) == nil)

        let upstreamFallbackConfig = """
        [remote "fork"]
            url = https://github.com/someone/fork.git
        [remote "upstream"]
            url = https://github.com/YunYouJun/el-bot.git
        """
        #expect(GitHubRepoResolver.parseGitHubWebURL(fromGitConfig: upstreamFallbackConfig) == "https://github.com/YunYouJun/el-bot")

        let pushURLOnlyConfig = """
        [remote "origin"]
            pushurl = https://github.com/YunYouJun/el-bot.git
        """
        #expect(GitHubRepoResolver.parseGitHubWebURL(fromGitConfig: pushURLOnlyConfig) == nil)
    }

    @Test("GitHubRepoResolver.resolveGitHubURL handles standard repos, nested dirs, and linked worktrees")
    func resolveGitHubURLFromFilesystem() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("elbot-gh-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        // Standard repo + nested subdirectory
        let repoDir = root.appendingPathComponent("repo", isDirectory: true)
        let dotGit = repoDir.appendingPathComponent(".git", isDirectory: true)
        let nestedDir = repoDir.appendingPathComponent("apps/daemon-macos", isDirectory: true)
        try FileManager.default.createDirectory(at: dotGit, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: nestedDir, withIntermediateDirectories: true)
        let gitConfig = """
        [remote "origin"]
            url = https://github.com/YunYouJun/el-bot.git
        """
        try gitConfig.write(to: dotGit.appendingPathComponent("config"), atomically: true, encoding: .utf8)

        #expect(GitHubRepoResolver.resolveGitHubURL(at: repoDir.path) == "https://github.com/YunYouJun/el-bot")
        #expect(GitHubRepoResolver.resolveGitHubURL(at: nestedDir.path) == "https://github.com/YunYouJun/el-bot")

        // Linked worktree (.git file -> worktrees/<name> -> commondir -> main .git)
        let worktreeGitDir = dotGit.appendingPathComponent("worktrees/fix-123", isDirectory: true)
        try FileManager.default.createDirectory(at: worktreeGitDir, withIntermediateDirectories: true)
        try "../..".write(to: worktreeGitDir.appendingPathComponent("commondir"), atomically: true, encoding: .utf8)

        let worktreeDir = root.appendingPathComponent("wt-fix-123", isDirectory: true)
        try FileManager.default.createDirectory(at: worktreeDir, withIntermediateDirectories: true)
        try "gitdir: \(worktreeGitDir.path)\n".write(to: worktreeDir.appendingPathComponent(".git"), atomically: true, encoding: .utf8)

        #expect(GitHubRepoResolver.resolveGitHubURL(at: worktreeDir.path) == "https://github.com/YunYouJun/el-bot")
    }

    @Test("GitHubRepoResolver.repoSlug extracts owner/repo from canonical URLs only")
    func repoSlug() {
        #expect(GitHubRepoResolver.repoSlug(from: "https://github.com/YunYouJun/el-bot") == "YunYouJun/el-bot")
        #expect(GitHubRepoResolver.repoSlug(from: "https://github.com/YunLeFun/www.yunle.fun") == "YunLeFun/www.yunle.fun")
        #expect(GitHubRepoResolver.repoSlug(from: "https://gitlab.com/YunYouJun/el-bot") == nil)
        #expect(GitHubRepoResolver.repoSlug(from: "https://github.com/YunYouJun") == nil)
        #expect(GitHubRepoResolver.repoSlug(from: "https://github.com/YunYouJun/el-bot?foo=bar") == nil)
    }
}
