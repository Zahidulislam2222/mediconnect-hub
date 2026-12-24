import XCTest

/// A slow simulator can miss the first tap, and typing then fails with "no keyboard focus". The keyboard shows that the
/// field is ready; a field that never gets it still fails in `typeText`.
func enter(_ text: String, into field: XCUIElement, in app: XCUIApplication = XCUIApplication()) {
    for _ in 0..<3 {
        field.tap()
        if app.keyboards.firstMatch.waitForExistence(timeout: 5) { break }
    }
    field.typeText(text)
}
