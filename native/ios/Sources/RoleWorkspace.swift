import SwiftUI
import UniformTypeIdentifiers

/// Services behind the role workspace; production builds them from configuration, tests and fixtures inject fakes.
struct WorkspaceFeatureSet {
    var contract: WorkspaceContract?
    var copy: WorkspaceCopy?
    var records: WorkspaceRecordService?
    var privacy: PatientPrivacyService?
    var assistant: AssistantService?
    var messages: CareMessageService?
}

struct RoleWorkspaceLinks: View {
    let identity: Identity
    let contract: WorkspaceContract
    let copy: WorkspaceCopy
    let content: MobileContent
    let records: WorkspaceRecordStore
    let privacy: PatientPrivacy
    let assistant: AssistantChat
    let messages: CareMessages
    let journey: NativeJourney?
    let signOut: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(copy.ui(.sections)).font(.title2.bold()).accessibilityAddTraits(.isHeader)
            ForEach(contract.sections(for: identity.role).filter { $0.kind != .appointments }) { section in
                NavigationLink {
                    destination(section)
                } label: {
                    Text(copy.section(section.id)).frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier(NativeUITestProtocol.workspaceSectionPrefix + section.id)
            }
        }
    }
    @ViewBuilder private func destination(_ section: WorkspaceSection) -> some View {
        switch section.kind {
        case .list, .search, .summary:
            RecordSectionView(section: section, copy: copy, content: content, store: records)
        case .settings:
            PatientPrivacyView(model: privacy, copy: copy, content: content,
                               fileName: contract.privacy.exportFileName, signOut: signOut)
        case .assistant:
            AssistantView(model: assistant, copy: copy, content: content)
        case .messages:
            CareMessagesView(model: messages, copy: copy, content: content)
        case .knowledge:
            if let journey { JourneyLibrary(journey: journey, content: content, kind: .knowledge) }
            else { WebsiteOnlyView(title: copy.section(section.id), reason: nil, copy: copy, content: content) }
        case .website, .appointments:
            WebsiteOnlyView(title: copy.section(section.id), reason: section.reason.map(copy.reason), copy: copy, content: content)
        }
    }
}

struct WebsiteOnlyView: View {
    let title: String
    let reason: String?
    let copy: WorkspaceCopy
    let content: MobileContent
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(title).font(.largeTitle).accessibilityAddTraits(.isHeader)
                if let reason { Text(reason) }
                Text(copy.ui(.websiteOnly)).font(.headline)
            }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        .background(content.color("background")).foregroundStyle(content.color("foreground"))
    }
}

