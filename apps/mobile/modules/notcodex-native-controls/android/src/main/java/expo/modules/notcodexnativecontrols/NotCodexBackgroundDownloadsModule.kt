package expo.modules.notcodexnativecontrols

import com.notcodex.media.beginBackgroundDownload
import com.notcodex.media.endBackgroundDownload
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Keeps the app's network while a download runs in the app. See BackgroundDownloadJob. */
class NotCodexBackgroundDownloadsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NotCodexBackgroundDownloads")

    // Before the download starts: Android only accepts the job while the app is on screen.
    AsyncFunction("begin") { name: String ->
      beginBackgroundDownload(appContext.reactContext ?: error("The app is not active."), name)
    }

    AsyncFunction("end") { id: Int ->
      appContext.reactContext?.let { endBackgroundDownload(it, id) }
      Unit
    }
  }
}
