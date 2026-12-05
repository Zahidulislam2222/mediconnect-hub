import XCTest

final class WorkspaceUITests: XCTestCase {
    private typealias Groups = [String: [String: String]]
    override func setUpWithError() throws {
        try super.setUpWithError()
        continueAfterFailure = false
    }
    private func loadCopy() throws -> Groups {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "mobile-workspace-content", withExtension: "json"))
        return try JSONDecoder().decode(Groups.self, from: Data(contentsOf: url))
    }
    private func text(_ copy: Groups, _ group: String, _ key: String) throws -> String { try XCTUnwrap(copy[group]?[key]) }
    private func launch(_ role: String, large: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [NativeUITestProtocol.workspace, NativeUITestProtocol.workspaceRolePrefix + role]
        if large { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        app.launch()
        return app
    }
    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<16 {
            if element.exists && element.isHittable { return }
            if element.exists && element.frame.maxY < app.frame.midY { app.swipeDown() } else { app.swipeUp() }
        }
        XCTAssertTrue(element.isHittable, "Not reachable: \(element)")
    }
    private func open(_ section: String, in app: XCUIApplication) {
        let link = app.buttons[NativeUITestProtocol.workspaceSectionPrefix + section]
        XCTAssertTrue(link.waitForExistence(timeout: 10), section)
        reveal(link, in: app); link.tap()
    }
    private func back(_ app: XCUIApplication) {
        let button = app.navigationBars.buttons.element(boundBy: 0)
        XCTAssertTrue(button.waitForExistence(timeout: 5)); button.tap()
    }
    private func tapButton(_ title: String, in app: XCUIApplication) {
        let button = app.buttons[title]
        XCTAssertTrue(button.waitForExistence(timeout: 5), title)
        reveal(button, in: app); button.tap()
    }
    private func expectText(_ value: String, in app: XCUIApplication, timeout: TimeInterval = 5) {
        // Label predicate: identifier subscripts reject strings over 128 characters (long disclosure copy).
        let element = app.staticTexts.matching(NSPredicate(format: "label == %@", value)).firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: timeout), value)
    }

    func testPatientListsWebsiteOnlyAndPrivacyRequests() throws {
        let copy = try loadCopy(); let app = launch("patient")
        open("billing", in: app)
        expectText("Synthetic billing", in: app)
        expectText(try text(copy, "summary", "outstandingBalance"), in: app); expectText("7", in: app)
        expectText(try text(copy, "reasons", "payments"), in: app)
        back(app)
        open("consultation", in: app)
        expectText(try text(copy, "reasons", "video"), in: app); expectText(try text(copy, "ui", "websiteOnly"), in: app)
        back(app)
        open("patient-settings", in: app)
        tapButton(try text(copy, "privacy", "export"), in: app)
        XCTAssertTrue(app.buttons[try text(copy, "privacy", "save")].waitForExistence(timeout: 5))
        expectText(try text(copy, "privacy", "exported"), in: app)
        tapButton(try text(copy, "privacy", "discard"), in: app)
        XCTAssertFalse(app.buttons[try text(copy, "privacy", "save")].exists)
        tapButton(try text(copy, "privacy", "erase"), in: app)
        tapButton(try text(copy, "privacy", "keep"), in: app)
        tapButton(try text(copy, "privacy", "erase"), in: app)
        tapButton(try text(copy, "privacy", "confirm"), in: app)
        expectText(try text(copy, "privacy", "reviewRequired"), in: app)
    }

    func testDoctorSearchAndListsAtLargestText() throws {
        let app = launch("doctor", large: true)
        open("clinical-drugs", in: app)
        let field = app.textFields[NativeUITestProtocol.workspaceSearchPrefix + "clinical-drugs"]
        XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap(); field.typeText("aspirin\n")
        expectText("Synthetic clinical-drugs", in: app)
        back(app)
        open("patient-queue", in: app)
        expectText("Synthetic patient-queue", in: app); expectText("SYNTHETIC", in: app)
    }

    func testAdminAndStaffWorkspacesReplaceUnavailableRole() throws {
        let copy = try loadCopy()
        var app = launch("admin")
        open("admin-overview", in: app)
        expectText(try text(copy, "summary", "patientsTotal"), in: app)
        back(app)
        open("admin-system", in: app)
        expectText("Synthetic admin-system", in: app)
        app.terminate()
        app = launch("staff")
        open("staff-tasks", in: app)
        expectText("Synthetic staff-tasks", in: app)
        back(app)
        XCTAssertFalse(app.buttons[NativeUITestProtocol.workspaceSectionPrefix + "admin-overview"].exists)
    }

    func testAssistantDisclosureSendAndRestart() throws {
        let copy = try loadCopy(); let app = launch("patient")
        open("assistant", in: app)
        expectText(try text(copy, "assistant", "disclosure"), in: app)
        // The human contact route is reachable from the assistant itself.
        XCTAssertTrue(app.buttons[NativeUITestProtocol.publicPagePrefix + "contact"].waitForExistence(timeout: 5))
        tapButton(try text(copy, "assistant", "start"), in: app)
        expectText("Synthetic greeting", in: app)
        let input = app.textFields[NativeUITestProtocol.assistantInput].exists
            ? app.textFields[NativeUITestProtocol.assistantInput] : app.textViews[NativeUITestProtocol.assistantInput]
        XCTAssertTrue(input.waitForExistence(timeout: 5)); input.tap(); input.typeText("Where is my bill?")
        tapButton(try text(copy, "assistant", "send"), in: app)
        expectText("Synthetic assistant reply", in: app)
        expectText("Where is my bill?", in: app)
        tapButton(try text(copy, "assistant", "restart"), in: app)
        XCTAssertFalse(app.staticTexts["Synthetic assistant reply"].exists)
        XCTAssertTrue(app.buttons[try text(copy, "assistant", "start")].waitForExistence(timeout: 5))
    }

    func testMessagesSelectContactAndSend() throws {
        let copy = try loadCopy(); let app = launch("doctor")
        open("doctor-messages", in: app)
        tapButton("Synthetic Clinician", in: app)
        expectText("Synthetic hello", in: app)
        let input = app.textFields[NativeUITestProtocol.messagesInput].exists
            ? app.textFields[NativeUITestProtocol.messagesInput] : app.textViews[NativeUITestProtocol.messagesInput]
        XCTAssertTrue(input.waitForExistence(timeout: 5)); input.tap(); input.typeText("Synthetic follow-up")
        tapButton(try text(copy, "messages", "send"), in: app)
        expectText("Synthetic follow-up", in: app)
        expectText(try text(copy, "messages", "sent"), in: app)
    }

    func testPublicPagesOpenFromWelcome() throws {
        let app = XCUIApplication()
        app.launch()
        let about = app.buttons[NativeUITestProtocol.publicPagePrefix + "about"]
        XCTAssertTrue(about.waitForExistence(timeout: 10)); reveal(about, in: app); about.tap()
        expectText("Care starts with a connection.", in: app)
        back(app)
        let contact = app.buttons[NativeUITestProtocol.publicPagePrefix + "contact"]
        reveal(contact, in: app); contact.tap()
        expectText("Start with the right contact.", in: app)
    }
}
