import Amplify
import CryptoKit
import Foundation
import XCTest
@testable import MediConnectApp

private final class WorkspaceStubProtocol: URLProtocol {
    struct Reply { let status: Int; let body: Data; let headers: [String: String] }
    private static let lock = NSLock()
    private static var captured: [URLRequest] = []
    private static var responder: (URLRequest) -> Reply = { _ in Reply(status: 200, body: Data("{}".utf8), headers: [:]) }
    static func respond(_ value: @escaping (URLRequest) -> Reply) { lock.lock(); responder = value; lock.unlock() }
    static func drain() -> [URLRequest] {
        lock.lock(); defer { lock.unlock() }
        let result = captured; captured = []; return result
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var copy = request
        if copy.httpBody == nil, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while true {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(contentsOf: buffer.prefix(count))
            }
            copy.httpBody = data
        }
        Self.lock.lock(); Self.captured.append(copy); let responder = Self.responder; Self.lock.unlock()
        let reply = responder(copy)
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: nil, headerFields: reply.headers) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: reply.body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private func stubQuery(_ request: URLRequest) -> [String: String] {
    var result: [String: String] = [:]
    guard let url = request.url else { return result }
    for item in URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [] { result[item.name] = item.value }
    return result
}
private func sha256Hex(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

@MainActor private final class WorkspaceSessionStub: WorkspaceSession, WorkspaceAppointments, ExplicitSignInLatch {
    var required = true
    let identity = Identity(subject: "test-patient", role: .patient, expiresAt: Date().addingTimeInterval(3600))
    func signIn(email: String, password: String) async throws -> AuthSignInResult { AuthSignInResult(nextStep: .done) }
    func confirm(code: String) async throws -> AuthSignInResult { AuthSignInResult(nextStep: .done) }
    func fetch() async throws -> SessionAccess { SessionAccess(identity: identity, token: "test-token") }
    func signOut() async {}
    func load(access: SessionAccess, cursor: String?) async throws -> AppointmentPage { AppointmentPage(items: [], next: nil) }
    func requestReset(username: String) async throws -> Bool { throw MobileFailure.configuration }
    func confirmReset(username: String, password: String, code: String) async throws { throw MobileFailure.configuration }
    func register(username: String, password: String, name: String) async throws -> Bool { throw MobileFailure.configuration }
    func confirmRegistration(username: String, code: String) async throws -> Bool { throw MobileFailure.configuration }
    func resendRegistration(username: String) async throws { throw MobileFailure.configuration }
}

/// Messages service whose send stays in flight briefly, so a test can interrupt it.
@MainActor private final class CareMessagesFake: CareMessageService {
    var sends = 0
    var slowHistory = false
    func contacts(identity: Identity) async throws -> [CareContact] { [CareContact(id: "doc-1", name: "Dr Test")] }
    func history(identity: Identity, contact: CareContact) async throws -> [CareMessage] {
        if slowHistory { try await Task.sleep(nanoseconds: 2_000_000_000) }
        return []
    }
    func send(identity: Identity, contact: CareContact, text: String, messageId: String) async throws {
        sends += 1
        try await Task.sleep(nanoseconds: 200_000_000)
    }
}

/// Privacy service whose erasure request stays in flight, so a test can background the app during it.
@MainActor private final class SlowErasureFake: PatientPrivacyService {
    func export(identity: Identity) async throws -> Data { throw MobileFailure.response }
    func requestErasure(identity: Identity) async throws -> ErasureResult {
        try await Task.sleep(nanoseconds: 5_000_000_000)
        return .erased
    }
}

final class WorkspaceFeatureTests: XCTestCase {
    private static let services = ["patient", "doctor", "booking", "communication", "staff", "admin"]
    override func setUp() {
        super.setUp()
        _ = WorkspaceStubProtocol.drain()
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: Data("{}".utf8), headers: [:]) }
    }
    private func identity(_ role: Role = .patient) -> Identity {
        Identity(subject: "test-" + role.rawValue, role: role, expiresAt: Date().addingTimeInterval(300))
    }
    private func contractData() throws -> Data { try BundledAssets.data("mobile-workspace") }
    private func contract() throws -> WorkspaceContract {
        try WorkspaceContract(data: contractData(), services: Set(Self.services))
    }
    private func transport(_ residency: String = "US") throws -> NativeAPI {
        let awsRegion = residency == "US" ? "us-east-1" : "eu-central-1"
        var hosts: [String: String] = [:]
        for service in Self.services { hosts[service] = "https://" + service + ".example.test" }
        let source: [String: Any] = ["requestTimeoutSeconds": 10, "maxResponseBytes": 1048576,
            "regions": [residency: ["awsRegion": awsRegion, "userPoolId": awsRegion + "_testpool", "clientId": "testclient",
                                    "issuer": "https://issuer.example.test/testpool", "services": hosts]]]
        let config = try MobileConfiguration(data: JSONSerialization.data(withJSONObject: source), residency: residency)
        return NativeAPI(config: config, protocolClasses: [WorkspaceStubProtocol.self])
    }
    private func json(_ request: URLRequest) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
    }
    private func query(_ request: URLRequest) -> [String: String] { stubQuery(request) }
    private func mutated(_ change: (inout [String: Any]) -> Void) throws -> Data {
        var document = try XCTUnwrap(JSONSerialization.jsonObject(with: contractData()) as? [String: Any])
        change(&document)
        return try JSONSerialization.data(withJSONObject: document)
    }

    // MARK: Contract and copy

    func testContractCopyAndRoutesCoverEveryAuthenticatedWebRoute() throws {
        let contract = try contract()
        let copy = try WorkspaceCopy(data: BundledAssets.data("mobile-workspace-content"))
        XCTAssertTrue(copy.covers(contract))
        for role in WorkspaceContract.roles { XCTAssertFalse(contract.sections(for: role).isEmpty) }
        let expected: Set<String> = ["/patient-dashboard", "/billing", "/subscription", "/appointments", "/consultation",
            "/symptom-checker", "/healthRecords", "/pharmacy", "/pharmacy/scan", "/patient/messages", "/patient/settings",
            "/doctor-dashboard", "/patient-queue", "/analytics", "/doctor/messages", "/live-monitoring", "/doctor/settings",
            "/patient-records", "/prescriptions", "/clinical-tools", "/doctor/knowledge", "/admin/dashboard", "/admin/users",
            "/admin/closures", "/admin/audit-logs", "/admin/system", "/staff/dashboard", "/staff/schedule", "/staff/tasks",
            "/staff/directory"]
        XCTAssertEqual(Set(contract.sections.values.map(\.route)).subtracting([""]), expected)
        XCTAssertTrue(contract.allows("billing", for: .patient)); XCTAssertFalse(contract.allows("billing", for: .doctor))
        XCTAssertFalse(contract.allows("admin-overview", for: .staff)); XCTAssertTrue(contract.allows("assistant", for: .admin))
        let messageService = try XCTUnwrap(try JSONDecoder().decode(ConfigurationDocument.self,
            from: BundledAssets.data("mobile-config")).regions["US"]?.services.keys)
        XCTAssertNoThrow(try WorkspaceContract(data: contractData(), services: Set(messageService)))
    }

    /// Changes the billing section by id, so reordering the contract cannot silently retarget these cases.
    private func changeBilling(_ doc: inout [String: Any], _ change: (inout [String: Any]) -> Void) {
        var sections = doc["sections"] as! [[String: Any]]
        let index = sections.firstIndex { $0["id"] as? String == "billing" }!
        change(&sections[index]); doc["sections"] = sections
    }
    private func changeBillingRequest(_ doc: inout [String: Any], _ key: String, _ value: Any) {
        changeBilling(&doc) { section in var request = section["request"] as! [String: Any]; request[key] = value; section["request"] = request }
    }

    func testUnsafeOrInconsistentContractsAreRejected() throws {
        let changes: [(inout [String: Any]) -> Void] = [
            { doc in self.changeBillingRequest(&doc, "service", "unknown") },
            { doc in self.changeBillingRequest(&doc, "path", "/billing/../admin") },
            { doc in self.changeBillingRequest(&doc, "body", ["a": "b"]) },
            { doc in self.changeBillingRequest(&doc, "query", ["patientId": "{other}"]) },
            { doc in self.changeBilling(&doc) { section in
                var items = section["items"] as! [String: Any]; items["owner"] = "patient.id"; section["items"] = items } },
            { doc in var roles = doc["roles"] as! [String: Any]; roles["patient"] = ["missing-section"]; doc["roles"] = roles },
            { doc in var roles = doc["roles"] as! [String: Any]; roles.removeValue(forKey: "staff"); doc["roles"] = roles },
            { doc in var privacy = doc["privacy"] as! [String: Any]; privacy["exportPath"] = "//me"; doc["privacy"] = privacy },
            { doc in doc["maxItems"] = 0 },
            { doc in var sections = doc["sections"] as! [[String: Any]]; sections.append(sections[0]); doc["sections"] = sections },
        ]
        XCTAssertEqual((try contractData()).isEmpty, false)
        for (index, change) in changes.enumerated() {
            XCTAssertThrowsError(try WorkspaceContract(data: mutated(change), services: Set(Self.services)), "case \(index)")
        }
    }

    // MARK: Decoder

    func testDecoderMapsFieldsCursorAndSummaryAndRejectsForeignOwners() throws {
        let contract = try contract()
        let billing = try XCTUnwrap(contract.sections["billing"])
        let owner = identity()
        let page = try WorkspaceRecordDecoder.decode(Data(#"""
            {"outstandingBalance": 12.5, "lastEvaluatedKey": {"b": "2", "a": "1"},
             "transactions": [{"billId": "b1", "patientId": "test-patient", "type": "VISIT", "amount": 40,
                               "createdAt": "2026-12-01T10:00:00.000Z", "status": "PAID"},
                              {"billId": "b2", "description": "Refill", "status": "DUE"}]}
            """#.utf8), section: billing, identity: owner, maxItems: 1)
        XCTAssertEqual(page.records.count, 1)
        XCTAssertEqual(page.records.first?.title, "VISIT"); XCTAssertEqual(page.records.first?.detail, "40")
        XCTAssertNotNil(page.records.first?.date); XCTAssertEqual(page.records.first?.status, "PAID")
        // More rows than the cap: paging stops instead of skipping the rows that were not shown.
        XCTAssertTrue(page.truncated); XCTAssertNil(page.cursor)
        let full = try WorkspaceRecordDecoder.decode(Data(#"{"lastEvaluatedKey": {"b": "2", "a": "1"}, "transactions": [{"billId": "b1"}]}"#.utf8),
                                                     section: billing, identity: owner, maxItems: 10)
        XCTAssertFalse(full.truncated); XCTAssertEqual(full.cursor, #"{"a":"1","b":"2"}"#)
        XCTAssertEqual(page.summary, [WorkspaceSummaryValue(id: "outstandingBalance", value: .text("12.5"))])
        XCTAssertThrowsError(try WorkspaceRecordDecoder.decode(Data(#"{"transactions": [{"billId": "b1", "patientId": "test-other"}]}"#.utf8),
                                                               section: billing, identity: owner, maxItems: 10))
        XCTAssertThrowsError(try WorkspaceRecordDecoder.decode(Data(#"{"transactions": [{"billId": "b1"}, {"billId": "b1"}]}"#.utf8),
                                                               section: billing, identity: owner, maxItems: 10))
        XCTAssertThrowsError(try WorkspaceRecordDecoder.decode(Data(#"{"unexpected": []}"#.utf8),
                                                               section: billing, identity: owner, maxItems: 10))
        let subscription = try XCTUnwrap(contract.sections["subscription"])
        let summary = try WorkspaceRecordDecoder.decode(Data(#"{"planId": "plus", "cancelAtPeriodEnd": true}"#.utf8),
                                                        section: subscription, identity: owner, maxItems: 10)
        XCTAssertEqual(summary.summary.first { $0.id == "cancelAtPeriodEnd" }?.value, .flag(true))
        XCTAssertNil(summary.summary.first { $0.id == "cycleEnd" }?.value)
        let doctor = identity(.doctor)
        let profile = try XCTUnwrap(contract.sections["doctor-profile"])
        let wrapped = try WorkspaceRecordDecoder.decode(Data(#"{"Item": {"doctorId": "test-doctor", "name": "Test Doctor"}}"#.utf8),
                                                        section: profile, identity: doctor, maxItems: 10)
        XCTAssertEqual(wrapped.summary.first?.value, .text("Test Doctor"))
        XCTAssertThrowsError(try WorkspaceRecordDecoder.decode(Data(#"{"Item": {"doctorId": "test-other"}}"#.utf8),
                                                               section: profile, identity: doctor, maxItems: 10))
        XCTAssertThrowsError(try WorkspaceRecordDecoder.decode(Data(#"{"doctors": [{"doctorId": "test-doctor"}]}"#.utf8),
                                                               section: profile, identity: doctor, maxItems: 10))
        let subscriptionError = try XCTUnwrap(contract.sections["subscription"])
        XCTAssertThrowsError(try WorkspaceRecordDecoder.decode(Data(#"{"error": "Unavailable"}"#.utf8),
                                                               section: subscriptionError, identity: owner, maxItems: 10))
        // Owner and duplicate checks cover rows beyond the display cap.
        XCTAssertThrowsError(try WorkspaceRecordDecoder.decode(Data(#"{"transactions": [{"billId": "b1"}, {"billId": "b2", "patientId": "test-other"}]}"#.utf8),
                                                               section: billing, identity: owner, maxItems: 1))
        let audit = try XCTUnwrap(contract.sections["admin-audit"])
        let admin = identity(.admin)
        let second = try WorkspaceRecordDecoder.decode(Data(#"{"logs": [{"action": "LOGIN"}, {"action": "EXPORT"}]}"#.utf8),
                                                       section: audit, identity: admin, maxItems: 10, offset: 5)
        XCTAssertEqual(second.records.map(\.id), ["admin-audit-5", "admin-audit-6"])
        let records = try XCTUnwrap(contract.sections["health-records"])
        let list = try WorkspaceRecordDecoder.decode(Data(#"[{"fileName": "scan.pdf"}, {"type": "NOTE", "resource": {"description": "Nested"}}]"#.utf8),
                                                     section: records, identity: owner, maxItems: 10)
        XCTAssertEqual(list.records.map(\.id), ["health-records-0", "health-records-1"])
        XCTAssertEqual(list.records.last?.detail, "Nested")
    }

    // MARK: Transport

    @MainActor func testEverySectionRequestUsesContractPathSubjectAndRegionalSession() async throws {
        let contract = try contract()
        for region in ["US", "EU"] {
            let api = try transport(region)
            for role in WorkspaceContract.roles {
                let owner = identity(role)
                var fetches = 0
                let client = WorkspaceRecordsAPI(transport: api, contract: contract, fetch: {
                    fetches += 1; return SessionAccess(identity: owner, token: "test-token")
                })
                for section in contract.sections(for: role) where section.request != nil {
                    _ = WorkspaceStubProtocol.drain()
                    _ = try? await client.load(section: section, identity: owner, cursor: nil,
                                               search: section.search == nil ? nil : "aspirin", offset: 0)
                    let sent = WorkspaceStubProtocol.drain()
                    let request = try XCTUnwrap(sent.first, section.id); XCTAssertEqual(sent.count, 1, section.id)
                    let expected = try XCTUnwrap(section.request)
                    XCTAssertEqual(request.httpMethod, expected.method, section.id)
                    XCTAssertEqual(request.url?.host, expected.service + ".example.test", section.id)
                    XCTAssertEqual(request.url?.path, contract.resolve(expected.path, subject: owner.subject), section.id)
                    XCTAssertEqual(request.value(forHTTPHeaderField: "x-user-region"), region)
                    XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer test-token")
                    var wanted = (expected.query ?? [:]).mapValues { contract.resolve($0, subject: owner.subject) }
                    if let search = section.search { wanted[search.queryKey] = "aspirin" }
                    XCTAssertEqual(query(request), wanted, section.id)
                    if let body = expected.body {
                        let sentBody = try json(request) as? [String: String]
                        XCTAssertEqual(sentBody, body.mapValues { contract.resolve($0, subject: owner.subject) }, section.id)
                    }
                }
                XCTAssertGreaterThan(fetches, 0)
            }
        }
    }

    @MainActor func testForeignSectionSearchAndChangedIdentityRejectBeforeNetwork() async throws {
        let contract = try contract()
        let owner = identity()
        var fetches = 0
        let client = WorkspaceRecordsAPI(transport: try transport(), contract: contract, fetch: {
            fetches += 1; return SessionAccess(identity: Identity(subject: "test-other", role: .patient, expiresAt: owner.expiresAt), token: "t")
        })
        do { _ = try await client.load(section: XCTUnwrap(contract.sections["admin-overview"]), identity: owner, cursor: nil, search: nil, offset: 0); XCTFail() }
        catch MobileFailure.forbidden {}
        let doctor = identity(.doctor)
        let drugs = try XCTUnwrap(contract.sections["clinical-drugs"])
        do { _ = try await client.load(section: drugs, identity: doctor, cursor: nil, search: "a", offset: 0); XCTFail("Short search sent") }
        catch MobileFailure.forbidden {}
        XCTAssertEqual(fetches, 0)
        do { _ = try await client.load(section: XCTUnwrap(contract.sections["billing"]), identity: owner, cursor: nil, search: nil, offset: 0); XCTFail() }
        catch MobileFailure.session {}
        XCTAssertTrue(WorkspaceStubProtocol.drain().isEmpty)
    }

    @MainActor func testStoreAppendsPagesAndClearsOnClose() async throws {
        let contract = try contract()
        let owner = identity()
        WorkspaceStubProtocol.respond { request in
            let more = stubQuery(request)["startKey"] != nil
            let body = more ? #"{"transactions": [{"billId": "b2"}]}"# : #"{"transactions": [{"billId": "b1"}], "lastEvaluatedKey": {"k": "1"}}"#
            return .init(status: 200, body: Data(body.utf8), headers: [:])
        }
        let store = WorkspaceRecordStore(service: WorkspaceRecordsAPI(transport: try transport(), contract: contract,
            fetch: { SessionAccess(identity: owner, token: "t") }), maxItems: contract.maxItems)
        let billing = try XCTUnwrap(contract.sections["billing"])
        store.open(owner); store.load(billing); await store.task(billing.id)?.value
        XCTAssertEqual(store.state(billing.id).page.records.map(\.id), ["b1"])
        store.load(billing, more: true); await store.task(billing.id)?.value
        XCTAssertEqual(store.state(billing.id).page.records.map(\.id), ["b1", "b2"])
        XCTAssertNil(store.state(billing.id).page.cursor)
        store.close(); XCTAssertTrue(store.states.isEmpty)
        store.load(billing); XCTAssertTrue(store.states.isEmpty)
        WorkspaceStubProtocol.respond { _ in .init(status: 401, body: Data("{}".utf8), headers: [:]) }
        var expired = 0
        store.unauthorized = { expired += 1 }
        store.open(owner); store.load(billing); await store.task(billing.id)?.value
        XCTAssertEqual(expired, 1)
    }

    @MainActor func testInvalidCursorReadsTheFirstPageOnce() async throws {
        let contract = try contract()
        let owner = identity()
        WorkspaceStubProtocol.respond { request in
            if stubQuery(request)["startKey"] != nil {
                return .init(status: 400, body: Data(#"{"code": "INVALID_CURSOR", "error": "Text"}"#.utf8), headers: [:])
            }
            return .init(status: 200, body: Data(#"{"transactions": [{"billId": "b1"}], "lastEvaluatedKey": {"billId": "b1"}}"#.utf8), headers: [:])
        }
        let store = WorkspaceRecordStore(service: WorkspaceRecordsAPI(transport: try transport(), contract: contract,
            fetch: { SessionAccess(identity: owner, token: "t") }), maxItems: contract.maxItems)
        let billing = try XCTUnwrap(contract.sections["billing"])
        store.open(owner); store.load(billing); await store.task(billing.id)?.value
        store.load(billing, more: true); await store.task(billing.id)?.value // the refused page starts the reload
        await store.task(billing.id)?.value
        XCTAssertEqual(store.state(billing.id).phase, .loaded); XCTAssertFalse(store.state(billing.id).moreFailed)
        XCTAssertEqual(store.state(billing.id).page.records.map(\.id), ["b1"])
        XCTAssertEqual(WorkspaceStubProtocol.drain().map { stubQuery($0)["startKey"] != nil }, [false, true, false])
        store.close()
    }

    func testIncompleteAuditLogIsReported() throws {
        let contract = try contract()
        let audit = try XCTUnwrap(contract.sections["admin-audit"])
        for (body, incomplete) in [(#"{"logs": [{"action": "A"}], "complete": false}"#, true),
                                   (#"{"logs": [{"action": "A"}], "complete": true}"#, false), (#"{"logs": []}"#, false)] {
            let page = try WorkspaceRecordDecoder.decode(Data(body.utf8), section: audit, identity: identity(.admin), maxItems: 10)
            XCTAssertEqual(page.incomplete, incomplete, body)
        }
        XCTAssertNil(audit.request?.query?["region"]) // the server derives the region from the sign-in
    }

    @MainActor func testStoreCapsTotalRowsAndRejectsRepeatedRowsAcrossPages() async throws {
        let contract = try contract()
        let owner = identity()
        let billing = try XCTUnwrap(contract.sections["billing"])
        func pages(_ second: String) {
            WorkspaceStubProtocol.respond { request in
                let body = stubQuery(request)["startKey"] != nil ? second : #"{"transactions": [{"billId": "b1"}], "lastEvaluatedKey": {"k": "1"}}"#
                return .init(status: 200, body: Data(body.utf8), headers: [:])
            }
        }
        pages(#"{"transactions": [{"billId": "b2"}, {"billId": "b3"}], "lastEvaluatedKey": {"k": "2"}}"#)
        let client = WorkspaceRecordsAPI(transport: try transport(), contract: contract, fetch: { SessionAccess(identity: owner, token: "t") })
        let store = WorkspaceRecordStore(service: client, maxItems: 2)
        store.open(owner); store.load(billing); await store.task(billing.id)?.value
        store.load(billing, more: true); await store.task(billing.id)?.value
        XCTAssertEqual(store.state(billing.id).page.records.map(\.id), ["b1", "b2"])
        XCTAssertTrue(store.state(billing.id).page.truncated); XCTAssertNil(store.state(billing.id).page.cursor)
        _ = WorkspaceStubProtocol.drain()
        store.load(billing, more: true)
        XCTAssertFalse(store.state(billing.id).loadingMore); XCTAssertTrue(WorkspaceStubProtocol.drain().isEmpty)

        let wide = WorkspaceRecordStore(service: client, maxItems: 10)
        pages(#"{"transactions": [{"billId": "b1"}]}"#)
        wide.open(owner); wide.load(billing); await wide.task(billing.id)?.value
        wide.load(billing, more: true); await wide.task(billing.id)?.value
        XCTAssertEqual(wide.state(billing.id).page.records.map(\.id), ["b1"])
        XCTAssertTrue(wide.state(billing.id).moreFailed)

        var expired = 0
        let switched = WorkspaceRecordStore(service: WorkspaceRecordsAPI(transport: try transport(), contract: contract, fetch: {
            SessionAccess(identity: Identity(subject: "test-other", role: .patient, expiresAt: owner.expiresAt), token: "t")
        }), maxItems: 10)
        switched.unauthorized = { expired += 1 }
        switched.open(owner); switched.load(billing); await switched.task(billing.id)?.value
        XCTAssertEqual(expired, 1)
    }

    @MainActor func testQueryValuesKeepPlusSigns() async throws {
        let contract = try contract()
        let doctor = identity(.doctor)
        let drugs = try XCTUnwrap(contract.sections["clinical-drugs"])
        let client = WorkspaceRecordsAPI(transport: try transport(), contract: contract, fetch: { SessionAccess(identity: doctor, token: "t") })
        _ = try? await client.load(section: drugs, identity: doctor, cursor: nil, search: "a+b c", offset: 0)
        let request = try XCTUnwrap(WorkspaceStubProtocol.drain().first)
        let raw = try XCTUnwrap(request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?.percentEncodedQuery)
        XCTAssertTrue(raw.contains("a%2Bb%20c"), raw)
        XCTAssertEqual(query(request)[try XCTUnwrap(drugs.search).queryKey], "a+b c")
    }

    // MARK: Privacy

    private func exportBody(owner: String, padding: Int = 0) throws -> Data {
        func entry(_ collection: String, _ records: Any) throws -> [String: Any] {
            let payload = try JSONSerialization.data(withJSONObject: ["collection": collection, "records": records])
            return ["fullUrl": "urn:uuid:test", "resource": ["resourceType": "Binary", "id": "test",
                    "contentType": "application/json", "data": payload.base64EncodedString()]]
        }
        let bundle: [String: Any] = ["resourceType": "Bundle", "type": "collection",
                                     "entry": [try entry("patient", ["patientId": owner]),
                                               try entry("appointments", padding > 0 ? [["note": String(repeating: "x", count: padding)]] : [])]]
        return try JSONSerialization.data(withJSONObject: bundle)
    }

    @MainActor func testExportChecksIntegrityAndOwnerAndErasureMapsOutcomes() async throws {
        let contract = try contract()
        let owner = identity()
        var fetches = 0
        let client = PatientPrivacyAPI(transport: try transport("EU"), contract: contract.privacy, fetch: {
            fetches += 1; return SessionAccess(identity: owner, token: "test-token")
        })
        let good = try exportBody(owner: owner.subject)
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: good, headers: ["X-Export-Integrity": sha256Hex(good)]) }
        let bytes = try await client.export(identity: owner)
        XCTAssertEqual(bytes, good)
        let request = try XCTUnwrap(WorkspaceStubProtocol.drain().first)
        XCTAssertEqual(request.httpMethod, "GET"); XCTAssertEqual(request.url?.path, contract.privacy.exportPath)
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-user-region"), "EU")
        // Exports may exceed the 1 MiB general response cap; the contract raises the limit for this call only.
        let large = try exportBody(owner: owner.subject, padding: 1_200_000)
        XCTAssertGreaterThan(large.count, 1_048_576)
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: large, headers: ["X-Export-Integrity": sha256Hex(large)]) }
        let largeBytes = try await client.export(identity: owner)
        XCTAssertEqual(largeBytes, large)
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: good, headers: ["X-Export-Integrity": String(repeating: "0", count: 64)]) }
        do { _ = try await client.export(identity: owner); XCTFail("Checksum mismatch accepted") } catch MobileFailure.response {}
        let foreign = try exportBody(owner: "test-other")
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: foreign, headers: ["X-Export-Integrity": sha256Hex(foreign)]) }
        do { _ = try await client.export(identity: owner); XCTFail("Foreign export accepted") } catch MobileFailure.response {}

        _ = WorkspaceStubProtocol.drain()
        let outcomes: [(Int, String, ErasureResult?)] = [
            (202, #"{"status":"REVIEW_REQUIRED","requestId":"r1"}"#, .reviewRequired),
            (200, #"{"status":"ERASED_WITH_RETENTION","requestId":"r1"}"#, .erased),
            (409, #"{"status":"IN_PROGRESS","requestId":"r1"}"#, .inProgress),
            (409, #"{"status":"REQUEST_CHANGED"}"#, .requestChanged),
            (503, #"{"status":"RETRY_REQUIRED","requestId":"r1","code":"ERASURE_INCOMPLETE"}"#, .retryRequired),
            (500, #"{"error":"x"}"#, nil),
            (200, #"{"status":"REVIEW_REQUIRED"}"#, nil),
        ]
        for (status, body, expected) in outcomes {
            WorkspaceStubProtocol.respond { _ in .init(status: status, body: Data(body.utf8), headers: [:]) }
            let result = try? await client.requestErasure(identity: owner)
            XCTAssertEqual(result, expected, "\(status) \(body)")
            let sent = try XCTUnwrap(WorkspaceStubProtocol.drain().first)
            XCTAssertEqual(sent.httpMethod, "DELETE"); XCTAssertEqual(sent.url?.path, contract.privacy.erasurePath)
        }
        let before = fetches
        do { _ = try await client.export(identity: identity(.doctor)); XCTFail() } catch MobileFailure.forbidden {}
        XCTAssertEqual(fetches, before)
    }

    @MainActor func testPrivacyModelStatesAndClose() async throws {
        let owner = identity()
        WorkspaceStubProtocol.respond { _ in .init(status: 429, body: Data("{}".utf8), headers: [:]) }
        let model = PatientPrivacy(service: PatientPrivacyAPI(transport: try transport(), contract: try contract().privacy,
            fetch: { SessionAccess(identity: owner, token: "t") }))
        model.open(owner); model.export(); await model.operation?.value
        XCTAssertEqual(model.step, .rateLimited); XCTAssertNil(model.exportData)
        model.confirmErasure(); XCTAssertEqual(model.step, .rateLimited)
        model.askErasure(); XCTAssertEqual(model.step, .confirmErasure)
        model.keepAccount(); XCTAssertEqual(model.step, .idle)
        WorkspaceStubProtocol.respond { _ in .init(status: 202, body: Data(#"{"status":"REVIEW_REQUIRED"}"#.utf8), headers: [:]) }
        model.askErasure(); model.confirmErasure(); await model.operation?.value
        XCTAssertEqual(model.step, .erasure(.reviewRequired))
        model.close(); XCTAssertEqual(model.step, .idle); model.export(); XCTAssertEqual(model.step, .idle)
        let doctor = PatientPrivacy(service: nil); doctor.open(identity(.doctor)); doctor.askErasure()
        XCTAssertEqual(doctor.step, .idle)
        var erased = 0
        var expired = 0
        model.erased = { erased += 1 }
        model.unauthorized = { expired += 1 }
        model.open(owner)
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: Data(#"{"status":"ERASED_WITH_RETENTION"}"#.utf8), headers: [:]) }
        model.askErasure(); model.confirmErasure(); await model.operation?.value
        XCTAssertEqual(model.step, .erasure(.erased)); XCTAssertEqual(erased, 1)
        model.export(); XCTAssertEqual(model.step, .erasure(.erased))
        model.close(); model.open(owner)
        WorkspaceStubProtocol.respond { _ in .init(status: 401, body: Data("{}".utf8), headers: [:]) }
        model.export(); await model.operation?.value
        XCTAssertEqual(expired, 1)
    }

    // MARK: Assistant

    @MainActor func testAssistantRequestsLimitsAndRestart() async throws {
        let contract = try contract()
        let owner = identity(.staff)
        var reply = #"{"sessionId":"session-0001","message":"Hello","remaining":5}"#
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: Data(reply.utf8), headers: [:]) }
        let chat = AssistantChat(service: AssistantAPI(transport: try transport(), contract: contract.assistant,
            fetch: { SessionAccess(identity: owner, token: "t") }), maxMessageLength: 10, maxTranscript: 3)
        chat.open(owner); chat.start(); await chat.operation?.value
        var sent = WorkspaceStubProtocol.drain()
        let first = try json(XCTUnwrap(sent.first))
        XCTAssertTrue(first["message"] is NSNull); XCTAssertNil(first["sessionId"])
        XCTAssertEqual(sent.first?.url?.path, contract.assistant.path); XCTAssertEqual(sent.first?.httpMethod, "POST")
        XCTAssertEqual(chat.turns.map(\.text), ["Hello"]); XCTAssertEqual(chat.remaining, 5)
        XCTAssertFalse(chat.send("This is far too long")); XCTAssertEqual(chat.step, .tooLong)
        // Six emoji are 6 characters but 12 UTF-16 units, the unit the server counts.
        XCTAssertFalse(chat.send(String(repeating: "😀", count: 6))); XCTAssertEqual(chat.step, .tooLong)
        XCTAssertTrue(WorkspaceStubProtocol.drain().isEmpty)
        reply = #"{"sessionId":"session-0001","message":"<b>Reply</b>","remaining":4}"#
        XCTAssertTrue(chat.send(" Hi ")); await chat.operation?.value
        sent = WorkspaceStubProtocol.drain()
        let second = try json(XCTUnwrap(sent.first))
        XCTAssertEqual(second["message"] as? String, "Hi"); XCTAssertEqual(second["sessionId"] as? String, "session-0001")
        XCTAssertEqual(chat.turns.map(\.text), ["Hello", "Hi", "<b>Reply</b>"])
        reply = #"{"sessionId":"session-9999","message":"Other","remaining":3}"#
        chat.send("Again"); await chat.operation?.value
        XCTAssertEqual(chat.step, .failed); XCTAssertEqual(chat.turns.count, 3)
        WorkspaceStubProtocol.respond { _ in .init(status: 429, body: Data(#"{"error":"RATE_LIMIT_EXCEEDED"}"#.utf8), headers: [:]) }
        chat.send("Limit"); await chat.operation?.value
        XCTAssertEqual(chat.step, .limited); XCTAssertEqual(chat.remaining, 0)
        WorkspaceStubProtocol.respond { _ in .init(status: 403, body: Data("{}".utf8), headers: [:]) }
        chat.send("Denied"); await chat.operation?.value
        XCTAssertEqual(chat.step, .denied)
        chat.restart(); XCTAssertTrue(chat.turns.isEmpty); XCTAssertFalse(chat.started)
        chat.close(); chat.start(); XCTAssertEqual(chat.step, .idle)
    }

    // MARK: Messages

    @MainActor func testMessagesContactsHistoryAndSend() async throws {
        let contract = try contract()
        let mobile = try MobileContract(data: BundledAssets.data("mobile-contract"), policy: BundledAssets.data("session-policy"))
        let owner = identity()
        let appointmentsPath = mobile.appointments.path
        let historyPath = contract.messages.historyPath
        WorkspaceStubProtocol.respond { request in
            var body = "{}"
            if request.url?.path == appointmentsPath {
                body = #"{"existingBookings": [{"patientId": "test-patient", "doctorId": "doc-1", "doctorName": "Dr Test"},"# +
                    #"{"patientId": "test-patient", "doctorId": "doc-1", "doctorName": "Dr Test"},"# +
                    #"{"patientId": "test-patient", "doctorId": "bad id"}]}"#
            } else if request.url?.path == historyPath {
                body = #"[{"senderId": "doc-1", "recipientId": "test-patient", "text": "Hello"}, {"senderId": "doc-1", "text": "No recipient"},"# +
                    #"{"senderId": "test-patient", "recipientId": "doc-1", "resource": {"payload": [{"contentString": "Mine"}]}, "timestamp": "2026-12-05T09:00:00Z"}]"#
            }
            return .init(status: 200, body: Data(body.utf8), headers: [:])
        }
        let model = CareMessages(service: CareMessagesAPI(transport: try transport(), contract: contract.messages,
            appointments: mobile.appointments, maxItems: contract.maxItems, fetch: { SessionAccess(identity: owner, token: "t") }),
            maxMessageLength: contract.messages.maxMessageLength)
        model.open(owner); model.loadContacts(); await model.operation?.value
        XCTAssertEqual(model.contacts, [CareContact(id: "doc-1", name: "Dr Test")])
        let contactsRequest = try XCTUnwrap(WorkspaceStubProtocol.drain().first)
        XCTAssertEqual(query(contactsRequest), [mobile.appointments.query["patient"]!: "test-patient"])
        model.select(model.contacts.first); await model.operation?.value
        XCTAssertEqual(model.history.map(\.text), ["Hello", "Mine"]); XCTAssertEqual(model.history.map(\.fromMe), [false, true])
        XCTAssertEqual(query(try XCTUnwrap(WorkspaceStubProtocol.drain().first)), [contract.messages.recipientQuery: "doc-1"])
        XCTAssertTrue(model.send("  Test message ")); await model.operation?.value
        let send = try XCTUnwrap(WorkspaceStubProtocol.drain().first)
        let body = try json(send)
        // Backend ChatWsEventBody: {type: "message", recipientId, content, messageId} (communication-service /chat/ws-event).
        var sent = try XCTUnwrap(body as? [String: String])
        let firstId = try XCTUnwrap(sent.removeValue(forKey: "messageId"))
        XCTAssertNotNil(firstId.range(of: "^[A-Za-z0-9_-]{8,64}$", options: .regularExpression))
        XCTAssertEqual(sent, ["type": "message", "recipientId": "doc-1", "content": "Test message"])
        XCTAssertEqual(contract.messages.sendConstants, ["type": "message"])
        XCTAssertEqual(model.step, .sent)
        WorkspaceStubProtocol.respond { _ in .init(status: 502, body: Data("{}".utf8), headers: [:]) }
        model.send("Second"); await model.operation?.value
        XCTAssertEqual(model.step, .unconfirmed)
        let lost = WorkspaceStubProtocol.drain(); XCTAssertEqual(lost.count, 1)
        let lostId = try XCTUnwrap(json(try XCTUnwrap(lost.first))["messageId"] as? String)
        XCTAssertNotEqual(lostId, firstId)
        // The same text sent again keeps its id, so the server cannot store it twice; another text gets its own id.
        model.send("Second"); await model.operation?.value
        XCTAssertEqual(try json(try XCTUnwrap(WorkspaceStubProtocol.drain().first))["messageId"] as? String, lostId)
        model.send("Other"); await model.operation?.value
        XCTAssertNotEqual(try json(try XCTUnwrap(WorkspaceStubProtocol.drain().first))["messageId"] as? String, lostId)
        // Once the conversation shows the unconfirmed message, the same text is a new message with a new id.
        model.send("Yes"); await model.operation?.value
        let unconfirmedId = try json(try XCTUnwrap(WorkspaceStubProtocol.drain().first))["messageId"] as? String
        WorkspaceStubProtocol.respond { _ in
            .init(status: 200, body: Data(#"[{"senderId": "test-patient", "recipientId": "doc-1", "text": "Yes"}]"#.utf8), headers: [:])
        }
        model.refresh(); await model.operation?.value
        XCTAssertEqual(model.history.map(\.text), ["Yes"]); _ = WorkspaceStubProtocol.drain()
        model.send("Yes"); await model.operation?.value
        XCTAssertNotEqual(try json(try XCTUnwrap(WorkspaceStubProtocol.drain().first))["messageId"] as? String, unconfirmedId)
        WorkspaceStubProtocol.respond { _ in .init(status: 403, body: Data(#"{"error": "ACCOUNT_SUSPENDED", "message": "Text"}"#.utf8), headers: [:]) }
        model.send("Third"); await model.operation?.value
        XCTAssertEqual(model.step, .suspended); XCTAssertEqual(WorkspaceStubProtocol.drain().count, 1)
        // A history that mixes in another person's conversation is refused as a whole.
        let foreign = Data(#"[{"senderId": "doc-1", "recipientId": "test-patient", "text": "Hello"}, {"senderId": "intruder", "recipientId": "test-patient", "text": "Other"}]"#.utf8)
        XCTAssertThrowsError(try CareMessageDecoder.history(foreign, identity: owner, contact: CareContact(id: "doc-1", name: nil), maxItems: 10))
        let foreignOwner = Data(#"{"existingBookings": [{"patientId": "test-patient", "doctorId": "doc-1"}, {"patientId": "test-other", "doctorId": "doc-2"}]}"#.utf8)
        let patientFields = try XCTUnwrap(contract.messages.counterparts["patient"])
        // The owner check covers rows beyond the display cap.
        XCTAssertThrowsError(try CareMessageDecoder.contacts(foreignOwner, identity: owner, appointments: mobile.appointments,
                                                             fields: patientFields, maxItems: 1))
        WorkspaceStubProtocol.respond { _ in
            .init(status: 200, body: Data(#"{"existingBookings": [{"patientId": "test-other", "doctorId": "doc-2"}]}"#.utf8), headers: [:])
        }
        model.select(nil); model.loadContacts(); await model.operation?.value
        XCTAssertEqual(model.step, .failed)
        model.close(); XCTAssertTrue(model.contacts.isEmpty); XCTAssertNil(model.selected)
    }

    @MainActor func testInterruptedSendIsReportedToTheSameAccountOnly() async throws {
        let owner = identity()
        let fake = CareMessagesFake()
        let model = CareMessages(service: fake, maxMessageLength: 100)
        func reach() async {
            model.loadContacts(); await model.operation?.value
            model.select(model.contacts.first); await model.operation?.value
            XCTAssertEqual(model.step, .loaded)
        }
        model.open(owner); await reach()
        // The limit counts UTF-16 units: six emoji are 12 units against a limit of 10.
        let small = CareMessages(service: fake, maxMessageLength: 10)
        small.open(owner); small.loadContacts(); await small.operation?.value
        small.select(small.contacts.first); await small.operation?.value
        XCTAssertFalse(small.send(String(repeating: "😀", count: 6))); XCTAssertEqual(small.step, .tooLong)
        small.close()
        XCTAssertTrue(model.send("Hello")); XCTAssertEqual(model.step, .sending)
        model.close()
        model.open(owner); XCTAssertTrue(model.interrupted)
        // Another account never sees the note, and it does not come back afterwards.
        model.open(identity(.doctor)); XCTAssertFalse(model.interrupted)
        model.open(owner); XCTAssertFalse(model.interrupted)
        await reach()
        model.send("Again"); model.close(); model.open(owner); XCTAssertTrue(model.interrupted)
        // Reloading that conversation shows whether it arrived, which clears the note.
        await reach(); XCTAssertFalse(model.interrupted)
        model.send("Third"); model.forget(); model.open(owner); XCTAssertFalse(model.interrupted)
        // Once the server accepted the send, closing during the history reload is not an interruption.
        await reach()
        fake.slowHistory = true
        XCTAssertTrue(model.send("Accepted"))
        for _ in 0..<100 where model.step == .sending { try await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertEqual(model.step, .loading)
        model.close(); model.open(owner); XCTAssertFalse(model.interrupted)
    }

    @MainActor func testSignOutAndBackgroundClearEveryWorkspaceStore() async throws {
        let contract = try contract()
        let session = WorkspaceSessionStub()
        let owner = session.identity
        let api = try transport()
        let fetch: () async throws -> SessionAccess = { SessionAccess(identity: owner, token: "t") }
        let features = WorkspaceFeatureSet(contract: contract, copy: try WorkspaceCopy(data: BundledAssets.data("mobile-workspace-content")),
            records: WorkspaceRecordsAPI(transport: api, contract: contract, fetch: fetch),
            privacy: PatientPrivacyAPI(transport: api, contract: contract.privacy, fetch: fetch),
            assistant: AssistantAPI(transport: api, contract: contract.assistant, fetch: fetch),
            messages: CareMessagesFake())
        let model = WorkspaceModel(residency: "US", content: nil, policies: nil, auth: session, api: session, profileService: nil,
                                   cancellationService: nil, cancellationPolicy: nil, signInLatch: session, workspace: features)
        func signIn() async {
            model.signIn(email: "test@example.invalid", password: "test-password"); await model.operation?.value
            XCTAssertEqual(model.identity, owner); XCTAssertTrue(model.assistant.available)
        }
        await signIn()
        let billing = try XCTUnwrap(contract.sections["billing"])
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: Data(#"{"transactions": [{"billId": "b1"}]}"#.utf8), headers: [:]) }
        model.records.load(billing); await model.records.task(billing.id)?.value
        XCTAssertEqual(model.records.state(billing.id).page.records.count, 1)
        model.messages.loadContacts(); await model.messages.operation?.value
        XCTAssertEqual(model.messages.contacts.count, 1)
        model.hide()
        XCTAssertNil(model.identity); XCTAssertTrue(model.records.states.isEmpty); XCTAssertFalse(model.assistant.available)
        XCTAssertTrue(model.messages.contacts.isEmpty); XCTAssertNil(model.messages.selected)
        model.privacy.askErasure(); XCTAssertEqual(model.privacy.step, .idle)
        await signIn()
        WorkspaceStubProtocol.respond { _ in .init(status: 401, body: Data("{}".utf8), headers: [:]) }
        model.records.load(billing); await model.records.task(billing.id)?.value
        XCTAssertNil(model.identity); XCTAssertEqual(model.message, "sessionExpired"); XCTAssertTrue(model.records.states.isEmpty)
        // An expired session needs an explicit sign-in; resume must not restore it silently.
        XCTAssertTrue(session.required)
        await signIn()
        WorkspaceStubProtocol.respond { _ in .init(status: 200, body: Data(#"{"status":"ERASED_WITH_RETENTION"}"#.utf8), headers: [:]) }
        model.privacy.askErasure(); model.privacy.confirmErasure(); await model.privacy.operation?.value
        XCTAssertNil(model.identity); XCTAssertTrue(model.erasureNotice); XCTAssertEqual(model.privacy.step, .idle)
        await model.operation?.value
    }

    @MainActor func testErasureInterruptedByBackgroundingRequiresExplicitSignInAndNotice() async throws {
        let session = WorkspaceSessionStub()
        let features = WorkspaceFeatureSet(contract: try contract(), copy: try WorkspaceCopy(data: BundledAssets.data("mobile-workspace-content")),
                                           privacy: SlowErasureFake())
        let model = WorkspaceModel(residency: "US", content: nil, policies: nil, auth: session, api: session, profileService: nil,
                                   cancellationService: nil, cancellationPolicy: nil, signInLatch: session, workspace: features)
        model.signIn(email: "test@example.invalid", password: "test-password"); await model.operation?.value
        XCTAssertEqual(model.identity, session.identity); XCTAssertFalse(session.required)
        model.privacy.askErasure(); model.privacy.confirmErasure(); XCTAssertEqual(model.privacy.step, .erasing)
        model.hide()
        XCTAssertNil(model.identity); XCTAssertTrue(model.erasureInterrupted); XCTAssertTrue(session.required)
        model.resume(); await model.operation?.value
        XCTAssertNil(model.identity)
    }

    func testPublicSiteLoadsEveryPage() throws {
        let site = try PublicSite(data: BundledAssets.data("public-site"))
        XCTAssertEqual(Set(site.allPages), Set(PublicPageID.allCases))
        for page in PublicPageID.allCases { XCTAssertNotNil(site.page(page)); XCTAssertFalse(site.label(page).isEmpty) }
    }
}
