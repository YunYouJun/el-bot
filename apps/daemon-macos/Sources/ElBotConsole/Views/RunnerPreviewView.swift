import ElBotConsoleCore
import SwiftUI

struct RunnerPreviewView: View {
    @Bindable var store: ConsoleStore

    private var activeTask: RunnerCurrentTask? {
        store.runnerStatus.currentTask
    }

    private var selectedRun: RunnerRecentRun? {
        store.selectedRecentRun
    }

    private var showingLiveTask: Bool {
        activeTask != nil && selectedRun == nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            headerSection
            metricsStrip
            HStack(alignment: .top, spacing: 14) {
                leftSidebarColumn
                    .frame(width: 295)
                rightDetailColumn
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .padding(18)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var headerSection: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("AI 执行与实时预览")
                    .font(.title2.weight(.bold))
                let listTitle = store.runnerConfig?.listTitle ?? "AI 自动化"
                let agent = RunnerAgentDisplay.displayName(store.runnerConfig?.defaultAgent ?? "agy")
                let modeLabel = store.isAgyAutoApproveEnabled ? "无人值守 (agy #ai-fix)" : "沙箱保护"
                let profile = store.runnerStatus.qqModelProfile ?? store.runnerConfig?.qqModelProfile
                Text("监听清单：\(listTitle) · 默认执行器：\(agent) · \(modeLabel)" + (profile.map { " · 模型配置：\($0)" } ?? ""))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            ConsoleGlassGroup(spacing: 8) {
                HStack(spacing: 8) {
                    if store.runnerStatus.isRunning {
                        if let active = activeTask {
                            Button {
                                Task { await store.abortRunnerTask(taskId: active.id, pauseAfter: true) }
                            } label: {
                                Label("退出接管", systemImage: "stop.circle.fill")
                            }
                            .consoleButton(prominent: true)
                            .tint(.orange)
                            .disabled(store.isRunnerActionBusy)

                            Button("中止任务", role: .destructive) {
                                Task { await store.abortRunnerTask(taskId: active.id, pauseAfter: false) }
                            }
                            .consoleButton()
                            .disabled(store.isRunnerActionBusy)
                        } else {
                            Button {
                                Task { await store.toggleRunnerPause() }
                            } label: {
                                Label(
                                    store.runnerStatus.paused ? "恢复自动领单" : "暂停领单",
                                    systemImage: store.runnerStatus.paused ? "play.circle.fill" : "pause.circle"
                                )
                            }
                            .consoleButton(prominent: store.runnerStatus.paused)
                            .disabled(store.isRunnerActionBusy)
                        }

                        Button {
                            Task { await store.triggerRunnerReconcile() }
                        } label: {
                            Label("立即对账", systemImage: "arrow.triangle.2.circlepath")
                        }
                        .consoleButton()
                        .disabled(store.isRunnerActionBusy || store.runnerStatus.paused)

                        Button("停止 Runner", role: .destructive) {
                            Task { await store.stopRunner() }
                        }
                        .consoleButton()
                        .disabled(store.isRunnerActionBusy)
                    } else {
                        Button {
                            Task { await store.startRunner() }
                        } label: {
                            Label(store.isRunnerActionBusy ? "启动中…" : "启动 Runner", systemImage: "play.fill")
                        }
                        .consoleButton(prominent: true)
                        .disabled(store.isRunnerActionBusy)
                    }

                    Button {
                        Task { await store.toggleAgyAutoApprove() }
                    } label: {
                        Label(
                            store.isAgyAutoApproveEnabled ? "无人值守：开" : "无人值守：关",
                            systemImage: store.isAgyAutoApproveEnabled ? "bolt.shield.fill" : "lock.shield"
                        )
                    }
                    .consoleButton(prominent: store.isAgyAutoApproveEnabled)
                    .tint(store.isAgyAutoApproveEnabled ? .teal : .secondary)
                    .disabled(store.isRunnerActionBusy || !store.canToggleAgyAutoApprove)
                    .help(store.canToggleAgyAutoApprove
                        ? "仅个人专用清单在 #ai-fix 时生效；只读 #ai-plan 始终保持沙箱模式"
                        : "共享清单禁止开启无人值守模式")

                    Button {
                        Task { await store.refreshRunnerNow(includeWorktree: true, force: true) }
                    } label: {
                        Label("刷新", systemImage: "arrow.clockwise")
                    }
                    .consoleButton()

                    Button {
                        withAnimation(.easeInOut(duration: 0.25)) {
                            store.toggleAIGlow()
                        }
                    } label: {
                        Label(store.isAuraVisible ? "隐藏光效" : "光效", systemImage: "sparkles")
                    }
                    .consoleButton(prominent: store.isAuraVisible)
                }
            }
            .controlSize(.small)
        }
    }

