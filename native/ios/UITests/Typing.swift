import XCTest

/// A slow simulator can miss the first tap, and typing then fails with "no keyboard focus". The keyboard shows that the
/// field is ready; a field that never gets it still fails in `typeText`.
func enter(_ text: String, into field: XCUIElement) {
    for _ in 0..<3 {
        field.tap()
        if XCUIApplication().keyboards.firstMatch.waitForExistence(timeout: 5) { break }
    }
    field.typeText(text)
}
