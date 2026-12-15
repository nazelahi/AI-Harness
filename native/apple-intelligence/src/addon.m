#import <Foundation/Foundation.h>
#import "AppleIntelligenceBridge.h"
#include <node_api.h>
#include <stdlib.h>

@interface GenerateWork : NSObject
@property (nonatomic, assign) napi_async_work work;
@property (nonatomic, assign) napi_deferred deferred;
@property (nonatomic, copy) NSString *prompt;
@property (nonatomic, assign) NSTimeInterval timeoutSeconds;
@property (nonatomic, copy) NSString *resultText;
@property (nonatomic, copy) NSString *errorText;
@property (nonatomic, assign) BOOL ok;
@end

@implementation GenerateWork
@end

static void ExecuteGenerate(napi_env env, void *data) {
    (void)env;
    @autoreleasepool {
        GenerateWork *gw = (__bridge GenerateWork *)data;
        NSError *error = nil;
        NSString *text = [AppleIntelligenceBridge generate:(gw.prompt ?: @"")
                                            timeoutSeconds:gw.timeoutSeconds
                                                     error:&error];
        if (error == nil && text != nil) {
            gw.ok = YES;
            gw.resultText = text;
            gw.errorText = nil;
        } else {
            gw.ok = NO;
            gw.resultText = nil;
            gw.errorText = error ? ([error localizedDescription] ?: @"Apple Intelligence request failed") : @"Apple Intelligence returned no text";
        }
    }
}

static void CompleteGenerate(napi_env env, napi_status status, void *data) {
    @autoreleasepool {
        GenerateWork *gw = (__bridge_transfer GenerateWork *)data;

        napi_value result;
        napi_create_object(env, &result);

        bool succeeded = (status == napi_ok) && gw.ok && gw.resultText != nil;

        napi_value okVal;
        napi_get_boolean(env, succeeded, &okVal);
        napi_set_named_property(env, result, "ok", okVal);

        napi_value textVal;
        if (succeeded) {
            const char *utf8 = [gw.resultText UTF8String];
            napi_create_string_utf8(env, utf8 ? utf8 : "", NAPI_AUTO_LENGTH, &textVal);
        } else {
            napi_get_null(env, &textVal);
        }
        napi_set_named_property(env, result, "text", textVal);

        napi_value errVal;
        if (!succeeded) {
            NSString *msg = gw.errorText ?: (status != napi_ok ? @"Async worker failed" : @"Apple Intelligence request failed");
            const char *utf8Err = [msg UTF8String];
            napi_create_string_utf8(env, utf8Err ? utf8Err : "Apple Intelligence request failed", NAPI_AUTO_LENGTH, &errVal);
        } else {
            napi_get_null(env, &errVal);
        }
        napi_set_named_property(env, result, "error", errVal);

        napi_resolve_deferred(env, gw.deferred, result);
        if (gw.work != NULL) {
            napi_delete_async_work(env, gw.work);
            gw.work = NULL;
        }
    }
}

static napi_value IsAvailable(napi_env env, napi_callback_info info) {
    (void)info;
    @autoreleasepool {
        napi_value result;
        napi_get_boolean(env, [AppleIntelligenceBridge isAvailable] == YES, &result);
        return result;
    }
}

static napi_value UnavailableReason(napi_env env, napi_callback_info info) {
    (void)info;
    @autoreleasepool {
        NSString *reason = [AppleIntelligenceBridge unavailableReason];
        napi_value result;
        if (reason != nil) {
            const char *utf8 = [reason UTF8String];
            napi_create_string_utf8(env, utf8 ? utf8 : "", NAPI_AUTO_LENGTH, &result);
        } else {
            napi_get_null(env, &result);
        }
        return result;
    }
}

