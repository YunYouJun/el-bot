import ElBotConsoleCore
import SwiftUI

struct TasksWorkspaceView: View {
    @Bindable var store: ConsoleStore

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Picker("筛选", selection: $store.statusFilter) {
                    ForEach(TaskFilter.allCases) { filter in
                        Text(filterLabel(for: filter)).tag(filter)
                    }
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .frame(maxWidth: 500)

                Spacer()

                HStack(spacing: 10) {
                    StatusDotLabel(
                        dotColor: store.paseo.available ? .green : .red,
                        title: "Paseo",
                        detail: store.paseo.available ? "在线" : "离线"
                    )
                    let wecomStatus = store.wecomChannel?.status ?? "disabled"
                    StatusDotLabel(
                        dotColor: channelTint(wecomStatus),
                        title: "企微",
                        detail: wecomStatus
                    )
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 10)

            Divider()

            // Master-Detail
            HSplitView {
                taskListPane
                    .frame(minWidth: 275, idealWidth: 340, maxWidth: 420, maxHeight: .infinity)

                Group {
                    if let task = store.selectedTask {
                        TaskInspectorView(store: store, task: task)
                    } else {
                        ContentUnavailableView(
                            store.connectionState.isConnected ? "选择一条任务" : "Daemon 尚未启动",
                            systemImage: store.connectionState.isConnected ? "sidebar.right" : "bolt.slash",
                            description: Text(
                                store.connectionState.isConnected
                                    ? "从左侧选择任务以审批、改派、追问或跳转 Paseo 查看代码改动。"
                                    : "任务流水线用于企微 / Paseo 本机闭环任务（与 Runner 独立）。如需使用，可在左侧边栏或「通道与健康」启动 Daemon。"
                            )
                        )
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .searchable(text: $store.searchText, placement: .toolbar, prompt: "搜索标题、短 ID 或项目")
    }

    private func filterLabel(for filter: TaskFilter) -> String {
        switch filter {
        case .pendingApproval where store.pendingApprovalCount > 0:
            "待审批 (\(store.pendingApprovalCount))"
        case .active where store.runningCount > 0:
            "执行中 (\(store.runningCount))"
        default:
            filter.label
        }
    }

    private var taskListPane: some View {
        Group {
            if store.filteredTasks.isEmpty {
                ContentUnavailableView(
                    "暂无匹配任务",
                    systemImage: "tray",
                    description: Text("直接给企微机器人发消息（支持 #项目名 与截图），或按 ⌘N 本地投递。")
                )
            } else {
                List(store.filteredTasks, selection: Binding(
                    get: { store.selectedTaskID },
                    set: { store.selectTask($0) }
                )) { task in
                    TaskRowView(task: task)
                        .tag(task.id)
                }
                .listStyle(.inset)
                .scrollContentBackground(.hidden)
            }
        }
    }
}

private struct TaskRowView: View {
    let task: TaskRecord

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                if task.status.isActive {
                    AIStatusOrb(mood: task.needsInputPrompt != nil ? .waiting : .operating, size: 8)
                }
                Text("#\(task.shortId)")
                    .font(.caption.monospaced().weight(.semibold))
                    .foregroundStyle(.secondary)
                Text(task.title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                Spacer()
                StatusPill(text: task.status.label, tint: task.status.tint)
            }
            HStack(spacing: 6) {
                Text(task.channel.label)
                Text("·")
                Text(task.targetProject ?? "未指定")
                Text("·")
                Text(task.riskLevel.label)
                    .foregroundStyle(task.riskLevel.tint)
                Spacer()
                Text(String(task.updatedAt.dropFirst(11).prefix(8)))
                    .monospacedDigit()
            }
            .font(.caption2)
            .foregroundStyle(.secondary)

            if let prompt = task.needsInputPrompt, !prompt.isEmpty {
                Label(prompt, systemImage: "hourglass")
                    .font(.caption2)
                    .foregroundStyle(.orange)
                    .lineLimit(1)
            }
        }
        .padding(.vertical, 4)
    }
}

private struct TaskInspectorView: View {
    @Bindable var store: ConsoleStore
    let task: TaskRecord

