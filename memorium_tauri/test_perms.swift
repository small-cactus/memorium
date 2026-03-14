import AVFoundation
import ApplicationServices
import CoreGraphics

// Passive Check for Screen Recording (macOS 10.15+)
// This should NOT prompt the user.
func preflightScreen() -> Bool {
    if #available(macOS 10.15, *) {
        return CGPreflightScreenCaptureAccess()
    }
    return false
}

// Mic Status
func checkMic() -> Bool {
    return AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
}

// Accessibility Status
func checkAccessibility() -> Bool {
    return AXIsProcessTrusted()
}

// Input Monitoring Status
// We can checking by trying to create a passive tap, or just rely on the fact 
// that we can't really "preflight" it easily without triggering. 
// But let's test if a disabled event tap means "false" or if it prompts.
// A disabled tap usually means we don't have perms, OR we messed up the tap creation.
// But to just CHECK, we might rely on AXIsProcessTrusted for generic accessibility 
// which often correlates, but Input Monitoring is specific.
// There is no public API to "check" Input Monitoring without triggering.
// However, we can handle the logic in the Frontend: if user clicks "Request", we try to trigger.
// If checking, we assume if we aren't getting events, we don't have it? 
// No, the user wants the UI to update. 
// Let's print what we know.

print("Screen (Preflight): \(preflightScreen())")
print("Mic: \(checkMic())")
print("Accessibility: \(checkAccessibility())")
