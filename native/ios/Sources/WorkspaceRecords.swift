import Combine
import Foundation

enum WorkspaceDisplay: Equatable {
    case text(String)
    case flag(Bool)
}

struct WorkspaceRecord: Identifiable, Equatable {
    let id: String
    let title: String?
    let detail: String?
    let date: Date?
    let dateText: String?
    let status: String?
}

struct WorkspaceSummaryValue: Identifiable, Equatable {
    let id: String
    let value: WorkspaceDisplay?
}

struct WorkspacePage: Equatable {
    var records: [WorkspaceRecord] = []
    var summary: [WorkspaceSummaryValue] = []
    var cursor: String?
    /// The server returned more rows than the display cap; paging stops so no row is silently skipped.
    var truncated = false
    /// The server itself says it could not read everything.
    var incomplete = false
}

enum WorkspaceValue {
    static let maxTextLength = 500
    static let maxCursorLength = 2048

    static func lookup(_ object: [String: Any]?, _ path: String) -> Any? {
        var current: Any? = object
        for part in path.split(separator: ".") {
            guard let dictionary = current as? [String: Any] else { return nil }
            current = dictionary[String(part)]
        }
        return current
    }
    static func isFlag(_ number: NSNumber) -> Bool { CFGetTypeID(number) == CFBooleanGetTypeID() }
    static func display(_ value: Any?) -> WorkspaceDisplay? {
        if let number = value as? NSNumber {
            if isFlag(number) { return .flag(number.boolValue) }
            guard number.doubleValue.isFinite else { return nil }
            return .text(number.stringValue)
        }
        guard let string = value as? String else { return nil }
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : .text(String(trimmed.prefix(maxTextLength)))
    }
    static func text(_ value: Any?) -> String? {
        if case .text(let text) = display(value) { return text }
        return nil
    }
    static func first(_ row: [String: Any], _ paths: [String]) -> String? {
        paths.lazy.compactMap { text(lookup(row, $0)) }.first
    }
    static func date(_ text: String?) -> Date? {
        guard let text else { return nil }
        let plain = ISO8601DateFormatter()
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions.insert(.withFractionalSeconds)
        return plain.date(from: text) ?? fractional.date(from: text)
    }
    /// A cursor is either the server's opaque string or a key object re-encoded with sorted keys.
    static func cursor(_ value: Any?) -> String? {
        var encoded: String?
        if let string = value as? String {
            encoded = string.isEmpty ? nil : string
        } else if let object = value as? [String: Any], !object.isEmpty,
                  let data = try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys) {
            encoded = String(data: data, encoding: .utf8)
        }
        guard let encoded, encoded.count <= maxCursorLength else { return nil }
        return encoded
    }
}

extension Error {
    /// A rejected token (401) or a session that now belongs to a different account ends the signed-in session.
    var endsSession: Bool { (self as? HTTPFailure)?.status == 401 || (self as? MobileFailure) == .session }
}

