#import <AppKit/AppKit.h>

static NSString *queryValue(NSArray<NSURLQueryItem *> *items, NSString *name) {
    for (NSURLQueryItem *item in items) {
        if ([item.name isEqualToString:name]) return item.value;
    }
    return nil;
}

static BOOL validID(NSString *value, NSString *prefix) {
    return [value hasPrefix:prefix] &&
        [[NSUUID alloc] initWithUUIDString:[value substringFromIndex:prefix.length]] != nil;
}

static BOOL absolutePath(NSString *value) {
    return [value hasPrefix:@"/"] && ![value containsString:@"\0"];
}

static NSURL *rexExecutable(void) {
    NSFileManager *files = NSFileManager.defaultManager;
    NSURL *installed = [files.homeDirectoryForCurrentUser URLByAppendingPathComponent:
        @"Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"];
    if ([files isExecutableFileAtPath:installed.path]) return installed;

    NSURL *app = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:@"com.superlogical.rex"];
    NSURL *bundled = [app URLByAppendingPathComponent:@"Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"];
    return bundled && [files isExecutableFileAtPath:bundled.path] ? bundled : nil;
}

static NSData *runRex(NSURL *executable, NSArray<NSString *> *arguments, NSString **failure) {
    NSTask *task = [NSTask new];
    task.executableURL = executable;
    task.arguments = arguments;
    NSMutableDictionary *environment = [NSProcessInfo.processInfo.environment mutableCopy];
    for (NSString *key in environment.allKeys) {
        if ([key hasPrefix:@"REX_"]) [environment removeObjectForKey:key];
    }
    task.environment = environment;
    NSPipe *output = [NSPipe pipe];
    task.standardOutput = output;
    task.standardError = output;

    NSError *error;
    if (![task launchAndReturnError:&error]) {
        if (failure) *failure = error.localizedDescription;
        return nil;
    }
    NSData *data = [output.fileHandleForReading readDataToEndOfFile];
    [task waitUntilExit];
    if (task.terminationStatus == 0) return data;
    if (failure) {
        NSString *message = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        *failure = [message stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    }
    return nil;
}

static NSDictionary *rexInfo(NSURL *executable, NSArray<NSString *> *arguments, NSString **failure) {
    NSData *data = runRex(executable, arguments, failure);
    if (!data) return nil;
    NSDictionary *result = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if ([result isKindOfClass:NSDictionary.class]) return result;
    *failure = @"Rex returned invalid host information.";
    return nil;
}

static NSArray<NSString *> *serverForEndpoint(NSURL *executable, NSString *endpoint, NSString **failure) {
    NSDictionary *hosts = rexInfo(executable, @[@"hosts", @"list", @"--json"], failure);
    if (!hosts) return nil;
    for (NSDictionary *entry in hosts[@"hosts"]) {
        NSDictionary *host = entry[@"host"];
        if ([host[@"endpoints"] containsObject:endpoint]) return @[@"-S", host[@"label"]];
    }

    NSDictionary *local = rexInfo(executable, @[@"whoami", @"--json"], failure);
    if (!local) return nil;
    if ([endpoint isEqual:local[@"tailscale"][@"https"][@"url"]]) return @[];
    *failure = [NSString stringWithFormat:@"No configured Rex host matches %@.", endpoint];
    return nil;
}

static NSString *openFileLink(NSURL *url) {
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSArray<NSURLQueryItem *> *items = parts.queryItems;
    NSString *endpoint = queryValue(items, @"endpoint");
    NSString *block = queryValue(items, @"block");
    NSString *directory = queryValue(items, @"cwd");
    NSString *path = queryValue(items, @"path");
    NSString *line = queryValue(items, @"line");
    if (![parts.scheme isEqualToString:@"pi-rex-file"] || ![parts.host isEqualToString:@"open"] ||
        !endpoint.length || !validID(block, @"block:") ||
        !absolutePath(directory) || !absolutePath(path)) {
        return @"Invalid Pi file link.";
    }
    if (line && ([line rangeOfString:@"\\A[1-9][0-9]{0,9}\\z" options:NSRegularExpressionSearch].location == NSNotFound ||
                 line.longLongValue > INT32_MAX)) {
        return @"Invalid Pi file link.";
    }

    NSURL *executable = rexExecutable();
    if (!executable) return @"The Rex command-line tool could not be found.";
    NSString *failure;
    NSArray<NSString *> *server = serverForEndpoint(executable, endpoint, &failure);
    if (!server) return failure.length ? failure : @"Rex could not resolve the source host.";

    NSMutableDictionary *target = [@{@"cwd": directory, @"path": path} mutableCopy];
    if (line) target[@"line"] = @(line.intValue);
    NSData *data = [NSJSONSerialization dataWithJSONObject:target options:0 error:NULL];
    NSString *args = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    NSArray<NSString *> *command = [server arrayByAddingObjectsFromArray:
        @[@"do", @"-s", block, @"-b", block, @"pi_open_file", @"--args", args]];
    if (!runRex(executable, command, &failure)) {
        return failure.length ? failure : @"Rex could not open the file in Neovim.";
    }
    return nil;
}

@interface AppDelegate : NSObject <NSApplicationDelegate>
@end

@implementation AppDelegate {
    dispatch_queue_t _worker;
    NSUInteger _pending;
}

- (instancetype)init {
    if ((self = [super init])) _worker = dispatch_queue_create("pi-rex-links", DISPATCH_QUEUE_SERIAL);
    return self;
}

- (void)application:(NSApplication *)app openURLs:(NSArray<NSURL *> *)urls {
    _pending += urls.count;
    for (NSURL *url in urls) {
        dispatch_async(_worker, ^{
            NSString *message = openFileLink(url);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (message) {
                    [app activate];
                    NSAlert *alert = [NSAlert new];
                    alert.messageText = @"Could not open file in Rex";
                    alert.informativeText = message;
                    [alert runModal];
                }
                if (--self->_pending == 0) [app terminate:nil];
            });
        });
    }
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        __attribute__((objc_precise_lifetime)) AppDelegate *delegate = [AppDelegate new];
        app.delegate = delegate;
        [app run];
    }
}
