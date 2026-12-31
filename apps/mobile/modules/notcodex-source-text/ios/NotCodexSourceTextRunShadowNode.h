#pragma once

#include <react/renderer/components/NotCodexSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/NotCodexSourceTextSpec/Props.h>
#include <react/renderer/components/NotCodexSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char NotCodexSourceTextRunComponentName[];

using NotCodexSourceTextRunShadowNode =
    ConcreteViewShadowNode<NotCodexSourceTextRunComponentName, NotCodexSourceTextRunProps,
                           NotCodexSourceTextRunEventEmitter, NotCodexSourceTextRunState>;
} // namespace facebook::react
