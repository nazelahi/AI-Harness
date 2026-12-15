{
  "targets": [
    {
      "target_name": "apple_intelligence",
      "conditions": [
        ["OS=='mac'", {
          "sources": [
            "src/addon.m",
            "src/AppleIntelligenceBridge.m"
          ],
          "include_dirs": [
            "include",
            "build_swift"
          ],
          "libraries": [
            "<(PRODUCT_DIR)/libAppleIntelligence.a"
          ],
          "xcode_settings": {
            "CLANG_ENABLE_OBJC_ARC": "YES",
            "MACOSX_DEPLOYMENT_TARGET": "13.0",
            "OTHER_LDFLAGS": [
              "-weak_framework", "FoundationModels",
              "-Wl,-rpath,/usr/lib/swift"
            ]
          },
          "actions": [
            {
              "action_name": "build_swift",
              "inputs": ["src/AppleIntelligence.swift"],
              "outputs": [
                "build_swift/AppleIntelligence-Swift.h",
                "build_swift/libAppleIntelligence.a"
              ],
              "action": [
                "sh", "-c",
                "mkdir -p build_swift && swiftc -c src/AppleIntelligence.swift -emit-objc-header-path build_swift/AppleIntelligence-Swift.h -o build_swift/AppleIntelligence.o -module-name AppleIntelligence && ar rcs build_swift/libAppleIntelligence.a build_swift/AppleIntelligence.o"
              ]
            },
            {
              "action_name": "copy_swift_lib",
              "inputs": ["build_swift/libAppleIntelligence.a"],
              "outputs": ["<(PRODUCT_DIR)/libAppleIntelligence.a"],
              "action": [
                "sh", "-c",
                "cp -f build_swift/libAppleIntelligence.a \"<(PRODUCT_DIR)/libAppleIntelligence.a\""
              ]
            }
          ]
        }, {
          "type": "none"
        }]
      ]
    }
  ]
}
