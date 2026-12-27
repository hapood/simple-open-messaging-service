#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>
#include <stdbool.h>

// Static presentation only. Rust supplies launch state; this adapter neither
// reads preferences nor decides when the page is ready. The owning NSWindow retains the overlay.
static char SomsLaunchKey;
static NSColor *SomsColor(unsigned rgb) {
    return [NSColor colorWithSRGBRed:((rgb >> 16) & 255) / 255.0
                              green:((rgb >> 8) & 255) / 255.0
                               blue:(rgb & 255) / 255.0 alpha:1];
}

@interface SomsLaunchLogo : NSView
@end
@implementation SomsLaunchLogo
- (BOOL)isFlipped { return YES; }
- (void)drawRect:(NSRect)dirtyRect {
    [NSGraphicsContext saveGraphicsState];
    NSAffineTransform *transform = [NSAffineTransform transform];
    [transform translateXBy:self.bounds.size.width / 2 yBy:self.bounds.size.height / 2];
    [transform scaleBy:MIN(self.bounds.size.width, self.bounds.size.height) / 108.0 * 1.14];
    [transform translateXBy:-54 yBy:-54];
    [transform concat];
    // Match the web mark's 108-unit canvas and 1.14 artwork scale.
    NSBezierPath *bubble = [NSBezierPath bezierPath];
    [bubble moveToPoint:NSMakePoint(54, 17)];
    [bubble curveToPoint:NSMakePoint(93, 52) controlPoint1:NSMakePoint(76, 17) controlPoint2:NSMakePoint(93, 32)];
    [bubble curveToPoint:NSMakePoint(55, 86) controlPoint1:NSMakePoint(93, 72) controlPoint2:NSMakePoint(76, 86)];
    [bubble curveToPoint:NSMakePoint(35, 82) controlPoint1:NSMakePoint(48, 86) controlPoint2:NSMakePoint(41, 85)];
    [bubble lineToPoint:NSMakePoint(25, 87)];
    [bubble lineToPoint:NSMakePoint(28, 76)];
    [bubble curveToPoint:NSMakePoint(15, 52) controlPoint1:NSMakePoint(20, 68) controlPoint2:NSMakePoint(15, 61)];
    [bubble curveToPoint:NSMakePoint(54, 17) controlPoint1:NSMakePoint(15, 32) controlPoint2:NSMakePoint(32, 17)];
    [bubble closePath];
    [SomsColor(0xf8f4ec) setFill];
    [bubble fill];
    [SomsColor(0xbbaf9f) setStroke];
    bubble.lineWidth = 1.5;
    [bubble stroke];
    NSBezierPath *mark = [NSBezierPath bezierPath];
    [mark moveToPoint:NSMakePoint(35, 66)];
    [mark lineToPoint:NSMakePoint(35, 38)];
    [mark lineToPoint:NSMakePoint(55, 55)];
    [mark lineToPoint:NSMakePoint(75, 38)];
    [mark lineToPoint:NSMakePoint(75, 66)];
    mark.lineWidth = 8;
    mark.lineCapStyle = NSLineCapStyleRound;
    mark.lineJoinStyle = NSLineJoinStyleRound;
    [SomsColor(0x19212a) setStroke];
    [mark stroke];
    [SomsColor(0x19212a) setFill];
    for (int x = 35; x <= 75; x += 40) {
        for (int y = 38; y <= 66; y += 28) {
            [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(x - 6.5, y - 6.5, 13, 13)] fill];
        }
    }
    [SomsColor(0xf04b3a) setFill];
    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(48, 48, 14, 14)] fill];
    [NSGraphicsContext restoreGraphicsState];
}
@end

@interface SomsLaunchView : NSView
@property(nonatomic, strong) SomsLaunchLogo *logo;
@property(nonatomic, strong) NSView *brand;
@property(nonatomic, strong) NSTextField *title;
@property(nonatomic, strong) NSTextField *tagline;
@property(nonatomic, strong) NSTextField *status;
@property(nonatomic) BOOL chinese;
@property(nonatomic) BOOL dismissing;
@end

