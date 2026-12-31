import AppKit
import ElBotConsoleCore
import Foundation
import Observation
import WebKit

public enum DSHSubTab: String, CaseIterable, Identifiable {
    case chat
    case web
    case connection

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .chat: "原生会话"
        case .web: "DSH Web"
        case .connection: "连接管理"
        }
    }
}

/// Lazily allocates WKWebView and loopback TLS proxy only while the Web sub-tab is active.
@MainActor
@Observable
final class DSHWebController: NSObject, WKNavigationDelegate, WKUIDelegate {
    private(set) var webView: WKWebView?
    private(set) var loading = false
    private(set) var errorMessage: String?
    private(set) var canGoBack = false
    private(set) var canGoForward = false

    @ObservationIgnored private var origin: URL?
    @ObservationIgnored private var serverOrigin: URL?
    @ObservationIgnored private var proxy: DSHLoopbackProxy?
    @ObservationIgnored private var authorizationPopup: WKWebView?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var deviceID: String?
    @ObservationIgnored private var stopping: Task<Void, Never>?

    var isActive: Bool {
        webView != nil || proxy != nil
    }

    private func makeWebView() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        observations = [
            view.observe(\.canGoBack, options: [.initial, .new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.updateNavigationState() }
            },
            view.observe(\.canGoForward, options: [.initial, .new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.updateNavigationState() }
            },
        ]
        return view
    }

    func connect(_ client: DSHCompanionClient, deviceID: String, force: Bool = false) async {
        let clientOrigin = client.endpoint.origin
        if !force, self.deviceID == deviceID, serverOrigin == clientOrigin,
           proxy != nil, webView?.url != nil, errorMessage == nil {
            return
        }
        generation += 1
        let current = generation
        let previousProxy = proxy
        let preferredPort = serverOrigin == clientOrigin ? UInt16(exactly: origin?.port ?? 0) ?? 0 : 0
        proxy = nil
        origin = nil
        loading = true
        errorMessage = nil
        closeAuthorizationPopup()
        webView?.stopLoading()
        if serverOrigin != clientOrigin || self.deviceID != deviceID {
            clearWebView()
        }
        serverOrigin = clientOrigin
        self.deviceID = deviceID

        do {
            await stopping?.value
            await previousProxy?.stop()
            try Task.checkCancellation()
            guard generation == current else { return }

            let cookie = try await client.webCookie()
            try Task.checkCancellation()
            guard generation == current else { return }

            var bridge = try makeProxy(origin: clientOrigin, cookie: cookie, port: preferredPort)
            let local: DSHLoopbackSession
            do {
                local = try await bridge.start()
            } catch {
                guard preferredPort != 0 else { throw error }
                await bridge.stop()
                bridge = try makeProxy(origin: clientOrigin, cookie: cookie, port: 0)
                local = try await bridge.start()
            }
            guard generation == current, !Task.isCancelled else {
                await bridge.stop()
                return
            }
            proxy = bridge
            origin = local.origin
            let view = webView ?? makeWebView()
            webView = view
            await view.configuration.websiteDataStore.httpCookieStore.setCookie(try local.browserCookie())
            try Task.checkCancellation()
            guard generation == current else { return }
            view.load(URLRequest(url: local.origin))
        } catch {
            guard generation == current else { return }
            if Task.isCancelled {
                releaseResources()
                return
            }
            loading = false
            errorMessage = error.localizedDescription
            let failedProxy = proxy
            proxy = nil
            origin = nil
            await failedProxy?.stop()
        }
    }

    private func makeProxy(origin: URL, cookie: HTTPCookie, port: UInt16) throws -> DSHLoopbackProxy {
        try DSHLoopbackProxy(origin: origin, cookie: cookie, preferredPort: port) { [weak self] in
            Task { @MainActor [weak self] in
                self?.closeAuthorizationPopup()
                self?.webView?.reload()
            }
        }
    }

    /// Destroys WKWebView and stops the loopback proxy immediately to release WebKit helper memory.
    func releaseResources() {
        generation += 1
        let previousProxy = proxy
        let previousStop = stopping
        proxy = nil
        origin = nil
        serverOrigin = nil
        deviceID = nil
        loading = false
        errorMessage = nil
        closeAuthorizationPopup()
        clearWebView()
        if previousProxy != nil || previousStop != nil {
            stopping = Task {
                await previousStop?.value
                await previousProxy?.stop()
            }
        }
    }

    func resetIfDeviceChanged(_ deviceID: String?) {
        if self.deviceID != deviceID {
            releaseResources()
        }
    }

    private func clearWebView() {
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        webView = nil
        observations.removeAll()
        canGoBack = false
        canGoForward = false
    }

    private func updateNavigationState() {
        canGoBack = webView?.canGoBack == true
        canGoForward = webView?.canGoForward == true
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url else { return .cancel }
        if webView === authorizationPopup {
            if url.absoluteString == "about:blank" { return .allow }
            if DSHWebNavigation.isAuthorization(url) { NSWorkspace.shared.open(url) }
            return .cancel
        }
        if DSHWebNavigation.allows(url, origin: origin) { return .allow }
        if navigationAction.navigationType == .linkActivated, DSHWebNavigation.isExternalLink(url) {
            NSWorkspace.shared.open(url)
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard webView === self.webView else { return .allow }
        if navigationResponse.isForMainFrame,
           let response = navigationResponse.response as? HTTPURLResponse,
           response.statusCode >= 400 {
            failed()
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard webView === self.webView else { return }
        loading = true
        errorMessage = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView else { return }
        loading = false
        updateNavigationState()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        if webView === self.webView && (error as? URLError)?.code != .cancelled {
            failed(error.localizedDescription)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        if webView === self.webView && (error as? URLError)?.code != .cancelled {
            failed(error.localizedDescription)
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === self.webView {
            failed("Web 内容进程已退出，请点击重新连接")
        }
    }

    private func failed(_ message: String = "连接云端 DSH Web 失败，请重试") {
        loading = false
        errorMessage = message
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        if url.absoluteString == "about:blank", navigationAction.sourceFrame.isMainFrame {
            closeAuthorizationPopup()
            let popup = WKWebView(frame: .zero, configuration: configuration)
            popup.navigationDelegate = self
            popup.uiDelegate = self
            authorizationPopup = popup
            return popup
        }
        if DSHWebNavigation.isAuthorization(url) {
            NSWorkspace.shared.open(url)
        } else if DSHWebNavigation.allows(url, origin: origin) {
            webView.load(navigationAction.request)
        } else if navigationAction.navigationType == .linkActivated, DSHWebNavigation.isExternalLink(url) {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webViewDidClose(_ webView: WKWebView) {
        if webView === authorizationPopup { closeAuthorizationPopup() }
    }

    private func closeAuthorizationPopup() {
        authorizationPopup?.stopLoading()
        authorizationPopup?.navigationDelegate = nil
        authorizationPopup?.uiDelegate = nil
        authorizationPopup = nil
    }
}

@MainActor
@Observable
final class DSHCompanionStore {
    static let defaultServerOrigin = "https://dsh.yunle.fun"
    private static let legacyServerOrigin = "https://bot.yunle.fun"
    private static let savedServerKey = "elbot.dsh.server"
    private static let savedSubTabKey = "elbot.dsh.activeSubTab"

    var serverURL: String
    var sshHost: String
    private(set) var discoveredSSHHosts: [String] = []
    var activeSubTab: DSHSubTab
    var category: DSHSessionCategory = .all
    var searchText = ""

    private(set) var device: DSHDevice?
    private(set) var sessions: [DSHSessionSummary] = []
    var selectedSessionID: String?
    private(set) var activeMessages: [DSHChatMessage] = []
    private(set) var hasMoreMessages = false
    private(set) var messagesCursor = 0
    private(set) var modelCatalog: DSHModelCatalog?
    private(set) var status: DSHBotStatus?
    private(set) var online = false
    private(set) var busy = false
    private(set) var isSending = false
    var errorMessage: String?
    var statusNotice: String?
    private(set) var phonePairing: DSHSSHPairingCode?

    let webController = DSHWebController()

    @ObservationIgnored private(set) var client: DSHCompanionClient?
    @ObservationIgnored private let credentialStore = DSHCredentialStore()
    @ObservationIgnored private var didRestore = false
    @ObservationIgnored private var pollingTask: Task<Void, Never>?
    @ObservationIgnored private var phoneExpiryTask: Task<Void, Never>?
    @ObservationIgnored private var isViewVisible = false
    @ObservationIgnored private var pendingDraftSessionID: String?
    @ObservationIgnored private var generation = 0

    init(defaultServer: String = "", defaultSSHHost: String = "", excludedSSHHosts: String = "") {
        let saved = UserDefaults.standard.string(forKey: Self.savedServerKey) ?? ""
        let trimmedServer = defaultServer.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedServer.isEmpty {
            self.serverURL = trimmedServer
        } else if !saved.isEmpty && saved != Self.legacyServerOrigin {
            self.serverURL = saved
        } else {
            self.serverURL = Self.defaultServerOrigin
        }
        let patterns = DSHSSHPairing.parseExcludedPatterns(excludedSSHHosts)
        let discovered = DSHSSHPairing.discoverSSHHosts(additionalExcludedPatterns: patterns)
        self.discoveredSSHHosts = discovered
        self.sshHost = DSHSSHPairing.preferredSSHHost(from: discovered, savedOverride: defaultSSHHost)
        if let rawTab = UserDefaults.standard.string(forKey: Self.savedSubTabKey),
           let restoredTab = DSHSubTab(rawValue: rawTab) {
            self.activeSubTab = restoredTab
        } else {
            self.activeSubTab = .chat
        }
    }

    var filteredSessions: [DSHSessionSummary] {
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        return sessions.filter { session in
            guard session.blank != true, category.includes(session) else { return false }
            guard !query.isEmpty else { return true }
            let hay = [session.displayTitle, session.title, session.workspace, session.provider, session.model, session.source?.platform]
                .compactMap { $0 }
                .joined(separator: " ")
            return hay.localizedCaseInsensitiveContains(query)
        }
    }

    var selectedSession: DSHSessionSummary? {
        guard let selectedSessionID else { return nil }
        return sessions.first { $0.id == selectedSessionID }
    }

    func updateDefaults(server: String, sshHost: String, excludedSSHHosts: String = "") {
        let trimmedServer = server.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedServer.isEmpty && device == nil {
            self.serverURL = trimmedServer
        }
        let patterns = DSHSSHPairing.parseExcludedPatterns(excludedSSHHosts)
        let discovered = DSHSSHPairing.discoverSSHHosts(additionalExcludedPatterns: patterns)
        self.discoveredSSHHosts = discovered
        let trimmedSSH = sshHost.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedSSH.isEmpty {
            self.sshHost = trimmedSSH
        } else if self.sshHost.isEmpty || !discovered.contains(self.sshHost) {
            self.sshHost = DSHSSHPairing.preferredSSHHost(from: discovered)
        }
    }

    func restoreIfNeeded() async {
        guard !didRestore else { return }
        didRestore = true
        guard !serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        do {
            let endpoint = try DSHEndpoint(serverURL)
            guard let data = try credentialStore.load(origin: endpoint.absoluteString) else { return }
            let saved = try DSHJSON.decoder().decode(DSHPairingResult.self, from: data)
            guard saved.device.expiresAt > Date() else {
                credentialStore.remove(origin: endpoint.absoluteString)
                return
            }
            generation += 1
            client = DSHCompanionClient(endpoint: endpoint, token: saved.token)
            device = saved.device
            await refreshSessionsAndStatus()
            updateVisibility(isVisible: isViewVisible, subTab: activeSubTab)
        } catch {
            errorMessage = "读取已保存的 DSH 设备授权失败：\(error.localizedDescription)"
        }
    }

    func updateVisibility(isVisible: Bool, subTab: DSHSubTab) {
        isViewVisible = isVisible
        if activeSubTab != subTab {
            activeSubTab = subTab
            UserDefaults.standard.set(subTab.rawValue, forKey: Self.savedSubTabKey)
        }

        if !isVisible || subTab != .web {
            webController.releaseResources()
        }

        if isVisible && subTab == .chat && device != nil {
            startPollingIfNeeded()
        } else {
            stopPolling()
        }

        if isVisible && subTab == .web, let client, let deviceID = device?.id {
            Task { await webController.connect(client, deviceID: deviceID) }
        }
    }

    func suspendForLowMemory() {
        isViewVisible = false
        stopPolling()
        webController.releaseResources()
        activeMessages = []
        hasMoreMessages = false
        messagesCursor = 0
        modelCatalog = nil
    }

    func releaseWebView() {
        webController.releaseResources()
    }

    func shutdown() async {
        generation += 1
        isViewVisible = false
        stopPolling()
        phoneExpiryTask?.cancel()
        phoneExpiryTask = nil
        webController.releaseResources()
        if let activeClient = client {
            await activeClient.invalidate()
        }
        client = nil
        device = nil
        sessions = []
        selectedSessionID = nil
        activeMessages = []
        hasMoreMessages = false
        messagesCursor = 0
        modelCatalog = nil
        status = nil
        online = false
        phonePairing = nil
        pendingDraftSessionID = nil
        errorMessage = nil
        statusNotice = nil
        didRestore = false
    }

    // MARK: - Pairing

    func pairWithCode(server: String, code: String) async {
        guard !busy else { return }
        busy = true
        errorMessage = nil
        statusNotice = nil
        defer { busy = false }
        do {
            let endpoint = try DSHEndpoint(server)
            let api = DSHCompanionClient(endpoint: endpoint)
            let name = Host.current().localizedName ?? "Mac"
            let paired = try await api.pair(code: code, deviceName: name)
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            do {
                try credentialStore.save(encoder.encode(paired), origin: endpoint.absoluteString)
            } catch {
                try? await api.revoke()
                await api.invalidate()
                throw error
            }
            if let old = client {
                await old.invalidate()
            }
            serverURL = endpoint.absoluteString
            UserDefaults.standard.set(serverURL, forKey: Self.savedServerKey)
            generation += 1
            pendingDraftSessionID = nil
            client = api
            device = paired.device
            statusNotice = "已成功配对并连接到 \(endpoint.origin.host ?? endpoint.absoluteString)"
            await refreshSessionsAndStatus()
            let targetTab: DSHSubTab = activeSubTab == .connection ? .chat : activeSubTab
            updateVisibility(isVisible: isViewVisible, subTab: targetTab)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func pairViaSSH(server: String, sshHost: String) async {
        guard !busy else { return }
        busy = true
        errorMessage = nil
        statusNotice = nil
        defer { busy = false }
        do {
            let endpoint = try DSHEndpoint(server)
            let pairing = try await DSHSSHPairing.requestPairingCode(sshHost: sshHost)
            let api = DSHCompanionClient(endpoint: endpoint)
            let name = Host.current().localizedName ?? "Mac"
            let paired = try await api.pair(code: pairing.code, deviceName: name)
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            do {
                try credentialStore.save(encoder.encode(paired), origin: endpoint.absoluteString)
            } catch {
                try? await api.revoke()
                await api.invalidate()
                throw error
            }
            if let old = client {
                await old.invalidate()
            }
            self.sshHost = sshHost.trimmingCharacters(in: .whitespacesAndNewlines)
            serverURL = endpoint.absoluteString
            UserDefaults.standard.set(serverURL, forKey: Self.savedServerKey)
            generation += 1
            pendingDraftSessionID = nil
            client = api
            device = paired.device
            statusNotice = "SSH 配对成功"
            await refreshSessionsAndStatus()
            let targetTab: DSHSubTab = activeSubTab == .connection ? .chat : activeSubTab
            updateVisibility(isVisible: isViewVisible, subTab: targetTab)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func generatePhonePairingCode(sshHost: String) async {
        guard !busy else { return }
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            let pairing = try await DSHSSHPairing.requestPairingCode(sshHost: sshHost)
            self.sshHost = sshHost.trimmingCharacters(in: .whitespacesAndNewlines)
            phonePairing = pairing
            phoneExpiryTask?.cancel()
            phoneExpiryTask = Task { [weak self] in
                let delay = max(0, pairing.expiresAt.timeIntervalSinceNow)
                try? await Task.sleep(for: .seconds(delay))
                if !Task.isCancelled {
                    self?.phonePairing = nil
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func hidePhonePairingCode() {
        phoneExpiryTask?.cancel()
        phoneExpiryTask = nil
        phonePairing = nil
    }

    func disconnect() async {
        guard !busy else { return }
        busy = true
        errorMessage = nil
        defer { busy = false }
        let currentServer = serverURL
        if let activeClient = client {
            try? await activeClient.revoke()
            await activeClient.invalidate()
        }
        if let endpoint = try? DSHEndpoint(currentServer) {
            credentialStore.remove(origin: endpoint.absoluteString)
        }
        generation += 1
        stopPolling()
        webController.releaseResources()
        client = nil
        device = nil
        sessions = []
        selectedSessionID = nil
        activeMessages = []
        hasMoreMessages = false
        messagesCursor = 0
        modelCatalog = nil
        status = nil
        online = false
        pendingDraftSessionID = nil
        hidePhonePairingCode()
        statusNotice = "已断开并清除本地 DSH 授权"
    }

    // MARK: - Sessions & Chat

    func refreshSessionsAndStatus() async {
        guard let client else { return }
        let currentGen = generation
        do {
            async let list = client.sessions()
            async let bot = client.botStatus()
            let (fetchedSessions, fetchedStatus) = try await (list, bot)
            guard currentGen == generation, !Task.isCancelled else { return }
            if sessions != fetchedSessions {
                sessions = fetchedSessions
            }
            status = fetchedStatus
            online = true
            if let selectedSessionID, !fetchedSessions.contains(where: { $0.id == selectedSessionID }) {
                self.selectedSessionID = nil
                activeMessages = []
                modelCatalog = nil
            }
        } catch {
            guard currentGen == generation, !Task.isCancelled else { return }
            online = false
            if case DSHCompanionError.unauthorized = error {
                await disconnect()
                errorMessage = "设备授权已失效，请重新配对"
            } else {
                errorMessage = error.localizedDescription
            }
        }
    }

    func selectSession(_ id: String?) {
        selectedSessionID = id
        activeMessages = []
        hasMoreMessages = false
        messagesCursor = 0
        modelCatalog = nil
        guard let id else { return }
        Task {
            await loadConversation(id: id, loadCatalog: true)
        }
    }

    func loadConversation(id: String, loadCatalog: Bool = false) async {
        guard let client else { return }
        let currentGen = generation
        do {
            let convo = try await client.conversation(id: id)
            guard currentGen == generation, selectedSessionID == id, !Task.isCancelled else { return }
            activeMessages = convo.messages
            hasMoreMessages = convo.hasMore
            messagesCursor = convo.cursor
            if let idx = sessions.firstIndex(where: { $0.id == id }) {
                sessions[idx] = convo.session
            }
            if loadCatalog {
                let catalog = try? await client.models(for: id)
                if currentGen == generation, selectedSessionID == id {
                    modelCatalog = catalog
                }
            }
        } catch {
            guard currentGen == generation, selectedSessionID == id, !Task.isCancelled else { return }
            errorMessage = error.localizedDescription
        }
    }

    func loadOlderMessages() async {
        guard let client, let id = selectedSessionID, hasMoreMessages else { return }
        let currentGen = generation
        do {
            let convo = try await client.conversation(id: id, before: messagesCursor)
            guard currentGen == generation, selectedSessionID == id, !Task.isCancelled else { return }
            let existingIDs = Set(activeMessages.map(\.id))
            let prepended = convo.messages.filter { !existingIDs.contains($0.id) }
            activeMessages = prepended + activeMessages
            hasMoreMessages = convo.hasMore
            messagesCursor = convo.cursor
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func sendMessage(text: String) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let client, !isSending else { return false }
        isSending = true
        errorMessage = nil
        defer { isSending = false }
        do {
            if let id = selectedSessionID {
                try await client.sendMessage(text: trimmed, to: id, requestId: UUID().uuidString)
                await loadConversation(id: id)
                await refreshSessionsAndStatus()
                return true
            }
            let newID: String
            if let draft = pendingDraftSessionID {
                newID = draft
            } else {
                newID = try await client.createSession(requestId: UUID().uuidString)
                pendingDraftSessionID = newID
            }
            try await client.sendMessage(text: trimmed, to: newID, requestId: UUID().uuidString)
            pendingDraftSessionID = nil
            await refreshSessionsAndStatus()
            selectSession(newID)
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    func selectModel(_ route: DSHModelRoute) async {
        guard let client, let id = selectedSessionID else { return }
        do {
            let selected = try await client.selectModel(route, in: id)
            if let catalog = modelCatalog {
                modelCatalog = DSHModelCatalog(current: selected, groups: catalog.groups)
            }
            await refreshSessionsAndStatus()
            statusNotice = "已切换模型：\(selected.model)"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func toggleArchive(session: DSHSessionSummary) async {
        guard let client else { return }
        do {
            try await client.archiveSession(id: session.id, archived: session.archived != true)
            await refreshSessionsAndStatus()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func deleteSession(_ session: DSHSessionSummary) async {
        guard let client else { return }
        do {
            let confirm = try await client.prepareDeletion(id: session.id)
            try await client.deleteSession(id: session.id, confirmation: confirm.confirmation)
            if selectedSessionID == session.id {
                selectSession(nil)
            }
            await refreshSessionsAndStatus()
            statusNotice = "已删除会话"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func restartRemoteBot() async {
        guard let client, !busy else { return }
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await client.restartBot(force: true)
            statusNotice = "已发送云端重启指令"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func connectWeb(force: Bool = false) async {
        guard let client, let deviceID = device?.id else { return }
        await webController.connect(client, deviceID: deviceID, force: force)
    }

    // MARK: - On-demand Polling (only while visible & on Chat tab)

    private func startPollingIfNeeded() {
        guard pollingTask == nil else { return }
        pollingTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, self.isViewVisible, self.activeSubTab == .chat, self.device != nil else {
                    break
                }
                await self.refreshSessionsAndStatus()
                if let id = self.selectedSessionID {
                    await self.loadConversation(id: id)
                }
                let intervalSeconds: Double = (self.selectedSession?.running == true) ? 2.0 : 5.0
                try? await Task.sleep(for: .seconds(intervalSeconds))
            }
            self?.pollingTask = nil
        }
    }

    private func stopPolling() {
        pollingTask?.cancel()
        pollingTask = nil
    }
}
