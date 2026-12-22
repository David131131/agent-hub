#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
static void out(NSString *m) { FILE *f = fopen("/tmp/probe-native.log", "a"); fprintf(f, "%s\n", m.UTF8String); fclose(f); }
int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    UNUserNotificationCenter *c = UNUserNotificationCenter.currentNotificationCenter;
    [c getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *s) { out([NSString stringWithFormat:@"status before=%ld", (long)s.authorizationStatus]); }];
    [c requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionBadge | UNAuthorizationOptionSound
      completionHandler:^(BOOL ok, NSError *e) { out([NSString stringWithFormat:@"authorization granted=%d error=%@", ok, e]); }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
      [c getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *s) { out([NSString stringWithFormat:@"status after 10s=%ld", (long)s.authorizationStatus]); exit(0); }];
    });
    [NSApp run];
  }
}