struct RecordSectionView: View {
    let section: WorkspaceSection
    let copy: WorkspaceCopy
    let content: MobileContent
    @ObservedObject var store: WorkspaceRecordStore
    @State private var query = ""
    private var state: SectionState { store.state(section.id) }
    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var searchable: Bool {
        guard let rule = section.search else { return false }
        return term.count >= rule.minLength && term.count <= rule.maxLength
    }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(copy.section(section.id)).font(.largeTitle).accessibilityAddTraits(.isHeader)
                if let reason = section.reason { Text(copy.reason(reason)).font(.footnote) }
                if section.search != nil {
                    TextField(copy.ui(.search), text: $query)
                        .textFieldStyle(.roundedBorder).autocorrectionDisabled().textInputAutocapitalization(.never)
                        .submitLabel(.search).onSubmit(runSearch)
                        .accessibilityIdentifier(NativeUITestProtocol.workspaceSearchPrefix + section.id)
                    Button(copy.ui(.search), action: runSearch).buttonStyle(.borderedProminent)
                        .disabled(!searchable || state.phase == .loading)
                    if state.phase == .idle {
                        Text(WorkspaceCopy.fill(copy.ui(.searchHint), ["min": section.search?.minLength ?? 1])).font(.footnote)
                    }
                }
                switch state.phase {
                case .loading:
                    ProgressView(copy.ui(.loading))
                case .failed:
                    Text(copy.ui(.failed)).foregroundStyle(content.color("error"))
                    Button(copy.ui(.retry), action: retry).buttonStyle(.bordered)
                case .denied:
                    Text(copy.ui(.denied)).foregroundStyle(content.color("error"))
                case .idle:
                    // A pushed section can sit idle after a resume cleared it; offer a manual reload.
                    if section.search == nil { Button(copy.ui(.retry), action: retry).buttonStyle(.bordered) }
                case .loaded:
                    loaded
                }
            }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(copy.section(section.id)).navigationBarTitleDisplayMode(.inline)
        .background(content.color("background")).foregroundStyle(content.color("foreground"))
        .task { if section.search == nil && state.phase == .idle { store.load(section) } }
    }
    private func runSearch() { if searchable { store.load(section, search: term) } }
    private func retry() { if section.search == nil { store.load(section) } else { runSearch() } }
    @ViewBuilder private var loaded: some View {
        ForEach(state.page.summary) { item in
            VStack(alignment: .leading, spacing: 4) {
                Text(copy.summary(item.id)).font(.headline)
                Text(verbatim: display(item.value))
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
        if section.items != nil {
            if state.page.records.isEmpty { Text(copy.ui(.empty)) }
            ForEach(state.page.records) { record in
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: record.title ?? copy.ui(.unknown)).font(.headline)
                    if let detail = record.detail { Text(verbatim: detail) }
                    if let date = record.date { Text(date, format: .dateTime) }
                    else if let text = record.dateText { Text(verbatim: text) }
                    if let status = record.status { Text(verbatim: status).foregroundStyle(content.color("muted")) }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(16)
                .background(content.color("surface"), in: RoundedRectangle(cornerRadius: 10))
            }
            if state.moreFailed { Text(copy.ui(.moreFailed)).foregroundStyle(content.color("error")) }
            if state.page.truncated { Text(WorkspaceCopy.fill(copy.ui(.truncated), ["max": store.maxItems])).font(.footnote) }
            if state.page.incomplete { Text(copy.ui(.incomplete)).foregroundStyle(content.color("error")) }
            if state.page.cursor != nil {
                Button(copy.ui(.loadMore)) { store.load(section, more: true) }
                    .buttonStyle(.bordered).disabled(state.loadingMore)
            }
        }
    }
    private func display(_ value: WorkspaceDisplay?) -> String {
        switch value {
        case .some(.text(let text)): return text
        case .some(.flag(let flag)): return flag ? copy.ui(.yes) : copy.ui(.no)
        case .none: return copy.ui(.unknown)
        }
    }
}

