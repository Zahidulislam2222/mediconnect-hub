import XCTest

final class PasswordRecoveryUITests: XCTestCase {
    func testRecoveryFormCompletesWithSyntheticProviderOnly() {
        let app = XCUIApplication()
        app.launchArguments = [NativeUITestProtocol.passwordRecovery]
        app.launch()
        let open = app.buttons["Forgot password?"]
        XCTAssertTrue(open.waitForExistence(timeout: 10)); open.tap()
        XCTAssertFalse(app.buttons["Continue"].isEnabled)
        enter("test-user@example.test", into: app.textFields["Email"])
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.secureTextFields["New password"].waitForExistence(timeout: 5))
        enter("123456", into: app.textFields["Verification code"])
        enter("test-password", into: app.secureTextFields["New password"])
        app.buttons["Reset password"].tap()
        XCTAssertTrue(app.staticTexts["Password reset completed. Sign in with your new password."].waitForExistence(timeout: 5))
        app.buttons["Back to sign in"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5))
    }

    func testCancelReopenClearsCredentials() {
        let app = XCUIApplication()
        app.launchArguments = [NativeUITestProtocol.passwordRecovery]
        app.launch()
        let open = app.buttons["Forgot password?"]
        XCTAssertTrue(open.waitForExistence(timeout: 10)); open.tap()
        enter("test-user@example.test", into: app.textFields["Email"])
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.secureTextFields["New password"].waitForExistence(timeout: 5))
        enter("test-password", into: app.secureTextFields["New password"])
        app.buttons["Back to sign in"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5)); open.tap()
        XCTAssertFalse(app.buttons["Continue"].isEnabled)
        XCTAssertFalse(app.secureTextFields["New password"].exists)
    }
}
