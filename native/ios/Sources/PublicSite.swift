import SwiftUI

// Canonical public pages shared with the website (src/content/public-site.json).
enum PublicPageID: String, Decodable, CaseIterable, Identifiable {
    case about, services, clinicians, help, contact
    var id: String { rawValue }
}

struct PublicPageSection: Decodable, Hashable {
    let title: String
    let body: String
}

struct PublicPage: Decodable {
    let eyebrow: String
    let title: String
    let intro: String
    let sections: [PublicPageSection]
    let related: PublicPageID
    let actionLabel: String
    var strings: [String] { [eyebrow, title, intro, actionLabel] + sections.flatMap { [$0.title, $0.body] } }
}

struct PublicSite {
    struct Item: Decodable, Identifiable {
        let id: PublicPageID
        let label: String
    }
    let navigationLabel: String
    let contactLabel: String
    let navigation: [Item]
    private let pages: [PublicPageID: PublicPage]

    init(data: Data) throws {
        struct Document: Decodable {
            let navigationLabel: String
            let contactLabel: String
            let navigation: [Item]
            let pages: [String: PublicPage]
        }
        let document = try JSONDecoder().decode(Document.self, from: data)
        var pages: [PublicPageID: PublicPage] = [:]
        for (key, page) in document.pages {
            guard let id = PublicPageID(rawValue: key) else { throw MobileFailure.configuration }
            pages[id] = page
        }
        let strings = [document.navigationLabel, document.contactLabel] + document.navigation.map(\.label) +
            pages.values.flatMap(\.strings)
        guard Set(pages.keys) == Set(PublicPageID.allCases), !document.navigation.isEmpty,
              Set(document.navigation.map(\.id)).count == document.navigation.count,
              pages.values.allSatisfy({ !$0.sections.isEmpty }),
              strings.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else {
            throw MobileFailure.configuration
        }
        navigationLabel = document.navigationLabel
        contactLabel = document.contactLabel
        navigation = document.navigation
        self.pages = pages
    }

    /// Every page exists after validation; the fallback keeps the type total without force unwraps.
    func page(_ id: PublicPageID) -> PublicPage? { pages[id] }
    func label(_ id: PublicPageID) -> String {
        if id == .contact { return contactLabel }
        return navigation.first { $0.id == id }?.label ?? pages[id]?.eyebrow ?? id.rawValue
    }
    /// Navigation order first, then any page reachable only by a related link (for example contact).
    var allPages: [PublicPageID] {
        let ordered = navigation.map(\.id)
        return ordered + PublicPageID.allCases.filter { !ordered.contains($0) }
    }
}

struct PublicSiteLinks: View {
    let site: PublicSite
    let content: MobileContent
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(site.navigationLabel).font(.headline)
            ForEach(site.allPages) { id in
                NavigationLink(site.label(id)) { PublicSitePage(site: site, id: id, content: content) }
                    .accessibilityIdentifier(NativeUITestProtocol.publicPagePrefix + id.rawValue)
            }
        }
    }
}

struct PublicSitePage: View {
    let site: PublicSite
    let id: PublicPageID
    let content: MobileContent
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if let page = site.page(id) {
                    Text(page.eyebrow).font(.subheadline)
                    Text(page.title).font(.largeTitle).accessibilityAddTraits(.isHeader)
                    Text(page.intro)
                    ForEach(page.sections, id: \.self) { section in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(section.title).font(.title2).accessibilityAddTraits(.isHeader)
                            Text(section.body)
                        }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
                            .background(content.color("surface"), in: RoundedRectangle(cornerRadius: 24))
                    }
                    NavigationLink(page.actionLabel) { PublicSitePage(site: site, id: page.related, content: content) }
                        .buttonStyle(.borderedProminent).foregroundStyle(content.color("onAccent"))
                }
            }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .navigationTitle(site.label(id)).navigationBarTitleDisplayMode(.inline)
        .background(content.color("background")).foregroundStyle(content.color("foreground"))
    }
}

enum PublicSiteStore {
    static let site: PublicSite? = try? PublicSite(data: BundledAssets.data("public-site"))
}
