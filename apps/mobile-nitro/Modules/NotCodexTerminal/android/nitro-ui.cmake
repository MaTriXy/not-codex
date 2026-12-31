set(NOT_CODEX_CORE_REPO_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../../..")
set(NOT_CODEX_CORE_GHOSTTY_JNILIBS "${NOT_CODEX_CORE_REPO_ROOT}/apps/mobile/modules/notcodex-terminal/android/src/main/jniLibs")

add_library(notcodex-ghostty-vt SHARED IMPORTED)
set_target_properties(
  notcodex-ghostty-vt
  PROPERTIES IMPORTED_LOCATION "${NOT_CODEX_CORE_GHOSTTY_JNILIBS}/${ANDROID_ABI}/libghostty-vt.so"
)

target_include_directories(
  NotCodexTerminal
  PRIVATE "${NOT_CODEX_CORE_REPO_ROOT}/native/libghostty-vt/include"
)

target_link_libraries(NotCodexTerminal notcodex-ghostty-vt log)

# NotCodexTerminal is linked into NitroUIRuntime as a STATIC archive without --whole-archive,
# so lld drops NotCodexTerminalJni.cpp.o because its Java_* JNI exports are only resolved via dlsym.
target_sources(
  NitroUIRuntime
  PRIVATE "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/NotCodexTerminalJni.cpp"
)
target_include_directories(
  NitroUIRuntime
  PRIVATE "${NOT_CODEX_CORE_REPO_ROOT}/native/libghostty-vt/include"
)
target_link_libraries(NitroUIRuntime PRIVATE notcodex-ghostty-vt log)
