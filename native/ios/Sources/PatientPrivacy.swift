import CryptoKit
import Foundation

/// Own-record export and erasure request (patient-service `GET /me/export`, `DELETE /me`).
struct PrivacyContract: Decodable {
    let service: String
    let exportPath: String
    let erasurePath: String
    let maxExportBytes: Int
    let ownerCollection: String
    let subjectField: String
    let exportFileName: String
}

enum ErasureResult: Equatable { case reviewRequired, inProgress, requestChanged, retryRequired, erased }

/// Checks the backend wire checksum, not FHIR validity or a digital signature.
enum ExportIntegrity {
    private static let digestHexLength = SHA256.byteCount * 2

    static func verifiedBytes(_ response: NativeResponse) throws -> Data {
        guard response.status == 200, !response.body.isEmpty,
              let header = response.exportIntegrity,
              header.utf8.count == digestHexLength,
              header.utf8.allSatisfy({ (0x30...0x39).contains($0) || (0x41...0x46).contains($0) || (0x61...0x66).contains($0) }) else {
            throw MobileFailure.response
        }
        let actual = SHA256.hash(data: response.body).map { String(format: "%02x", $0) }.joined()
        guard actual == header.lowercased() else { throw MobileFailure.response }
        return response.body
    }
}

/// The portability bundle wraps each collection as a Binary resource; the owner collection must name this account.
enum PatientExportVerifier {
    static func verify(_ response: NativeResponse, identity: Identity, contract: PrivacyContract) throws -> Data {
        let bytes = try ExportIntegrity.verifiedBytes(response)
        guard let bundle = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              bundle["resourceType"] as? String == "Bundle", bundle["type"] as? String == "collection",
              let entries = bundle["entry"] as? [[String: Any]], !entries.isEmpty else { throw MobileFailure.response }
        var owners = 0
        for entry in entries {
            guard let resource = entry["resource"] as? [String: Any], resource["resourceType"] as? String == "Binary",
                  let encoded = resource["data"] as? String, let decoded = Data(base64Encoded: encoded),
                  let payload = try JSONSerialization.jsonObject(with: decoded) as? [String: Any],
                  let collection = payload["collection"] as? String else { throw MobileFailure.response }
            guard collection == contract.ownerCollection else { continue }
            guard let record = payload["records"] as? [String: Any],
                  record[contract.subjectField] as? String == identity.subject else { throw MobileFailure.response }
            owners += 1
        }
        guard owners == 1 else { throw MobileFailure.response }
        return bytes
    }
}

enum ErasureDecoder {
    static func decode(_ response: NativeResponse) throws -> ErasureResult {
        guard let value = (try? JSONSerialization.jsonObject(with: response.body)) as? [String: Any],
              let status = value["status"] as? String else { throw MobileFailure.response }
        if response.status == 202 && status == "REVIEW_REQUIRED" { return .reviewRequired }
        if response.status == 200 && status == "ERASED_WITH_RETENTION" { return .erased }
        throw MobileFailure.response
    }
    static func outcome(_ failure: HTTPFailure) -> ErasureResult? {
        switch failure.outcome {
        case .some(.erasureInProgress): return .inProgress
        case .some(.erasureRequestChanged): return .requestChanged
        case .some(.erasureRetryRequired): return .retryRequired
        default: return nil
        }
    }
}

@MainActor protocol PatientPrivacyService {
    func export(identity: Identity) async throws -> Data
    func requestErasure(identity: Identity) async throws -> ErasureResult
}

