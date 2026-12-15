#import "AppleIntelligenceBridge.h"
#import "AppleIntelligence-Swift.h"

@implementation AppleIntelligenceBridge

+ (BOOL)isAvailable {
    if (@available(macOS 26.0, *)) {
        return [AppleIntelligenceSwift isAvailable];
    }
    return NO;
}

+ (NSString *)generate:(NSString *)prompt error:(NSError **)error {
    if (@available(macOS 26.0, *)) {
        return [AppleIntelligenceSwift generate:prompt error:error];
    }
    if (error) {
        *error = [NSError errorWithDomain:@"AppleIntelligence" code:1 userInfo:@{NSLocalizedDescriptionKey: @"macOS 26 or newer is required"}];
    }
    return nil;
}

@end