enum WorkspaceRecordDecoder {
    /// `offset` numbers generated ids after rows already loaded, so later pages never reuse an earlier page's ids.
    static func decode(_ data: Data, section: WorkspaceSection, identity: Identity, maxItems: Int, offset: Int = 0) throws -> WorkspacePage {
        let source = try JSONSerialization.jsonObject(with: data)
        var object = source as? [String: Any]
        for key in section.rootKeys ?? [] {
            if let inner = object?[key] as? [String: Any] { object = inner; break }
        }
        // A section-level owner is mandatory: a summary that does not name this account is not shown.
        if let owner = section.owner {
            guard object?[owner] as? String == identity.subject else { throw MobileFailure.response }
        }
        if section.items == nil, object?["error"] != nil { throw MobileFailure.response }
        var page = WorkspacePage()
        if let items = section.items {
            let rows: [[String: Any]]
            if let array = source as? [[String: Any]] { rows = array }
            else if let found = items.listKeys.lazy.compactMap({ object?[$0] as? [[String: Any]] }).first { rows = found }
            else { throw MobileFailure.response }
            // Every row is checked before the display cap: a declared owner naming another account, or a
            // repeated declared id, means the response is not a trustworthy list of this person's records.
            var declaredIds = Set<String>()
            for row in rows {
                if let owner = items.owner, let value = row[owner] {
                    guard value as? String == identity.subject else { throw MobileFailure.response }
                }
                if let declared = WorkspaceValue.first(row, items.id) {
                    guard declaredIds.insert(declared).inserted else { throw MobileFailure.response }
                }
            }
            var ids = Set<String>()
            for (index, row) in rows.prefix(maxItems).enumerated() {
                let id = WorkspaceValue.first(row, items.id) ?? "\(section.id)-\(offset + index)"
                guard ids.insert(id).inserted else { throw MobileFailure.response }
                let dateText = WorkspaceValue.first(row, items.date)
                page.records.append(WorkspaceRecord(id: id, title: WorkspaceValue.first(row, items.title),
                                                    detail: WorkspaceValue.first(row, items.detail),
                                                    date: WorkspaceValue.date(dateText), dateText: dateText,
                                                    status: WorkspaceValue.first(row, items.status)))
            }
            page.truncated = rows.count > maxItems
            if let key = section.completeKey, let complete = WorkspaceValue.lookup(object, key) as? Bool { page.incomplete = !complete }
            if let pagination = section.pagination, !page.truncated {
                page.cursor = WorkspaceValue.cursor(WorkspaceValue.lookup(object, pagination.cursorKey))
            }
        } else if object == nil { throw MobileFailure.response }
        page.summary = (section.summary ?? []).map {
            WorkspaceSummaryValue(id: $0.key, value: WorkspaceValue.display(WorkspaceValue.lookup(object, $0.path)))
        }
        return page
    }
}

@MainActor protocol WorkspaceRecordService {
    func load(section: WorkspaceSection, identity: Identity, cursor: String?, search: String?, offset: Int) async throws -> WorkspacePage
}

@MainActor final class WorkspaceRecordsAPI: WorkspaceRecordService {
    private let transport: NativeAPI
    private let contract: WorkspaceContract
    private let fetch: () async throws -> SessionAccess
    init(transport: NativeAPI, contract: WorkspaceContract, fetch: @escaping () async throws -> SessionAccess) {
        self.transport = transport; self.contract = contract; self.fetch = fetch
    }
    func load(section: WorkspaceSection, identity: Identity, cursor: String?, search: String?, offset: Int) async throws -> WorkspacePage {
        guard let request = section.request, identity.expiresAt > Date(),
              contract.allows(section.id, for: identity.role) else { throw MobileFailure.forbidden }
        var query: [String: String] = [:]
        for (key, value) in request.query ?? [:] { query[key] = contract.resolve(value, subject: identity.subject) }
        if let cursor {
            guard let pagination = section.pagination, cursor.count <= WorkspaceValue.maxCursorLength else { throw MobileFailure.forbidden }
            query[pagination.queryKey] = cursor
        }
        if let rule = section.search {
            let term = (search ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard term.count >= rule.minLength, term.count <= rule.maxLength else { throw MobileFailure.forbidden }
            query[rule.queryKey] = term
        } else if search != nil { throw MobileFailure.forbidden }
        var body: [String: Any]?
        if let source = request.body {
            var resolved: [String: Any] = [:]
            for (key, value) in source { resolved[key] = contract.resolve(value, subject: identity.subject) }
            body = resolved
        }
        let access = try await fetch()
        try Task.checkCancellation()
        guard access.identity.subject == identity.subject, access.identity.role == identity.role else { throw MobileFailure.session }
        let data = try await transport.request(access: access, service: request.service,
                                               path: contract.resolve(request.path, subject: identity.subject),
                                               query: query, body: body, method: request.method == "POST" ? .post : .get)
        try Task.checkCancellation()
        return try WorkspaceRecordDecoder.decode(data, section: section, identity: identity, maxItems: contract.maxItems, offset: offset)
    }
}

enum SectionPhase: Equatable { case idle, loading, loaded, failed, denied }

struct SectionState: Equatable {
    var phase: SectionPhase = .idle
    var page = WorkspacePage()
    var loadingMore = false
    var moreFailed = false
    var search: String?
}

/// Holds every open section's records in memory only; `close()` runs on sign-out, expiry and backgrounding.
@MainActor final class WorkspaceRecordStore: ObservableObject {
    @Published private(set) var states: [String: SectionState] = [:]
    private let service: WorkspaceRecordService?
    /// Total rows kept for one section across every "Load more"; paging stops at the cap.
    let maxItems: Int
    private var identity: Identity?
    private var tasks: [String: Task<Void, Never>] = [:]
    private var generation = 0
    var unauthorized: (@MainActor () -> Void)?
    init(service: WorkspaceRecordService?, maxItems: Int) { self.service = service; self.maxItems = max(1, maxItems) }

