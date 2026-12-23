#if DEBUG
import Foundation
import SwiftUI

// Synthetic services for simulator UI tests. Payloads are built from the shared contract and decoded by the
// production decoders, so a contract field the decoder cannot read fails the UI test.
@MainActor private final class SyntheticWorkspaceRecords: WorkspaceRecordService {
    func load(section: WorkspaceSection, identity: Identity, cursor: String?, search: String?, offset: Int) async throws -> WorkspacePage {
        let data = try JSONSerialization.data(withJSONObject: Self.payload(section, subject: identity.subject, search: search))
        return try WorkspaceRecordDecoder.decode(data, section: section, identity: identity, maxItems: 50, offset: offset)
    }
    private static func nest(_ path: String, _ value: Any, into object: inout [String: Any]) {
        let parts = path.split(separator: ".").map(String.init)
        guard let head = parts.first else { return }
        if parts.count == 1 {
            if object[head] == nil { object[head] = value }
            return
        }
        var inner = object[head] as? [String: Any] ?? [:]
        nest(parts.dropFirst().joined(separator: "."), value, into: &inner)
        object[head] = inner
    }
    static func payload(_ section: WorkspaceSection, subject: String, search: String?) -> Any {
        var object: [String: Any] = [:]
        for field in section.summary ?? [] { nest(field.path, 7, into: &object) }
        if let owner = section.owner { object[owner] = subject }
        guard let items = section.items else { return object }
        var row: [String: Any] = [:]
        if let owner = items.owner { row[owner] = subject }
        // Title before id: when both use one field (for example `name`), the readable title wins.
        if let field = items.title.first { nest(field, "Synthetic " + section.id, into: &row) }
        if let field = items.id.first { nest(field, "fixture-1", into: &row) }
        if let field = items.detail.first { nest(field, "Synthetic detail", into: &row) }
        if let field = items.date.first { nest(field, "2026-12-05T10:00:00Z", into: &row) }
        if let field = items.status.first { nest(field, "SYNTHETIC", into: &row) }
        let rows: [[String: Any]] = section.search != nil && (search ?? "").isEmpty ? [] : [row]
        guard let key = items.listKeys.first else { return rows }
        object[key] = rows
        return object
    }
}

@MainActor private final class SyntheticPrivacy: PatientPrivacyService {
    func export(identity: Identity) async throws -> Data {
        Data(#"{"resourceType":"Bundle","type":"collection","entry":[]}"#.utf8)
    }
    func requestErasure(identity: Identity) async throws -> ErasureResult { .reviewRequired }
}

@MainActor private final class SyntheticAssistant: AssistantService {
    func send(identity: Identity, message: String?, sessionId: String?) async throws -> AssistantReply {
        let text = message == nil ? "Synthetic greeting" : "Synthetic assistant reply"
        let data = Data(("{\"sessionId\":\"fixture-session-1\",\"message\":\"" + text + "\",\"remaining\":4}").utf8)
        return try AssistantDecoder.decode(data)
    }
}

@MainActor private final class SyntheticMessages: CareMessageService {
    private var sent: [String] = []
    private let contact = CareContact(id: "fixture-contact", name: "Synthetic Clinician")
    func contacts(identity: Identity) async throws -> [CareContact] { [contact] }
    func history(identity: Identity, contact: CareContact) async throws -> [CareMessage] {
        var rows: [[String: Any]] = [["senderId": contact.id, "recipientId": identity.subject, "text": "Synthetic hello",
                                      "timestamp": "2026-12-05T09:00:00Z"]]
        rows += sent.map { text -> [String: Any] in
            ["senderId": identity.subject, "recipientId": contact.id, "text": text, "timestamp": "2026-12-05T09:05:00Z"]
        }
        let data = try JSONSerialization.data(withJSONObject: rows)
        return try CareMessageDecoder.history(data, identity: identity, contact: contact, maxItems: 50)
    }
    func send(identity: Identity, contact: CareContact, text: String, messageId: String) async throws { sent.append(text) }
}

@MainActor struct WorkspaceUITestFixture: View {
    @StateObject private var records: WorkspaceRecordStore
    @StateObject private var privacy: PatientPrivacy
    @StateObject private var assistant: AssistantChat
    @StateObject private var messages: CareMessages
    @Environment(\.scenePhase) private var phase
    let content: MobileContent
    let contract: WorkspaceContract
    let copy: WorkspaceCopy
    let identity: Identity
    private let journey = try? NativeJourney(data: BundledAssets.data("journey"))

    private init(content: MobileContent, contract: WorkspaceContract, copy: WorkspaceCopy, identity: Identity) {
        self.content = content; self.contract = contract; self.copy = copy; self.identity = identity
        _records = StateObject(wrappedValue: WorkspaceRecordStore(service: SyntheticWorkspaceRecords(), maxItems: contract.maxItems))
        _privacy = StateObject(wrappedValue: PatientPrivacy(service: SyntheticPrivacy()))
        _assistant = StateObject(wrappedValue: AssistantChat(service: SyntheticAssistant(),
            maxMessageLength: contract.assistant.maxMessageLength, maxTranscript: contract.assistant.maxTranscript))
        _messages = StateObject(wrappedValue: CareMessages(service: SyntheticMessages(),
            maxMessageLength: contract.messages.maxMessageLength))
    }
    static func requested() -> Bool {
        guard ProcessInfo.processInfo.arguments.contains(NativeUITestProtocol.workspace),
              let data = try? BundledAssets.data("mobile-config"),
              let config = try? JSONDecoder().decode(ConfigurationDocument.self, from: data), !config.regions.isEmpty else { return false }
        return config.regions.values.allSatisfy {
            $0.awsRegion.isEmpty && $0.userPoolId.isEmpty && $0.clientId.isEmpty && $0.issuer.isEmpty && $0.services.values.allSatisfy(\.isEmpty)
        }
    }
    static func make(content: MobileContent) -> WorkspaceUITestFixture? {
        guard let data = try? BundledAssets.data("mobile-config"),
              let config = try? JSONDecoder().decode(ConfigurationDocument.self, from: data),
              let contract = try? WorkspaceContract(data: BundledAssets.data("mobile-workspace"),
                                                    services: Set(config.regions.values.flatMap { $0.services.keys })),
              let copy = try? WorkspaceCopy(data: BundledAssets.data("mobile-workspace-content")) else { return nil }
        let argument = ProcessInfo.processInfo.arguments.first { $0.hasPrefix(NativeUITestProtocol.workspaceRolePrefix) }
        let role = argument.flatMap { Role(rawValue: String($0.dropFirst(NativeUITestProtocol.workspaceRolePrefix.count))) } ?? .patient
        let identity = Identity(subject: "test-" + role.rawValue, role: role, expiresAt: Date().addingTimeInterval(3600))
        return WorkspaceUITestFixture(content: content, contract: contract, copy: copy, identity: identity)
    }
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(content.label("roles", identity.role.rawValue)).font(.title2)
                    RoleWorkspaceLinks(identity: identity, contract: contract, copy: copy, content: content, records: records,
                                       privacy: privacy, assistant: assistant, messages: messages, journey: journey, signOut: {})
                }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .onAppear(perform: open)
        .onChange(of: phase) { value in
            if value == .active { open() } else { close() }
        }
    }
    private func open() {
        records.open(identity); privacy.open(identity); assistant.open(identity); messages.open(identity)
    }
    private func close() { records.close(); privacy.close(); assistant.close(); messages.close() }
}
#endif
