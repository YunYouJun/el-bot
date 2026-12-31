import ElBotConsoleCore
import SwiftUI

struct RoutingView: View {
    @Bindable var store: ConsoleStore
    @State private var quickBindURLs: [String: String] = [:]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    if store.hasUnsavedRouting {
                        StatusPill(text: "未保存更改", tint: .orange)
                    }
                    Spacer()
                    ConsoleGlassGroup(spacing: 8) {
                        HStack(spacing: 8) {
                            Button("同步 Craft Hub") {
                                Task { await store.syncCraftHubProjects() }
                            }
                            .consoleButton()
                            Button("从 Paseo 同步项目") {
                                Task { await store.syncPaseoProjects() }
                            }
                            .consoleButton()
                            Button("保存配置") {
                                Task { await store.saveRouting() }
                            }
                            .consoleButton(prominent: true)
                        }
                    }
                    .controlSize(.small)
                    .disabled(!store.connectionState.isConnected)
                }

                // Defaults
                HStack(spacing: 20) {
                    Picker("默认策略", selection: $store.routingDraft.defaultPolicy) {
                        ForEach(ExecutionPolicy.allCases, id: \.self) { policy in
                            Text("\(policy.label) (\(policy.rawValue))").tag(policy)
                        }
                    }
                    .frame(maxWidth: 280)
                    .onChange(of: store.routingDraft.defaultPolicy) { _, _ in
                        store.hasUnsavedRouting = true
                    }

                    Picker("默认项目", selection: Binding(
                        get: { store.routingDraft.defaultProject ?? "" },
                        set: {
                            store.routingDraft.defaultProject = $0.isEmpty ? nil : $0
                            store.hasUnsavedRouting = true
                        }
                    )) {
                        Text("（无）").tag("")
                        ForEach(store.routingDraft.projects) { project in
                            Text(project.name).tag(project.name)
                        }
                    }
                    .frame(maxWidth: 240)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .consolePanel()

                // Projects
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("项目映射（\(store.routingDraft.projects.count)）")
                            .font(.headline)
                        Spacer()
                        Button {
                            store.pickLocalProjectDirectory()
                        } label: {
                            Label("选择本地目录…", systemImage: "folder.badge.plus")
                        }
                        .consoleButton()
                        .controlSize(.small)
                        Button {
                            store.routingDraft.projects.append(
                                ProjectMapping(name: "new-project", path: "/Users/you/repos/new-project")
                            )
                            store.hasUnsavedRouting = true
                        } label: {
                            Label("添加项目", systemImage: "plus")
                        }
                        .consoleButton()
                        .controlSize(.small)
                    }

                    if store.routingDraft.projects.isEmpty {
                        Text("暂无项目映射，可点击右上角「从 Paseo 同步项目」或手动添加。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }

                    ForEach(store.routingDraft.projects.indices, id: \.self) { idx in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                TextField("名称", text: binding(for: idx, keyPath: \.name))
                                    .frame(width: 130)
                                TextField("本地或远端绝对路径", text: binding(for: idx, keyPath: \.path))
                                Button {
                                    store.pickLocalProjectDirectory(replacingIndex: idx)
                                } label: {
                                    Image(systemName: "folder")
                                }
                                .buttonStyle(.borderless)
                                .help("选择本地项目目录")
                                TextField("Paseo ID", text: optBinding(for: idx, keyPath: \.paseoProjectId))
                                    .frame(width: 130)
                                TextField("Provider", text: optBinding(for: idx, keyPath: \.provider))
                                    .frame(width: 90)
                                if let githubURL = store.githubURL(forPath: store.routingDraft.projects[idx].path) {
                                    GitHubRepoLinkButton(url: githubURL, size: 14) {
                                        store.openURL(githubURL)
                                    }
                                }
                                Button(role: .destructive) {
                                    store.routingDraft.projects.remove(at: idx)
                                    store.hasUnsavedRouting = true
                                } label: {
                                    Image(systemName: "trash")
                                }
                                .buttonStyle(.borderless)
                            }
                            HStack(spacing: 8) {
                                Picker("执行器", selection: executorBinding(for: idx)) {
                                    Text("本地直连").tag("local")
                                    Text("SSH 直连").tag("ssh")
                                    Text("Paseo").tag("paseo")
                                }
                                .frame(width: 150)
                                if store.routingDraft.projects[idx].executor == "ssh" {
                                    TextField("SSH 主机别名（如 dev-box）", text: optBinding(for: idx, keyPath: \.sshHost))
                                } else if store.routingDraft.projects[idx].executor == "local" {
                                    Text("本机隔离 worktree 零常驻执行")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                } else {
                                    TextField("远端 Paseo Host（可选，如 dev-host:6767）", text: optBinding(for: idx, keyPath: \.paseoHost))
                                }
                                Picker("交付模式", selection: deliveryModeBinding(for: idx)) {
                                    Text("仅本地审阅").tag("review_only")
                                    Text("自动创建 MR / PR").tag("create_pr_mr")
                                }
                                .frame(width: 210)
                            }
                            if store.routingDraft.projects[idx].delivery?.mode == "create_pr_mr" {
                                HStack(spacing: 8) {
                                    TextField("目标分支（默认 main）", text: deliveryOptBinding(for: idx, keyPath: \.targetBranch))
                                        .frame(width: 160)
                                    TextField("校验命令（可选）", text: deliveryOptBinding(for: idx, keyPath: \.verifyCommand))
                                    TextField("PR/MR 命令（可选）", text: deliveryOptBinding(for: idx, keyPath: \.prCommand))
                                }
                            }
                            DisclosureGroup("智能表格绑定（\(store.routingDraft.projects[idx].smartsheets?.count ?? 0)）") {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 8) {
                                        let projectName = store.routingDraft.projects[idx].name
                                        TextField(
                                            "粘贴企微智能表格链接，自动识别子表与列名",
                                            text: Binding(
                                                get: { quickBindURLs[projectName] ?? "" },
                                                set: { quickBindURLs[projectName] = $0 }
                                            )
                                        )
                                        Button {
                                            let url = quickBindURLs[projectName] ?? ""
                                            Task {
                                                await store.quickBindSmartsheet(projectName: projectName, docUrl: url)
                                                if store.smartsheetInspection == nil {
                                                    quickBindURLs[projectName] = ""
                                                }
                                            }
                                        } label: {
                                            Label(store.isInspectingSmartsheet ? "识别中…" : "识别并绑定", systemImage: "wand.and.stars")
                                        }
                                        .consoleButton(prominent: true)
                                        .controlSize(.small)
                                        .disabled(store.isInspectingSmartsheet || (quickBindURLs[projectName] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                    }
                                    let bindings = store.routingDraft.projects[idx].smartsheets ?? []
                                    ForEach(bindings.indices, id: \.self) { sheetIdx in
                                        VStack(alignment: .leading, spacing: 4) {
                                            HStack(spacing: 8) {
                                                Toggle("", isOn: sheetBoolBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.enabled, defaultValue: true))
                                                    .labelsHidden()
                                                TextField("企微智能表格链接（自动提取 docId）", text: sheetOptBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.docUrl))
                                                TextField("子表名", text: sheetBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.sheetTitle))
                                                    .frame(width: 130)
                                                Button {
                                                    Task { await store.detectSmartsheetColumns(projectIdx: idx, sheetIdx: sheetIdx) }
                                                } label: {
                                                    Image(systemName: "wand.and.stars")
                                                }
                                                .buttonStyle(.borderless)
                                                .help("自动识别列名与筛选条件")
                                                .disabled(store.isInspectingSmartsheet)
                                                Button(role: .destructive) {
                                                    store.routingDraft.projects[idx].smartsheets?.remove(at: sheetIdx)
                                                    if store.routingDraft.projects[idx].smartsheets?.isEmpty == true {
                                                        store.routingDraft.projects[idx].smartsheets = nil
                                                    }
                                                    store.hasUnsavedRouting = true
                                                } label: {
                                                    Image(systemName: "trash")
                                                }
                                                .buttonStyle(.borderless)
                                            }
                                            HStack(spacing: 8) {
                                                TextField("筛选条件 whereSql（可选）", text: sheetOptBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.whereSql))
                                                Toggle("回写状态与 MR", isOn: sheetBoolBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.writeback, defaultValue: true))
                                                    .toggleStyle(.checkbox)
                                                    .font(.caption)
                                            }
                                            HStack(spacing: 8) {
                                                TextField("标题列", text: sheetFieldBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.title))
                                                TextField("状态列", text: sheetOptFieldBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.status))
                                                TextField("MR列", text: sheetOptFieldBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.mrUrl))
                                                TextField("结果列", text: sheetOptFieldBinding(projectIdx: idx, sheetIdx: sheetIdx, keyPath: \.result))
                                            }
                                        }
                                        .padding(6)
                                        .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6))
                                    }
                                    Button {
                                        var list = store.routingDraft.projects[idx].smartsheets ?? []
                                        list.append(ProjectSmartsheetBinding())
                                        store.routingDraft.projects[idx].smartsheets = list
                                        store.hasUnsavedRouting = true
                                    } label: {
                                        Label("绑定智能表格", systemImage: "tablecells.badge.ellipsis")
                                    }
                                    .consoleButton()
                                    .controlSize(.small)
                                }
                                .padding(.top, 4)
                            }
                            .font(.caption)
                        }
                        .textFieldStyle(.roundedBorder)
                        if idx < store.routingDraft.projects.count - 1 {
                            Divider()
                        }
                    }
                }
                .padding(12)
                .consolePanel()

                // Rules
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("路由规则（\(store.routingDraft.rules.count)）")
                            .font(.headline)
                        Spacer()
                        Button {
                            let defaultProj = store.routingDraft.projects.first?.name ?? ""
                            store.routingDraft.rules.append(
                                RoutingRule(
                                    id: "rule-\(store.routingDraft.rules.count + 1)",
                                    name: "新规则",
                                    enabled: true,
                                    priority: 100,
                                    project: defaultProj,
                                    policy: .requireApproval
                                )
                            )
                            store.hasUnsavedRouting = true
                        } label: {
                            Label("添加规则", systemImage: "plus")
                        }
                        .consoleButton()
                        .controlSize(.small)
                    }

                    if store.routingDraft.rules.isEmpty {
                        Text("暂无自定义路由规则，未命中规则的任务将使用默认策略。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }

                    ForEach(store.routingDraft.rules.indices, id: \.self) { idx in
                        Divider()
                        VStack(spacing: 6) {
                            HStack(spacing: 8) {
                                Toggle("", isOn: Binding(
                                    get: { store.routingDraft.rules[idx].enabled },
                                    set: {
                                        store.routingDraft.rules[idx].enabled = $0
                                        store.hasUnsavedRouting = true
                                    }
                                ))
                                .labelsHidden()
                                TextField("规则 ID", text: ruleBinding(for: idx, keyPath: \.id))
                                    .frame(width: 120)
                                TextField("项目", text: ruleBinding(for: idx, keyPath: \.project))
                                    .frame(width: 120)
                                Picker("策略", selection: Binding(
                                    get: { store.routingDraft.rules[idx].policy },
                                    set: {
                                        store.routingDraft.rules[idx].policy = $0
                                        store.hasUnsavedRouting = true
                                    }
                                )) {
                                    ForEach(ExecutionPolicy.allCases, id: \.self) { pol in
                                        Text(pol.label).tag(pol)
                                    }
                                }
                                .frame(width: 140)
                                TextField("优先级", value: Binding(
                                    get: { store.routingDraft.rules[idx].priority },
                                    set: {
                                        store.routingDraft.rules[idx].priority = $0
                                        store.hasUnsavedRouting = true
                                    }
                                ), format: .number)
                                .frame(width: 70)
                                Spacer()
                                Button(role: .destructive) {
                                    store.routingDraft.rules.remove(at: idx)
                                    store.hasUnsavedRouting = true
                                } label: {
                                    Image(systemName: "trash")
                                }
                                .buttonStyle(.borderless)
                            }
                            HStack(spacing: 8) {
                                TextField("前缀（逗号分隔，如 #todo）", text: listBinding(for: idx, keyPath: \.prefixes))
                                TextField("关键词（逗号分隔，如 错别字, 文档）", text: listBinding(for: idx, keyPath: \.keywords))
                            }
                        }
                        .textFieldStyle(.roundedBorder)
                    }
                }
                .padding(12)
                .consolePanel()
            }
            .padding(16)
        }
        .onAppear {
            store.resolveGitHubURLs(forPaths: store.routingDraft.projects.map(\.path))
        }
        .onChange(of: store.routingDraft.projects.map(\.path)) { _, newPaths in
            store.resolveGitHubURLs(forPaths: newPaths)
        }
        .sheet(isPresented: Binding(
            get: { store.smartsheetInspection != nil },
            set: { if !$0 { store.dismissSmartsheetPicker() } }
        )) {
            if let inspection = store.smartsheetInspection {
                VStack(alignment: .leading, spacing: 12) {
                    Text("选择要绑定的子表")
                        .font(.headline)
                    Text("\(inspection.docName ?? "企微智能表格") → 项目 \(store.smartsheetPickerProjectName ?? "")")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Picker("子表", selection: $store.selectedSmartsheetSheetTitle) {
                        ForEach(inspection.sheets) { sheet in
                            Text("\(sheet.title)（\(sheet.recordCount) 行 · \(sheet.fieldCount) 列）").tag(sheet.title)
                        }
                    }
                    if let picked = inspection.sheets.first(where: { $0.title == store.selectedSmartsheetSheetTitle }) ?? inspection.sheets.first {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("自动推断映射")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text("标题列：\(picked.suggestedBinding.fields.title)")
                            if let status = picked.suggestedBinding.fields.status {
                                Text("状态列：\(status)")
                            }
                            if let mr = picked.suggestedBinding.fields.mrUrl {
                                Text("MR 列：\(mr)")
                            }
                            if let result = picked.suggestedBinding.fields.result {
                                Text("结果列：\(result)")
                            }
                            if let whereSql = picked.suggestedBinding.whereSql {
                                Text("筛选：\(whereSql)")
                                    .font(.caption.monospaced())
                            }
                        }
                        .font(.caption)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                    }
                    HStack {
                        Spacer()
                        Button("取消") {
                            store.dismissSmartsheetPicker()
                        }
                        .consoleButton()
                        Button(store.isInspectingSmartsheet ? "绑定中…" : "确认绑定并生效") {
                            Task { await store.confirmQuickBindSmartsheet() }
                        }
                        .consoleButton(prominent: true)
                        .disabled(store.isInspectingSmartsheet)
                    }
                }
                .padding(18)
                .frame(width: 440)
            }
        }
    }

    private func binding(for idx: Int, keyPath: WritableKeyPath<ProjectMapping, String>) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[idx][keyPath: keyPath] },
            set: {
                store.routingDraft.projects[idx][keyPath: keyPath] = $0
                store.hasUnsavedRouting = true
            }
        )
    }

    private func optBinding(for idx: Int, keyPath: WritableKeyPath<ProjectMapping, String?>) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[idx][keyPath: keyPath] ?? "" },
            set: {
                store.routingDraft.projects[idx][keyPath: keyPath] = $0.isEmpty ? nil : $0
                store.hasUnsavedRouting = true
            }
        )
    }

    private func executorBinding(for idx: Int) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[idx].executor ?? "paseo" },
            set: { nextExecutor in
                store.routingDraft.projects[idx].executor = nextExecutor == "paseo" ? nil : nextExecutor
                store.hasUnsavedRouting = true
            }
        )
    }

    private func deliveryModeBinding(for idx: Int) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[idx].delivery?.mode ?? "review_only" },
            set: { nextMode in
                var current = store.routingDraft.projects[idx].delivery ?? ProjectDeliveryConfig()
                current.mode = nextMode
                if nextMode == "review_only"
                    && current.verifyCommand == nil
                    && current.prCommand == nil
                    && current.targetBranch == nil {
                    store.routingDraft.projects[idx].delivery = nil
                } else {
                    store.routingDraft.projects[idx].delivery = current
                }
                store.hasUnsavedRouting = true
            }
        )
    }

    private func deliveryOptBinding(for idx: Int, keyPath: WritableKeyPath<ProjectDeliveryConfig, String?>) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[idx].delivery?[keyPath: keyPath] ?? "" },
            set: { raw in
                var current = store.routingDraft.projects[idx].delivery ?? ProjectDeliveryConfig(mode: "create_pr_mr")
                current[keyPath: keyPath] = raw.isEmpty ? nil : raw
                store.routingDraft.projects[idx].delivery = current
                store.hasUnsavedRouting = true
            }
        )
    }

    private func ruleBinding(for idx: Int, keyPath: WritableKeyPath<RoutingRule, String>) -> Binding<String> {
        Binding(
            get: { store.routingDraft.rules[idx][keyPath: keyPath] },
            set: {
                store.routingDraft.rules[idx][keyPath: keyPath] = $0
                store.hasUnsavedRouting = true
            }
        )
    }

    private func listBinding(for idx: Int, keyPath: WritableKeyPath<RoutingRule, [String]? >) -> Binding<String> {
        Binding(
            get: { (store.routingDraft.rules[idx][keyPath: keyPath] ?? []).joined(separator: ", ") },
            set: {
                let items = $0.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                store.routingDraft.rules[idx][keyPath: keyPath] = items.isEmpty ? nil : items
                store.hasUnsavedRouting = true
            }
        )
    }

    private func sheetBinding(projectIdx: Int, sheetIdx: Int, keyPath: WritableKeyPath<ProjectSmartsheetBinding, String>) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx][keyPath: keyPath] ?? "" },
            set: {
                store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx][keyPath: keyPath] = $0
                store.hasUnsavedRouting = true
            }
        )
    }

    private func sheetOptBinding(projectIdx: Int, sheetIdx: Int, keyPath: WritableKeyPath<ProjectSmartsheetBinding, String?>) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx][keyPath: keyPath] ?? "" },
            set: {
                store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx][keyPath: keyPath] = $0.isEmpty ? nil : $0
                if keyPath == \.docUrl {
                    store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx].docId = nil
                }
                store.hasUnsavedRouting = true
            }
        )
    }

    private func sheetBoolBinding(projectIdx: Int, sheetIdx: Int, keyPath: WritableKeyPath<ProjectSmartsheetBinding, Bool?>, defaultValue: Bool) -> Binding<Bool> {
        Binding(
            get: { store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx][keyPath: keyPath] ?? defaultValue },
            set: {
                store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx][keyPath: keyPath] = $0
                store.hasUnsavedRouting = true
            }
        )
    }

    private func sheetFieldBinding(projectIdx: Int, sheetIdx: Int, keyPath: WritableKeyPath<SmartsheetFieldMapping, String>) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx].fields[keyPath: keyPath] ?? "" },
            set: {
                store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx].fields[keyPath: keyPath] = $0
                store.hasUnsavedRouting = true
            }
        )
    }

    private func sheetOptFieldBinding(projectIdx: Int, sheetIdx: Int, keyPath: WritableKeyPath<SmartsheetFieldMapping, String?>) -> Binding<String> {
        Binding(
            get: { store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx].fields[keyPath: keyPath] ?? "" },
            set: {
                store.routingDraft.projects[projectIdx].smartsheets?[sheetIdx].fields[keyPath: keyPath] = $0.isEmpty ? nil : $0
                store.hasUnsavedRouting = true
            }
        )
    }
}
