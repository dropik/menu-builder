// Loaded into the app by mac.sh. Answers the app, and only the app, like macOS 10.13.6 would, and writes down each time it uses
// something that does not exist there. OLD_MAC_LIST: the newer methods, from tools/newer.py. OLD_MAC_LOG: where to write.
#import <Foundation/Foundation.h>
#import <objc/message.h>
#import <mach-o/dyld.h>
#import <mach-o/getsect.h>
#import <pthread.h>
#import <Security/Security.h>

unsigned long app_from, app_to;
static NSMutableSet *said;
static NSHashTable *newer;
static SEL responds, version, setKey, getKey, appearance;
static pthread_mutex_t lock = PTHREAD_RECURSIVE_MUTEX_INITIALIZER;
// Settings by name that WebKit has in 10.13 (safari-605-branch of its source code)
static NSString *const KEYS = @" WKPreferences.allowsPictureInPictureMediaPlayback WKPreferences.fullScreenEnabled WKPreferences.tabFocusesLinks WKPreferences.developerExtrasEnabled WKWebView.drawsBackground ";

static void say(NSString *line) {
    pthread_mutex_lock(&lock);
    if (![said containsObject:line]) {
        [said addObject:line];
        FILE *f = fopen(getenv("OLD_MAC_LOG"), "a");
        if (f) { fprintf(f, "%s\n", line.UTF8String); fclose(f); }
    }
    pthread_mutex_unlock(&lock);
}
__attribute__((constructor)) static void start(void) {
    @autoreleasepool {
        unsigned long size = 0;
        app_from = (unsigned long)getsegmentdata((const struct mach_header_64 *)_dyld_get_image_header(0), "__TEXT", &size);
        said = [NSMutableSet new];
        newer = [[NSHashTable alloc] initWithOptions:NSPointerFunctionsOpaqueMemory | NSPointerFunctionsOpaquePersonality capacity:100];
        NSString *list = [NSString stringWithContentsOfFile:@(getenv("OLD_MAC_LIST")) encoding:NSUTF8StringEncoding error:nil];
        for (NSString *s in [list componentsSeparatedByString:@"\n"]) if (s.length) NSHashInsert(newer, sel_registerName(s.UTF8String));
        responds = @selector(respondsToSelector:); version = @selector(operatingSystemVersion); setKey = @selector(setValue:forKey:); getKey = @selector(valueForKey:); appearance = sel_registerName("effectiveAppearance");
        say([NSString stringWithFormat:@"watching for %lu newer methods", (unsigned long)newer.count]);
        app_to = app_from + size;
    }
}
/// True when the answer is "no", without asking macOS.
long old_check(id self, SEL sel, void *second, void *third) {
    if (!self) return 0;
    // Windows and views had an appearance before the app itself did
    if (sel == responds) return NSHashGet(newer, second) != NULL || (second == appearance && [self isKindOfClass:NSClassFromString(@"NSApplication")]);
    if (sel == setKey || sel == getKey) {
        @autoreleasepool {
            for (Class c = object_getClass(self); c; c = class_getSuperclass(c)) {
                if (strncmp(class_getName(c), "WK", 2)) continue;
                NSString *key = [NSString stringWithFormat:@"%s.%@", class_getName(c), (__bridge id)(sel == setKey ? third : second)];
                if (![KEYS containsString:[NSString stringWithFormat:@" %@ ", key]]) say([@"MISSING setting " stringByAppendingString:key]);
                break;
            }
        }
    } else if (NSHashGet(newer, sel)) @autoreleasepool { say([NSString stringWithFormat:@"MISSING method %s %s", object_getClassName(self), sel_getName(sel)]); }
    return 0;
}
long old_check_stret(long *out, id self, SEL sel) {
    if (sel == version) { out[0] = 10; out[1] = 13; out[2] = 6; say(@"told the app that this is 10.13.6"); return 1; }
    return old_check(self, sel, NULL, NULL);
}

#define WATCH(name, check, real, answer) __asm__(".text\n.globl _" name "\n_" name ":\n" \
    "movq (%rsp), %r11\n cmpq _app_from(%rip), %r11\n jb 1f\n cmpq _app_to(%rip), %r11\n jae 1f\n" \
    "pushq %rbp\n movq %rsp, %rbp\n subq $192, %rsp\n" \
    "movq %rdi, (%rsp)\n movq %rsi, 8(%rsp)\n movq %rdx, 16(%rsp)\n movq %rcx, 24(%rsp)\n movq %r8, 32(%rsp)\n movq %r9, 40(%rsp)\n movq %rax, 48(%rsp)\n movq %r10, 56(%rsp)\n" \
    "movups %xmm0, 64(%rsp)\n movups %xmm1, 80(%rsp)\n movups %xmm2, 96(%rsp)\n movups %xmm3, 112(%rsp)\n movups %xmm4, 128(%rsp)\n movups %xmm5, 144(%rsp)\n movups %xmm6, 160(%rsp)\n movups %xmm7, 176(%rsp)\n" \
    "call _" check "\n movq %rax, %r11\n" \
    "movq (%rsp), %rdi\n movq 8(%rsp), %rsi\n movq 16(%rsp), %rdx\n movq 24(%rsp), %rcx\n movq 32(%rsp), %r8\n movq 40(%rsp), %r9\n movq 48(%rsp), %rax\n movq 56(%rsp), %r10\n" \
    "movups 64(%rsp), %xmm0\n movups 80(%rsp), %xmm1\n movups 96(%rsp), %xmm2\n movups 112(%rsp), %xmm3\n movups 128(%rsp), %xmm4\n movups 144(%rsp), %xmm5\n movups 160(%rsp), %xmm6\n movups 176(%rsp), %xmm7\n" \
    "movq %rbp, %rsp\n popq %rbp\n testq %r11, %r11\n je 1f\n " answer "\n ret\n1: jmp _" real "\n")
WATCH("old_msgSend", "old_check", "objc_msgSend", "xorl %eax, %eax");
WATCH("old_msgSend_stret", "old_check_stret", "objc_msgSend_stret", "movq %rdi, %rax");
// Functions of the system libraries are looked up by the app's loader; this one it could reach through the updater
static bool old_trust(SecTrustRef trust, CFErrorRef *error) {
    unsigned long from = (unsigned long)__builtin_return_address(0);
    if (from >= app_from && from < app_to) say(@"MISSING function SecTrustEvaluateWithError");
    return SecTrustEvaluateWithError(trust, error);
}
extern void old_msgSend(void), old_msgSend_stret(void);
__attribute__((used, section("__DATA,__interpose"))) static struct { const void *ours, *theirs; } swaps[] = {
    { (const void *)old_msgSend, (const void *)objc_msgSend }, { (const void *)old_msgSend_stret, (const void *)objc_msgSend_stret },
    { (const void *)old_trust, (const void *)SecTrustEvaluateWithError } };
