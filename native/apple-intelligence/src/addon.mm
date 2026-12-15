#import <Foundation/Foundation.h>
#import "AppleIntelligenceBridge.h"
#include <napi.h>

static Napi::Value IsAvailable(const Napi::CallbackInfo &info) {
    Napi::Env env = info.Env();
    BOOL available = [AppleIntelligenceBridge isAvailable];
    return Napi::Boolean::New(env, available == YES);
}

static Napi::Value Generate(const Napi::CallbackInfo &info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsString()) {
        Napi::TypeError::New(env, "Expected a prompt string").ThrowAsJavaScriptException();
        return env.Null();
    }

    std::string prompt = info[0].As<Napi::String>().Utf8Value();
    NSString *nsPrompt = [NSString stringWithUTF8String:prompt.c_str()];

    NSError *error = nil;
    NSString *result = [AppleIntelligenceBridge generate:nsPrompt error:&error];

    Napi::Object out = Napi::Object::New(env);
    if (error) {
        out.Set("ok", Napi::Boolean::New(env, false));
        out.Set("text", env.Null());
        out.Set("error", Napi::String::New(env, [[error localizedDescription] UTF8String]));
        return out;
    }

    out.Set("ok", Napi::Boolean::New(env, true));
    out.Set("text", Napi::String::New(env, [result UTF8String]));
    out.Set("error", env.Null());
    return out;
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
    exports.Set("isAvailable", Napi::Function::New(env, IsAvailable));
    exports.Set("generate", Napi::Function::New(env, Generate));
    return exports;
}

NODE_API_MODULE(apple_intelligence, Init)
