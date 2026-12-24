extension NotCodexComposerEditorView {
  var editor: UITextView { textView }

  func update(_ text: String, echo: Bool = false) throws {
    let document: [String: Any] = [
      "value": text, "tokensJson": "[]", "selection": NSNull(),
      "mostRecentEventCount": nativeEventCount, "isNativeEcho": echo,
    ]
    let data = try JSONSerialization.data(withJSONObject: document)
    setControlledDocumentJson(String(decoding: data, as: UTF8.self))
  }

  func checkDraft(_ expected: String) {
    textViewDidChange(textView)
    precondition(onComposerChange.last["value"] as? String == expected, "Unexpected outgoing draft")
  }
}

let prediction = NSAttributedString(string: "tor", attributes: [.foregroundColor: UIColor.systemGray])
let caret = NSRange(location: 0, length: 0)
do {
  let view = NotCodexComposerEditorView(appContext: nil)
  let prefix = "🛠 Build the edi"
  let offset = prefix.utf16.count
  try view.update(prefix)
  view.editor.selectedRange = NSRange(location: offset, length: 0)
  view.editor.setAttributedMarkedText(prediction, selectedRange: caret)
  precondition(view.editor.text == prefix + "tor", "The keyboard suggestion must stay visible")
  view.checkDraft(prefix)
  precondition(view.onComposerChange.last["selection"] as? [String: Int] == ["start": offset, "end": offset])
  try view.update(prefix, echo: true)
  precondition(view.editor.text == prefix + "tor", "A native echo discarded the suggestion")
  view.editor.unmarkText()
  view.checkDraft(prefix + "tor")
  view.editor.setAttributedMarkedText(prediction, selectedRange: caret)
  try view.update("")
  precondition(view.editor.text == "", "A suggestion remained after sending")
}

do {
  let view = NotCodexComposerEditorView(appContext: nil)
  try view.update("Hello ")
  view.editor.selectedRange = NSRange(location: 6, length: 0)
  let typed = NSAttributedString(string: "にほ", attributes: [.underlineStyle: NSUnderlineStyle.single.rawValue])
  view.editor.setAttributedMarkedText(typed, selectedRange: caret)
  view.checkDraft("Hello にほ")
  view.editor.setMarkedText("日本", selectedRange: NSRange(location: 2, length: 0))
  view.checkDraft("Hello 日本")
}
print("Not Codex composer prediction checks passed")
