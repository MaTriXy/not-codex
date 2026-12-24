package expo.modules.notcodexcomposereditor

import android.app.Activity
import android.content.Context
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.LinearLayout
import java.time.Duration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ComposerTouchTest {
  private val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
  private val editor = SelectionAwareEditText(activity).apply {
    setText((1..40).joinToString("\n") { "Line $it alpha beta gamma" })
  }
  private val downTime = SystemClock.uptimeMillis()

  private fun scrolledToBottom() {
    activity.setContentView(editor, ViewGroup.LayoutParams(600, 300))
    shadowOf(Looper.getMainLooper()).idle()
    editor.requestFocus()
    editor.setSelection(editor.text.length)
    val padding = editor.totalPaddingTop + editor.totalPaddingBottom
    editor.scrollTo(0, editor.layout.height - (editor.height - padding))
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun touch(action: Int, x: Float, y: Float) {
    val pointer = MotionEvent.PointerProperties().apply { toolType = MotionEvent.TOOL_TYPE_FINGER }
    val coords = MotionEvent.PointerCoords().also {
      it.x = x
      it.y = y
      it.pressure = 1f
      it.size = 1f
    }
    val event = MotionEvent.obtain(
      downTime, SystemClock.uptimeMillis(), action, 1, arrayOf(pointer), arrayOf(coords),
      0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
    )
    editor.dispatchTouchEvent(event)
    event.recycle()
  }

  private fun holdPastLongPressTimeout() {
    shadowOf(Looper.getMainLooper())
      .idleFor(Duration.ofMillis(ViewConfiguration.getLongPressTimeout() + 100L))
  }

  @Test
  fun dragAtTheScrollLimitDoesNotSelectAWord() {
    scrolledToBottom()
    val bottom = editor.scrollY
    assertNotEquals(0, bottom)
    val slop = ViewConfiguration.get(activity).scaledTouchSlop

    touch(MotionEvent.ACTION_DOWN, 40f, 250f)
    touch(MotionEvent.ACTION_MOVE, 40f, 250f - slop * 3)
    holdPastLongPressTimeout()

    assertEquals(bottom, editor.scrollY)
    assertEquals(editor.selectionStart, editor.selectionEnd)
  }

  @Test
  fun releasingAScrollPreservesTheCaret() {
    scrolledToBottom()
    val bottom = editor.scrollY
    val caret = editor.selectionStart
    touch(MotionEvent.ACTION_DOWN, 40f, 40f)
    touch(MotionEvent.ACTION_MOVE, 40f, 220f)
    touch(MotionEvent.ACTION_UP, 40f, 220f)
    shadowOf(Looper.getMainLooper()).idle()

    assertTrue(editor.scrollY < bottom)
    assertEquals(caret, editor.selectionStart)
    assertEquals(caret, editor.selectionEnd)
  }

  @Test
  fun brailleDoneDoesNotAdvanceToTheNextField() {
    val other = EditText(activity)
    activity.setContentView(
      LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        addView(editor, 600, 300)
        addView(other, 600, 100)
      }
    )
    shadowOf(Looper.getMainLooper()).idle()
    editor.requestFocus()
    val info = EditorInfo()
    editor.onCreateInputConnection(info)
    assertEquals(EditorInfo.IME_ACTION_DONE, info.imeOptions and EditorInfo.IME_MASK_ACTION)
    editor.onEditorAction(EditorInfo.IME_ACTION_DONE)
    assertTrue(editor.hasFocus())
  }

  @Test
  fun delayedBlurKeepsTheOtherFieldsKeyboard() {
    val other = EditText(activity)
    activity.setContentView(
      LinearLayout(activity).apply {
        addView(editor, 300, 200)
        addView(other, 300, 200)
      }
    )
    shadowOf(Looper.getMainLooper()).idle()
    other.requestFocus()
    val imm = activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
    imm.showSoftInput(other, 0)
    assertTrue(shadowOf(imm).isSoftInputVisible)
    editor.blurEditor()
    assertTrue(other.hasFocus())
    assertTrue(shadowOf(imm).isSoftInputVisible)
  }

  @Test
  fun stillLongPressSelectsAWord() {
    scrolledToBottom()

    touch(MotionEvent.ACTION_DOWN, 40f, 250f)
    holdPastLongPressTimeout()

    assertNotEquals(editor.selectionStart, editor.selectionEnd)
  }
}
