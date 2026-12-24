#!/bin/bash
set -euo pipefail

module=$(cd "$(dirname "$0")/.." && pwd)
output=$(mktemp -d)
trap 'rm -rf "$output"' EXIT

# Run the actual editor with Catalyst. Only the Expo bridge is replaced.
sed '/^import ExpoModulesCore$/d' "$module/ios/NotCodexComposerEditorView.swift" > "$output/main.swift"
cat >> "$output/main.swift" <<'SWIFT'

public final class AppContext {}
open class ExpoView: UIView {
  public required init(appContext: AppContext? = nil) { super.init(frame: .zero) }
  @available(*, unavailable)
  public required init?(coder: NSCoder) { fatalError("Storyboard initialization is unavailable") }
}
final class EventDispatcher {
  var last: [String: Any] = [:]
  func callAsFunction(_ payload: [String: Any] = [:]) { last = payload }
}
SWIFT
cat "$module/tests/ios/main.swift" >> "$output/main.swift"
sdk=$(xcrun --sdk macosx --show-sdk-path)
xcrun swiftc -target "$(uname -m)-apple-ios16.4-macabi" -sdk "$sdk" \
  -F "$sdk/System/iOSSupport/System/Library/Frameworks" \
  "$output/main.swift" -o "$output/editor-tests"
"$output/editor-tests"