/// Wraps verified export bytes for the system file exporter; the app itself writes no file.
struct ExportDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    let data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct PatientPrivacyView: View {
    @ObservedObject var model: PatientPrivacy
    let copy: WorkspaceCopy
    let content: MobileContent
    let fileName: String
    let signOut: () -> Void
    @State private var saving = false
    @State private var saveResult: PrivacyText?
    private var exportStatus: PrivacyText? {
        switch model.step {
        case .exporting: return .exporting
        case .exported: return .exported
        case .exportFailed: return .exportFailed
        case .rateLimited: return .rateLimited
        case .denied: return .denied
        default: return nil
        }
    }
    private var erasureStatus: PrivacyText? {
        switch model.step {
        case .erasing: return .erasing
        case .erasureFailed: return .erasureFailed
        case .erasure(.reviewRequired): return .reviewRequired
        case .erasure(.inProgress): return .inProgress
        case .erasure(.requestChanged): return .requestChanged
        case .erasure(.retryRequired): return .retryRequired
        case .erasure(.erased): return .erased
        default: return nil
        }
    }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(copy.privacy(.title)).font(.largeTitle).accessibilityAddTraits(.isHeader)
                Text(copy.privacy(.exportBody))
                Button(copy.privacy(.export)) { saveResult = nil; model.export() }
                    .buttonStyle(.borderedProminent).disabled(model.busy || model.step == .confirmErasure)
                if let exportStatus { Text(copy.privacy(exportStatus)) }
                if model.exportData != nil {
                    Button(copy.privacy(.save)) { saving = true }.buttonStyle(.borderedProminent)
                    Button(copy.privacy(.discard)) { saveResult = nil; model.discardExport() }.buttonStyle(.bordered)
                }
                if let saveResult { Text(copy.privacy(saveResult)) }
                Divider()
                Text(copy.privacy(.erasureBody))
                if model.step == .confirmErasure {
                    Text(copy.privacy(.confirmTitle)).font(.title2).accessibilityAddTraits(.isHeader)
                    Text(copy.privacy(.confirmBody))
                    Button(copy.privacy(.confirm), role: .destructive, action: model.confirmErasure).buttonStyle(.bordered)
                    Button(copy.privacy(.keep), action: model.keepAccount).buttonStyle(.borderedProminent)
                } else if model.step != .erasure(.erased) {
                    Button(copy.privacy(.erase), role: .destructive) { saveResult = nil; model.askErasure() }
                        .buttonStyle(.bordered).disabled(model.busy)
                }
                if let erasureStatus { Text(copy.privacy(erasureStatus)) }
                if model.step == .erasure(.erased) {
                    Button(content.text("signOut"), action: signOut).buttonStyle(.borderedProminent)
                }
            }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(copy.privacy(.title)).navigationBarTitleDisplayMode(.inline)
        .background(content.color("background")).foregroundStyle(content.color("foreground"))
        .fileExporter(isPresented: $saving, document: model.exportData.map(ExportDocument.init(data:)),
                      contentType: .json, defaultFilename: fileName) { result in
            switch result {
            case .success:
                saveResult = .saved
                model.discardExport()
            case .failure:
                saveResult = .saveFailed
            }
        }
    }
}

struct AssistantView: View {
    @ObservedObject var model: AssistantChat
    let copy: WorkspaceCopy
    let content: MobileContent
    @State private var draft = ""
    private var status: AssistantText? {
        switch model.step {
        case .failed: return .failed
        case .limited: return .limit
        case .rejected: return .rejected
        case .stopped: return .stopped
        case .tooLong: return .tooLong
        case .denied: return .denied
        case .idle, .sending: return nil
        }
    }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(copy.assistant(.title)).font(.largeTitle).accessibilityAddTraits(.isHeader)
                Text(copy.assistant(.disclosure)).padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .background(content.color("surface"), in: RoundedRectangle(cornerRadius: 10))
                Text(copy.assistant(.human)).font(.footnote)
                if let site = PublicSiteStore.site {
                    NavigationLink(site.contactLabel) { PublicSitePage(site: site, id: .contact, content: content) }
                        .accessibilityIdentifier(NativeUITestProtocol.publicPagePrefix + PublicPageID.contact.rawValue)
                }
                if !model.started && model.step != .sending {
                    Button(copy.assistant(.start), action: model.start).buttonStyle(.borderedProminent).disabled(!model.available)
                }
                ForEach(model.turns) { turn in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(copy.assistant(turn.fromPerson ? .you : .assistant)).font(.caption.bold())
                        Text(verbatim: turn.text).textSelection(.enabled)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(12)
                    .background(content.color(turn.fromPerson ? "background" : "surface"), in: RoundedRectangle(cornerRadius: 10))
                }
                if let status {
                    Text(WorkspaceCopy.fill(copy.assistant(status), ["max": model.maxMessageLength]))
                        .foregroundStyle(content.color("error"))
                }
                if let remaining = model.remaining {
                    Text(verbatim: WorkspaceCopy.fill(copy.assistant(.remaining), ["count": remaining])).font(.footnote)
                }
                if model.step == .sending {
                    ProgressView(copy.assistant(.thinking))
                    Button(copy.assistant(.stop), action: model.stop).buttonStyle(.bordered)
                }
                if model.started {
                    TextField(copy.assistant(.placeholder), text: $draft, axis: .vertical)
                        .textFieldStyle(.roundedBorder).accessibilityIdentifier(NativeUITestProtocol.assistantInput)
                    Button(copy.assistant(.send)) { if model.send(draft) { draft = "" } }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.step == .sending || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Button(copy.assistant(.restart)) { draft = ""; model.restart() }.buttonStyle(.bordered)
                }
            }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle(copy.assistant(.title)).navigationBarTitleDisplayMode(.inline)
        .background(content.color("background")).foregroundStyle(content.color("foreground"))
    }
}

