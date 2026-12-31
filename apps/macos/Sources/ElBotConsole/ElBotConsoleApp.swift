import AppKit
import SwiftUI

@MainActor
final class ConsoleAppDelegate: NSObject, NSApplicationDelegate {
    var reopenMainWindow: (() -> Void)?

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            reopenMainWindow?()
        }
        return true
    }
}

@main
struct ElBotConsoleApp: App {
    @NSApplicationDelegateAdaptor(ConsoleAppDelegate.self) private var delegate
    @State private var store = ConsoleStore()
    @Environment(\.openWindow) private var openWindow

    var body: some Scene {
        Window("el-bot", id: "main") {
            MainWindowView(store: store)
                .task {
                    delegate.reopenMainWindow = {
                        store.prepareForWindowPresentation()
                        openWindow(id: "main")
                        NSApp.activate(ignoringOtherApps: true)
                    }
                    store.start()
                }
        }
        .defaultSize(width: 1120, height: 740)
        .windowToolbarStyle(.unified)
        .commands {
            CommandGroup(after: .newItem) {
                Button("显示主控制台") {
                    store.prepareForWindowPresentation()
                    openWindow(id: "main")
                    NSApp.activate(ignoringOtherApps: true)
                }
                .keyboardShortcut("0", modifiers: .command)

                Button("实时日志窗口") {
                    store.prepareForWindowPresentation()
                    openWindow(id: "logs")
                    NSApp.activate(ignoringOtherApps: true)
                }
                .keyboardShortcut("l", modifiers: .command)
            }

            CommandMenu("任务") {
                Button("新建本地任务…") {
                    store.showingNewTaskSheet = true
                }
                .keyboardShortcut("n", modifiers: .command)
                .disabled(!store.connectionState.isConnected)

                Button("批准选中任务") {
                    if let task = store.selectedTask, task.status.canApprove {
                        Task { await store.approveTask(id: task.id) }
                    }
                }
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(!(store.selectedTask?.status.canApprove ?? false))

                Button("在 Paseo 中打开") {
                    if let task = store.selectedTask, task.paseoAgentId != nil {
                        Task { await store.openInPaseo(id: task.id) }
                    }
                }
                .keyboardShortcut("o", modifiers: .command)
                .disabled(store.selectedTask?.paseoAgentId == nil)

                Divider()

                let isPaused = store.runnerStatus.isRunning ? store.runnerStatus.paused : store.paused
                Button(isPaused ? "恢复自动领单 / 派单" : "暂停自动领单 / 派单") {
                    Task { await store.toggleActiveTakeoverPause() }
                }
                .keyboardShortcut("p", modifiers: .command)
                .disabled(!store.runnerStatus.isRunning && !store.connectionState.isConnected)

                Button("中止当前 AI 任务") {
                    Task { await store.abortRunnerTask(taskId: store.runnerStatus.currentTask?.id, pauseAfter: false) }
                }
                .keyboardShortcut(".", modifiers: .command)
                .disabled(!store.runnerStatus.busy)

                Button("刷新状态") {
                    Task { await store.refreshAll() }
                }
                .keyboardShortcut("r", modifiers: .command)
            }

            CommandMenu("视图") {
                Button("AI 执行预览") { store.activeSection = .runner }
                    .keyboardShortcut("1", modifiers: .command)
                Button("任务流水线") { store.activeSection = .tasks }
                    .keyboardShortcut("2", modifiers: .command)
                Button("通道与健康") { store.activeSection = .health }
                    .keyboardShortcut("3", modifiers: .command)
                Divider()
                Button("路由与策略") { store.activeSection = .routing }
                    .keyboardShortcut("4", modifiers: .command)
                Button("人物卡") { store.activeSection = .personas }
                    .keyboardShortcut("5", modifiers: .command)
                Divider()
                Button("云端 DSH") { store.activeSection = .cloudDSH }
                    .keyboardShortcut("6", modifiers: .command)
                Button("AI / CLI 接入") { store.activeSection = .ai }
                    .keyboardShortcut("7", modifiers: .command)
                Divider()
                Toggle("执行时显示 AI 光效", isOn: Binding(
                    get: { store.showsAIGlow },
                    set: { store.showsAIGlow = $0 }
                ))
                .keyboardShortcut("g", modifiers: [.command, .shift])
            }
        }

        Window("实时日志", id: "logs") {
            LogsWindowView(store: store)
                .task {
                    store.start()
                }
        }
        .defaultSize(width: 820, height: 520)

        Settings {
            SettingsView(store: store)
                .task {
                    store.start()
                }
        }
        .windowResizability(.contentSize)

        MenuBarExtra {
            MenuBarPopoverView(store: store)
                .task {
                    delegate.reopenMainWindow = {
                        store.prepareForWindowPresentation()
                        openWindow(id: "main")
                        NSApp.activate(ignoringOtherApps: true)
                    }
                    store.start()
                }
        } label: {
            HStack(spacing: 3) {
                Image(nsImage: MenuBarIconRenderer.image(for: store.menuBarIconState))
                    .accessibilityLabel(store.menuBarIconState.accessibilityLabel)
                if store.pendingApprovalCount > 0 {
                    Text("\(store.pendingApprovalCount)")
                        .monospacedDigit()
                }
            }
        }
        .menuBarExtraStyle(.window)
    }
}
