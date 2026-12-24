import Combine
import Foundation

/// Patient ↔ doctor messages over the communication service (history and HTTP send; no socket stream).
struct CareContact: Identifiable, Equatable, Hashable {
    let id: String
    let name: String?
}

struct CareMessage: Identifiable, Equatable {
    let id: Int
    let fromMe: Bool
    let text: String
    let time: Date?
}

enum CareMessageDecoder {
    static let maxTextLength = 4000
    static func validRecipient(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9._-]{1,128}$", options: .regularExpression) != nil
    }
    static func contacts(_ data: Data, identity: Identity, appointments: MobileContract.AppointmentContract,
                         fields: CounterpartFields, maxItems: Int) throws -> [CareContact] {
        let source = try JSONSerialization.jsonObject(with: data)
        let envelope = source as? [String: Any]
        guard let subjectKey = appointments.query[identity.role.rawValue],
              let rows = source as? [[String: Any]] ?? appointments.listKeys.lazy.compactMap({ envelope?[$0] as? [[String: Any]] }).first
        else { throw MobileFailure.response }
        guard rows.allSatisfy({ $0[subjectKey] as? String == identity.subject }) else { throw MobileFailure.response }
        var contacts: [CareContact] = []
        for row in rows.prefix(maxItems) {
            guard let id = row[fields.id] as? String, validRecipient(id), id != identity.subject else { continue }
            if contacts.contains(where: { $0.id == id }) { continue }
            contacts.append(CareContact(id: id, name: WorkspaceValue.text(row[fields.name])))
        }
        return contacts
    }
    /// Messages between this account and the selected contact. A row naming anyone else rejects the whole response;
    /// a row without both ids is skipped.
    static func history(_ data: Data, identity: Identity, contact: CareContact, maxItems: Int) throws -> [CareMessage] {
        let source = try JSONSerialization.jsonObject(with: data)
        guard let rows = source as? [[String: Any]] ?? (source as? [String: Any])?["messages"] as? [[String: Any]] else {
            throw MobileFailure.response
        }
        let pair: Set<String> = [identity.subject, contact.id]
        for row in rows {
            if let sender = row["senderId"] as? String, !pair.contains(sender) { throw MobileFailure.response }
            if let recipient = row["recipientId"] as? String, !pair.contains(recipient) { throw MobileFailure.response }
        }
        var messages: [CareMessage] = []
        for (offset, row) in rows.suffix(maxItems).enumerated() {
            guard let sender = row["senderId"] as? String, let recipient = row["recipientId"] as? String,
                  recipient != sender else { continue }
            let payload = ((row["resource"] as? [String: Any])?["payload"] as? [[String: Any]])?.first?["contentString"]
            guard let text = WorkspaceValue.text(row["text"]) ?? WorkspaceValue.text(payload) else { continue }
            let stamp = WorkspaceValue.text(row["timestamp"])
            messages.append(CareMessage(id: offset, fromMe: sender == identity.subject,
                                        text: String(text.prefix(maxTextLength)), time: WorkspaceValue.date(stamp)))
        }
        return messages
    }
}

@MainActor protocol CareMessageService {
    func contacts(identity: Identity) async throws -> [CareContact]
    func history(identity: Identity, contact: CareContact) async throws -> [CareMessage]
    func send(identity: Identity, contact: CareContact, text: String, messageId: String) async throws
}

@MainActor final class CareMessagesAPI: CareMessageService {
    private let transport: NativeAPI
    private let contract: MessagesContract
    private let appointments: MobileContract.AppointmentContract
    private let maxItems: Int
    private let fetch: () async throws -> SessionAccess
    init(transport: NativeAPI, contract: MessagesContract, appointments: MobileContract.AppointmentContract,
         maxItems: Int, fetch: @escaping () async throws -> SessionAccess) {
        self.transport = transport; self.contract = contract; self.appointments = appointments
        self.maxItems = maxItems; self.fetch = fetch
    }
    private func access(_ identity: Identity) async throws -> SessionAccess {
        guard identity.expiresAt > Date(), contract.counterparts[identity.role.rawValue] != nil else { throw MobileFailure.forbidden }
        let result = try await fetch()
        try Task.checkCancellation()
        guard result.identity.subject == identity.subject, result.identity.role == identity.role else { throw MobileFailure.session }
        return result
    }
    func contacts(identity: Identity) async throws -> [CareContact] {
        guard let fields = contract.counterparts[identity.role.rawValue],
              let subjectKey = appointments.query[identity.role.rawValue] else { throw MobileFailure.forbidden }
        let session = try await access(identity)
        let data = try await transport.request(access: session, service: appointments.service, path: appointments.path,
                                               query: [subjectKey: identity.subject])
        try Task.checkCancellation()
        return try CareMessageDecoder.contacts(data, identity: identity, appointments: appointments, fields: fields, maxItems: maxItems)
    }
    func history(identity: Identity, contact: CareContact) async throws -> [CareMessage] {
        guard CareMessageDecoder.validRecipient(contact.id) else { throw MobileFailure.forbidden }
        let session = try await access(identity)
        let data = try await transport.request(access: session, service: contract.service, path: contract.historyPath,
                                               query: [contract.recipientQuery: contact.id])
        try Task.checkCancellation()
        return try CareMessageDecoder.history(data, identity: identity, contact: contact, maxItems: maxItems)
    }
    func send(identity: Identity, contact: CareContact, text: String, messageId: String) async throws {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard CareMessageDecoder.validRecipient(contact.id), !message.isEmpty,
              message.utf16.count <= contract.maxMessageLength else { throw MobileFailure.forbidden }
        let session = try await access(identity)
        var body: [String: Any] = [:]
        for (key, value) in contract.sendConstants { body[key] = value }
        body[contract.recipientField] = contact.id
        body[contract.textField] = message
        body[contract.idField] = messageId
        _ = try await transport.request(access: session, service: contract.service, path: contract.sendPath, body: body, method: .post)
        try Task.checkCancellation()
    }
}

