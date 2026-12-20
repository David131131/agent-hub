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
    return [info[@"CFBundleIdentifier"] isEqual:@"com.agenthub.desktop"] &&
           [info[@"CFBundleShortVersionString"] isEqual:version];
}

static BOOL launch(NSString *app, BOOL failed) {
    NSWorkspaceOpenConfiguration *opts = [NSWorkspaceOpenConfiguration configuration];
    opts.createsNewApplicationInstance = YES;
    opts.promptsUserIfNeeded = NO;
    if (failed) opts.arguments = @[@"--hub-update-failed"];
    __block BOOL done = NO;
    __block NSRunningApplication *running;
    [[NSWorkspace sharedWorkspace] openApplicationAtURL:[NSURL fileURLWithPath:app]
        configuration:opts completionHandler:^(NSRunningApplication *result, NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{
                running = result;
                done = YES;
            });
        }];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:30];
    while (!done && deadline.timeIntervalSinceNow > 0)
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    // Never replace a possibly running app on an ambiguous LaunchServices timeout.
    if (!done) return YES;
    if (!running) return NO;
    for (int i = 0; i < 50; i++) {
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
        if (running.terminated) return NO;
        if (running.finishedLaunching && i >= 15) return YES;
    }
    return YES;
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

        struct stat prev, next;
        if (lstat(app.fileSystemRepresentation,&prev) || prev.st_ino!=a.st_ino ||
            lstat(staged.fileSystemRepresentation,&next) || next.st_ino!=b.st_ino ||
            renamex_np(app.fileSystemRepresentation,staged.fileSystemRepresentation,RENAME_SWAP)) {
            launch(app, YES);
            return 1;
        }
        if (!launch(app, NO)) {
            if (renamex_np(app.fileSystemRepresentation,staged.fileSystemRepresentation,RENAME_SWAP))
                return 1; // Keep the old bundle available for recovery.
            launch(app, YES);
        }
        [NSFileManager.defaultManager removeItemAtPath:staged error:nil];
        rmdir(folder.fileSystemRepresentation);
    }
    return 0;
}