    private var metricsStrip: some View {
        let runnerValue: String
        let runnerTint: Color
        if !store.runnerStatus.isRunning {
            runnerValue = "已停止"
            runnerTint = .red
        } else if store.runnerStatus.busy {
            runnerValue = store.runnerStatus.paused ? "中止/暂停中" : "执行中"
            runnerTint = store.runnerStatus.paused ? .orange : .purple
        } else if store.runnerStatus.paused {
            runnerValue = "已暂停"
            runnerTint = .orange
        } else {
            runnerValue = "在线"
            runnerTint = .green
        }

        return HStack(spacing: 0) {
            TaskMetric(
                title: "Runner 状态",
                value: runnerValue,
                subtitle: store.runnerStatus.pid.map {
                    store.runnerStatus.paused ? "PID \($0) · 人工接管" : "PID \($0)"
                } ?? "点击启动后台",
                tint: runnerTint,
                symbol: store.runnerStatus.paused ? "pause.circle.fill" : "cpu"
            )
            Divider()
            TaskMetric(
                title: "云待办 SSE",
                value: store.runnerStatus.sse == "connected" ? "已连接" : "未连接",
                subtitle: store.runnerStatus.lastEventAt.map { "事件 \(String($0.dropFirst(11).prefix(8)))" } ?? "等待事件",
                tint: store.runnerStatus.sse == "connected" ? .green : .secondary,
                symbol: "bolt.horizontal.fill"
            )
            Divider()
            let qqState = store.runnerStatus.qq ?? "disabled"
            TaskMetric(
                title: "QQ 派单通道",
                value: qqState == "connected" ? "已配对" : (qqState == "disabled" ? "未启用" : qqState),
                subtitle: store.runnerConfig?.qqProjects.joined(separator: "、") ?? "无项目",
                tint: qqState == "connected" ? .green : (qqState == "connecting" ? .orange : .secondary),
                symbol: "bubble.left.and.bubble.right.fill"
            )
            Divider()
            TaskMetric(
                title: "本次会话已处理",
                value: "\(store.runnerStatus.processedCount)",
                subtitle: store.runnerStatus.busy ? "当前任务运行中" : (store.runnerStatus.paused ? "自动领单已暂停" : "队列空闲"),
                tint: store.runnerStatus.busy ? .blue : (store.runnerStatus.paused ? .orange : .green),
                symbol: "checkmark.circle.fill"
            )
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 12)
        .consolePanel()
    }

