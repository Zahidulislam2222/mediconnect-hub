import Foundation

// Role workspace contract shared with Android: native/shared/mobile-workspace.json.
enum SectionKind: String, Decodable {
    case appointments, messages, settings, assistant, knowledge, website, list, summary, search
}

struct SectionRequest: Decodable {
    let service: String
    let method: String
    let path: String
    let query: [String: String]?
    let body: [String: String]?
}

struct SectionItems: Decodable {
    let listKeys: [String]
    let id: [String]
    let title: [String]
    let detail: [String]
    let date: [String]
    let status: [String]
    let owner: String?
}

struct SummaryField: Decodable, Hashable {
    let key: String
    let path: String
}

struct SectionSearch: Decodable {
    let queryKey: String
    let minLength: Int
    let maxLength: Int
}

struct SectionPagination: Decodable {
    let cursorKey: String
    let queryKey: String
}

struct WorkspaceSection: Decodable, Identifiable {
    let id: String
    let route: String
    let kind: SectionKind
    let reason: String?
    let request: SectionRequest?
    let items: SectionItems?
    let summary: [SummaryField]?
    let search: SectionSearch?
    let pagination: SectionPagination?
    let rootKeys: [String]?
    /// Root key that is false when the server could not read everything this section asks for.
    let completeKey: String?
    let owner: String?
}

struct AssistantContract: Decodable {
    let service: String
    let path: String
    let maxMessageLength: Int
    let maxTranscript: Int
}

struct CounterpartFields: Decodable {
    let id: String
    let name: String
}

struct MessagesContract: Decodable {
    let service: String
    let historyPath: String
    let recipientQuery: String
    let sendPath: String
    let sendConstants: [String: String]
    let recipientField: String
    let textField: String
    /// Id chosen by the app; the server stores a repeated id only once, so an unconfirmed message can be sent again.
    let idField: String
    let maxMessageLength: Int
    let counterparts: [String: CounterpartFields]
}

struct WorkspaceContract {
    static let roles: [Role] = [.patient, .doctor, .staff, .admin]
    let maxItems: Int
    let placeholder: String
    let privacy: PrivacyContract
    let assistant: AssistantContract
    let messages: MessagesContract
    let sections: [String: WorkspaceSection]
    private let order: [Role: [String]]

    init(data: Data, services: Set<String>) throws {
        struct Document: Decodable {
            let maxItems: Int
            let subjectPlaceholder: String
            let privacy: PrivacyContract
            let assistant: AssistantContract
            let messages: MessagesContract
            let roles: [String: [String]]
            let sections: [WorkspaceSection]
        }
        let document = try JSONDecoder().decode(Document.self, from: data)
        maxItems = document.maxItems
        placeholder = document.subjectPlaceholder
        privacy = document.privacy
        assistant = document.assistant
        messages = document.messages
        guard (1...1000).contains(maxItems), placeholder.count >= 3,
              placeholder.range(of: "^\\{[a-z]+\\}$", options: .regularExpression) != nil,
              Set(document.sections.map(\.id)).count == document.sections.count else { throw MobileFailure.configuration }
        var sections: [String: WorkspaceSection] = [:]
        for section in document.sections { sections[section.id] = section }
        self.sections = sections
        var order: [Role: [String]] = [:]
        for (key, ids) in document.roles {
            guard let role = Role(rawValue: key), Set(ids).count == ids.count,
                  ids.allSatisfy({ sections[$0] != nil }) else { throw MobileFailure.configuration }
            order[role] = ids
        }
        guard Set(order.keys) == Set(Self.roles) else { throw MobileFailure.configuration }
        self.order = order
        try validatePrivacy(services)
        try validateConversations(services)
        for section in document.sections { try validate(section, services: services) }
    }

    func sections(for role: Role) -> [WorkspaceSection] { (order[role] ?? []).compactMap { sections[$0] } }
    func allows(_ id: String, for role: Role) -> Bool { order[role]?.contains(id) == true }

    /// Substitutes the authenticated subject only where the contract places the configured placeholder.
    func resolve(_ value: String, subject: String) -> String {
        value.replacingOccurrences(of: placeholder, with: subject)
    }

