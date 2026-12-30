import Foundation

public struct SSEMessage: Sendable, Equatable {
    public let event: String?
    public let data: String

    public init(event: String?, data: String) {
        self.event = event
        self.data = data
    }
}

/// Incremental SSE line parser supporting `event:`, multi-line `data:`, and `: keepalive` comments.
public struct SSEParser: Sendable {
    private var currentEvent: String?
    private var dataLines: [String] = []

    public init() {}

    public mutating func feed(line rawLine: String) -> SSEMessage? {
        let line = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : rawLine
        if line.isEmpty {
            guard !dataLines.isEmpty else {
                currentEvent = nil
                return nil
            }
            let message = SSEMessage(
                event: currentEvent,
                data: dataLines.joined(separator: "\n")
            )
            currentEvent = nil
            dataLines.removeAll(keepingCapacity: true)
            return message
        }
        if line.hasPrefix(":") {
            return nil
        }
        if line.hasPrefix("event:") {
            currentEvent = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("data:") {
            var value = String(line.dropFirst(5))
            if value.hasPrefix(" ") {
                value.removeFirst()
            }
            dataLines.append(value)
        }
        return nil
    }
}
