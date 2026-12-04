import AppKit
import ApplicationServices
import Darwin
import ScreenCaptureKit

private struct ComputerRequest {
    let workspace: String
    let conversation: String
    let tool: String
    let arguments: [String: Any]
    let deadline: DispatchTime
    let generation: UInt64

    var scope: String { workspace + "/" + conversation }

    init?(data: Data, deadline: DispatchTime, generation: UInt64) {
        guard let call = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let workspace = call["workspaceId"] as? String,
              let conversation = call["conversationId"] as? String,
              let tool = call["name"] as? String,
              let arguments = call["arguments"] as? [String: Any] else { return nil }
        self.workspace = workspace
        self.conversation = conversation
        self.tool = tool
        self.arguments = arguments
        self.deadline = deadline
        self.generation = generation
    }
}

struct ComputerRefusal: Error {
    let code: String
    let reason: String

    init(_ code: String, _ reason: String) {
        self.code = code
        self.reason = reason
    }
}

private struct IndexedSnapshot {
    let id: String
    let bundle: String
    let pid: pid_t
    let axWindow: AXUIElement?
    let windowID: CGWindowID?
    let bounds: CGRect?
    let elements: [AXUIElement]
    let expiry: DispatchTime
}

@MainActor
final class ComputerUse {
    static let shared = ComputerUse()

    private var snapshots: [String: IndexedSnapshot] = [:]
    private var active = true
    private var locked = false
    private var busy = false
    private var observers: [NSObjectProtocol] = []
    private let shield = ScreenShield()

    var shieldEnabled = false

