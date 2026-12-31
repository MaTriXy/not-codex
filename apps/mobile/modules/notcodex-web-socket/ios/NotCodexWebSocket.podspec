Pod::Spec.new do |s|
  s.name = 'NotCodexWebSocket'
  s.version = '1.0.0'
  s.summary = 'WebSocket client with permessage-deflate for Not Codex mobile.'
  s.description = 'React Native ships SocketRocket on iOS, which never negotiates compression. This module dials the Not Codex server through URLSessionWebSocketTask, which offers permessage-deflate on its own.'
  s.author = 'Not Codex'
  s.homepage = 'https://notcodex.bpro.dev'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
