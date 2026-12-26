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
}