    func observeSession() {
        let session = NSWorkspace.shared.notificationCenter
        observers.append(session.addObserver(forName: NSWorkspace.sessionDidResignActiveNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in
                self.active = false
                self.cancel()
            }
        })
        observers.append(session.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in
                self.active = false
                self.cancel()
            }
        })
        for name in [NSWorkspace.sessionDidBecomeActiveNotification, NSWorkspace.didWakeNotification] {
            observers.append(session.addObserver(forName: name, object: nil, queue: .main) { _ in
                Task { @MainActor in self.active = true }
            })
        }
        let distributed = DistributedNotificationCenter.default()
        observers.append(distributed.addObserver(forName: Notification.Name("com.apple.screenIsLocked"), object: nil, queue: .main) { _ in
            Task { @MainActor in
                self.locked = true
                self.cancel()
            }
        })
        observers.append(distributed.addObserver(forName: Notification.Name("com.apple.screenIsUnlocked"), object: nil, queue: .main) { _ in
            Task { @MainActor in self.locked = false }
        })
    }

    func cancel() {
        snapshots.removeAll()
        shield.close()
    }

    private func ready(_ request: ComputerRequest) throws {
        guard .now() < request.deadline else {
            throw ComputerRefusal("ui_unavailable", "Computer use deadline expired")
        }
        guard request.workspace.withCString({ hl_agent_can_dispatch($0, false, request.generation) }) else {
            throw ComputerRefusal("needs_permission", "Computer use was paused or revoked")
        }
        let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        guard active && !locked, session?[kCGSessionOnConsoleKey as String] as? Bool == true,
              session?[kCGSessionLoginDoneKey as String] as? Bool == true,
              session?["CGSSessionScreenIsLocked"] as? Bool != true else {
            throw ComputerRefusal("ui_unavailable", "This Mac is locked or the user session is inactive")
        }
    }

    fileprivate func run(_ request: ComputerRequest) async -> Data {
        guard !busy else { return refused("ui_unavailable", "Another computer action is in progress") }
        busy = true
        defer { busy = false }
        do {
            try ready(request)
            guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess() else {
                throw ComputerRefusal("needs_permission", "Grant Accessibility and Screen Recording to Harnessly Agent in macOS")
            }
            if shieldEnabled, request.tool != "computer_list_apps" {
                try shield.open(scope: request.scope) { [weak self] in
                    self?.snapshots.removeAll()
                    hl_agent_pause(true)
                }
            }
            let content: [[String: Any]]
            switch request.tool {
            case "computer_list_apps":
                let apps = NSWorkspace.shared.runningApplications.compactMap { app -> [String: Any]? in
                    guard app.activationPolicy == .regular, let bundle = app.bundleIdentifier,
                          protected(app: bundle, name: app.localizedName) == false else { return nil }
                    return ["app": bundle, "name": app.localizedName ?? bundle]
                }
                content = [text(apps)]
            case "computer_snapshot":
                content = try await snapshot(request)
            case "computer_zoom":
                content = try await zoom(request)
            case "computer_click", "computer_type":
                content = try interact(request)
            default:
                throw ComputerRefusal("invalid_request", "Unknown computer tool")
            }
            do {
                try ready(request)
            } catch {
                if request.tool == "computer_click" || request.tool == "computer_type" {
                    throw ComputerRefusal("outcome_unknown", "Input may have been applied before the interruption")
                }
                throw error
            }
            return try JSONSerialization.data(withJSONObject: [
                "version": HLAgentXPCVersion, "result": ["content": content],
            ])
        } catch let refusal as ComputerRefusal {
            return refused(refusal.code, refusal.reason)
        } catch {
            return refused("ui_unavailable", "The requested Mac window is unavailable")
        }
    }

    private func snapshot(_ request: ComputerRequest) async throws -> [[String: Any]] {
        guard let bundle = request.arguments["app"] as? String, !bundle.isEmpty else {
            throw ComputerRefusal("invalid_request", "Provide a running application's bundle ID")
        }
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first,
              app.activationPolicy == .regular else { throw ComputerRefusal("target_closed", "The app is closed") }
        guard !protected(app: bundle, name: app.localizedName) else {
            throw ComputerRefusal("needs_permission", "That app is protected from computer use")
        }
        let mode = request.arguments["mode"] as? String ?? "som"
        guard ["som", "ax", "vision"].contains(mode) else {
            throw ComputerRefusal("invalid_request", "Unknown snapshot mode")
        }
        let pid = app.processIdentifier
        let ax = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(ax, 0.1)
        let axWindow = activeWindow(ax)
        let expectedBounds = axWindow.flatMap(frame)
        let scWindow = try await availableWindows(pid: pid).first { window in
            guard let expectedBounds else { return true }
            return abs(window.frame.minX - expectedBounds.minX) < 2 && abs(window.frame.minY - expectedBounds.minY) < 2
                && abs(window.frame.width - expectedBounds.width) < 3 && abs(window.frame.height - expectedBounds.height) < 3
        }
        try ready(request)
        var elements: [AXUIElement] = []
        var rows: [[String: Any]] = []
        if mode != "vision", let axWindow {
            try await index(axWindow, origin: expectedBounds?.origin ?? .zero, level: 0, elements: &elements, rows: &rows) {
                try self.ready(request)
            }
        }
        guard axWindow != nil || scWindow != nil else { throw ComputerRefusal("target_closed", "The app has no available window") }
        let id = UUID().uuidString
        let bounds = scWindow?.frame ?? expectedBounds
        var info: [String: Any] = ["snapshot": id, "app": bundle, "elements": rows]
        if let bounds {
            info["window"] = ["width": bounds.width, "height": bounds.height]
        }
        var result = [text(info)]
        if mode != "ax" {
            guard let scWindow else { throw ComputerRefusal("ui_unavailable", "No capturable window matches the active document") }
            result.append(try await capture(scWindow))
        }
        try ready(request)
        if let current = activeWindow(ax), let axWindow, !CFEqual(current, axWindow) {
            throw ComputerRefusal("stale_document", "The active window changed during capture")
        }
        snapshots = snapshots.filter { $0.value.expiry > .now() }
        if snapshots.count >= 32 { snapshots.removeAll() }
        snapshots[request.scope] = IndexedSnapshot(id: id, bundle: bundle, pid: pid, axWindow: axWindow,
                                                    windowID: scWindow?.windowID, bounds: bounds,
                                                    elements: elements, expiry: .now() + .seconds(90))
        return result
    }

    private func checkedSnapshot(_ request: ComputerRequest) throws -> IndexedSnapshot {
        guard let snap = snapshots[request.scope], request.arguments["snapshot"] as? String == snap.id,
              .now() < snap.expiry else { throw ComputerRefusal("stale_document", "Take a fresh snapshot") }
        guard let target = NSRunningApplication(processIdentifier: snap.pid), target.bundleIdentifier == snap.bundle else {
            throw ComputerRefusal("target_closed", "The snapshot app is closed")
        }
        let app = AXUIElementCreateApplication(snap.pid)
        if let oldWindow = snap.axWindow {
            guard let current = activeWindow(app), CFEqual(current, oldWindow) else {
                throw ComputerRefusal("stale_document", "The app's window changed")
            }
        }
        try ready(request)
        return snap
    }

    private func zoom(_ request: ComputerRequest) async throws -> [[String: Any]] {
        let snap = try checkedSnapshot(request)
        guard let window = try await availableWindows(pid: snap.pid).first(where: { $0.windowID == snap.windowID }) else {
            throw ComputerRefusal("target_closed", "The snapshot window is closed")
        }
        guard let x = scalar(request.arguments["x"]), let y = scalar(request.arguments["y"]),
              let width = scalar(request.arguments["width"]), let height = scalar(request.arguments["height"]),
              width > 0, height > 0, x >= 0, y >= 0, x + width <= window.frame.width, y + height <= window.frame.height else {
            throw ComputerRefusal("invalid_request", "The crop must fit within the captured window")
        }
        let crop = CGRect(x: x, y: y, width: width, height: height)
        let image = try await capture(window, crop: crop)
        _ = try checkedSnapshot(request)
        return [image]
    }

    private func interact(_ request: ComputerRequest) throws -> [[String: Any]] {
        let snap = try checkedSnapshot(request)
        if let index = request.arguments["element"] as? Int {
            guard index > 0, index <= snap.elements.count else {
                throw ComputerRefusal("stale_document", "The element is absent from the snapshot")
            }
            let element = snap.elements[index - 1]
            guard let role = attribute(element, kAXRoleAttribute) as? String, !isSecure(element, role: role) else {
                throw ComputerRefusal("needs_permission", "The selected element is inaccessible or protected")
            }
            if request.tool == "computer_type" {
                guard let text = request.arguments["text"] as? String, text.utf16.count <= 8_192 else {
                    throw ComputerRefusal("invalid_request", "Text up to 8192 UTF-16 code units is required")
                }
                try ready(request)
                var settable: DarwinBoolean = false
                let status = AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable)
                if status == .success && settable.boolValue {
                    try verifyAction(AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString))
                } else {
                    guard status == .success || status == .attributeUnsupported else {
                        try verifyAction(status)
                        throw ComputerRefusal("ui_unavailable", "Text field is unavailable")
                    }
                    try typeIntoFocusedElement(snap, element: element, text: text)
                }
            } else {
                let actions = availableActions(element)
                if actions.contains(kAXPressAction) {
                    try ready(request)
                    try verifyAction(AXUIElementPerformAction(element, kAXPressAction as CFString))
                } else if let area = frame(element) {
                    try pointClick(snap, point: CGPoint(x: area.midX, y: area.midY))
                } else {
                    throw ComputerRefusal("ui_unavailable", "No accessible click action or bounds")
                }
            }
        } else {
            guard request.tool == "computer_click", let x = scalar(request.arguments["x"]),
                  let y = scalar(request.arguments["y"]), let bounds = snap.bounds,
                  x >= 0, y >= 0, x < bounds.width, y < bounds.height else {
                throw ComputerRefusal("invalid_request", "Provide an indexed element or a point inside the window")
            }
            try pointClick(snap, point: CGPoint(x: bounds.minX + x, y: bounds.minY + y))
        }
        snapshots.removeValue(forKey: request.scope)
        return [text(["applied": true, "next": "Take a fresh snapshot"])]
    }

    private func verifyAction(_ status: AXError) throws {
        switch status {
        case .success: return
        case .invalidUIElement: throw ComputerRefusal("stale_document", "The AX element is stale")
        case .actionUnsupported, .attributeUnsupported, .notImplemented:
            throw ComputerRefusal("ui_unavailable", "The requested AX operation is unavailable")
        default: throw ComputerRefusal("outcome_unknown", "Accessibility did not confirm the action")
        }
    }

    private func pointClick(_ snap: IndexedSnapshot, point: CGPoint) throws {
        guard let bounds = snap.bounds, bounds.contains(point), NSWorkspace.shared.frontmostApplication?.processIdentifier == snap.pid else {
            throw ComputerRefusal("ui_unavailable", "Pointer input requires the target app in front")
        }
        var atPoint: AXUIElement?
        var owner: pid_t = 0
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &atPoint) == .success,
              let atPoint, AXUIElementGetPid(atPoint, &owner) == .success, owner == snap.pid,
              let role = attribute(atPoint, kAXRoleAttribute) as? String, !isSecure(atPoint, role: role),
              let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left),
              let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left) else {
            throw ComputerRefusal("ui_unavailable", "The selected point is obscured or protected")
        }
        post(down, up, pid: snap.pid)
    }

    private func typeIntoFocusedElement(_ snap: IndexedSnapshot, element: AXUIElement, text: String) throws {
        let app = AXUIElementCreateApplication(snap.pid)
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == snap.pid,
              let focused = attribute(app, kAXFocusedUIElementAttribute),
              CFEqual(focused, element),
              let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else {
            throw ComputerRefusal("ui_unavailable", "Keyboard input requires focus in the target element")
        }
        let utf16 = Array(text.utf16)
        utf16.withUnsafeBufferPointer {
            down.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress)
            up.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress)
        }
        post(down, up, pid: snap.pid)
    }

    private func post(_ down: CGEvent, _ up: CGEvent, pid: pid_t) {
        for event in [down, up] {
            event.setIntegerValueField(.eventSourceUserData, value: ScreenShield.syntheticEvent)
            event.postToPid(pid)
        }
    }
}

