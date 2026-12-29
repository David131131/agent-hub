// Built at packaging time. This unprivileged helper waits for the old app to exit,
// then exchanges the two bundles on the same filesystem in one operation.
#import <AppKit/AppKit.h>
#import <sys/stat.h>
#import <signal.h>
#import <unistd.h>
#import <stdio.h>

static BOOL bundle(NSString *path, NSString *version) {
    NSDictionary *info = [NSDictionary dictionaryWithContentsOfFile:
        [path stringByAppendingPathComponent:@"Contents/Info.plist"]];
    if (![info[@"CFBundleIdentifier"] isEqual:@"com.agenthub.desktop"]) return NO;
    NSString *shortVersion = info[@"CFBundleShortVersionString"];
    NSString *build = info[@"CFBundleVersion"];
    if ([version rangeOfString:@"^1\\.0\\.0-(beta|rc)\\.[1-9][0-9]{0,8}\\z"
                       options:NSRegularExpressionSearch].location != NSNotFound) {
        NSString *number = [version componentsSeparatedByString:@"."].lastObject;
        NSString *prefix = [version hasPrefix:@"1.0.0-beta."] ? @"0.98." : @"0.99.";
        return [info[@"AgentHubVersion"] isEqual:version] && [shortVersion isEqual:@"1.0.0"] &&
               [build isEqual:[prefix stringByAppendingString:number]];
    }
    return !info[@"AgentHubVersion"] && [shortVersion isEqual:version] && [build isEqual:version] &&
           [version rangeOfString:@"^(0|[1-9][0-9]{0,8})(\\.(0|[1-9][0-9]{0,8})){2}\\z"
                         options:NSRegularExpressionSearch].location != NSNotFound;
}

typedef enum { LaunchFailed, LaunchStarted, LaunchUnknown } LaunchResult;

static LaunchResult launch(NSString *app, BOOL failed) {
    NSWorkspaceOpenConfiguration *opts = [NSWorkspaceOpenConfiguration configuration];
    opts.createsNewApplicationInstance = YES;
    opts.promptsUserIfNeeded = NO;
    if (failed) opts.arguments = @[@"--hub-update-failed"];
    __block BOOL done = NO;
    __block NSRunningApplication *running;
    [[NSWorkspace sharedWorkspace] openApplicationAtURL:[NSURL fileURLWithPath:app]
        configuration:opts completionHandler:^(NSRunningApplication *result, NSError *__unused error) {
            dispatch_async(dispatch_get_main_queue(), ^{
                running = result;
                done = YES;
            });
        }];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:30];
    while (!done && deadline.timeIntervalSinceNow > 0)
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    if (!done) return LaunchUnknown;
    if (!running) return LaunchFailed;
    for (int i = 0; i < 50; i++) {
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
        if (running.terminated) return LaunchFailed;
        if (running.finishedLaunching && i >= 15) return LaunchStarted;
    }
    return LaunchUnknown;
}

static BOOL sameDirectory(NSString *path, struct stat expected) {
    struct stat current;
    return !lstat(path.fileSystemRepresentation, &current) && S_ISDIR(current.st_mode) &&
           current.st_ino == expected.st_ino && current.st_dev == expected.st_dev;
}

// LaunchServices can take seconds to reply. Keep both copies when the launch
// result is ambiguous or another process changed one of these directories.
static int applyUpdate(NSString *app, NSString *folder, NSString *version,
                       struct stat installed, struct stat pending, struct stat directory,
                       LaunchResult (*start)(NSString *, BOOL)) {
    NSString *staged = [folder stringByAppendingPathComponent:@"Agent Hub.app"];
    if (!sameDirectory(app, installed)) return 1;
    if (!sameDirectory(folder, directory) || !sameDirectory(staged, pending) || !bundle(staged, version) ||
        renamex_np(app.fileSystemRepresentation, staged.fileSystemRepresentation, RENAME_SWAP)) {
        if (sameDirectory(app, installed)) start(app, YES);
        return 1;
    }
    if (!sameDirectory(app, pending)) return 1;
    LaunchResult result = start(app, NO);
    if (result == LaunchUnknown || !sameDirectory(app, pending) ||
        !sameDirectory(folder, directory) || !sameDirectory(staged, installed)) return 1;
    if (result == LaunchFailed) {
        if (renamex_np(app.fileSystemRepresentation, staged.fileSystemRepresentation, RENAME_SWAP) ||
            !sameDirectory(app, installed) || start(app, YES) != LaunchStarted ||
            !sameDirectory(app, installed) || !sameDirectory(folder, directory) || !sameDirectory(staged, pending)) return 1;
    }
    [NSFileManager.defaultManager removeItemAtPath:staged error:nil];
    rmdir(folder.fileSystemRepresentation);
    return 0;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 5 || geteuid() == 0) return 1;
        pid_t parent = atoi(argv[1]);
        NSString *app = @(argv[2]), *folder = @(argv[3]), *version = @(argv[4]);
        NSString *staged = [folder stringByAppendingPathComponent:@"Agent Hub.app"];
        NSString *selfPath = NSProcessInfo.processInfo.arguments[0];
        NSString *expected = [app stringByAppendingPathComponent:@"Contents/Helpers/AgentHubUpdate"];
        struct stat a, b, dir, actualHelper, bundledHelper;
        if (parent <= 1 || parent != getppid() ||
            stat(selfPath.fileSystemRepresentation, &actualHelper) ||
            lstat(expected.fileSystemRepresentation, &bundledHelper) ||
            !S_ISREG(bundledHelper.st_mode) || actualHelper.st_dev != bundledHelper.st_dev ||
            actualHelper.st_ino != bundledHelper.st_ino ||
            ![app.lastPathComponent isEqual:@"Agent Hub.app"] ||
            ![folder.stringByDeletingLastPathComponent isEqual:app.stringByDeletingLastPathComponent] ||
            ![folder.lastPathComponent hasPrefix:@".agent-hub-update-"] ||
            lstat(folder.fileSystemRepresentation, &dir) || !S_ISDIR(dir.st_mode) ||
            dir.st_uid != geteuid() || (dir.st_mode & 077) ||
            lstat(app.fileSystemRepresentation, &a) || !S_ISDIR(a.st_mode) ||
            lstat(staged.fileSystemRepresentation, &b) || !S_ISDIR(b.st_mode) ||
            a.st_dev != b.st_dev || !bundle(staged, version)) return 1;

        puts("ready");
        fflush(stdout);
        for (int n=0; n<600 && kill(parent,0)==0; n++) usleep(100000);
        if (kill(parent,0)==0 || errno != ESRCH) return 1;

        return applyUpdate(app, folder, version, a, b, dir, launch);
    }
}