    var available: Bool { service != nil }
    func open(_ value: Identity) { close(); identity = value }
    func close() {
        generation += 1
        for task in tasks.values { task.cancel() }
        tasks = [:]; states = [:]; identity = nil
    }
    func state(_ id: String) -> SectionState { states[id] ?? SectionState() }
    func task(_ id: String) -> Task<Void, Never>? { tasks[id] }

    func load(_ section: WorkspaceSection, more: Bool = false, search: String? = nil) {
        guard let identity, let service else { return }
        let current = state(section.id)
        guard current.phase != .loading, !current.loadingMore else { return }
        let cursor = more ? current.page.cursor : nil
        if more && cursor == nil { return }
        let term = more ? current.search : search
        let previous = more ? current.page.records : []
        let previousSummary = current.page.summary
        let currentGeneration = generation
        tasks[section.id]?.cancel()
        if more { var next = current; next.loadingMore = true; next.moreFailed = false; states[section.id] = next }
        else { states[section.id] = SectionState(phase: .loading, search: term) }
        tasks[section.id] = Task { [weak self] in
            do {
                let page = try await service.load(section: section, identity: identity, cursor: cursor, search: term,
                                                  offset: previous.count)
                try Task.checkCancellation()
                guard let self, generation == currentGeneration else { return }
                // A later page repeating an id already shown means the list is not trustworthy: fail, never merge.
                let shown = Set(previous.map(\.id))
                guard page.records.allSatisfy({ !shown.contains($0.id) }) else { throw MobileFailure.response }
                let room = max(0, maxItems - previous.count)
                let records = previous + page.records.prefix(room)
                let truncated = page.truncated || page.records.count > room || (records.count >= maxItems && page.cursor != nil)
                states[section.id] = SectionState(phase: .loaded,
                    page: WorkspacePage(records: records, summary: more ? previousSummary : page.summary,
                                        cursor: truncated ? nil : page.cursor, truncated: truncated,
                                        incomplete: page.incomplete || (more && current.page.incomplete)),
                    search: term)
            } catch is CancellationError { return }
            catch {
                guard let self, generation == currentGeneration, !Task.isCancelled else { return }
                let status = (error as? HTTPFailure)?.status
                if error.endsSession { unauthorized?(); return }
                if more, (error as? HTTPFailure)?.code == ServerCode.invalidCursor {
                    // The list changed under its cursor: the server asks for the first page again (a read, asked once).
                    states[section.id] = SectionState(search: term)
                    load(section, search: term)
                    return
                }
                if more, status != 403 {
                    // Keep what is already on screen; only the extra page failed.
                    var kept = current; kept.loadingMore = false; kept.moreFailed = true
                    states[section.id] = kept
                } else {
                    states[section.id] = SectionState(phase: status == 403 ? .denied : .failed, search: term)
                }
            }
        }
    }
}