    static func safePath(_ value: String) -> Bool {
        value.range(of: "^/[A-Za-z0-9/_.-]+$", options: .regularExpression) != nil && !value.contains("//") &&
            !value.hasSuffix("/") && !value.split(separator: "/").contains("..")
    }
    static func safeName(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z_][A-Za-z0-9_]{0,63}$", options: .regularExpression) != nil
    }
    static func safeField(_ value: String) -> Bool {
        value.split(separator: ".", omittingEmptySubsequences: false).allSatisfy { safeName(String($0)) }
    }
    private func safeTemplate(_ value: String) -> Bool {
        value == placeholder || value.range(of: "^[A-Za-z0-9_.-]{1,64}$", options: .regularExpression) != nil
    }

    private func validatePrivacy(_ services: Set<String>) throws {
        guard services.contains(privacy.service), Self.safePath(privacy.exportPath), Self.safePath(privacy.erasurePath),
              privacy.maxExportBytes > 0, privacy.maxExportBytes <= NativeAPI.maxRaisedResponseBytes,
              Self.safeName(privacy.ownerCollection), Self.safeName(privacy.subjectField),
              privacy.exportFileName.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil else {
            throw MobileFailure.configuration
        }
    }
    private func validateConversations(_ services: Set<String>) throws {
        let sendFields: Set<String> = [messages.recipientField, messages.textField, messages.idField]
        guard services.contains(assistant.service), Self.safePath(assistant.path),
              (1...4000).contains(assistant.maxMessageLength), (2...200).contains(assistant.maxTranscript),
              services.contains(messages.service), Self.safePath(messages.historyPath), Self.safePath(messages.sendPath),
              Self.safeName(messages.recipientQuery), Self.safeName(messages.recipientField), Self.safeName(messages.textField),
              Self.safeName(messages.idField), sendFields.count == 3,
              messages.sendConstants.allSatisfy({ Self.safeName($0.key) && !sendFields.contains($0.key) &&
                  $0.value.range(of: "^[A-Za-z0-9_.-]{1,64}$", options: .regularExpression) != nil }),
              (1...10000).contains(messages.maxMessageLength),
              Set(messages.counterparts.keys) == [Role.patient.rawValue, Role.doctor.rawValue],
              messages.counterparts.values.allSatisfy({ Self.safeName($0.id) && Self.safeName($0.name) }) else {
            throw MobileFailure.configuration
        }
    }
    private func validate(_ section: WorkspaceSection, services: Set<String>) throws {
        guard section.id.range(of: "^[a-z][a-z0-9-]{0,63}$", options: .regularExpression) != nil,
              section.route.isEmpty || Self.safePath(section.route) else { throw MobileFailure.configuration }
        if let reason = section.reason, !Self.safeName(reason) { throw MobileFailure.configuration }
        switch section.kind {
        case .website:
            guard section.reason != nil, section.request == nil else { throw MobileFailure.configuration }
        case .list, .search, .summary:
            guard let request = section.request, services.contains(request.service),
                  Self.safePath(resolve(request.path, subject: "subject")),
                  (request.query ?? [:]).allSatisfy({ Self.safeName($0.key) && safeTemplate($0.value) }),
                  (request.body ?? [:]).allSatisfy({ Self.safeName($0.key) && safeTemplate($0.value) }) else {
                throw MobileFailure.configuration
            }
            switch request.method {
            case "GET": guard request.body == nil else { throw MobileFailure.configuration }
            case "POST": guard request.body?.isEmpty == false else { throw MobileFailure.configuration }
            default: throw MobileFailure.configuration
            }
            if let items = section.items {
                let fields = items.listKeys + items.id + items.title + items.detail + items.date + items.status
                // The row owner is read as a top-level key, so it must be a plain name, not a dotted path.
                guard fields.allSatisfy(Self.safeField), !items.title.isEmpty,
                      items.owner.map(Self.safeName) ?? true else { throw MobileFailure.configuration }
            }
            if let summary = section.summary {
                guard !summary.isEmpty, Set(summary.map(\.key)).count == summary.count,
                      summary.allSatisfy({ Self.safeName($0.key) && Self.safeField($0.path) }) else { throw MobileFailure.configuration }
            }
            if let owner = section.owner, !Self.safeName(owner) { throw MobileFailure.configuration }
            if let key = section.completeKey {
                guard section.items != nil, Self.safeField(key) else { throw MobileFailure.configuration }
            }
            if let keys = section.rootKeys, !keys.allSatisfy(Self.safeName) { throw MobileFailure.configuration }
            if let pagination = section.pagination {
                guard section.items != nil, Self.safeField(pagination.cursorKey), Self.safeName(pagination.queryKey) else {
                    throw MobileFailure.configuration
                }
            }
            switch section.kind {
            case .summary: guard section.summary != nil, section.items == nil, section.search == nil else { throw MobileFailure.configuration }
            case .search:
                guard section.items != nil, let search = section.search, Self.safeName(search.queryKey),
                      search.minLength >= 1, search.maxLength >= search.minLength, search.maxLength <= 200,
                      request.query?[search.queryKey] == nil else { throw MobileFailure.configuration }
            default: guard section.items != nil, section.search == nil else { throw MobileFailure.configuration }
            }
        case .appointments, .messages, .settings, .assistant, .knowledge:
            guard section.request == nil, section.items == nil, section.summary == nil else { throw MobileFailure.configuration }
        }
    }
}

