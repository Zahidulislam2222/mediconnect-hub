import XCTest

final class NativeUITests: XCTestCase {
    func testUnconfiguredAppLaunchesAndBlocksSignIn() {
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.staticTexts["MediConnect"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Care that stays\nwith you."].exists)
        app.buttons["Log in"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["This app's connection is not available yet."].exists)
        XCTAssertFalse(app.buttons["Sign in"].exists)
        app.buttons["Home"].tap()
        XCTAssertTrue(app.staticTexts["Care that stays\nwith you."].exists)
    }
    func testJourneySupportsLargeTextAndScrollingToQualification() {
        let app = XCUIApplication()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        XCTAssertTrue(app.buttons["Log in"].firstMatch.waitForExistence(timeout: 10))
        // The qualifying notice is canonical copy from the bundled journey.json, not a hardcoded phrase.
        let journeyURL = Bundle(for: Self.self).url(forResource: "journey", withExtension: "json")
        let journey = journeyURL.flatMap { try? Data(contentsOf: $0) }
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let notice = journey?["notice"] as? String ?? ""
        XCTAssertFalse(notice.isEmpty)
        let qualification = app.staticTexts.matching(NSPredicate(format: "label == %@", notice)).firstMatch
        for _ in 0..<40 {
            if qualification.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(qualification.isHittable)
        app.swipeUp()
        app.buttons.matching(identifier: "Log in").element(boundBy: 1).tap()
        XCTAssertTrue(app.staticTexts["This app's connection is not available yet."].exists)
    }
}
