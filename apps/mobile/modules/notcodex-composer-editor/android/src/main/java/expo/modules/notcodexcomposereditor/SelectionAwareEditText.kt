package expo.modules.notcodexcomposereditor

import android.content.ClipboardManager
import android.content.Context
import android.text.InputType
import android.text.method.Touch
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import kotlin.math.abs

internal class SelectionAwareEditText(context: Context) : EditText(context) {
  var selectionListener: ((Int, Int) -> Unit)? = null
  var pasteImagesListener: ((List<String>) -> Unit)? = null

  var submitListener: ((Boolean) -> Unit)? = null
  var submitEnabled = false
  var returnSends = true
  private var touchDownScrollX = 0
  private var touchDownScrollY = 0
  private var touchDownCaret = -1
  private var touchDownX = 0f
  private var touchDownY = 0f
  private var touchDragged = false
  private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop

  init {
    isSingleLine = false
    minLines = 1
    inputType =
      InputType.TYPE_CLASS_TEXT or
      InputType.TYPE_TEXT_FLAG_MULTI_LINE or
      InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
    // Done from a braille keyboard must not move focus to the next field.
    imeOptions = EditorInfo.IME_ACTION_DONE
  }

  fun blurEditor() {
    val focused = rootView.findFocus()
    if (focused != null && focused !== this && focused.onCheckIsTextEditor()) return
    clearFocus()
    val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
    imm?.hideSoftInputFromWindow(windowToken, 0)
  }

  // A null result leaves Return to Android. A true result requests the alternate action.
  // No composing-text guard: some IMEs keep a composing region over the last word while hardware typing.
  private fun returnSubmission(keyCode: Int, event: KeyEvent): Boolean? {
    val isReturn = keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
    if (!isReturn || !canSubmit() || !isFromPhysicalKeyboard(event)) return null
    return if (returnSends) {
      when {
        event.hasNoModifiers() -> false
        event.hasModifiers(KeyEvent.META_CTRL_ON) -> true
        else -> null
      }
    } else {
      when {
        event.hasModifiers(KeyEvent.META_CTRL_ON) -> false
        event.hasModifiers(KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON) -> true
        else -> null
      }
    }
  }

  private fun canSubmit(): Boolean =
    submitEnabled && submitListener != null && isEnabled

  // IMEs can send Return from device 0 without FLAG_SOFT_KEYBOARD, so only a real alphabetic keyboard counts.
  private fun isFromPhysicalKeyboard(event: KeyEvent): Boolean {
    val device = event.device
    return (event.flags and KeyEvent.FLAG_SOFT_KEYBOARD) == 0 &&
      device != null &&
      !device.isVirtual &&
      device.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    val alternate = returnSubmission(keyCode, event)
    if (alternate != null) {
      // A held Return repeats; send once and swallow the repeats instead of typing newlines.
      if (event.repeatCount == 0) submitListener?.invoke(alternate)
      return true
    }
    return super.onKeyDown(keyCode, event)
  }

  // Releasing a drag that scrolled the text makes ArrowKeyMovementMethod pull the caret into view.
  // Finish Touch's drag and cancel the release instead, so the caret stays where it was.
  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      touchDownScrollX = scrollX
      touchDownScrollY = scrollY
      touchDownCaret = if (selectionStart == selectionEnd) selectionStart else -1
      touchDownX = event.x
      touchDownY = event.y
    }
    updateTouchDragged(event)
    val releasesScroll =
      event.actionMasked == MotionEvent.ACTION_UP &&
        event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER &&
        touchDownCaret >= 0 &&
        selectionStart == touchDownCaret &&
        selectionEnd == touchDownCaret &&
        (scrollX != touchDownScrollX || scrollY != touchDownScrollY)
    if (!releasesScroll) return super.onTouchEvent(event)
    Touch.onTouchEvent(this, text, event)
    val cancel = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
    return try {
      super.onTouchEvent(cancel)
    } finally {
      cancel.recycle()
    }
  }

  // Touch drops a pending long press only if a drag scrolls, so at a scroll limit it would select.
  override fun performLongClick(): Boolean = !touchDragged && super.performLongClick()

  // Latched until the touch ends, so sliding back within slop does not re-enable the long press.
  private fun updateTouchDragged(event: MotionEvent) {
    touchDragged = when (event.actionMasked) {
      MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> false
      MotionEvent.ACTION_MOVE -> touchDragged || (
        event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER &&
          (abs(event.x - touchDownX) >= touchSlop || abs(event.y - touchDownY) >= touchSlop)
        )
      else -> touchDragged
    }
  }

  override fun onSelectionChanged(selStart: Int, selEnd: Int) {
    super.onSelectionChanged(selStart, selEnd)
    selectionListener?.invoke(selStart, selEnd)
  }

  override fun onTextContextMenuItem(id: Int): Boolean {
    if (id == android.R.id.paste || id == android.R.id.pasteAsPlainText) {
      val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      val clip = clipboard?.primaryClip
      val imageUris = buildList {
        if (clip != null) {
          for (index in 0 until clip.itemCount) {
            clip.getItemAt(index).uri?.let { uri ->
              val mimeType = context.contentResolver.getType(uri)
              if (mimeType?.startsWith("image/") == true) add(uri.toString())
            }
          }
        }
      }
      if (imageUris.isNotEmpty()) {
        pasteImagesListener?.invoke(imageUris)
        return true
      }
    }
    return super.onTextContextMenuItem(id)
  }
}
