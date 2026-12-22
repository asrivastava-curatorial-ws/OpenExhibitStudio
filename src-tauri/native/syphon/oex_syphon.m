// C interface to the Syphon core for the OpenExhibit core (Rust). Pictures cross as 8-bit RGBA rows
// (top first) and are copied into and out of Syphon's IOSurfaces (BGRA) on the CPU.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#include <dispatch/dispatch.h>
#import <Syphon/SyphonServerBase.h>
#import <Syphon/SyphonClientBase.h>
#import <Syphon/SyphonServerDirectory.h>
#import <Syphon/SyphonSubclassing.h>
#include <string.h>

// UUIDs of the servers this program runs (left out of the sources list).
static NSMutableSet<NSString *> *ownServers(void)
{
    static NSMutableSet<NSString *> *set = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ set = [NSMutableSet set]; });
    return set;
}

static NSString *labelOf(NSDictionary *d)
{
    NSString *app = [d objectForKey:SyphonServerDescriptionAppNameKey];
    NSString *name = [d objectForKey:SyphonServerDescriptionNameKey];
    if (![app isKindOfClass:[NSString class]]) app = @"";
    if (![name isKindOfClass:[NSString class]]) name = @"";
    if (name.length == 0) return app.length ? app : @"Syphon";
    if (app.length == 0) return name;
    return [NSString stringWithFormat:@"%@ (%@)", app, name];
}

static BOOL isOwn(NSDictionary *d)
{
    NSString *uuid = [d objectForKey:SyphonServerDescriptionUUIDKey];
    if (![uuid isKindOfClass:[NSString class]]) return NO;
    NSMutableSet *own = ownServers();
    @synchronized (own) {
        return [own containsObject:uuid];
    }
}

@interface OEXSyphonServer : SyphonServerBase
- (BOOL)sendRGBA:(const uint8_t *)rgba width:(size_t)w height:(size_t)h;
@end

@implementation OEXSyphonServer
- (BOOL)sendRGBA:(const uint8_t *)rgba width:(size_t)w height:(size_t)h
{
    // Nothing to do while no program watches (a new watcher gets the next picture).
    if (!self.hasClients) return YES;
    IOSurfaceRef surface = [self newSurfaceForWidth:w height:h options:nil];
    if (!surface) return NO;
    if (IOSurfaceLock(surface, 0, NULL) != 0) // KERN_SUCCESS
    {
        CFRelease(surface);
        return NO;
    }
    uint8_t *base = (uint8_t *)IOSurfaceGetBaseAddress(surface);
    size_t stride = IOSurfaceGetBytesPerRow(surface);
    for (size_t y = 0; y < h; y++)
    {
        const uint8_t *src = rgba + y * w * 4;
        uint8_t *dst = base + y * stride;
        for (size_t x = 0; x < w; x++, src += 4, dst += 4)
        {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = src[3];
        }
    }
    IOSurfaceUnlock(surface, 0, NULL);
    CFRelease(surface);
    [self publish];
    return YES;
}
@end

@interface OEXSyphonClient : SyphonClientBase
- (int)receiveInto:(uint8_t *)buf capacity:(size_t)cap width:(uint32_t *)w height:(uint32_t *)h;
@end

@implementation OEXSyphonClient
{
    IOSurfaceRef _pending; // a picture that did not fit the caller's buffer
}

- (void)invalidateFrame
{
}

- (int)receiveInto:(uint8_t *)buf capacity:(size_t)cap width:(uint32_t *)w height:(uint32_t *)h
{
    IOSurfaceRef surface = _pending;
    _pending = NULL;
    if (!surface)
    {
        if (!self.isValid) return -1;
        if (!self.hasNewFrame) return 0;
        surface = [self newSurface];
        if (!surface) return 0;
    }
    size_t sw = IOSurfaceGetWidth(surface), sh = IOSurfaceGetHeight(surface);
    *w = (uint32_t)sw;
    *h = (uint32_t)sh;
    if (sw == 0 || sh == 0)
    {
        CFRelease(surface);
        return 0;
    }
    if (sw * sh * 4 > cap)
    {
        _pending = surface; // keep it for the next call, with a larger buffer
        return 2;
    }
    if (IOSurfaceLock(surface, kIOSurfaceLockReadOnly, NULL) != 0)
    {
        CFRelease(surface);
        return 0;
    }
    const uint8_t *base = (const uint8_t *)IOSurfaceGetBaseAddress(surface);
    size_t stride = IOSurfaceGetBytesPerRow(surface);
    for (size_t y = 0; y < sh; y++)
    {
        const uint8_t *src = base + y * stride;
        uint8_t *dst = buf + y * sw * 4;
        for (size_t x = 0; x < sw; x++, src += 4, dst += 4)
        {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = src[3];
        }
    }
    IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, NULL);
    CFRelease(surface);
    return 1;
}

