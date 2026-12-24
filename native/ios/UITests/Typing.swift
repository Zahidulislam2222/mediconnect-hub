import XCTest

extension XCUIElement {
    /// A slow simulator can miss the first tap, and typing then fails with "no keyboard focus". The keyboard shows that the
    /// field is ready; a field that never gets it still fails in `typeText`.
    @MainActor func tapAndType(_ text: String) {
        for _ in 0..<3 {
            tap()
            if XCUIApplication().keyboards.firstMatch.waitForExistence(timeout: 5) { break }
        }
        typeText(text)
    }
}