struct CareMessagesView: View {
    @ObservedObject var model: CareMessages
    let copy: WorkspaceCopy
    let content: MobileContent
    @State private var draft = ""
    private var status: MessageText? {
        switch model.step {
        case .sending: return .sending
        case .sent: return .sent
        case .unconfirmed: return .unconfirmed
        case .tooLong: return .tooLong
        case .suspended: return .suspended
        default: return nil
        }
    }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(copy.messages(.title)).font(.largeTitle).accessibilityAddTraits(.isHeader)
                if let contact = model.selected {
                    Button(copy.messages(.back)) { draft = ""; model.select(nil) }.disabled(model.step == .sending)
                    Text(verbatim: contact.name ?? copy.ui(.unknown)).font(.title2).accessibilityAddTraits(.isHeader)
                    Button(copy.messages(.refresh), action: model.refresh).buttonStyle(.bordered).disabled(model.busy)
                    if model.step == .loading { ProgressView(copy.ui(.loading)) }
                    if model.history.isEmpty && model.step == .loaded { Text(copy.messages(.noHistory)) }
                    ForEach(model.history) { message in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: message.text)
                            if let time = message.time { Text(time, format: .dateTime).font(.caption) }
                        }
                        .frame(maxWidth: .infinity, alignment: message.fromMe ? .trailing : .leading).padding(12)
                        .background(content.color(message.fromMe ? "background" : "surface"), in: RoundedRectangle(cornerRadius: 10))
                    }
                    TextField(copy.messages(.placeholder), text: $draft, axis: .vertical)
                        .textFieldStyle(.roundedBorder).accessibilityIdentifier(NativeUITestProtocol.messagesInput)
                        .disabled(model.busy)
                    // The draft stays until the server confirms the send, so an unconfirmed message is not lost.
                    Button(copy.messages(.send)) { model.send(draft) }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } else {
                    Text(copy.messages(.contacts)).font(.title2).accessibilityAddTraits(.isHeader)
                    if model.step == .loading { ProgressView(copy.ui(.loading)) }
                    if model.step == .loaded && model.contacts.isEmpty { Text(copy.messages(.noContacts)) }
                    ForEach(model.contacts) { contact in
                        Button(contact.name ?? copy.ui(.unknown)) { draft = ""; model.select(contact) }.buttonStyle(.bordered)
                    }
                    if model.step == .failed || model.step == .denied {
                        Button(copy.ui(.retry), action: model.loadContacts).buttonStyle(.bordered)
                    }
                }
                if model.step == .failed { Text(copy.ui(.failed)).foregroundStyle(content.color("error")) }
                if model.step == .denied { Text(copy.ui(.denied)).foregroundStyle(content.color("error")) }
                if let status { Text(WorkspaceCopy.fill(copy.messages(status), ["max": model.maxMessageLength])) }
                else if model.interrupted { Text(copy.messages(.unconfirmed)).foregroundStyle(content.color("error")) }
            }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
        }
        .onChange(of: model.step) { step in if step == .sent { draft = "" } }
        .navigationTitle(copy.messages(.title)).navigationBarTitleDisplayMode(.inline)
        .background(content.color("background")).foregroundStyle(content.color("foreground"))
        .task { if model.selected == nil && model.step == .idle { model.loadContacts() } }
    }
}
