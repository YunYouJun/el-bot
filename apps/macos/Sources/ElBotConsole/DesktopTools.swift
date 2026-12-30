import AppKit
import ElBotConsoleCore
import Foundation
import UniformTypeIdentifiers

@MainActor
struct DesktopToolEntry: Identifiable {
    let id: String
    let name: String
    let subtitle: String
    let appURL: URL?
    let isInstalled: Bool
    let icon: NSImage
}

@MainActor
enum DesktopToolsDetector {
    private struct ToolSpec {
        let id: String
        let name: String
        let subtitle: String
        let bundleIdentifiers: [String]
        let appNames: [String]
        let absoluteFallbacks: [String]
        let fallbackSymbol: String
        let overridePath: (ConsolePathOverrides) -> String
    }

    private static let specs: [ToolSpec] = [
        ToolSpec(
            id: "codex",
            name: "Codex",
            subtitle: "OpenAI 桌面端",
            bundleIdentifiers: ["com.openai.codex"],
            appNames: ["Codex.app"],
            absoluteFallbacks: [],
            fallbackSymbol: "chevron.left.forwardslash.chevron.right",
            overridePath: { $0.codexAppPath }
        ),
        ToolSpec(
            id: "antigravity",
            name: "Antigravity",
            subtitle: "AI 编程工作台",
            bundleIdentifiers: ["com.google.antigravity", "com.google.Antigravity"],
            appNames: ["Antigravity.app"],
            absoluteFallbacks: [],
            fallbackSymbol: "sparkles",
            overridePath: { $0.antigravityAppPath }
        ),
        ToolSpec(
            id: "paseo",
            name: "Paseo",
            subtitle: "Worktree 编排",
            bundleIdentifiers: ["so.paseo.app", "dev.paseo.app", "com.paseo.app"],
            appNames: ["Paseo.app"],
            absoluteFallbacks: [],
            fallbackSymbol: "arrow.triangle.branch",
            overridePath: { $0.paseoAppPath }
        ),
        ToolSpec(
            id: "qq",
            name: "QQ",
            subtitle: "消息通道客户端",
            bundleIdentifiers: ["com.tencent.qq"],
            appNames: ["QQ.app"],
            absoluteFallbacks: [],
            fallbackSymbol: "bubble.left.and.bubble.right",
            overridePath: { $0.qqAppPath }
        ),
        ToolSpec(
            id: "terminal",
            name: "终端",
            subtitle: "系统 Terminal",
            bundleIdentifiers: ["com.apple.Terminal"],
            appNames: ["Terminal.app"],
            absoluteFallbacks: ["/System/Applications/Utilities/Terminal.app"],
            fallbackSymbol: "terminal",
            overridePath: { _ in "" }
        ),
    ]

    static func detect(overrides: ConsolePathOverrides) -> [DesktopToolEntry] {
        let fm = FileManager.default
        let workspace = NSWorkspace.shared
        let homeApps = fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true)

        return specs.map { spec in
            var resolvedURL: URL?

            let custom = GitHubRepoResolver.normalizePath(spec.overridePath(overrides))
            if !custom.isEmpty, fm.fileExists(atPath: custom) {
                resolvedURL = URL(fileURLWithPath: custom)
            }

            if resolvedURL == nil {
                for bundleID in spec.bundleIdentifiers {
                    if let url = workspace.urlForApplication(withBundleIdentifier: bundleID) {
                        resolvedURL = url
                        break
                    }
                }
            }

            if resolvedURL == nil {
                for appName in spec.appNames {
                    let systemCandidate = URL(fileURLWithPath: "/Applications/\(appName)")
                    if fm.fileExists(atPath: systemCandidate.path) {
                        resolvedURL = systemCandidate
                        break
                    }
                    let userCandidate = homeApps.appendingPathComponent(appName)
                    if fm.fileExists(atPath: userCandidate.path) {
                        resolvedURL = userCandidate
                        break
                    }
                }
            }

            if resolvedURL == nil {
                for fallback in spec.absoluteFallbacks where fm.fileExists(atPath: fallback) {
                    resolvedURL = URL(fileURLWithPath: fallback)
                    break
                }
            }

            let icon: NSImage
            if let resolvedURL {
                icon = workspace.icon(forFile: resolvedURL.path)
            } else {
                icon = NSImage(systemSymbolName: spec.fallbackSymbol, accessibilityDescription: spec.name)
                    ?? NSImage(systemSymbolName: "app.dashed", accessibilityDescription: spec.name)
                    ?? NSImage()
            }

            return DesktopToolEntry(
                id: spec.id,
                name: spec.name,
                subtitle: spec.subtitle,
                appURL: resolvedURL,
                isInstalled: resolvedURL != nil,
                icon: icon
            )
        }
    }

    @discardableResult
    static func launch(_ tool: DesktopToolEntry) -> Bool {
        guard let url = tool.appURL else { return false }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: config) { _, _ in }
        return true
    }

    static func choosePath(
        title: String,
        directoriesOnly: Bool,
        allowedAppBundles: Bool = false,
        allowedExtensions: [String] = []
    ) -> String? {
        let panel = NSOpenPanel()
        panel.title = title
        panel.canChooseDirectories = directoriesOnly
        panel.canChooseFiles = !directoriesOnly
        panel.allowsMultipleSelection = false
        panel.showsHiddenFiles = !allowedAppBundles
        panel.treatsFilePackagesAsDirectories = false

        if allowedAppBundles {
            panel.allowedContentTypes = [.applicationBundle]
            panel.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true)
        } else if !allowedExtensions.isEmpty {
            let types = allowedExtensions.compactMap { UTType(filenameExtension: $0) }
            if !types.isEmpty {
                panel.allowedContentTypes = types
            }
        }

        return panel.runModal() == .OK ? panel.url?.path : nil
    }
}
