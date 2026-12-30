import ElBotConsoleCore
import SwiftUI

struct RoutingView: View {
    @Bindable var store: ConsoleStore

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
                        HStack(spacing: 8) {
                            TextField("名称", text: binding(for: idx, keyPath: \.name))
                                .frame(width: 130)
                            TextField("本地绝对路径", text: binding(for: idx, keyPath: \.path))
                            TextField("Paseo ID", text: optBinding(for: idx, keyPath: \.paseoProjectId))
                                .frame(width: 150)
                            TextField("Provider", text: optBinding(for: idx, keyPath: \.provider))
                                .frame(width: 100)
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
                        .textFieldStyle(.roundedBorder)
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
}
