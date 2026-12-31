#pragma once

#include "NotCodexSourceTextShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using NotCodexSourceTextComponentDescriptor =
    ConcreteComponentDescriptor<NotCodexSourceTextShadowNode>;

void NotCodexSourceTextSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react
