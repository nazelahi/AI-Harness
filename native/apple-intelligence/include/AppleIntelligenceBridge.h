#ifndef APPLE_INTELLIGENCE_BRIDGE_H
#define APPLE_INTELLIGENCE_BRIDGE_H

#import <Foundation/Foundation.h>

@interface AppleIntelligenceBridge : NSObject
+ (BOOL)isAvailable;
+ (NSString *)generate:(NSString *)prompt error:(NSError **)error;
@end

#endif
