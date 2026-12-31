#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface NotCodexSourceTextManager : RCTViewManager
@end

@implementation NotCodexSourceTextManager

RCT_EXPORT_MODULE(NotCodexSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface NotCodexSourceTextRunManager : RCTViewManager
@end

@implementation NotCodexSourceTextRunManager

RCT_EXPORT_MODULE(NotCodexSourceTextRun)

- (UIView *)view {
  return nil;
}

@end
