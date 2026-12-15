import Foundation
import FoundationModels

private final class GenerateResultBox: @unchecked Sendable {
    private let lock = NSLock()
    private var text: String?
    private var error: Error?

    func setSuccess(_ value: String) {
        lock.lock()
        text = value
        lock.unlock()
    }

    func setFailure(_ err: Error) {
        lock.lock()
        error = err
        lock.unlock()
    }

    func read() -> (text: String?, error: Error?) {
        lock.lock()
        defer { lock.unlock() }
        return (text, error)
    }
}

@available(macOS 26.0, *)
@objc public class AppleIntelligenceSwift: NSObject {
    @objc public static func isAvailable() -> Bool {
        if #available(macOS 26.0, *) {
            return SystemLanguageModel.default.isAvailable
        }
        return false
    }

    @objc public static func unavailableReason() -> String? {
        if #available(macOS 26.0, *) {
            if SystemLanguageModel.default.isAvailable {
                return nil
            }
            return "Apple Intelligence is not enabled or not supported on this Mac"
        }
        return "macOS 26 or newer is required"
    }

    @objc public static func generate(_ prompt: String, timeoutSeconds: TimeInterval) throws -> String {
        guard #available(macOS 26.0, *) else {
            throw NSError(domain: "AppleIntelligence", code: 1, userInfo: [NSLocalizedDescriptionKey: "macOS 26 or newer is required"])
        }

        let model = SystemLanguageModel.default
        guard model.isAvailable else {
            throw NSError(domain: "AppleIntelligence", code: 2, userInfo: [NSLocalizedDescriptionKey: "Apple Intelligence is not available on this Mac"])
        }

        let clampedTimeout = max(5.0, min(timeoutSeconds.isFinite ? timeoutSeconds : 120.0, 300.0))
        let semaphore = DispatchSemaphore(value: 0)
        let box = GenerateResultBox()

        let task = Task {
            do {
                let session = LanguageModelSession()
                let response = try await session.respond(to: prompt)
                box.setSuccess(response.content)
            } catch {
                box.setFailure(error)
            }
            semaphore.signal()
        }

        let waitResult = semaphore.wait(timeout: .now() + clampedTimeout)
        if waitResult == .timedOut {
            task.cancel()
            throw NSError(
                domain: "AppleIntelligence",
                code: 3,
                userInfo: [NSLocalizedDescriptionKey: "Apple Intelligence request timed out after \(Int(clampedTimeout))s"]
            )
        }

        let result = box.read()
        if let thrownError = result.error {
            throw thrownError
        }
        return result.text ?? ""
    }
}