/// Shared workspace copy. Every key the views use is declared below and checked at load time.
enum WorkspaceUIText: String, CaseIterable {
    case sections, loading, empty, failed, denied, retry, loadMore, search, searchHint, websiteOnly, readOnly, unknown, yes, no, close
    case moreFailed, truncated, incomplete
}
enum PrivacyText: String, CaseIterable {
    case title, exportBody, export, exporting, exported, save, saved, saveFailed, discard, exportFailed, rateLimited, denied
    case erasureBody, erase, confirmTitle, confirmBody, confirm, keep, erasing, reviewRequired, inProgress, requestChanged
    case interrupted, closing
    case retryRequired, erased, erasureFailed
}
enum AssistantText: String, CaseIterable {
    case title, disclosure, human, start, placeholder, send, stop, restart, you, assistant, thinking, tooLong, limit
    case rejected, failed, stopped, remaining, denied
}
enum MessageText: String, CaseIterable {
    case title, contacts, noContacts, history, noHistory, placeholder, send, sending, sent, unconfirmed, tooLong, refresh, back, suspended
}

struct WorkspaceCopy {
    private let groups: [String: [String: String]]
    init(data: Data) throws {
        guard let raw = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw MobileFailure.configuration }
        var groups: [String: [String: String]] = [:]
        for (key, value) in raw {
            guard let group = value as? [String: String], !group.isEmpty,
                  group.values.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else {
                throw MobileFailure.configuration
            }
            groups[key] = group
        }
        let required: [String: [String]] = [
            "ui": WorkspaceUIText.allCases.map(\.rawValue), "privacy": PrivacyText.allCases.map(\.rawValue),
            "assistant": AssistantText.allCases.map(\.rawValue), "messages": MessageText.allCases.map(\.rawValue),
        ]
        for (group, keys) in required {
            guard let values = groups[group], keys.allSatisfy({ values[$0] != nil }) else { throw MobileFailure.configuration }
        }
        guard groups["sections"] != nil, groups["reasons"] != nil, groups["summary"] != nil else { throw MobileFailure.configuration }
        self.groups = groups
    }
    private func value(_ group: String, _ key: String) -> String { groups[group]?[key] ?? key }
    func ui(_ key: WorkspaceUIText) -> String { value("ui", key.rawValue) }
    func privacy(_ key: PrivacyText) -> String { value("privacy", key.rawValue) }
    func assistant(_ key: AssistantText) -> String { value("assistant", key.rawValue) }
    func messages(_ key: MessageText) -> String { value("messages", key.rawValue) }
    func section(_ id: String) -> String { value("sections", id) }
    func reason(_ key: String) -> String { value("reasons", key) }
    func summary(_ key: String) -> String { value("summary", key) }
    /// Fills `{name}` placeholders from configuration so copy never repeats a contract limit.
    static func fill(_ text: String, _ values: [String: Int]) -> String {
        values.reduce(text) { $0.replacingOccurrences(of: "{" + $1.key + "}", with: String($1.value)) }
    }
    /// True when every section, reason and summary key in the contract has copy.
    func covers(_ contract: WorkspaceContract) -> Bool {
        contract.sections.values.allSatisfy { section in
            groups["sections"]?[section.id] != nil &&
                (section.reason.map { groups["reasons"]?[$0] != nil } ?? true) &&
                (section.summary ?? []).allSatisfy { groups["summary"]?[$0.key] != nil }
        }
    }
}
