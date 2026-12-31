Pod::Spec.new do |s|
  s.name = 'NotCodexPreviewTunnel'
  s.version = '1.0.0'
  s.summary = 'Webview whose localhost is another Not Codex environment.'
  s.description = "Loads an environment's loopback pages on the device through the server's preview tunnel, keeping their localhost origin."
  s.author = 'Not Codex'
  s.homepage = 'https://notcodex.bpro.dev'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