private func availableWindows(pid: pid_t) async throws -> [SCWindow] {
    let available = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    return available.windows.filter { window in
        guard let owner = window.owningApplication,
              owner.processID == pid, window.isOnScreen, window.windowLayer == 0,
              !protected(app: owner.bundleIdentifier, name: owner.applicationName) else { return false }
        return window.frame.width > 1 && window.frame.height > 1
    }
}

private func capture(_ window: SCWindow, crop: CGRect? = nil) async throws -> [String: Any] {
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let config = SCStreamConfiguration()
    let size = crop?.size ?? window.frame.size
    let scale: CGFloat
    if let crop {
        config.sourceRect = crop
        scale = CGFloat(filter.pointPixelScale)
    } else {
        scale = min(1, 1280 / size.width, 720 / size.height)
    }
    guard size.width * scale <= 5_120, size.height * scale <= 5_120 else {
        throw ComputerRefusal("invalid_request", "The crop exceeds the image limit")
    }
    config.width = max(1, Int(size.width * scale))
    config.height = max(1, Int(size.height * scale))
    config.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    guard let bytes = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.75]),
          bytes.count <= 8 * 1024 * 1024 else { throw ComputerRefusal("ui_unavailable", "The captured image is too large") }
    return ["type": "image", "mimeType": "image/jpeg", "data": bytes.base64EncodedString()]
}

