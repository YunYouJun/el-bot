import SwiftUI

@main
struct ElBotConsoleApp: App {
    @State private var store = ConsoleStore()

    var body: some Scene {
        Window("el-bot", id: "main") {
            MainWindowView(store: store)
                .task {
                    store.start()
                }
        }
        .defaultSize(width: 1120, height: 740)
        .windowToolbarStyle(.unified)
        .commands {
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
                Button("路由与策略") { store.activeSection = .routing }
                    .keyboardShortcut("4", modifiers: .command)
                Button("AI / CLI 接入") { store.activeSection = .ai }
                    .keyboardShortcut("5", modifiers: .command)
                Divider()
                Button(store.isAuraVisible ? "隐藏 AI 光效" : "显示 AI 光效") {
                    withAnimation(.easeInOut(duration: 0.25)) {
                        store.toggleAIGlow()
                    }
                }
                .keyboardShortcut("g", modifiers: [.command, .shift])
            }
        }

        MenuBarExtra {
            MenuBarPopoverView(store: store)
                .task {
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