@implementation SomsLaunchView
- (BOOL)isFlipped { return YES; }
- (BOOL)isOpaque { return YES; }
- (NSView *)hitTest:(NSPoint)point { return self; }
- (instancetype)initWithFrame:(NSRect)frame {
    if (!(self = [super initWithFrame:frame])) return nil;
    self.wantsLayer = YES;
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.chinese = [NSLocale.preferredLanguages.firstObject hasPrefix:@"zh"];
    self.logo = [[SomsLaunchLogo alloc] initWithFrame:NSMakeRect(0, 0, 96, 96)];
    self.logo.wantsLayer = YES;
    self.brand = [[NSView alloc] initWithFrame:NSZeroRect];
    self.brand.wantsLayer = YES;
    self.brand.hidden = YES;
    self.title = [NSTextField labelWithString:@"SOMS.im"];
    self.title.font = [NSFont boldSystemFontOfSize:28];
    self.title.alignment = NSTextAlignmentCenter;
    self.tagline = [NSTextField wrappingLabelWithString:self.chinese ? @"开放聊天，简单即时" : @"Open chat. Simple and instant."];
    self.tagline.font = [NSFont systemFontOfSize:12];
    self.tagline.alignment = NSTextAlignmentCenter;
    self.status = [NSTextField labelWithString:@""];
    self.status.font = [NSFont systemFontOfSize:12];
    self.status.hidden = YES;
    [self.brand addSubview:self.title];
    [self.brand addSubview:self.tagline];
    [self addSubview:self.logo];
    [self addSubview:self.brand];
    [self addSubview:self.status];
    [self setAccessibilityElement:YES];
    [self setAccessibilityRole:NSAccessibilityGroupRole];
    [self setAccessibilityLabel:@"SOMS.im"];
    return self;
}
- (void)layout {
    [super layout];
    CGFloat width = self.bounds.size.width;
    CGFloat height = self.bounds.size.height;
    self.logo.frame = NSMakeRect((width - 96) / 2, (height - 96) / 2, 96, 96);
    self.brand.frame = NSMakeRect(24, round(height / 2) + 66, MAX(0, width - 48), 72);
    // The brand container uses AppKit's bottom-up coordinates.
    self.title.frame = NSMakeRect(0, 38, self.brand.bounds.size.width, 34);
    self.tagline.frame = NSMakeRect(0, 0, self.brand.bounds.size.width, 28);
    self.status.frame = NSMakeRect(24, height - 48, MAX(0, width - 48), 20);
}
- (void)applyDark:(BOOL)dark stage:(int)stage {
    self.layer.backgroundColor = SomsColor(dark ? 0x11161b : 0xf3f3f1).CGColor;
    self.title.textColor = SomsColor(dark ? 0xf0f1f2 : 0x19212a);
    self.tagline.textColor = SomsColor(dark ? 0xa9adb1 : 0x5b5349);
    self.status.textColor = dark ? SomsColor(0xa9adb1) : [SomsColor(0x19212a) colorWithAlphaComponent:0.67];
    NSArray<NSString *> *labels = self.chinese
        ? @[@"正在启动…", @"正在恢复会话…", @"正在连接服务器…", @"即将就绪…", @"启动耗时较长，仍在准备…", @"启动遇到问题，请关闭窗口后重新打开应用。"]
        : @[@"Starting…", @"Restoring session…", @"Connecting to server…", @"Almost ready…", @"Taking longer than usual. Still starting…", @"Couldn't finish starting up. Close the window and reopen the app."];
    self.status.stringValue = labels[MAX(0, MIN(stage, 5))];
}
- (void)viewWillMoveToWindow:(NSWindow *)newWindow {
    if (!newWindow) {
        [self.layer removeAllAnimations];
        [self.logo.layer removeAllAnimations];
        [self.brand.layer removeAllAnimations];
    }
    [super viewWillMoveToWindow:newWindow];
}
@end

void soms_launch_install(void *rawWindow, bool dark) {
    NSCAssert(NSThread.isMainThread, @"launch presentation must run on the main thread");
    NSWindow *window = (__bridge NSWindow *)rawWindow;
    SomsLaunchView *view = [[SomsLaunchView alloc] initWithFrame:window.contentView.bounds];
    [view applyDark:dark stage:0];
    window.backgroundColor = SomsColor(dark ? 0x11161b : 0xf3f3f1);
    objc_setAssociatedObject(window, &SomsLaunchKey, view, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [window.contentView addSubview:view];
    // Let AppKit's event loop commit the first frame. Forcing display/transaction flush here would
    // re-enter Tao's draw callback while its launch-event lock is still held.
    [view layoutSubtreeIfNeeded];
    // The native surface stays static; brand motion belongs to the web application.
}

void soms_launch_raise(void *rawWindow) {
    NSWindow *window = (__bridge NSWindow *)rawWindow;
    SomsLaunchView *view = objc_getAssociatedObject(window, &SomsLaunchKey);
    if (!view || view.dismissing) return;
    [window.contentView addSubview:view positioned:NSWindowAbove relativeTo:nil];
    [view layoutSubtreeIfNeeded];
}

void soms_launch_present(void *rawWindow, int stage, bool dark, bool finished) {
    NSCAssert(NSThread.isMainThread, @"launch presentation must run on the main thread");
    NSWindow *window = (__bridge NSWindow *)rawWindow;
    SomsLaunchView *view = objc_getAssociatedObject(window, &SomsLaunchKey);
    if (!view || view.dismissing || !view.window) return;
    [view applyDark:dark stage:stage];
    if (!finished) return;
    view.dismissing = YES;
    // The overlay remains opaque until Rust accepts a renderer-ready fact. No timer reveals content.
    [view.logo.layer removeAllAnimations];
    [view.brand.layer removeAllAnimations];
    window.backgroundColor = SomsColor(dark ? 0x11161b : 0xf3f3f1);
    [view removeFromSuperview];
    objc_setAssociatedObject(window, &SomsLaunchKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
