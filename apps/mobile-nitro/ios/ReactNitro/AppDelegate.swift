import NitroUIApp
import NitroUIDev
import NitroUIRuntime
import NotCodexPlatform
import NotCodexUIKit
import UIKit
import os

@main
final class AppDelegate: NitroUIAppDelegate {
  private static let startupLog = OSLog(subsystem: "com.notcodex.nitrotrial", category: .pointsOfInterest)

  static func markStartupPhase(_ phase: String) {
    os_signpost(.event, log: startupLog, name: "Startup phase", "%{public}@", phase)
  }

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    Self.markStartupPhase("App delegate entered")
    NotCodexStartupPrefetch.shared.start()
    NotCodexRenderWarmup.start()
    nitroUIRegisterAppModules()
    registerDevLoader()
    NotCodexAppEvents.shared.install()
    NotCodexIntentsBridge.install()
    // apps/mobile's GLASS_HEADER_OPTIONS: transparent bar with no hairline shadow and 18 pt heavy title.
    let barAppearance = UINavigationBarAppearance()
    if #available(iOS 26.0, *) {
      barAppearance.configureWithTransparentBackground()
    } else {
      barAppearance.configureWithDefaultBackground()
    }
    barAppearance.shadowColor = .clear
    barAppearance.titleTextAttributes = [
      .font: UIFont.systemFont(ofSize: 18, weight: .heavy)
    ]
    let navigationBar = UINavigationBar.appearance()
    navigationBar.titleTextAttributes = barAppearance.titleTextAttributes
    navigationBar.standardAppearance = barAppearance
    navigationBar.scrollEdgeAppearance = barAppearance
    navigationBar.compactAppearance = barAppearance
    navigationBar.compactScrollEdgeAppearance = barAppearance
    Self.markStartupPhase("Native runtime starting")
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    NotCodexAppEvents.shared.didRegisterForRemoteNotifications(deviceToken: deviceToken)
  }

  func application(
    _ application: UIApplication,
    didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    NotCodexAppEvents.shared.didFailToRegisterForRemoteNotifications(error: error)
  }

  override var keyCommands: [UIKeyCommand]? {
    NotCodexHardwareKeyboardManager.shared.keyCommands()
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == NotCodexHardwareKeyboardManager.commandSelector {
      return NotCodexHardwareKeyboardManager.shared.canPerform(sender: sender)
    }
    return super.canPerformAction(action, withSender: sender)
  }

  @objc func handleNotCodexHardwareKeyboardCommand(_ sender: UIKeyCommand) {
    NotCodexHardwareKeyboardManager.shared.handle(sender)
  }
}
