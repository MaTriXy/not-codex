#import "NotCodexSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "NotCodexSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/NotCodexSourceTextSpec/Props.h>
#import <react/renderer/components/NotCodexSourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface NotCodexSourceTextRun () <RCTT3SourceTextRunViewProtocol>

@end

@implementation NotCodexSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      NotCodexSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const NotCodexSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<NotCodexSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<NotCodexSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> NotCodexSourceTextRunCls(void) {
  return NotCodexSourceTextRun.class;
}

@end
