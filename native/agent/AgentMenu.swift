import AppKit
import ApplicationServices
import Carbon.HIToolbox

private weak var currentMenu: AgentMenu?

private struct Spaces: Decodable {
    let paused: Bool
    let spaces: [Space]
}

private struct Space: Decodable {
    struct Grants: Decodable {
        let browser: Bool?
        let screen: Bool?
        let files: [String]?
    }
    let id: String
    let origin: String
    let online: Bool
    let paired: Bool
    let grants: Grants
}

private final class GrantAction {
    let id: String
    let origin: String
    let kind: String
    let title: String
    let enabled: Bool

    init(space: Space, kind: String, title: String, enabled: Bool) {
        self.id = space.id
        self.origin = space.origin
        self.kind = kind
        self.title = title
        self.enabled = enabled
    }
}

@MainActor
final class AgentMenu: NSObject, NSMenuDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let menu = NSMenu()
    private let auditURL: URL
    private let interruptBrowser: () -> Void
    private var hotKey: EventHotKeyRef?
    private var hotKeyHandler: EventHandlerRef?
    private var refresh: Timer?

    init(auditURL: URL, interruptBrowser: @escaping () -> Void) {
        self.auditURL = auditURL
        self.interruptBrowser = interruptBrowser
        super.init()
    }

    func install() {
        currentMenu = self
        menu.delegate = self
        item.menu = menu
        updateIndicator()
        registerStopKey()
        refresh = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            self?.updateIndicator()
        }
        ComputerUse.shared.observeSession()
    }

    private func registerStopKey() {
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let target = GetApplicationEventTarget()
        let registered = InstallEventHandler(target, { _, _, _ in
            DispatchQueue.main.async { currentMenu?.stop() }
            return noErr
        }, 1, &type, nil, &hotKeyHandler)
        guard registered == noErr else { return }
        let id = EventHotKeyID(signature: 0x484C5354, id: 1)
        let result = RegisterEventHotKey(UInt32(kVK_Escape), UInt32(cmdKey | shiftKey), id, target, 0, &hotKey)
        if result != noErr {
            hotKey = nil
        }
    }

    private func snapshot() -> Spaces? {
        guard let data = hl_agent_spaces() else { return nil }
        defer { hl_agent_free(data) }
        return try? JSONDecoder().decode(Spaces.self, from: Data(String(cString: data).utf8))
    }

    private func updateIndicator() {
        let state = snapshot()
        let online = state?.spaces.contains(where: \.online) ?? false
        let paused = state?.paused ?? true
        item.button?.image = NSImage(systemSymbolName: paused ? "pause.circle" : (online ? "cursorarrow.rays" : "circle.dotted"),
                                    accessibilityDescription: "Harnessly Agent")
        item.button?.toolTip = paused ? "Harnessly Agent · на паузе" : (online ? "Harnessly Agent · на связи" : "Harnessly Agent · нет соединения")
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        guard let state = snapshot() else { return }
        for space in state.spaces {
            let item = menu.addItem(withTitle: "\(space.origin) · \(space.id.prefix(8))", action: nil, keyEquivalent: "")
            let sub = NSMenu()
            item.submenu = sub
            let status = space.online ? "На связи" : (space.paired ? "Нет соединения" : "Ожидает подключения")
            sub.addItem(withTitle: status, action: nil, keyEquivalent: "")
            sub.addItem(.separator())
            for (kind, title, enabled) in [
                ("browser", "Браузер", space.grants.browser ?? false),
                ("computer", "Computer use", space.grants.screen ?? false),
                ("files", "Файлы", !(space.grants.files ?? []).isEmpty),
            ] {
                let action = sub.addItem(withTitle: title, action: #selector(changeGrant(_:)), keyEquivalent: "")
                action.target = self
                action.state = enabled ? .on : .off
                action.representedObject = GrantAction(space: space, kind: kind, title: title, enabled: enabled)
            }
        }
        menu.addItem(.separator())
        if state.paused {
            menu.addItem(withTitle: "Продолжить работу", action: #selector(resume), keyEquivalent: "").target = self
        } else {
            menu.addItem(withTitle: hotKey == nil ? "Остановить агент" : "Остановить агент (⌘⇧Esc)",
                         action: #selector(stop), keyEquivalent: "").target = self
        }
        let shield = menu.addItem(withTitle: "Закрыть экран во время computer use", action: #selector(toggleShield), keyEquivalent: "")
        shield.target = self
        shield.state = ComputerUse.shared.shieldEnabled ? .on : .off
        menu.addItem(withTitle: "Открыть журнал", action: #selector(audit), keyEquivalent: "").target = self
    }

    @objc func stop() {
        hl_agent_pause(true)
        ComputerUse.shared.cancel()
        interruptBrowser()
        updateIndicator()
    }

    @objc private func resume() {
        hl_agent_pause(false)
        updateIndicator()
    }

    @objc private func audit() {
        NSWorkspace.shared.activateFileViewerSelecting([auditURL])
    }

    @objc private func toggleShield() {
        if ComputerUse.shared.shieldEnabled {
            ComputerUse.shared.shieldEnabled = false
            ComputerUse.shared.cancel()
            return
        }
        let alert = NSAlert()
        alert.messageText = "Закрыть экран во время работы агента"
        alert.informativeText = "Экран останется под заглушкой, пока задача активна. Касание остановит агент и заблокирует Mac."
        alert.addButton(withTitle: "Включить")
        alert.addButton(withTitle: "Отмена")
        NSApp.activate(ignoringOtherApps: true)
        ComputerUse.shared.shieldEnabled = alert.runModal() == .alertFirstButtonReturn
    }

    @objc private func changeGrant(_ item: NSMenuItem) {
        guard let grant = item.representedObject as? GrantAction else { return }
        var directories: [String] = []
        if !grant.enabled {
            NSApp.activate(ignoringOtherApps: true)
            if grant.kind == "files" {
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.allowsMultipleSelection = true
                panel.message = "Папки для чтения и записи в пространстве \(grant.origin)"
                guard panel.runModal() == .OK else { return }
                directories = panel.urls.map { $0.resolvingSymlinksInPath().path }
            } else {
                let alert = NSAlert()
                alert.messageText = "Разрешить \(grant.title) для \(grant.origin)?"
                alert.informativeText = grant.kind == "browser"
                    ? "Агент сможет читать вкладку браузера панели и управлять ею."
                    : "Агент сможет читать окна приложений и управлять вводом."
                alert.addButton(withTitle: "Разрешить")
                alert.addButton(withTitle: "Отмена")
                guard alert.runModal() == .alertFirstButtonReturn else { return }
                if grant.kind == "computer" {
                    _ = CGRequestScreenCaptureAccess()
                    let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true]
                    _ = AXIsProcessTrustedWithOptions(options as CFDictionary)
                }
            }
        }
        let payload = ["id": grant.id, "kind": grant.kind, "enabled": !grant.enabled, "folders": directories] as [String: Any]
        let bytes = try! JSONSerialization.data(withJSONObject: payload)
        if !String(decoding: bytes, as: UTF8.self).withCString(hl_agent_grant) {
            let alert = NSAlert()
            alert.messageText = "Не удалось сохранить доступ"
            alert.runModal()
        } else if grant.enabled {
            if grant.kind == "browser" { interruptBrowser() }
            if grant.kind == "computer" { ComputerUse.shared.cancel() }
        }
        updateIndicator()
    }
}
