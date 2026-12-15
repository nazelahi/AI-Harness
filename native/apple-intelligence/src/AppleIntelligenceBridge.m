#import "AppleIntelligenceBridge.h"
#import "AppleIntelligence-Swift.h"

@implementation AppleIntelligenceBridge

+ (BOOL)isAvailable {
    if (@available(macOS 26.0, *)) {
        return [AppleIntelligenceSwift isAvailable];
    }
    return NO;
}

+ (NSString *)unavailableReason {
    if (@available(macOS 26.0, *)) {
        return [AppleIntelligenceSwift unavailableReason];
    }
    return @"macOS 26 or newer is required";
}

+ (NSString *)generate:(NSString *)prompt error:(NSError **)error {
    return [self generate:prompt timeoutSeconds:120.0 error:error];
}

+ (NSString *)generate:(NSString *)prompt timeoutSeconds:(NSTimeInterval)timeoutSeconds error:(NSError **)error {
    if (@available(macOS 26.0, *)) {
        return [AppleIntelligenceSwift generate:prompt timeoutSeconds:timeoutSeconds error:error];
    }
    if (error) {
        *error = [NSError errorWithDomain:@"AppleIntelligence" code:1 userInfo:@{NSLocalizedDescriptionKey: @"macOS 26 or newer is required"}];
    }
    return nil;
}

@end