enum CareMessagesStep: Equatable { case idle, loading, loaded, failed, denied, sending, sent, unconfirmed, tooLong, suspended }

@MainActor final class CareMessages: ObservableObject {
    @Published private(set) var contacts: [CareContact] = []
    @Published private(set) var selected: CareContact?
    @Published private(set) var history: [CareMessage] = []
    @Published private(set) var step: CareMessagesStep = .idle
    /// Set when a send was cut off (backgrounding, sign-out, expiry) before the server answered. Only the
    /// account and contact ids are kept, never the text, so the same person is told to check before sending again.
    @Published private(set) var interrupted = false
    private var interruptedSend: (subject: String, contact: String)?
    /// The last message without a success answer: sending the same text again repeats its id. Dropped on close.
    /// `shown` counts own messages with that text already on screen when it was sent.
    private var pendingSend: (contact: String, text: String, messageId: String, shown: Int)?
    private let service: CareMessageService?
    let maxMessageLength: Int
    private var identity: Identity?
    private var generation = 0
    private(set) var operation: Task<Void, Never>?
    var unauthorized: (@MainActor () -> Void)?
    init(service: CareMessageService?, maxMessageLength: Int) {
        self.service = service; self.maxMessageLength = maxMessageLength
    }
    var busy: Bool { step == .loading || step == .sending }

    func open(_ value: Identity) {
        close()
        identity = value
        if interruptedSend?.subject != value.subject { interruptedSend = nil }
        interrupted = interruptedSend != nil
    }
    func close() {
        if step == .sending, let subject = identity?.subject, let contact = selected?.id {
            interruptedSend = (subject: subject, contact: contact)
        }
        generation += 1; operation?.cancel(); operation = nil; pendingSend = nil
        identity = nil; contacts = []; selected = nil; history = []; step = .idle; interrupted = false
    }
    /// Signing out clears everything, including the note about an interrupted send.
    func forget() { close(); interruptedSend = nil }
    func loadContacts() {
        guard let identity, let service, !busy else { return }
        selected = nil; history = []
        run(.loading) { [weak self] in
            let contacts = try await service.contacts(identity: identity)
            try Task.checkCancellation()
            self?.contacts = contacts
            self?.step = .loaded
        }
    }
    func select(_ contact: CareContact?) {
        // Leaving during a send would drop an uncertain outcome; the view disables Back while sending.
        guard step != .sending, !busy || contact == nil else { return }
        generation += 1; operation?.cancel(); operation = nil
        selected = contact; history = []; step = .idle
        if contact != nil { refresh() }
    }
    func refresh() {
        guard let identity, let service, let contact = selected, !busy else { return }
        run(.loading) { [weak self] in
            let messages = try await service.history(identity: identity, contact: contact)
            try Task.checkCancellation()
            guard self?.selected == contact else { return }
            self?.history = messages
            self?.forgetStored(contact)
            self?.step = .loaded
            self?.acknowledgeInterruption(contact)
        }
    }
    private func shown(_ text: String) -> Int { history.filter { $0.fromMe && $0.text == text }.count }
    /// The conversation now shows the message, so it was stored: the same text sent later is a new message.
    private func forgetStored(_ contact: CareContact) {
        guard let pending = pendingSend, pending.contact == contact.id, shown(pending.text) > pending.shown else { return }
        pendingSend = nil
    }
    /// A fresh history with that contact shows whether the cut-off message arrived, so the note can go.
    private func acknowledgeInterruption(_ contact: CareContact) {
        guard interruptedSend?.contact == contact.id else { return }
        interrupted = false; interruptedSend = nil
    }
    /// A send that fails is never retried automatically: the server may have accepted it.
    @discardableResult func send(_ text: String) -> Bool {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let identity, let service, let contact = selected, !busy, !message.isEmpty else { return false }
        // UTF-16 code units, the same unit the assistant and web clients count (JavaScript string length).
        guard message.utf16.count <= maxMessageLength else { step = .tooLong; return false }
        let messageId: String
        if let pending = pendingSend, pending.contact == contact.id, pending.text == message { messageId = pending.messageId }
        else {
            messageId = UUID().uuidString.lowercased()
            pendingSend = (contact: contact.id, text: message, messageId: messageId, shown: shown(message))
        }
        run(.sending, failure: .unconfirmed) { [weak self] in
            try await service.send(identity: identity, contact: contact, text: message, messageId: messageId)
            try Task.checkCancellation()
            self?.pendingSend = nil
            // The server accepted it: an interruption from here on must not report an unconfirmed send.
            self?.step = .loading
            let messages = try? await service.history(identity: identity, contact: contact)
            try Task.checkCancellation()
            guard self?.selected == contact else { return }
            if let messages { self?.history = messages }
            self?.step = .sent
            if messages != nil { self?.acknowledgeInterruption(contact) }
        }
        return true
    }
    private func run(_ busyStep: CareMessagesStep, failure: CareMessagesStep = .failed,
                     block: @escaping @MainActor () async throws -> Void) {
        operation?.cancel()
        generation += 1
        let current = generation
        step = busyStep
        operation = Task { [weak self] in
            do { try await block() }
            catch is CancellationError { return }
            catch {
                guard let self, current == generation, !Task.isCancelled else { return }
                if error.endsSession { step = failure; unauthorized?(); return }
                if (error as? HTTPFailure)?.code == ServerCode.accountSuspended { step = .suspended; return }
                switch (error as? HTTPFailure)?.status {
                case .some(403): step = .denied
                default: step = failure
                }
            }
        }
    }
}
