// Used only by the local builder. Never shipped or launched by the desktop app.
#import <AppKit/AppKit.h>
#import <stdio.h>
#import <sys/stat.h>

static BOOL sameFile(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 4) return 1;
        const char *staged = argv[1], *target = argv[2];
        NSString *previous = @(argv[3]);
        if (!previous.length) {
            // The destination must still be free, even if another installer just ran.
            return renamex_np(staged, target, RENAME_EXCL) == 0 ? 0 : 1;
        }

        struct stat live;
        if (lstat(target, &live) || !S_ISDIR(live.st_mode) ||
            ![previous isEqual:[NSString stringWithFormat:@"%u-%llu", (unsigned)live.st_dev, live.st_ino]])
            return 1;

        for (NSRunningApplication *app in
            [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.agenthub.desktop"]) {
            struct stat running;
            NSURL *url = app.bundleURL;
            if (url && !stat(url.fileSystemRepresentation, &running) && sameFile(&live, &running)) {
                fprintf(stderr, "Quit the installed Agent Hub before updating. 请先完全退出已安装的 Agent Hub。\n");
                return 1;
            }
        }

        // No deletion or copy fallback if the filesystem cannot exchange bundles atomically.
        struct stat current;
        return !lstat(target, &current) && sameFile(&live, &current) &&
               !renamex_np(staged, target, RENAME_SWAP) ? 0 : 1;
    }
}