    @State private var reassignProject = ""
    @State private var followupText = ""
    @State private var sendingFollowup = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // Header
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("#\(task.shortId) · \(task.title)")
                            .font(.title3.weight(.bold))
                            .textSelection(.enabled)
                        HStack(spacing: 6) {
                            StatusPill(text: task.status.label, tint: task.status.tint)
                            StatusPill(text: task.riskLevel.label, tint: task.riskLevel.tint)
                            StatusPill(text: task.policy.label, tint: .secondary)
                            if let project = task.targetProject {
                                StatusPill(text: project, tint: .purple)
                                if let githubURL = store.githubURL(forProject: project) {
                                    GitHubRepoLinkButton(url: githubURL, size: 13) {
                                        store.openURL(githubURL)
                                    }
                                }
                            }
                            if let host = task.paseoHost, !host.isEmpty {
                                StatusPill(text: host, tint: .indigo)
                            }
                            Text("\(task.channel.label) · \(task.displaySender)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                }

                if let reason = task.downgradedReason {
                    Label("安全降级：\(reason)", systemImage: "shield.lefthalf.filled")
                        .font(.callout)
                        .foregroundStyle(.orange)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                }

                if let prompt = task.needsInputPrompt {
                    Label("Paseo 等待确认：\(prompt)", systemImage: "hourglass.circle.fill")
                        .font(.callout)
                        .foregroundStyle(.orange)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                }

                if let err = task.errorMessage {
                    Label("错误：\(err)", systemImage: "exclamationmark.triangle.fill")
                        .font(.callout)
                        .foregroundStyle(.red)
                        .textSelection(.enabled)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                }

                TaskPipelineStepper(task: task)

                // Action Bar
                let hasTopRow = !store.routing.projects.isEmpty || task.paseoAgentId != nil || task.sourceUrl != nil || task.mrUrl != nil
                let hasBottomRow = task.status.canApprove || task.status.canArchiveTodo || task.status.canRetry || task.status.canCancel
                if hasTopRow || hasBottomRow {
                    VStack(alignment: .leading, spacing: 8) {
                        if hasTopRow {
                            HStack(spacing: 8) {
                                if !store.routing.projects.isEmpty {
                                    Picker("目标项目", selection: $reassignProject) {
                                        ForEach(store.routing.projects) { project in
                                            Text(project.name).tag(project.name)
                                        }
                                    }
                                    .frame(maxWidth: 200)
                                    Button("改派") {
                                        Task { await store.reassignTask(id: task.id, project: reassignProject) }
                                    }
                                    .disabled(reassignProject.isEmpty || reassignProject == task.targetProject)
                                }
                                Spacer()
                                if let sourceUrl = task.sourceUrl, !sourceUrl.isEmpty {
                                    Button {
                                        store.openURL(sourceUrl)
                                    } label: {
                                        Label("打开来源单据", systemImage: "link")
                                    }
                                    .help("在浏览器中打开来源单据")
                                }
                                if let mrUrl = task.mrUrl, !mrUrl.isEmpty {
                                    Button {
                                        store.openURL(mrUrl)
                                    } label: {
                                        Label("查看 MR / PR", systemImage: "arrow.triangle.pull")
                                    }
                                    .help("打开生成的 Merge / Pull Request")
                                }
                                if task.paseoAgentId != nil {
                                    Button {
                                        Task { await store.openInPaseo(id: task.id) }
                                    } label: {
                                        Label("跳转 Paseo", systemImage: "arrow.up.right.square")
                                    }
                                    .help("在 Paseo Desktop 中打开该 Agent (⌘O)")
                                }
                            }
                        }

                        if hasBottomRow {
                            HStack(spacing: 8) {
                                if task.status.canApprove {
                                    Button {
                                        Task { await store.approveTask(id: task.id) }
                                    } label: {
                                        Label("批准派发", systemImage: "checkmark.circle.fill")
                                    }
                                    .consoleButton(prominent: true)
                                    .help("批准并派发 Paseo worktree Agent (⌘↵)")
                                }
                                if task.status.canArchiveTodo {
                                    Button("仅存待办") {
                                        Task { await store.archiveTodoOnly(id: task.id) }
                                    }
                                }
                                if task.status.canRetry {
                                    Button("重试") {
                                        Task { await store.retryTask(id: task.id) }
                                    }
                                }
                                Spacer()
                                if task.status.canCancel {
                                    Button("终止任务", role: .destructive) {
                                        Task { await store.cancelTask(id: task.id) }
                                    }
                                    .foregroundStyle(.red)
                                }
                            }
                        }
                    }
                    .padding(12)
                    .consolePanel()
                }

                // Paseo Metadata
                if let agentId = task.paseoAgentId {
                    let active = task.status.isActive || sendingFollowup
                    let mood: AIActivityMood = task.needsInputPrompt != nil ? .waiting : (active ? .operating : .idle)
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 6) {
                            AIStatusOrb(mood: mood, size: 10)
                            Text("Paseo Agent 会话")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            if let host = task.paseoHost, !host.isEmpty {
                                Text("Host: \(host)")
                            }
                            Text("Workspace: \(task.paseoWorkspaceId ?? "-")")
                            Text("Agent: \(agentId)")
                            if let branch = task.paseoBranch {
                                Text("Branch: \(branch)")
                            }
                        }
                        .font(.caption.monospaced())
                        .textSelection(.enabled)

                        HStack(spacing: 8) {
                            TextField("输入追问发送给该 Agent（排队执行）", text: $followupText)
                                .textFieldStyle(.roundedBorder)
                                .onSubmit { sendFollowup() }
                            Button(sendingFollowup ? "发送中…" : "发送追问") {
                                sendFollowup()
                            }
                            .consoleButton(prominent: true)
                            .disabled(sendingFollowup || followupText.trimmingCharacters(in: .whitespaces).isEmpty)
                        }
                        .padding(.top, 4)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .consolePanel()
                    .overlay(AIGradientBorderOverlay(mood: (store.suppressAIGlow && mood == .operating) ? .idle : mood, cornerRadius: 14))
                }

                if let summary = task.resultSummary, !summary.isEmpty {
                    inspectorSection(title: "最新结果摘要") {
                        Text(summary)
                            .font(.callout)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }

                if !task.changedFiles.isEmpty {
                    inspectorSection(title: "变更文件（\(task.changedFiles.count)）") {
                        Text(task.changedFiles.joined(separator: "\n"))
                            .font(.caption.monospaced())
                            .textSelection(.enabled)
                    }
                }

                inspectorSection(title: "原始消息") {
                    Text(task.rawText.isEmpty ? "（无文字正文）" : task.rawText)
                        .font(.callout)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                if let quote = task.quote?.text, !quote.isEmpty {
                    inspectorSection(title: "引用上下文") {
                        Text(quote)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                }

                if !task.attachments.isEmpty {
                    inspectorSection(title: "本地附件（\(task.attachments.count)）") {
                        ForEach(task.attachments) { att in
                            HStack {
                                Image(systemName: att.kind == "image" ? "photo" : "doc")
                                    .foregroundStyle(.secondary)
                                Text(att.filename)
                                    .font(.caption.monospaced())
                                Text("(\(att.sizeBytes) B)")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Button("在 Finder 中显示") {
                                    store.revealInFinder(att.path)
                                }
                                .controlSize(.small)
                            }
                        }
                    }
                }

                inspectorSection(title: "状态时间线") {
                    if store.selectedTaskEvents.isEmpty {
                        Text("暂无时间线记录")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(store.selectedTaskEvents) { event in
                                HStack(alignment: .top, spacing: 8) {
                                    Text(String(event.createdAt.dropFirst(11).prefix(8)))
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(.secondary)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(event.type)
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(.secondary)
                                        Text(event.message)
                                            .font(.caption)
                                            .textSelection(.enabled)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .padding(18)
        }
        .onAppear {
            reassignProject = task.targetProject ?? store.routing.defaultProject ?? store.routing.projects.first?.name ?? ""
        }
        .onChange(of: task.id) { _, _ in
            reassignProject = task.targetProject ?? store.routing.defaultProject ?? store.routing.projects.first?.name ?? ""
        }
    }

    private func sendFollowup() {
        let prompt = followupText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !prompt.isEmpty else { return }
        sendingFollowup = true
        Task {
            let ok = await store.sendFollowup(id: task.id, prompt: prompt)
            sendingFollowup = false
            if ok { followupText = "" }
        }
    }

    @ViewBuilder
    private func inspectorSection<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 6) {
                content()
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .consolePanel(cornerRadius: 10)
        }
    }
}

struct NewTaskSheet: View {
    @Bindable var store: ConsoleStore
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var selectedProject = ""
    @State private var submitting = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("本地快速投递任务")
                .font(.headline)
            if !store.routing.projects.isEmpty {
                Picker("目标项目", selection: $selectedProject) {
                    Text("自动路由").tag("")
                    ForEach(store.routing.projects) { project in
                        Text(project.name).tag(project.name)
                    }
                }
            }
            TextEditor(text: $text)
                .font(.body)
                .scrollContentBackground(.hidden)
                .frame(minHeight: 120)
                .padding(10)
                .consolePanel()
                .overlay(
                    AIGradientBorderOverlay(mood: (store.suppressAIGlow || !submitting) ? .idle : .operating, cornerRadius: 12)
                )
            ConsoleGlassGroup(spacing: 8) {
                HStack(spacing: 8) {
                    Spacer()
                    Button("取消") { dismiss() }
                        .keyboardShortcut(.cancelAction)
                        .consoleButton()
                    Button(submitting ? "投递中…" : "投递任务") {
                        submitting = true
                        Task {
                            let ok = await store.submitManualTask(
                                text: text,
                                project: selectedProject.isEmpty ? nil : selectedProject
                            )
                            submitting = false
                            if ok { dismiss() }
                        }
                    }
                    .consoleButton(prominent: true)
                    .disabled(submitting || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .padding(20)
        .frame(width: 460)
        .onAppear {
            selectedProject = store.routing.defaultProject ?? ""
        }
    }
}
