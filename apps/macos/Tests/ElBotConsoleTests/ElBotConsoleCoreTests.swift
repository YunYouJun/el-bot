import Darwin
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

    @Test("ConsolePathOverrides resolves custom paths and round-trips through UserDefaults")
    func consolePathOverrides() {
        let suiteName = "elbot.test.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        #expect(ConsolePathOverrides.load(from: defaults) == .empty)

        let overrides = ConsolePathOverrides(
            nodePath: "/opt/homebrew/bin/node",
            cliPath: "/tmp/el-bot/dist/cli.mjs",
            daemonDir: "/tmp/my-daemon",
            runnerConfigPath: "/tmp/runner/custom.json",
            runnerStatePath: "/tmp/runner/custom-state.json",
            codexConfigPath: "/tmp/codex/cfg.json",
            codexCredentialsPath: "/tmp/codex/cred.env",
            codexStatePath: "/tmp/codex/state.json",
            codexAppPath: "/Applications/Codex.app",
            dshExcludedSSHHosts: "*.internal, bastion-*"
        )
        overrides.save(to: defaults)
        let loaded = ConsolePathOverrides.load(from: defaults)
        #expect(loaded == overrides)
        #expect(loaded.dshExcludedSSHHosts == "*.internal, bastion-*")

        #expect(loaded.resolvedDaemonPaths().baseDir.path == "/tmp/my-daemon")
        let runner = loaded.resolvedRunnerPaths()
        #expect(runner.configFile.path == "/tmp/runner/custom.json")
        #expect(runner.stateFile.path == "/tmp/runner/custom-state.json")
        #expect(runner.socketFile.path == "/tmp/runner/custom-state.json.sock")
        #expect(runner.logFile.path == "/tmp/runner/custom-state.json.log")
        #expect(runner.lockFile.path == "/tmp/runner/custom-state.json.lock")

        let codex = loaded.resolvedCodexPaths()
        #expect(codex.configFile.path == "/tmp/codex/cfg.json")
        #expect(codex.credentialsFile.path == "/tmp/codex/cred.env")
        #expect(codex.stateFile.path == "/tmp/codex/state.json")
        #expect(codex.personaDir.path == "/tmp/codex/cfg.json.personas")

        let launcher = loaded.makeLauncher()
        #expect(launcher.customNodePath == "/opt/homebrew/bin/node")
        #expect(launcher.customCliPath == "/tmp/el-bot/dist/cli.mjs")
    }

    @Test("DaemonLauncher.extractCLIError prefers stderr, falls back to stdout JSON error")
    func extractCLIError() {
        #expect(DaemonLauncher.extractCLIError(
            stderr: Data("  boom stderr \n".utf8),
            stdout: Data(#"{"ok":false,"error":"boom json"}"#.utf8),
            exitCode: 2
        ) == "boom stderr")

        #expect(DaemonLauncher.extractCLIError(
            stderr: Data(),
            stdout: Data(#"{"ok":false,"error":"配置无效"}"#.utf8),
            exitCode: 1
        ) == "配置无效")

        #expect(DaemonLauncher.extractCLIError(
            stderr: Data("   ".utf8),
            stdout: Data("plain failure".utf8),
            exitCode: 1
        ) == "plain failure")

        #expect(DaemonLauncher.extractCLIError(
            stderr: Data(),
            stdout: Data(),
            exitCode: 13
        ) == "exit code 13")
    }

    @Test("CodexBridge strips ANSI codes and reads stopped/unmanaged/live Unix socket status")
    func codexBridgeStatusAndANSI() async throws {
        let stripped = CodexBridge.stripANSI("\u{1B}[32mOK\u{1B}[0m \u{1B}]0;title\u{07}done")
        #expect(stripped == "OK done")

        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("elbot-cdx-\(String(UUID().uuidString.prefix(8)))", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let stateURL = root.appendingPathComponent("state.json")
        let paths = CodexPaths(
            baseDir: root,
            configFile: root.appendingPathComponent("config.json"),
            credentialsFile: root.appendingPathComponent("cred.env"),
            stateFile: stateURL
        )
        let bridge = CodexBridge(paths: paths)

        // Missing lock -> stopped
        #expect(await bridge.fetchStatus() == .stopped)

        // Lock without valid control descriptor -> unmanaged
        try "\(getpid())\n".write(to: paths.lockFile, atomically: true, encoding: .utf8)
        let unmanaged = await bridge.fetchStatus()
        #expect(unmanaged.phase == "unmanaged")
        #expect(unmanaged.pid == Int(getpid()))

        // Real mock Unix socket server matching control.ts protocol
        let socketURL = root.appendingPathComponent("ctrl.sock")
        let token = String(repeating: "a", count: 64)
        let instance = String(repeating: "b", count: 32)
        let pid = Int(getpid())

        let serverFD = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        #expect(serverFD >= 0)
        defer { Darwin.close(serverFD) }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let sockBytes = Array(socketURL.path.utf8)
        withUnsafeMutableBytes(of: &addr.sun_path) { raw in
            raw.initializeMemory(as: UInt8.self, repeating: 0)
            for (i, b) in sockBytes.enumerated() {
                raw[i] = b
            }
        }
        let bindOK = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.bind(serverFD, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        #expect(bindOK == 0)
        #expect(Darwin.listen(serverFD, 1) == 0)

        let serverTask = Task.detached(priority: .utility) {
            let clientFD = Darwin.accept(serverFD, nil, nil)
            guard clientFD >= 0 else { return }
            defer { Darwin.close(clientFD) }
            var buf = [UInt8](repeating: 0, count: 4096)
            let readCount = Darwin.read(clientFD, &buf, buf.count)
            guard readCount > 0 else { return }
            let requestLine = String(decoding: buf.prefix(readCount), as: UTF8.self)
            guard let reqData = requestLine.data(using: .utf8),
                  let req = try? JSONSerialization.jsonObject(with: reqData) as? [String: Any],
                  req["operation"] as? String == "status",
                  req["token"] as? String == token,
                  req["instance"] as? String == instance else {
                return
            }
            let reply = #"{"ok":true,"status":{"agent":"codex","phase":"running","pid":\#(pid),"qq":"connected","codex":"connected","project":"el-bot","busy":true,"task":{"id":"t-1","status":"running"}}}"# + "\n"
            let replyBytes = Array(reply.utf8)
            replyBytes.withUnsafeBytes { raw in
                _ = Darwin.write(clientFD, raw.baseAddress!, raw.count)
            }
        }

        let controlJSON = """
        {"version":1,"pid":\(pid),"token":"\(token)","instance":"\(instance)","endpoint":"\(socketURL.path)"}
        """
        try controlJSON.write(to: paths.controlFile, atomically: true, encoding: .utf8)

        let live = await bridge.fetchStatus()
        await serverTask.value

        #expect(live.phase == "running")
        #expect(live.isRunning)
        #expect(live.busy)
        #expect(live.agent == "codex")
        #expect(live.project == "el-bot")
        #expect(live.qq == "connected")
        #expect(live.task?.id == "t-1")
    }

    @Test("PersonaBridge loads empty/populated library and blocks invalid snapshot hashes")
    func personaBridgeLibraryAndValidation() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("elbot-persona-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let paths = CodexPaths(
            baseDir: root,
            configFile: root.appendingPathComponent("qq-codex.json"),
            credentialsFile: root.appendingPathComponent("qq-codex.env"),
            stateFile: root.appendingPathComponent("qq-codex-state.json")
        )
        let bridge = PersonaBridge(paths: paths)

        // Missing index.json -> empty state
        #expect(try await bridge.loadLibrary() == .empty)

        // Create persona directory with index and snapshot
        try FileManager.default.createDirectory(at: paths.personaDir, withIntermediateDirectories: true)
        let validHash = String(repeating: "c", count: 64)
        let indexJSON = """
        {
          "version": 1,
          "active": { "id": "helper", "hash": "\(validHash)" },
          "cards": [
            {
              "hash": "\(validHash)",
              "importedAt": "2026-12-30T10:00:00.000Z",
              "metadata": {
                "id": "helper",
                "name": "小助手",
                "description": "简洁严谨的代码助手",
                "author": "YunYouJun",
                "version": "1.0.0"
              },
              "source": {
                "kind": "file",
                "path": "/tmp/helper.md"
              },
              "revisions": [
                {
                  "hash": "\(validHash)",
                  "importedAt": "2026-12-30T10:00:00.000Z",
                  "metadata": {
                    "id": "helper",
                    "name": "小助手"
                  },
                  "source": {
                    "kind": "git",
                    "repository": "https://github.com/YunYouJun/personas.git",
                    "path": "helper.md",
                    "ref": "main",
                    "commit": "abcdef012345"
                  }
                }
              ]
            }
          ]
        }
        """
        try indexJSON.write(to: paths.personaDir.appendingPathComponent("index.json"), atomically: true, encoding: .utf8)
        try "# 小助手\n你好".write(to: paths.personaDir.appendingPathComponent("\(validHash).md"), atomically: true, encoding: .utf8)
        try "secret".write(to: root.appendingPathComponent("secret.md"), atomically: true, encoding: .utf8)

        let library = try await bridge.loadLibrary()
        #expect(library.version == 1)
        #expect(library.cards.count == 1)
        #expect(library.active?.id == "helper")
        #expect(library.cards[0].source == .file(path: "/tmp/helper.md"))
        #expect(library.cards[0].revisions[0].source.label == "Git 仓库")

        let content = await bridge.loadMarkdown(forHash: validHash)
        #expect(content == "# 小助手\n你好")

        // Path traversal and malformed hashes must be rejected
        #expect(await bridge.loadMarkdown(forHash: "../secret") == nil)
        #expect(await bridge.loadMarkdown(forHash: String(repeating: "C", count: 64)) == nil)
        #expect(await bridge.loadMarkdown(forHash: "short") == nil)
    }

    @Test("DSHEndpoint validates strict HTTPS root origins")
    func dshEndpointValidation() throws {
        let ep = try DSHEndpoint("  https://DSH.Yunle.fun/  ")
        #expect(ep.absoluteString == "https://dsh.yunle.fun")

        let withPort = try DSHEndpoint("https://dsh.example.com:8443")
        #expect(withPort.absoluteString == "https://dsh.example.com:8443")

        #expect(throws: DSHCompanionError.invalidServer) { try DSHEndpoint("http://dsh.yunle.fun") }
        #expect(throws: DSHCompanionError.invalidServer) { try DSHEndpoint("https://user:pass@dsh.yunle.fun") }
        #expect(throws: DSHCompanionError.invalidServer) { try DSHEndpoint("https://dsh.yunle.fun/sub") }
        #expect(throws: DSHCompanionError.invalidServer) { try DSHEndpoint("https://dsh.yunle.fun?a=1") }
        #expect(throws: DSHCompanionError.invalidServer) { try DSHEndpoint("https://dsh.yunle.fun#hash") }
        #expect(throws: DSHCompanionError.invalidServer) { try DSHEndpoint("https://dsh.yunle.fun foo") }
    }

    @Test("DSHPairingCode and DSHSSHPairing validate codes and reject host injection")
    func dshPairingAndSSHValidation() throws {
        #expect(DSHPairingCode.normalize("abcd-ef23") == "ABCDEF23")
        #expect(DSHPairingCode.normalize(" ab–cd − ef23 ") == "ABCDEF23")
        #expect(DSHPairingCode.isValidFormatted("ABCD-EF23"))
        #expect(!DSHPairingCode.isValidFormatted("01IO-ABCD"))
        #expect(!DSHPairingCode.isValidFormatted("ABCDEF23"))

        #expect(DSHSSHPairing.validateSSHHost("my-cloud.host_01"))
        #expect(!DSHSSHPairing.validateSSHHost(""))
        #expect(!DSHSSHPairing.validateSSHHost("-oProxyCommand=id"))
        #expect(!DSHSSHPairing.validateSSHHost("host; rm -rf /"))
        #expect(!DSHSSHPairing.validateSSHHost("user@host"))

        let validJSON = Data(#"{"code":"ABCD-EF23","expiresAt":"2026-12-30T14:00:00.000Z"}"#.utf8)
        let parsed = try DSHSSHPairing.parsePairingOutput(validJSON)
        #expect(parsed.code == "ABCD-EF23")

        let badCodeJSON = Data(#"{"code":"INVALID","expiresAt":"2026-12-30T14:00:00.000Z"}"#.utf8)
        #expect(throws: DSHCompanionError.invalidResponse) {
            try DSHSSHPairing.parsePairingOutput(badCodeJSON)
        }
    }

    @Test("DSHLoopbackPolicy sanitizes requests, responses, redirects, and OAuth callbacks")
    func dshLoopbackPolicy() throws {
        let localOrigin = URL(string: "http://127.0.0.1:43210")!
        let upstreamOrigin = URL(string: "https://dsh.yunle.fun")!
        let policy = DSHLoopbackPolicy(
            localOrigin: localOrigin,
            upstreamOrigin: upstreamOrigin,
            localCookieName: "yun_dsh_loopback",
            localCookieValue: "local-secret-token",
            upstreamCookie: "__Host-yun-dsh-web=upstream-secret"
        )

        // Authorized request rewrites Host, Cookie, and Origin while stripping auth headers
        let okReq = Data([
            "GET /api/sessions HTTP/1.1",
            "Host: 127.0.0.1:43210",
            "Cookie: yun_dsh_loopback=local-secret-token",
            "Origin: http://127.0.0.1:43210",
            "Authorization: Bearer leaked",
            "X-Forwarded-For: 1.2.3.4",
            "Sec-Fetch-Site: same-origin",
        ].joined(separator: "\r\n").utf8)
        let rewritten = try policy.request(okReq)
        let rewrittenText = String(decoding: rewritten.header, as: UTF8.self)
        #expect(rewrittenText.contains("Host: dsh.yunle.fun"))
        #expect(rewrittenText.contains("Cookie: __Host-yun-dsh-web=upstream-secret"))
        #expect(rewrittenText.contains("Origin: https://dsh.yunle.fun"))
        #expect(!rewrittenText.contains("Authorization:"))
        #expect(!rewrittenText.contains("X-Forwarded-For:"))

        // Missing or wrong local cookie -> forbidden
        let badCookieReq = Data([
            "GET /api/sessions HTTP/1.1",
            "Host: 127.0.0.1:43210",
            "Cookie: yun_dsh_loopback=wrong",
        ].joined(separator: "\r\n").utf8)
        do {
            _ = try policy.request(badCookieReq)
            Issue.record("Expected forbidden rejection for bad cookie")
        } catch DSHLoopbackPolicy.Rejection.forbidden {
            // Expected
        }

        // Cross-site request -> forbidden
        let crossSiteReq = Data([
            "GET /api/sessions HTTP/1.1",
            "Host: 127.0.0.1:43210",
            "Cookie: yun_dsh_loopback=local-secret-token",
            "Sec-Fetch-Site: cross-site",
        ].joined(separator: "\r\n").utf8)
        do {
            _ = try policy.request(crossSiteReq)
            Issue.record("Expected forbidden rejection for cross-site request")
        } catch DSHLoopbackPolicy.Rejection.forbidden {
            // Expected
        }

        // Upstream response strips Set-Cookie/HSTS and rewrites same-origin Location
        let upstreamResp = Data([
            "HTTP/1.1 302 Found",
            "Set-Cookie: leaked=1; Path=/",
            "Strict-Transport-Security: max-age=31536000",
            "Location: https://dsh.yunle.fun/chat?id=1",
        ].joined(separator: "\r\n").utf8)
        let resp = try policy.response(upstreamResp)
        let respText = String(decoding: resp.header, as: UTF8.self)
        #expect(!respText.contains("Set-Cookie:"))
        #expect(!respText.contains("Strict-Transport-Security:"))
        #expect(respText.contains("Location: http://127.0.0.1:43210/chat?id=1"))
        #expect(!resp.completedAuthorization)

        // OAuth callback completion redirect validation
        let callbackReq = Data([
            "GET /oauth/callback?code=abc&state=xyz HTTP/1.1",
            "Host: 127.0.0.1:43210",
        ].joined(separator: "\r\n").utf8)
        let parsedCallback = try policy.request(callbackReq)
        #expect(parsedCallback.isCallback)

        let oauthDoneResp = Data([
            "HTTP/1.1 302 Found",
            "Location: https://platform.deepseek.com/dsh/authorized",
        ].joined(separator: "\r\n").utf8)
        let cbResp = try policy.response(oauthDoneResp, callback: true)
        #expect(cbResp.completedAuthorization)
    }

    @Test("DSHWebNavigation classifies loopback, authorization, and external URLs")
    func dshWebNavigation() {
        let origin = URL(string: "http://127.0.0.1:43210")!
        #expect(DSHWebNavigation.allows(URL(string: "http://127.0.0.1:43210/chat")!, origin: origin))
        #expect(!DSHWebNavigation.allows(URL(string: "http://127.0.0.1:43210/?token=secret")!, origin: origin))
        #expect(!DSHWebNavigation.allows(URL(string: "https://evil.example/")!, origin: origin))
        #expect(DSHWebNavigation.isAuthorization(URL(string: "https://platform.deepseek.com/dsh/authorize?state=1")!))
        #expect(!DSHWebNavigation.isAuthorization(URL(string: "https://platform.deepseek.com/other")!))
        #expect(DSHWebNavigation.isExternalLink(URL(string: "https://github.com/YunYouJun/el-bot")!))
        #expect(!DSHWebNavigation.isExternalLink(URL(string: "javascript:alert(1)")!))
    }

    @Test("ConsolePathOverrides decodes legacy JSON missing DSH fields")
    func consolePathOverridesLegacyDecode() throws {
        let legacyJSON = Data(#"{"nodePath":"/opt/homebrew/bin/node","daemonDir":"/tmp/d"}"#.utf8)
        let decoded = try JSONDecoder().decode(ConsolePathOverrides.self, from: legacyJSON)
        #expect(decoded.nodePath == "/opt/homebrew/bin/node")
        #expect(decoded.daemonDir == "/tmp/d")
        #expect(decoded.dshServerURL == "")
        #expect(decoded.dshSSHHost == "")
        #expect(decoded.dshExcludedSSHHosts == "")
    }

    @Test("DSHSSHPairing discovers valid SSH aliases, filters noise, and prioritizes yunlefun")
    func dshSSHDiscovery() {
        let config = """
        # comment line
        Host *.dev.example.com
          User dev
        Host git.example.com
        Host corp-code
          User git
        Host 192.0.2.10
        Host el-bot-dsh-deploy
        Host custom-deploy
        Host prod-box backup-box
        Match host prod-box
          User git
        Host my-dsh-host
        Host yunlefun-prod yunlefun
        Host yunlefun
        """
        let hosts = DSHSSHPairing.parseSSHConfigHosts(config)
        #expect(hosts == ["yunlefun", "my-dsh-host", "yunlefun-prod", "prod-box", "backup-box"])
        #expect(DSHSSHPairing.preferredSSHHost(from: hosts) == "yunlefun")
        #expect(DSHSSHPairing.preferredSSHHost(from: hosts, savedOverride: "prod-box") == "prod-box")
        #expect(DSHSSHPairing.preferredSSHHost(from: hosts, savedOverride: "bad;host") == "yunlefun")
    }

    @Test("DSHSSHPairing supports customizable SSH host exclusion patterns")
    func dshSSHCustomExclusions() {
        let parsed = DSHSSHPairing.parseExcludedPatterns(" *.INTERNAL, bastion-*; web-?\n*.internal  exact-host ")
        #expect(parsed == ["*.internal", "bastion-*", "web-?", "exact-host"])

        #expect(DSHSSHPairing.matchesHostPattern("db.internal", pattern: "*.internal"))
        #expect(!DSHSSHPairing.matchesHostPattern("db.internal.example", pattern: "*.internal"))
        #expect(DSHSSHPairing.matchesHostPattern("bastion-prod", pattern: "bastion-*"))
        #expect(DSHSSHPairing.matchesHostPattern("web-1", pattern: "web-?"))
        #expect(!DSHSSHPairing.matchesHostPattern("web-12", pattern: "web-?"))
        #expect(DSHSSHPairing.matchesHostPattern("EXACT-host", pattern: "exact-host"))
        #expect(!DSHSSHPairing.matchesHostPattern("exact-host-2", pattern: "exact-host"))

        let config = """
        Host yunlefun
        Host db.internal
        Host bastion-prod
        Host web-1 web-12
        Host exact-host
        Host extra-box
        Host=code-ssh
          User="git"
        """
        let filtered = DSHSSHPairing.parseSSHConfigHosts(config, additionalExcludedPatterns: parsed)
        #expect(filtered == ["yunlefun", "web-12", "extra-box"])
        #expect(DSHSSHPairing.preferredSSHHost(from: filtered, savedOverride: "bastion-prod") == "bastion-prod")
    }

    @Test("DSHCredentialStore persists credentials privately with 0700/0600 permissions and rejects symlinks")
    func dshCredentialStore() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("elbot-dsh-creds-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let dir = root.appendingPathComponent("dsh", isDirectory: true)
        let store = DSHCredentialStore(directory: dir)

        // Empty store returns nil
        #expect(try store.load(origin: "https://dsh.yunle.fun") == nil)

        let payloadA = Data(#"{"token":"tok-a"}"#.utf8)
        let payloadB = Data(#"{"token":"tok-b"}"#.utf8)
        try store.save(payloadA, origin: "https://dsh.yunle.fun")
        try store.save(payloadB, origin: "https://other.example")

        // Verify directory mode 0700 and file mode 0600
        let dirAttrs = try FileManager.default.attributesOfItem(atPath: dir.path)
        let dirPerms = (dirAttrs[.posixPermissions] as? NSNumber)?.intValue ?? -1
        #expect((dirPerms & 0o777) == 0o700)

        let fileAttrs = try FileManager.default.attributesOfItem(atPath: store.fileURL.path)
        let filePerms = (fileAttrs[.posixPermissions] as? NSNumber)?.intValue ?? -1
        #expect((filePerms & 0o777) == 0o600)

        // Round-trip both origins
        #expect(try store.load(origin: "https://dsh.yunle.fun") == payloadA)
        #expect(try store.load(origin: "https://other.example") == payloadB)

        // Remove one origin preserves the other
        store.remove(origin: "https://other.example")
        #expect(try store.load(origin: "https://other.example") == nil)
        #expect(try store.load(origin: "https://dsh.yunle.fun") == payloadA)
        #expect(FileManager.default.fileExists(atPath: store.fileURL.path))

        // Removing the last origin deletes the file
        store.remove(origin: "https://dsh.yunle.fun")
        #expect(!FileManager.default.fileExists(atPath: store.fileURL.path))

        // Symlink must be rejected on both load and save
        let target = root.appendingPathComponent("target.json")
        try Data("{}".utf8).write(to: target)
        try FileManager.default.createSymbolicLink(at: store.fileURL, withDestinationURL: target)

        #expect(throws: DSHCompanionError.rejected("insecure_credential_file")) {
            _ = try store.load(origin: "https://dsh.yunle.fun")
        }
        #expect(throws: DSHCompanionError.rejected("insecure_credential_file")) {
            try store.save(payloadA, origin: "https://dsh.yunle.fun")
        }
    }

    @Test("AppResidencyPolicy hides Dock only when enabled and no standard windows remain")
    func appResidencyPolicy() {
        #expect(AppResidencyPolicy.desiredDockMode(hideDockWhenWindowsClosed: true, hasVisibleOrMiniaturizedStandardWindow: false) == .accessory)
        #expect(AppResidencyPolicy.desiredDockMode(hideDockWhenWindowsClosed: true, hasVisibleOrMiniaturizedStandardWindow: true) == .regular)
        #expect(AppResidencyPolicy.desiredDockMode(hideDockWhenWindowsClosed: false, hasVisibleOrMiniaturizedStandardWindow: false) == .regular)
        #expect(AppResidencyPolicy.desiredDockMode(hideDockWhenWindowsClosed: false, hasVisibleOrMiniaturizedStandardWindow: true) == .regular)

        #expect(LoginItemState.enabled.isActive)
        #expect(!LoginItemState.enabled.needsSystemApproval)
        #expect(LoginItemState.enabled.label == "已开启")

        #expect(LoginItemState.requiresApproval.isActive)
        #expect(LoginItemState.requiresApproval.needsSystemApproval)
        #expect(LoginItemState.requiresApproval.label == "需在系统设置允许")

        #expect(!LoginItemState.notRegistered.isActive)
        #expect(!LoginItemState.notRegistered.needsSystemApproval)
        #expect(LoginItemState.notRegistered.label == "未开启")

        #expect(!LoginItemState.unavailable.isActive)
        #expect(!LoginItemState.unavailable.needsSystemApproval)
        #expect(LoginItemState.unavailable.label == "需从 .app 启动")
    }

    @Test("Decodes TAPD and Smartsheet tasks and round-trips remote Paseo delivery config")
    func walkthroughModels() throws {
        let taskJSON = """
        {
          "id": "abcdef12-0000-0000-0000-000000000001",
          "shortId": "abcdef12",
          "channel": "tapd",
          "externalMessageId": "tapd:1001:9001",
          "senderId": "alice",
          "chatType": "dm",
          "chatId": "1001",
          "rawText": "[TAPD #9001] 按钮对齐问题",
          "attachments": [],
          "status": "completed",
          "title": "按钮对齐问题",
          "summary": "已修复",
          "targetProject": "my-app",
          "suggestedAction": "创建 MR",
          "riskLevel": "low",
          "policy": "require_approval",
          "paseoHost": "dev-box.internal:6767",
          "paseoWorkspaceId": "wks_1",
          "paseoAgentId": "agt_1",
          "paseoBranch": "bot/my-app-abcdef12",
          "sourceUrl": "https://www.tapd.cn/1001/bugtrace/bugs/view?bug_id=9001",
          "mrUrl": "https://git.internal/team/my-app/-/merge_requests/42",
          "changedFiles": ["src/app.ts"],
          "createdAt": "2026-12-31T08:00:00.000Z",
          "updatedAt": "2026-12-31T08:05:00.000Z"
        }
        """
        let decodedTask = try JSONDecoder().decode(TaskRecord.self, from: Data(taskJSON.utf8))
        #expect(decodedTask.channel == .tapd)
        #expect(decodedTask.channel.label == "TAPD")
        #expect(ChannelName.smartsheet.label == "企微智能表格")
        #expect(decodedTask.paseoHost == "dev-box.internal:6767")
        #expect(decodedTask.sourceUrl == "https://www.tapd.cn/1001/bugtrace/bugs/view?bug_id=9001")
        #expect(decodedTask.mrUrl == "https://git.internal/team/my-app/-/merge_requests/42")

        let mapping = ProjectMapping(
            name: "my-app",
            path: "/data/repos/my-app",
            paseoProjectId: "prj_1",
            paseoHost: "dev-box.internal:6767",
            provider: "codex",
            delivery: ProjectDeliveryConfig(
                mode: "create_pr_mr",
                verifyCommand: "pnpm test",
                prCommand: "gf mr create",
                targetBranch: "main"
            )
        )
        let encoded = try JSONEncoder().encode(mapping)
        let roundTripped = try JSONDecoder().decode(ProjectMapping.self, from: encoded)
        #expect(roundTripped == mapping)

        let sshMapping = ProjectMapping(
            name: "api-service",
            path: "~/repos/api-service",
            executor: "ssh",
            sshHost: "dev-box.internal",
            provider: "codex",
            delivery: ProjectDeliveryConfig(mode: "create_pr_mr", verifyCommand: "pnpm test")
        )
        let sshRoundTripped = try JSONDecoder().decode(ProjectMapping.self, from: try JSONEncoder().encode(sshMapping))
        #expect(sshRoundTripped == sshMapping)

        let localMapping = ProjectMapping(
            name: "local-app",
            path: "/Users/test/repos/local-app",
            executor: "local",
            provider: "codex",
            smartsheets: [
                ProjectSmartsheetBinding(
                    docUrl: "https://doc.weixin.qq.com/smartsheet/s3_demo12345",
                    sheetTitle: "走查问题",
                    fields: SmartsheetFieldMapping(title: "问题描述", status: "状态", mrUrl: "MR链接", result: "处理结果")
                )
            ]
        )
        let localRoundTripped = try JSONDecoder().decode(ProjectMapping.self, from: try JSONEncoder().encode(localMapping))
        #expect(localRoundTripped == localMapping)
        #expect(localRoundTripped.smartsheets?.first?.docUrl == "https://doc.weixin.qq.com/smartsheet/s3_demo12345")
    }

    @Test("Decodes Craft Hub project listing and bidirectional sync responses")
    func craftHubResponses() throws {
        let projectsJSON = """
        {
          "ok": true,
          "available": true,
          "dataDir": "/tmp/craft-hub",
          "projectsFile": "/tmp/craft-hub/projects.json",
          "projects": [
            {
              "id": "abc123",
              "name": "demo-app",
              "path": "/Users/test/repos/demo-app",
              "trust": "trusted",
              "addedAt": "2026-12-31T00:00:00.000Z",
              "alreadyBound": true,
              "boundProjectName": "demo-app"
            }
          ]
        }
        """.data(using: .utf8)!
        let projectsRes = try JSONDecoder().decode(CraftHubProjectsResponse.self, from: projectsJSON)
        #expect(projectsRes.ok)
        #expect(projectsRes.available)
        #expect(projectsRes.projects.count == 1)
        #expect(projectsRes.projects[0].alreadyBound)
        #expect(projectsRes.projects[0].trust == "trusted")

        let syncJSON = """
        {
          "ok": true,
          "available": true,
          "imported": [{"name": "demo-app", "path": "/Users/test/repos/demo-app"}],
          "exported": [{"name": "extra-app", "path": "/Users/test/repos/extra-app"}],
          "skipped": [{"name": "mirror", "path": "~/repos/mirror", "reason": "remote_project"}],
          "routing": {
            "defaultPolicy": "require_approval",
            "projects": [{"name": "demo-app", "path": "/Users/test/repos/demo-app", "executor": "local"}],
            "rules": []
          }
        }
        """.data(using: .utf8)!
        let syncRes = try JSONDecoder().decode(CraftHubSyncResponse.self, from: syncJSON)
        #expect(syncRes.ok)
        #expect(syncRes.imported.count == 1)
        #expect(syncRes.exported.count == 1)
        #expect(syncRes.skipped[0].reason == "remote_project")
        #expect(syncRes.routing.projects[0].executor == "local")
    }

    @Test("Decodes Smartsheet inspect and quick-bind responses")
    func smartsheetQuickBindResponses() throws {
        let inspectJSON = """
        {
          "ok": true,
          "docId": "s3_demo12345",
          "docUrl": "https://doc.weixin.qq.com/smartsheet/s3_demo12345",
          "docName": "走查问题册",
          "sheets": [
            {
              "title": "前端走查",
              "fieldCount": 4,
              "recordCount": 8,
              "fields": [
                { "title": "问题标题", "type": "text" },
                { "title": "状态", "type": "single_select", "options": ["待处理", "处理中", "待验收"] }
              ],
              "suggestedBinding": {
                "enabled": true,
                "docId": "s3_demo12345",
                "docUrl": "https://doc.weixin.qq.com/smartsheet/s3_demo12345",
                "sheetTitle": "前端走查",
                "whereSql": "`状态` = \\"待处理\\"",
                "writeback": true,
                "fields": { "title": "问题标题", "status": "状态" },
                "statusValues": { "dispatched": "处理中", "running": "处理中", "completed": "待验收" }
              }
            }
          ]
        }
        """.data(using: .utf8)!
        let inspectRes = try JSONDecoder().decode(SmartsheetInspectResponse.self, from: inspectJSON)
        #expect(inspectRes.ok)
        #expect(inspectRes.docName == "走查问题册")
        #expect(inspectRes.sheets.count == 1)
        #expect(inspectRes.sheets[0].suggestedBinding.whereSql == "`状态` = \"待处理\"")

        let bindJSON = """
        {
          "ok": true,
          "project": "demo-app",
          "replaced": false,
          "docName": "走查问题册",
          "availableSheets": ["前端走查"],
          "binding": {
            "enabled": true,
            "docId": "s3_demo12345",
            "sheetTitle": "前端走查",
            "fields": { "title": "问题标题" }
          },
          "routing": {
            "defaultPolicy": "require_approval",
            "projects": [{ "name": "demo-app", "path": "/Users/test/repos/demo-app" }],
            "rules": []
          }
        }
        """.data(using: .utf8)!
        let bindRes = try JSONDecoder().decode(SmartsheetBindResponse.self, from: bindJSON)
        #expect(bindRes.ok)
        #expect(bindRes.project == "demo-app")
        #expect(bindRes.replaced == false)
        #expect(bindRes.binding.sheetTitle == "前端走查")
    }
}
