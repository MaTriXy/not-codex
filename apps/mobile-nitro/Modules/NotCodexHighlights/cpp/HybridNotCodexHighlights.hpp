#pragma once

#include <NotCodexHighlights/HybridNotCodexHighlightsSpec.hpp>

namespace margelo::nitro::app::notcodexhighlights {

class HybridNotCodexHighlights : public HybridNotCodexHighlightsSpec {
public:
  HybridNotCodexHighlights() = default;

  std::optional<ArrayBuffer> tokenize(const std::string& source, double language) override;
};

} // namespace margelo::nitro::app::notcodexhighlights