private func protected(app: String, name: String?) -> Bool {
    let id = app.lowercased()
    if id.hasPrefix("ru.harnessly.") || id.hasPrefix("io.harnessly.") || id.hasPrefix("com.apple.security") { return true }
    let forbidden = [
        "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "com.mitchellh.ghostty",
        "com.apple.loginwindow", "com.apple.systempreferences", "com.apple.systemsettings",
        "com.apple.keychainaccess", "com.apple.passwords", "com.apple.screensaver.engine",
    ]
    if forbidden.contains(id) { return true }
    let haystack = id + " " + (name?.lowercased() ?? "")
    return ["1password", "bitwarden", "keepass", "keepersecurity", "lastpass", "dashlane", "protonpass", "enpass"].contains {
        haystack.contains($0)
    }
}

private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

private func activeWindow(_ app: AXUIElement) -> AXUIElement? {
    if let window = attribute(app, kAXFocusedWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID() {
        return (window as! AXUIElement)
    }
    return (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first
}

private func availableActions(_ element: AXUIElement) -> [String] {
    var raw: CFArray?
    _ = AXUIElementCopyActionNames(element, &raw)
    return raw as? [String] ?? []
}

private func frame(_ element: AXUIElement) -> CGRect? {
    guard let position = attribute(element, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
          let size = attribute(element, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
          [point.x, point.y, dimensions.width, dimensions.height].allSatisfy(\.isFinite) else { return nil }
    return CGRect(origin: point, size: dimensions)
}

private func isSecure(_ element: AXUIElement, role: String) -> Bool {
    let subrole = attribute(element, kAXSubroleAttribute) as? String
    return role == "AXSecureTextField" || subrole == "AXSecureTextField"
}

@MainActor
private func index(
    _ element: AXUIElement, origin: CGPoint, level: Int, elements: inout [AXUIElement],
    rows: inout [[String: Any]], check: () throws -> Void
) async throws {
    if elements.count.isMultiple(of: 8) { await Task.yield() }
    try check()
    guard level <= 12, elements.count < 250, let role = attribute(element, kAXRoleAttribute) as? String,
          !isSecure(element, role: role) else { return }
    elements.append(element)
    let title = attribute(element, kAXTitleAttribute) as? String ?? attribute(element, kAXDescriptionAttribute) as? String ?? ""
    var entry: [String: Any] = ["id": elements.count, "role": role, "name": String(title.prefix(400)),
                                "level": level, "actions": availableActions(element)]
    if let frame = frame(element) {
        entry["frame"] = ["x": frame.minX - origin.x, "y": frame.minY - origin.y, "width": frame.width, "height": frame.height]
    }
    if let value = attribute(element, kAXValueAttribute) as? String {
        entry["value"] = String(value.prefix(400))
    }
    rows.append(entry)
    if elements.count < 250, let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
        for child in children.prefix(250) {
            try await index(child, origin: origin, level: level + 1, elements: &elements, rows: &rows, check: check)
            if elements.count >= 250 { break }
        }
    }
}

private func scalar(_ value: Any?) -> CGFloat? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite else { return nil }
    return CGFloat(number.doubleValue)
}

private func text(_ payload: Any) -> [String: Any] {
    let data = try! JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
    return ["type": "text", "text": String(decoding: data, as: UTF8.self)]
}

@_cdecl("hl_app_computer")
func appComputer(_ input: UnsafePointer<CChar>, _ deadlineMs: UInt64, _ generation: UInt64) -> UnsafeMutablePointer<CChar>? {
    let nowMs = UInt64(Date().timeIntervalSince1970 * 1_000)
    guard deadlineMs > nowMs, deadlineMs - nowMs <= 60_000 else { return nil }
    let deadline = DispatchTime.now() + .milliseconds(Int(deadlineMs - nowMs))
    let data = Data(String(cString: input).utf8)
    let box = ReplyBox()
    Task { @MainActor in
        guard let request = ComputerRequest(data: data, deadline: deadline, generation: generation) else {
            box.finish(refused("invalid_request", "Malformed computer call"))
            return
        }
        let reply = await ComputerUse.shared.run(request)
        box.finish(reply)
    }
    guard let data = box.wait(until: deadline), let reply = String(data: data, encoding: .utf8) else { return nil }
    return strdup(reply)
}