static napi_value Generate(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        size_t argc = 2;
        napi_value argv[2];
        napi_get_cb_info(env, info, &argc, argv, NULL, NULL);

        NSString *prompt = @"";
        if (argc > 0) {
            napi_valuetype valType = napi_undefined;
            napi_typeof(env, argv[0], &valType);
            napi_value strVal = argv[0];
            if (valType != napi_string) {
                napi_coerce_to_string(env, argv[0], &strVal);
            }
            size_t promptLength = 0;
            if (napi_get_value_string_utf8(env, strVal, NULL, 0, &promptLength) == napi_ok) {
                char *promptBuffer = (char *)malloc(promptLength + 1);
                if (promptBuffer != NULL) {
                    size_t copied = 0;
                    if (napi_get_value_string_utf8(env, strVal, promptBuffer, promptLength + 1, &copied) == napi_ok) {
                        prompt = [[NSString alloc] initWithBytes:promptBuffer length:copied encoding:NSUTF8StringEncoding] ?: @"";
                    }
                    free(promptBuffer);
                }
            }
        }

        NSTimeInterval timeoutSeconds = 120.0;
        if (argc > 1) {
            napi_valuetype tType = napi_undefined;
            napi_typeof(env, argv[1], &tType);
            if (tType == napi_number) {
                double timeoutMs = 120000.0;
                if (napi_get_value_double(env, argv[1], &timeoutMs) == napi_ok && timeoutMs > 0) {
                    timeoutSeconds = timeoutMs / 1000.0;
                }
            }
        }

        napi_deferred deferred;
        napi_value promise;
        napi_create_promise(env, &deferred, &promise);

        GenerateWork *gw = [GenerateWork new];
        gw.deferred = deferred;
        gw.prompt = prompt;
        gw.timeoutSeconds = timeoutSeconds;

        void *retained = (__bridge_retained void *)gw;
        napi_async_work work = NULL;
        napi_value workName;
        napi_create_string_utf8(env, "AppleIntelligenceGenerate", NAPI_AUTO_LENGTH, &workName);
        if (napi_create_async_work(env, NULL, workName, ExecuteGenerate, CompleteGenerate, retained, &work) != napi_ok) {
            GenerateWork *released = (__bridge_transfer GenerateWork *)retained;
            (void)released;
            napi_value errObj, okVal, textVal, errVal;
            napi_create_object(env, &errObj);
            napi_get_boolean(env, false, &okVal);
            napi_get_null(env, &textVal);
            napi_create_string_utf8(env, "Failed to create Apple Intelligence task", NAPI_AUTO_LENGTH, &errVal);
            napi_set_named_property(env, errObj, "ok", okVal);
            napi_set_named_property(env, errObj, "text", textVal);
            napi_set_named_property(env, errObj, "error", errVal);
            napi_resolve_deferred(env, deferred, errObj);
            return promise;
        }
        gw.work = work;
        if (napi_queue_async_work(env, work) != napi_ok) {
            napi_delete_async_work(env, work);
            gw.work = NULL;
            GenerateWork *released = (__bridge_transfer GenerateWork *)retained;
            (void)released;
            napi_value errObj, okVal, textVal, errVal;
            napi_create_object(env, &errObj);
            napi_get_boolean(env, false, &okVal);
            napi_get_null(env, &textVal);
            napi_create_string_utf8(env, "Failed to queue Apple Intelligence task", NAPI_AUTO_LENGTH, &errVal);
            napi_set_named_property(env, errObj, "ok", okVal);
            napi_set_named_property(env, errObj, "text", textVal);
            napi_set_named_property(env, errObj, "error", errVal);
            napi_resolve_deferred(env, deferred, errObj);
            return promise;
        }

        return promise;
    }
}

static napi_value Init(napi_env env, napi_value exports) {
    napi_property_descriptor descriptors[] = {
        { "isAvailable", 0, IsAvailable, 0, 0, 0, napi_default, 0 },
        { "unavailableReason", 0, UnavailableReason, 0, 0, 0, napi_default, 0 },
        { "generate", 0, Generate, 0, 0, 0, napi_default, 0 }
    };
    napi_define_properties(env, exports, 3, descriptors);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