@MainActor final class PatientPrivacyAPI: PatientPrivacyService {
    private let transport: NativeAPI
    private let contract: PrivacyContract
    private let fetch: () async throws -> SessionAccess
    init(transport: NativeAPI, contract: PrivacyContract, fetch: @escaping () async throws -> SessionAccess) {
        self.transport = transport; self.contract = contract; self.fetch = fetch
    }
    private func access(_ identity: Identity) async throws -> SessionAccess {
        guard identity.role == .patient, identity.expiresAt > Date() else { throw MobileFailure.forbidden }
        let result = try await fetch()
        try Task.checkCancellation()
        guard result.identity.subject == identity.subject, result.identity.role == identity.role else { throw MobileFailure.session }
        return result
    }
    func export(identity: Identity) async throws -> Data {
        let session = try await access(identity)
        let response = try await transport.requestResponse(access: session, service: contract.service,
                                                           path: contract.exportPath, maxBytes: contract.maxExportBytes)
        try Task.checkCancellation()
        // Hashing and parsing up to the export cap runs off the main actor.
        let contract = contract
        return try await Task.detached(priority: .userInitiated) {
            try PatientExportVerifier.verify(response, identity: identity, contract: contract)
        }.value
    }
    func requestErasure(identity: Identity) async throws -> ErasureResult {
        let session = try await access(identity)
        do {
            let response = try await transport.requestResponse(access: session, service: contract.service,
                                                               path: contract.erasurePath, method: .delete)
            try Task.checkCancellation()
            return try ErasureDecoder.decode(response)
        } catch let failure as HTTPFailure {
            if let result = ErasureDecoder.outcome(failure) { return result }
            throw failure
        }
    }
}

enum PrivacyStep: Equatable {
    case idle, exporting, exported, exportFailed, rateLimited, confirmErasure, erasing, erasureFailed, denied
    case erasure(ErasureResult)
}

/// Export bytes live only in memory until the person saves them through the system file exporter.
@MainActor final class PatientPrivacy: ObservableObject {
    @Published private(set) var step: PrivacyStep = .idle
    @Published private(set) var exportData: Data?
    private let service: PatientPrivacyService?
    private var identity: Identity?
    private(set) var operation: Task<Void, Never>?
    private var generation = 0
    var unauthorized: (@MainActor () -> Void)?
    /// Called once the server confirms erasure; the owner signs the person out.
    var erased: (@MainActor () -> Void)?
    init(service: PatientPrivacyService?) { self.service = service }
    var busy: Bool { step == .exporting || step == .erasing }

    func open(_ value: Identity) {
        close()
        guard value.role == .patient, value.expiresAt > Date() else { return }
        identity = value
    }
    func close() {
        generation += 1; operation?.cancel(); operation = nil
        identity = nil; exportData = nil; step = .idle
    }
    func discardExport() { exportData = nil; if step == .exported { step = .idle } }
    func export() {
        guard let identity, let service, !busy, step != .erasure(.erased) else { return }
        exportData = nil
        run(.exporting) { [weak self] in
            let data = try await service.export(identity: identity)
            try Task.checkCancellation()
            self?.exportData = data
            self?.step = .exported
        } failure: { status in
            status == 429 ? .rateLimited : (status == 401 || status == 403 ? .denied : .exportFailed)
        }
    }
    func askErasure() { guard identity != nil, !busy else { return }; exportData = nil; step = .confirmErasure }
    func keepAccount() { if step == .confirmErasure { step = .idle } }
    func confirmErasure() {
        guard let identity, let service, step == .confirmErasure else { return }
        run(.erasing) { [weak self] in
            let result = try await service.requestErasure(identity: identity)
            try Task.checkCancellation()
            self?.step = .erasure(result)
            if result == .erased { self?.erased?() }
        } failure: { status in
            status == 401 || status == 403 ? .denied : .erasureFailed
        }
    }
    private func run(_ busyStep: PrivacyStep, block: @escaping @MainActor () async throws -> Void,
                     failure: @escaping (Int?) -> PrivacyStep) {
        operation?.cancel()
        generation += 1
        let current = generation
        step = busyStep
        operation = Task { [weak self] in
            do { try await block() }
            catch is CancellationError { return }
            catch {
                guard let self, current == generation, !Task.isCancelled else { return }
                exportData = nil
                let status = (error as? HTTPFailure)?.status
                step = failure(status)
                if error.endsSession { unauthorized?() }
            }
        }
    }
}
