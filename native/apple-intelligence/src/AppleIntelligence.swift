import Foundation
import FoundationModels

@available(macOS 26.0, *)
@objc public class AppleIntelligenceSwift: NSObject {
    @objc public static func isAvailable() -> Bool {
        if #available(macOS 26.0, *) {
            return SystemLanguageModel.default.isAvailable
        }
        return false
    }

    @objc public static func generate(_ prompt: String) throws -> String {
        guard #available(macOS 26.0, *) else {
            throw NSError(domain: "AppleIntelligence", code: 1, userInfo: [NSLocalizedDescriptionKey: "macOS 26 or newer is required"])
        }

        let model = SystemLanguageModel.default
        guard model.isAvailable else {
            throw NSError(domain: "AppleIntelligence", code: 2, userInfo: [NSLocalizedDescriptionKey: "Apple Intelligence is not available on this Mac"])
        }

        let semaphore = DispatchSemaphore(value: 0)
        var resultText: String?
        var thrownError: Error?

        Task {
            do {
                let session = LanguageModelSession()
                let response = try await session.respond(to: prompt)
                resultText = response.content
            } catch {
                thrownError = error
            }
            semaphore.signal()
        }

        semaphore.wait()
        if let thrownError {
            throw thrownError
        }
        return resultText ?? ""
    }
}
