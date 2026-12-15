#import <Foundation/Foundation.h>
#import "AppleIntelligenceBridge.h"
#include <node_api.h>

static napi_value IsAvailable(napi_env env, napi_callback_info info) {
    napi_value result;
    napi_get_boolean(env, [AppleIntelligenceBridge isAvailable] == YES, &result);
    return result;
}

static napi_value Generate(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);

    char *promptBuffer = NULL;
    size_t promptLength = 0;
    if (argc > 0) {
        napi_get_value_string_utf8(env, argv[0], NULL, 0, &promptLength);
        promptBuffer = (char *)malloc(promptLength + 1);
        if (promptBuffer) {
            napi_get_value_string_utf8(env, argv[0], promptBuffer, promptLength + 1, &promptLength);
        }
    }
    NSString *prompt = promptBuffer ? [NSString stringWithUTF8String:promptBuffer] : @"";
    if (promptBuffer) free(promptBuffer);

    NSError *error = nil;
    NSString *text = [AppleIntelligenceBridge generate:prompt error:&error];

    napi_value result;
    napi_create_object(env, &result);

    napi_value ok;
    napi_get_boolean(env, error == nil, &ok);
    napi_set_named_property(env, result, "ok", ok);

    napi_value textValue;
    if (error == nil && text) {
        napi_create_string_utf8(env, [text UTF8String], NAPI_AUTO_LENGTH, &textValue);
    } else {
        napi_get_null(env, &textValue);
    }
    napi_set_named_property(env, result, "text", textValue);

    napi_value errorValue;
    if (error) {
        napi_create_string_utf8(env, [[error localizedDescription] UTF8String], NAPI_AUTO_LENGTH, &errorValue);
    } else {
        napi_get_null(env, &errorValue);
    }
    napi_set_named_property(env, result, "error", errorValue);

    return result;
}

static napi_value Init(napi_env env, napi_value exports) {
    napi_property_descriptor descriptors[] = {
        { "isAvailable", 0, IsAvailable, 0, 0, 0, napi_default, 0 },
        { "generate", 0, Generate, 0, 0, 0, napi_default, 0 }
    };
    napi_define_properties(env, exports, 2, descriptors);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
