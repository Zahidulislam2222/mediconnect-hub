import Combine
import Foundation

/// Native parity with the website ChatWidget (communication-service `POST /chatbot/message`).
struct AssistantReply: Equatable {
    let sessionId: String
    let message: String
    let remaining: Int?
}

struct AssistantTurn: Identifiable, Equatable {
    let id: Int
    let fromPerson: Bool
    let text: String
}

enum AssistantDecoder {
    static let maxReplyLength = 8000
    static func decode(_ data: Data) throws -> AssistantReply {
        guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let session = value["sessionId"] as? String,
              session.range(of: "^[A-Za-z0-9_-]{8,128}$", options: .regularExpression) != nil,
              let message = value["message"] as? String,
              !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw MobileFailure.response }
        var remaining: Int?
        if let number = value["remaining"] as? NSNumber, !WorkspaceValue.isFlag(number),
           number.doubleValue.isFinite, number.doubleValue >= 0, number.doubleValue < 1_000_000 {
            remaining = number.intValue
        }
        return AssistantReply(sessionId: session, message: String(message.prefix(maxReplyLength)), remaining: remaining)
    }
}

@MainActor protocol AssistantService {
    func send(identity: Identity, message: String?, sessionId: String?) async throws -> AssistantReply
}

@MainActor final class AssistantAPI: AssistantService {
    private let transport: NativeAPI
    private let contract: AssistantContract
    private let fetch: () async throws -> SessionAccess
    init(transport: NativeAPI, contract: AssistantContract, fetch: @escaping () async throws -> SessionAccess) {
        self.transport = transport; self.contract = contract; self.fetch = fetch
    }
    func send(identity: Identity, message: String?, sessionId: String?) async throws -> AssistantReply {
        // The server measures JavaScript string length (UTF-16 code units), so the same unit is used here.
        guard identity.expiresAt > Date(), (message?.utf16.count ?? 0) <= contract.maxMessageLength else { throw MobileFailure.forbidden }
        var body: [String: Any] = ["message": message.map { $0 as Any } ?? NSNull()]
        if let sessionId { body["sessionId"] = sessionId }
        let access = try await fetch()
        try Task.checkCancellation()
        guard access.identity.subject == identity.subject, access.identity.role == identity.role else { throw MobileFailure.session }
        let data = try await transport.request(access: access, service: contract.service, path: contract.path, body: body, method: .post)
        try Task.checkCancellation()
        let reply = try AssistantDecoder.decode(data)
        if let sessionId, reply.sessionId != sessionId { throw MobileFailure.response }
        return reply
    }
}

enum AssistantStep: Equatable { case idle, sending, failed, limited, rejected, stopped, tooLong, denied }

/// Conversation state lives only in memory and is cleared on sign-out, expiry and backgrounding.
@MainActor final class AssistantChat: ObservableObject {
    @Published private(set) var turns: [AssistantTurn] = []
    @Published private(set) var step: AssistantStep = .idle
    @Published private(set) var remaining: Int?
    private let service: AssistantService?
    let maxMessageLength: Int
    private let maxTranscript: Int
    private var identity: Identity?
    private var sessionId: String?
    private var nextTurn = 0
    private var generation = 0
    private(set) var operation: Task<Void, Never>?
    var unauthorized: (@MainActor () -> Void)?
    init(service: AssistantService?, maxMessageLength: Int, maxTranscript: Int) {
        self.service = service; self.maxMessageLength = maxMessageLength; self.maxTranscript = max(2, maxTranscript)
    }
    var available: Bool { service != nil && identity != nil }
    var started: Bool { sessionId != nil || !turns.isEmpty }

    func open(_ value: Identity) { close(); identity = value }
    func close() { restart(); identity = nil }
    func restart() {
        generation += 1; operation?.cancel(); operation = nil
        turns = []; sessionId = nil; remaining = nil; step = .idle
    }
    func stop() {
        guard step == .sending else { return }
        generation += 1; operation?.cancel(); operation = nil; step = .stopped
    }
    func start() {
        guard identity != nil, !started, step != .sending else { return }
        exchange(nil)
    }
    /// Returns true when the message was accepted for sending, so the view may clear its field.
    @discardableResult func send(_ text: String) -> Bool {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard identity != nil, step != .sending, !message.isEmpty else { return false }
        guard message.utf16.count <= maxMessageLength else { step = .tooLong; return false }
        append(fromPerson: true, message)
        exchange(message)
        return true
    }
    private func append(fromPerson: Bool, _ text: String) {
        turns.append(AssistantTurn(id: nextTurn, fromPerson: fromPerson, text: text))
        nextTurn += 1
        if turns.count > maxTranscript { turns.removeFirst(turns.count - maxTranscript) }
    }
    private func exchange(_ message: String?) {
        guard let identity, let service else { return }
        operation?.cancel()
        generation += 1
        let current = generation
        let session = sessionId
        step = .sending
        operation = Task { [weak self] in
            do {
                let reply = try await service.send(identity: identity, message: message, sessionId: session)
                try Task.checkCancellation()
                guard let self, generation == current else { return }
                sessionId = reply.sessionId
                remaining = reply.remaining
                append(fromPerson: false, reply.message)
                step = .idle
            } catch is CancellationError { return }
            catch {
                guard let self, generation == current, !Task.isCancelled else { return }
                if error.endsSession { step = .failed; unauthorized?(); return }
                switch (error as? HTTPFailure)?.status {
                case .some(429): step = .limited; remaining = 0
                case .some(400): step = .rejected
                case .some(403): step = .denied
                default: step = .failed
                }
            }
        }
    }
}
