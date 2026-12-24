import XCTest

/// Drives an app that is already installed: the packaging job names the packed app of one region and runs this from the scheme of
/// the other one, whose own app has another identifier and does not replace it.
final class PackagedAppUITests: XCTestCase {
    func testPackedAppReachesItsSignInService() throws {
        guard let identifier = ProcessInfo.processInfo.environment["PACKAGED_APP"] else { throw XCTSkip("Only the packaging job has a packed app") }
        let app = XCUIApplication(bundleIdentifier: identifier); app.launch()
        let open = app.buttons["Log in"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 30)); open.tap()
        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 30), "the app has no connection settings for its region")
        XCTAssertFalse(app.buttons["Create account"].exists)
        app.buttons["Forgot password?"].tap()
        // Nobody can own an address under .test. The service answers unknown people like known ones and sends nothing.
        enter("nobody@example.test", into: app.textFields["Email"])
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.secureTextFields["New password"].waitForExistence(timeout: 60), "the sign-in service did not answer")
    }
}