    // Single outer ScrollView for the left sidebar column (zero nested ScrollViews).
    private var leftSidebarColumn: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let task = activeTask {
                    Button {
                        store.selectRecentRun(nil)
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 6) {
                                AIStatusOrb(mood: store.effectiveAIMood == .idle ? .idle : .operating, size: 9)
                                Text("当前执行中")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.purple)
                                Spacer()
                                StatusPill(text: RunnerAgentDisplay.shortName(task.executor), tint: .purple)
                            }
                            Text("#\(task.shortId) · \(task.title)")
                                .font(.caption.weight(.semibold))
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                            Text("\(task.project) · \(task.action)")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            showingLiveTask ? Color.accentColor.opacity(0.16) : Color.secondary.opacity(0.08),
                            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                        )
                    }
                    .buttonStyle(.plain)
                }

                VStack(alignment: .leading, spacing: 8) {
                    Text("最近执行记录")
                        .font(.subheadline.weight(.semibold))
                    let runs = store.runnerStatus.recentRuns ?? []
                    if runs.isEmpty {
                        Text("本次 Runner 启动后暂无已完成记录。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, minHeight: 72, alignment: .center)
                    } else {
                        VStack(spacing: 6) {
                            ForEach(runs) { run in
                                let selected = store.selectedRecentRunID == run.id
                                let tint = statusTint(for: run.status)
                                let icon = statusSymbol(for: run.status)
                                Button {
                                    store.selectRecentRun(selected ? nil : run.id)
                                } label: {
                                    HStack(alignment: .center, spacing: 8) {
                                        Image(systemName: icon)
                                            .foregroundStyle(tint)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text("#\(run.shortId) · \(run.title)")
                                                .font(.caption.weight(.semibold))
                                                .lineLimit(1)
                                            Text("\(run.project) · \(RunnerAgentDisplay.shortName(run.executor)) · \(run.action) · \(String(run.finishedAt.dropFirst(11).prefix(8)))")
                                                .font(.caption2)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                        Spacer()
                                    }
                                    .padding(8)
                                    .background(
                                        selected ? Color.accentColor.opacity(0.14) : Color.secondary.opacity(0.08),
                                        in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .consolePanel()

                VStack(alignment: .leading, spacing: 8) {
                    Text("执行器分配速查")
                        .font(.subheadline.weight(.semibold))
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            StatusPill(text: "ChatGPT (codex)", tint: .indigo)
                            Spacer()
                            Text("#codex / #chatgpt / #astra")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                        }
                        Text("故障排查、崩溃/并发/数据异常、代码审查、架构设计及跨端复杂任务。")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Divider()
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            StatusPill(text: "Antigravity (agy)", tint: .teal)
                            Spacer()
                            Text("#agy / #antigravity / #neon")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                        }
                        Text("UI、布局、交互、小组件、文案、文档、补测试及规则明确的批量改动。")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Text("未指定标签时自动推荐；一般任务沿用本机 defaultAgent。同时出现时 Codex 优先。")
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .consolePanel()

                if let repos = store.runnerConfig?.repos, !repos.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("已映射仓库")
                            .font(.subheadline.weight(.semibold))
                        ForEach(repos.keys.sorted(), id: \.self) { name in
                            if let path = repos[name] {
                                HStack(spacing: 8) {
                                    Image(systemName: "folder.fill")
                                        .foregroundStyle(.blue)
                                        .font(.caption)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(name)
                                            .font(.caption.weight(.semibold))
                                        Text(path)
                                            .font(.caption2.monospaced())
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    Button("打开") {
                                        store.openDirectory(path)
                                    }
                                    .controlSize(.small)
                                }
                                .padding(7)
                                .background(.background.opacity(0.45), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .consolePanel()
                }
            }
            .padding(.bottom, 4)
        }
    }

    // Right column: pinned task header + segmented tab picker + single dedicated ScrollView.
    private var rightDetailColumn: some View {
        let borderTint: Color = if showingLiveTask {
            .purple.opacity(0.55)
        } else if selectedRun?.status == "failed" {
            .red.opacity(0.5)
        } else if selectedRun?.status == "cancelled" {
            .orange.opacity(0.5)
        } else {
            .secondary.opacity(0.18)
        }

        return VStack(alignment: .leading, spacing: 12) {
            if let task = activeTask, selectedRun == nil {
                detailHeader(
                    shortId: task.shortId,
                    title: task.title,
                    project: task.project,
                    action: task.action,
                    executor: task.executor,
                    statusText: store.runnerStatus.paused ? "中止/暂停中" : "运行中",
                    statusTint: store.runnerStatus.paused ? .orange : .purple,
                    branch: task.branch,
                    workdir: task.workdir,
                    prUrl: nil,
                    outputText: task.outputPreview ?? "AI 正在分析代码或执行命令，等待输出…",
                    isLive: true
                )
            } else if let run = selectedRun {
                detailHeader(
                    shortId: run.shortId,
                    title: run.title,
                    project: run.project,
                    action: run.action,
                    executor: run.executor,
                    statusText: statusLabel(for: run.status),
                    statusTint: statusTint(for: run.status),
                    branch: run.branch,
                    workdir: run.workdir,
                    prUrl: run.prUrl,
                    outputText: run.summary,
                    isLive: false
                )
            } else {
                emptyDetailHeader
            }

            HStack {
                Picker("详情视图", selection: Binding(
                    get: { store.runnerInspectorTab },
                    set: { store.selectRunnerInspectorTab($0) }
                )) {
                    ForEach(RunnerInspectorTab.allCases) { tab in
                        Text(tab.label).tag(tab)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(maxWidth: 340)

                Spacer()

                if store.runnerInspectorTab == .logs {
                    Button("在 Finder 显示") {
                        store.revealInFinder(store.runnerBridge.paths.logFile.path)
                    }
                    .controlSize(.small)
                    Button("复制日志") {
                        store.copyToPasteboard(store.runnerLogsText)
                    }
                    .controlSize(.small)
                }
            }

            Divider()

            // Single ScrollView filling the remaining height for the selected tab only.
            ScrollView {
                tabContent
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(.background.opacity(0.45), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .consolePanel()
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(borderTint, lineWidth: 1.5)
                .allowsHitTesting(false)
        )
    }

    @ViewBuilder
    private var tabContent: some View {
        switch store.runnerInspectorTab {
        case .output:
            if let task = activeTask, selectedRun == nil {
                let text = task.outputPreview ?? "AI 正在分析代码或执行命令，等待输出…"
                Text(text.isEmpty ? "（暂无输出）" : text)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
            } else if let run = selectedRun {
                Text(run.summary.isEmpty ? "（暂无输出）" : run.summary)
                    .font(.caption.monospaced())
                    .textSelection(.enabled)
            } else {
                Text("当前没有选中的执行记录。可切换上方「Runner 日志」查看运行事件，或在左侧点击历史记录。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        case .worktree:
            VStack(alignment: .leading, spacing: 8) {
                if let wt = store.worktreePreview {
                    if let branch = wt.branch {
                        Text("分支：\(branch)")
                            .font(.caption.weight(.semibold))
                            .textSelection(.enabled)
                    }
                    if let error = wt.inspectionError {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.caption)
                            .foregroundStyle(.orange)
                    } else if wt.changedFiles.isEmpty {
                        Text("工作区干净（暂无未提交改动）")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        Text(wt.changedFiles.joined(separator: "\n"))
                            .font(.caption.monospaced())
                            .textSelection(.enabled)
                    }
                    if !wt.diffStat.isEmpty {
                        Divider()
                        Text(wt.diffStat)
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                } else {
                    Text("暂未创建隔离 worktree，或当前任务为只读分析 / 目录不存在。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        case .logs:
            Text(store.runnerLogsText.isEmpty ? "暂无日志" : store.runnerLogsText)
                .font(.caption2.monospaced())
                .textSelection(.enabled)
        }
    }

    private var emptyDetailHeader: some View {
        HStack(spacing: 10) {
            Image(systemName: "sparkles.rectangle.stack")
                .font(.title3)
                .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(store.runnerStatus.paused ? "已暂停自动领单（人工接管中）" : "当前没有正在执行的 AI 任务")
                    .font(.headline)
                Text(
                    store.runnerStatus.paused
                        ? "SSE 与 QQ 通道保持在线，新派单会暂存在云待办队列。点击右上角「恢复自动领单」继续执行。"
                        : "在 QQ 私聊确认派单或往「AI 自动化」清单加入带 #ai-fix / #ai-plan 标签的任务后，这里会展示输出与 worktree 改动。"
                )
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer()
        }
    }

    @ViewBuilder
    private func detailHeader(
        shortId: String,
        title: String,
        project: String,
        action: String,
        executor: String,
        statusText: String,
        statusTint: Color,
        branch: String?,
        workdir: String?,
        prUrl: String?,
        outputText: String,
        isLive: Bool
    ) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    AIStatusOrb(
                        mood: isLive ? (store.effectiveAIMood == .idle ? .idle : .operating) : (statusTint == .red ? .error : (statusTint == .orange ? .waiting : .idle)),
                        size: 10
                    )
                    Text("#\(shortId) · \(title)")
                        .font(.headline)
                        .textSelection(.enabled)
                }
                HStack(spacing: 6) {
                    StatusPill(text: statusText, tint: statusTint)
                    StatusPill(text: project, tint: .blue)
                    StatusPill(text: action, tint: .orange)
                    StatusPill(text: RunnerAgentDisplay.displayName(executor), tint: RunnerAgentDisplay.isCodex(executor) ? .indigo : .teal)
                    if let branch {
                        StatusPill(text: branch, tint: .secondary)
                    }
                }
            }
            Spacer()
            if !isLive {
                Button("返回实时视图") {
                    store.selectRecentRun(nil)
                }
                .controlSize(.small)
            }
        }

        ConsoleGlassGroup(spacing: 8) {
            HStack(spacing: 8) {
                if let workdir {
                    Button {
                        store.openDirectory(workdir)
                    } label: {
                        Label("Finder 打开", systemImage: "folder")
                    }
                    .consoleButton()
                    Button {
                        store.openInTerminal(workdir)
                    } label: {
                        Label("终端打开", systemImage: "terminal")
                    }
                    .consoleButton()
                }
                if let branch {
                    Button {
                        store.copyToPasteboard(branch)
                    } label: {
                        Label("复制分支名", systemImage: "doc.on.doc")
                    }
                    .consoleButton()
                }
                Button {
                    store.copyToPasteboard(outputText)
                } label: {
                    Label("复制输出", systemImage: "doc.on.clipboard")
                }
                .consoleButton()
                if let prUrl {
                    Button {
                        store.openURL(prUrl)
                    } label: {
                        Label("打开 Draft PR", systemImage: "arrow.up.right.square")
                    }
                    .consoleButton(prominent: true)
                }
                Spacer()
            }
        }
        .controlSize(.small)
    }

    private func statusTint(for status: String) -> Color {
        switch status {
        case "ok": .green
        case "cancelled": .orange
        default: .red
        }
    }

    private func statusSymbol(for status: String) -> String {
        switch status {
        case "ok": "checkmark.circle.fill"
        case "cancelled": "stop.circle.fill"
        default: "exclamationmark.circle.fill"
        }
    }

    private func statusLabel(for status: String) -> String {
        switch status {
        case "ok": "已完成"
        case "cancelled": "已中止"
        default: "失败"
        }
    }
}
