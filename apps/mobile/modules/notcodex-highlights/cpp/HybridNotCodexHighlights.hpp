#pragma once

#include "HybridNotCodexHighlightsSpec.hpp"

namespace margelo::nitro::notcodexhighlights {

class HybridNotCodexHighlights : public HybridNotCodexHighlightsSpec {
public:
  HybridNotCodexHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::notcodexhighlights
