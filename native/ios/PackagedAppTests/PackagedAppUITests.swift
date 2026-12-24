import XCTest

/// Drives an app that is already installed; the packaging job names it. This target has no app of its own, so it builds in seconds
/// and cannot replace the packed one.
final class PackagedAppUITests: XCTestCase {
    func testPackedAppReachesItsSignInService() throws {
        continueAfterFailure = false
        let identifier = try XCTUnwrap(ProcessInfo.processInfo.environment["PACKAGED_APP"], "the packaging job names the app")
        let app = XCUIApplication(bundleIdentifier: identifier); app.launch()
        let open = app.buttons["Log in"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 30)); open.tap()
        XCTAssertTrue(app.buttons["Sign in"].waitForExistence(timeout: 30), "the app has no connection settings for its region")
        XCTAssertFalse(app.buttons["Create account"].exists)
        app.buttons["Forgot password?"].tap()
        // Nobody can own an address under .test. The service answers unknown people like known ones and sends nothing.
        enter("nobody@example.test", into: app.textFields["Email"], in: app)
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.secureTextFields["New password"].waitForExistence(timeout: 60), "the sign-in service did not answer")
    }
}
