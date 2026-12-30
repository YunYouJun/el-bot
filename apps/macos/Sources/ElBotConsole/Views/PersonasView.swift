import ElBotConsoleCore
import SwiftUI

struct PersonasView: View {
    @Bindable var store: ConsoleStore
    @State private var showingURLImport = false
    @State private var importURLText = ""
    @State private var importIDText = ""

    private var selectedCard: PersonaCard? {
        store.selectedPersonaCard
    }

    private var selectedRevision: PersonaRevision? {
        guard let card = selectedCard else { return nil }
        if let hash = store.selectedPersonaRevisionHash,
           let rev = card.revisions.first(where: { $0.hash == hash }) {
            return rev
        }
        return PersonaRevision(
            hash: card.hash,
            metadata: card.metadata,
            source: card.source,
            importedAt: card.importedAt
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            Divider()

            if let error = store.personaError {
                HStack(spacing: 8) {
                    Label(error, systemImage: "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(.red)
                    Spacer()
                    Button("清除") { store.personaError = nil }
                        .buttonStyle(.borderless)
                        .font(.caption)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(Color.red.opacity(0.08))
            }

            HSplitView {
                cardListPane
                    .frame(minWidth: 250, idealWidth: 300, maxWidth: 360, maxHeight: .infinity)

                detailPane
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .task {
            await store.loadPersonas()
        }
        .sheet(isPresented: $showingURLImport) {
            urlImportSheet
        }
    }

    private var topBar: some View {
        HStack(spacing: 10) {
            if let active = store.personaLibrary.active {
                StatusPill(text: "当前启用：\(active.id) · \(String(active.hash.prefix(8)))", tint: .green)
            } else {
                StatusPill(text: "未启用人设", tint: .secondary)
            }

            Text(store.personaBridge.paths.personaDir.path)
                .font(.caption2.monospaced())
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)

            Spacer()

            ConsoleGlassGroup(spacing: 8) {
                HStack(spacing: 8) {
                    Button {
                        if let path = DesktopToolsDetector.choosePath(
                            title: "选择人物卡 Markdown 文件",
                            directoriesOnly: false,
                            allowedExtensions: ["md", "markdown"]
                        ) {
                            Task { await store.importPersonaFile(path: path) }
                        }
                    } label: {
                        Label("导入文件", systemImage: "doc.badge.plus")
                    }
                    .consoleButton()
                    .disabled(store.isPersonaBusy)

                    Button {
                        importURLText = ""
                        importIDText = ""
                        showingURLImport = true
                    } label: {
                        Label("从链接导入", systemImage: "link.badge.plus")
                    }
                    .consoleButton()
                    .disabled(store.isPersonaBusy)

                    if store.personaLibrary.active != nil {
                        Button("停用人设") {
                            Task { await store.disablePersona() }
                        }
                        .consoleButton()
                        .disabled(store.isPersonaBusy)
                    }

                    Button {
                        Task { await store.loadPersonas() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .consoleButton()
                    .disabled(store.isPersonaBusy)
                    .help("刷新人物卡目录")
                }
            }
            .controlSize(.small)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var cardListPane: some View {
        Group {
            if store.personaLibrary.cards.isEmpty {
                ContentUnavailableView(
                    "暂无人物卡",
                    systemImage: "person.text.rectangle",
                    description: Text("直接导入本地 UTF-8 Markdown 文件或公开 HTTPS 链接。仅本地读取，不连接远程 DSH。")
                )
            } else {
                List(store.personaLibrary.cards, selection: Binding(
                    get: { store.selectedPersonaID },
                    set: { store.selectPersonaCard($0) }
                )) { card in
                    let isActive = store.personaLibrary.active?.id == card.id
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(card.metadata.name)
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(1)
                            Spacer()
                            if isActive {
                                StatusPill(text: "启用中", tint: .green)
                            }
                        }
                        HStack(spacing: 6) {
                            Text(card.metadata.id)
                                .font(.caption2.monospaced())
                            Text("·")
                            Text(card.source.label)
                                .font(.caption2)
                            if card.revisions.count > 1 {
                                Text("·")
                                Text("\(card.revisions.count) 个版本")
                                    .font(.caption2)
                            }
                        }
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        if let description = card.metadata.description, !description.isEmpty {
                            Text(description)
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                                .lineLimit(2)
                        }
                    }
                    .padding(.vertical, 3)
                    .tag(card.id)
                }
                .listStyle(.inset)
                .scrollContentBackground(.hidden)
            }
        }
    }

    private var detailPane: some View {
        Group {
            if let card = selectedCard, let rev = selectedRevision {
                let isSelectedActive = store.personaLibrary.active?.id == card.id
                    && store.personaLibrary.active?.hash == rev.hash

                VStack(alignment: .leading, spacing: 12) {
                    HStack(alignment: .top) {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                Text(rev.metadata.name)
                                    .font(.title3.weight(.bold))
                                if isSelectedActive {
                                    StatusPill(text: "当前启用", tint: .green)
                                }
                                StatusPill(text: rev.shortHash, tint: .secondary)
                                if let version = rev.metadata.version, !version.isEmpty {
                                    StatusPill(text: "v\(version)", tint: .blue)
                                }
                            }
                            HStack(spacing: 8) {
                                Text("ID: \(rev.metadata.id)")
                                    .font(.caption.monospaced())
                                if let author = rev.metadata.author, !author.isEmpty {
                                    Text("· 作者：\(author)")
                                        .font(.caption)
                                }
                                if let license = rev.metadata.license, !license.isEmpty {
                                    Text("· \(license)")
                                        .font(.caption)
                                }
                            }
                            .foregroundStyle(.secondary)
                            if let desc = rev.metadata.description, !desc.isEmpty {
                                Text(desc)
                                    .font(.callout)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        Spacer()

                        ConsoleGlassGroup(spacing: 8) {
                            HStack(spacing: 8) {
                                if let homepage = rev.metadata.homepage,
                                   let url = URL(string: homepage),
                                   url.scheme == "https" || url.scheme == "http" {
                                    Button {
                                        store.openURL(homepage)
                                    } label: {
                                        Label("主页", systemImage: "arrow.up.right.square")
                                    }
                                    .consoleButton()
                                }
                                if card.source.canUpdate {
                                    Button {
                                        Task { await store.updatePersona(id: card.id) }
                                    } label: {
                                        Label("拉取更新", systemImage: "arrow.triangle.2.circlepath")
                                    }
                                    .consoleButton()
                                    .disabled(store.isPersonaBusy)
                                }
                                Button {
                                    Task { await store.activatePersona(id: card.id, revision: rev.hash) }
                                } label: {
                                    Label(isSelectedActive ? "已启用" : "启用此版本", systemImage: "checkmark.circle.fill")
                                }
                                .consoleButton(prominent: !isSelectedActive)
                                .disabled(store.isPersonaBusy || isSelectedActive)
                            }
                        }
                        .controlSize(.small)
                    }

                    HStack(spacing: 10) {
                        Text("来源（\(rev.source.label)）：\(rev.source.summary)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Spacer()
                        if card.revisions.count > 1 {
                            Picker("历史版本", selection: Binding(
                                get: { store.selectedPersonaRevisionHash ?? card.hash },
                                set: { store.selectPersonaCard(card.id, revision: $0) }
                            )) {
                                ForEach(card.revisions) { item in
                                    let tag = store.personaLibrary.active?.hash == item.hash ? "（启用中）" : ""
                                    Text("\(item.shortHash) · \(String(item.importedAt.prefix(10)))\(tag)")
                                        .tag(item.hash)
                                }
                            }
                            .frame(maxWidth: 260)
                            .controlSize(.small)
                        }
                    }

                    Divider()

                    ScrollView {
                        if let markdown = store.selectedPersonaMarkdown {
                            Text(markdown)
                                .font(.caption.monospaced())
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(12)
                        } else {
                            Text("正在加载本地快照…")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, minHeight: 80, alignment: .center)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(.background.opacity(0.45), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .padding(16)
            } else {
                ContentUnavailableView(
                    "选择一张人物卡",
                    systemImage: "person.text.rectangle",
                    description: Text("切换或回滚人物卡不会中断正在执行的任务，将在下一条任务创建会话时生效。")
                )
            }
        }
    }

    private var urlImportSheet: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("从 HTTPS 链接导入人物卡")
                .font(.headline)
            TextField("https://example.com/persona.md", text: $importURLText)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
            TextField("可选：自定义稳定 ID", text: $importIDText)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
            Text("导入后仅下载到本地人物卡目录并预览，不会自动启用。")
                .font(.caption)
                .foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button("取消") { showingURLImport = false }
                    .keyboardShortcut(.cancelAction)
                    .consoleButton()
                Button(store.isPersonaBusy ? "导入中…" : "导入") {
                    let url = importURLText.trimmingCharacters(in: .whitespacesAndNewlines)
                    let customID = importIDText.trimmingCharacters(in: .whitespacesAndNewlines)
                    Task {
                        let ok = await store.importPersonaURL(url: url, id: customID.isEmpty ? nil : customID)
                        if ok { showingURLImport = false }
                    }
                }
                .consoleButton(prominent: true)
                .disabled(store.isPersonaBusy || importURLText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(20)
        .frame(width: 440)
    }
}
