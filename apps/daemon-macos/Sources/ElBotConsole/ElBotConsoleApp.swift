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

                Button(store.paused ? "恢复全局派单" : "暂停全局派单") {
                    Task { await store.togglePause() }
                }
                .keyboardShortcut("p", modifiers: .command)
                .disabled(!store.connectionState.isConnected)

                Button("刷新状态") {
                    Task { await store.refreshAll() }
                }
                .keyboardShortcut("r", modifiers: .command)
            }

            CommandMenu("视图") {
                Button("任务流水线") { store.activeSection = .tasks }
                    .keyboardShortcut("1", modifiers: .command)
                Button("通道与健康") { store.activeSection = .health }
                    .keyboardShortcut("2", modifiers: .command)
                Button("路由与策略") { store.activeSection = .routing }
                    .keyboardShortcut("3", modifiers: .command)
                Button("AI / CLI 接入") { store.activeSection = .ai }
                    .keyboardShortcut("4", modifiers: .command)
                Divider()
                Button(store.previewAIGlow ? "关闭 AI 渐变光效预览" : "预览 AI 渐变光效") {
                    withAnimation(.easeInOut(duration: 0.3)) {
                        store.previewAIGlow.toggle()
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
                Image(systemName: store.menuBarSymbol)
                if store.pendingApprovalCount > 0 {
                    Text("\(store.pendingApprovalCount)")
                        .monospacedDigit()
                }
            }
        }
        .menuBarExtraStyle(.window)
    }
}