- (void)dealloc
{
    if (_pending) CFRelease(_pending);
}
@end

void *oex_syphon_server(const char *name)
{
    @autoreleasepool {
        NSString *n = [NSString stringWithUTF8String:name ? name : ""];
        OEXSyphonServer *s = [[OEXSyphonServer alloc] initWithName:(n ? n : @"") options:nil];
        if (!s) return NULL;
        NSString *uuid = (NSString *)[s.serverDescription objectForKey:SyphonServerDescriptionUUIDKey];
        if ([uuid isKindOfClass:[NSString class]])
        {
            NSMutableSet *own = ownServers();
            @synchronized (own) {
                [own addObject:uuid];
            }
        }
        return (__bridge_retained void *)s;
    }
}

int oex_syphon_send(void *p, const uint8_t *rgba, uint32_t w, uint32_t h)
{
    @autoreleasepool {
        OEXSyphonServer *s = (__bridge OEXSyphonServer *)p;
        return [s sendRGBA:rgba width:w height:h] ? 1 : 0;
    }
}

void oex_syphon_server_free(void *p)
{
    @autoreleasepool {
        OEXSyphonServer *s = (__bridge_transfer OEXSyphonServer *)p;
        NSString *uuid = (NSString *)[s.serverDescription objectForKey:SyphonServerDescriptionUUIDKey];
        if ([uuid isKindOfClass:[NSString class]])
        {
            NSMutableSet *own = ownServers();
            @synchronized (own) {
                [own removeObject:uuid];
            }
        }
        [s stop];
        s = nil;
    }
}

// Names of the servers other programs offer, separated by '\n'. Returns the length written.
int oex_syphon_sources(char *out, int cap)
{
    @autoreleasepool {
        NSMutableArray<NSString *> *labels = [NSMutableArray array];
        for (NSDictionary *d in [SyphonServerDirectory sharedDirectory].servers)
        {
            if (isOwn(d)) continue;
            NSString *l = labelOf(d);
            if (![labels containsObject:l]) [labels addObject:l];
        }
        NSData *data = [[labels componentsJoinedByString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding];
        int len = (int)MIN((NSUInteger)(cap > 0 ? cap - 1 : 0), data.length);
        if (len > 0) memcpy(out, data.bytes, (size_t)len);
        if (cap > 0) out[len] = 0;
        return len;
    }
}

void *oex_syphon_client(const char *label)
{
    @autoreleasepool {
        NSString *want = [NSString stringWithUTF8String:label ? label : ""];
        for (NSDictionary *d in [SyphonServerDirectory sharedDirectory].servers)
        {
            if (isOwn(d) || ![labelOf(d) isEqualToString:want]) continue;
            OEXSyphonClient *c = [[OEXSyphonClient alloc] initWithServerDescription:d options:nil newFrameHandler:nil];
            if (c && c.isValid) return (__bridge_retained void *)c;
        }
        return NULL;
    }
}

// -1: the server is gone; 0: no new picture; 1: a picture in buf (w, h set);
// 2: the picture is w × h and buf is too small (call again with a w·h·4 buffer).
int oex_syphon_receive(void *p, uint8_t *buf, uint32_t cap, uint32_t *w, uint32_t *h)
{
    @autoreleasepool {
        OEXSyphonClient *c = (__bridge OEXSyphonClient *)p;
        return [c receiveInto:buf capacity:cap width:w height:h];
    }
}

void oex_syphon_client_free(void *p)
{
    @autoreleasepool {
        OEXSyphonClient *c = (__bridge_transfer OEXSyphonClient *)p;
        [c stop];
        c = nil;
    }
}
