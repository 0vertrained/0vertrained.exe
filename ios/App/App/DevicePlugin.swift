import UIKit
import AuthenticationServices
import Capacitor

/// Haptics, keeping the screen on during a session, whether an iPhone Duo is
/// partly folded, and reloading the site from the offline page. The page
/// reaches it as Capacitor.Plugins.OTDevice.
@objc(DevicePlugin)
public class DevicePlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    private var authorization: ASWebAuthenticationSession?
    private var activationObserver: NSObjectProtocol?
    private var watchingHinge = false
    private var halfFolded = false

    override public func load() {
        activationObserver = NotificationCenter.default.addObserver(forName: UIScene.didActivateNotification,
                                                                     object: nil, queue: .main) { [weak self] note in
            guard let self, let scene = note.object as? UIWindowScene,
                  self.bridge?.viewController?.viewIfLoaded?.window?.windowScene === scene else { return }
            self.notifyListeners("foreground", data: [:])
        }
    }

    deinit {
        if let activationObserver { NotificationCenter.default.removeObserver(activationObserver) }
    }

    public let identifier = "DevicePlugin"
    public let jsName = "OTDevice"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorizeProvider", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fold", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "retry", returnType: CAPPluginReturnPromise)
    ]

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.viewIfLoaded?.window ?? ASPresentationAnchor()
    }

    /// Rejects with a code the page reads (src/integrations/openProvider.js):
    /// "start_failed" when the sign-in can't open, "busy" while another is
    /// open, "closed" when the athlete closes it or it returns elsewhere, and
    /// "session_failed" when iOS can't show the session.
    @objc func authorizeProvider(_ call: CAPPluginCall) {
        let providerHosts = ["oura": "cloud.ouraring.com", "strava": "www.strava.com", "whoop": "api.prod.whoop.com"]
        let callbackHosts = getConfig().getString("distribution") == "store-sandbox"
            ? ["store-sandbox--0vertrained.netlify.app"]
            : ["0vertrained.netlify.app", "ios--0vertrained.netlify.app"]
        guard let provider = call.getString("provider"), let expected = providerHosts[provider],
              let raw = call.getString("url"), let target = URLComponents(string: raw),
              target.scheme == "https", target.host == expected,
              let redirect = target.queryItems?.first(where: { $0.name == "redirect_uri" })?.value,
              let callback = URLComponents(string: redirect), callback.scheme == "https",
              let host = callback.host, callbackHosts.contains(host), callback.port == nil, callback.user == nil, callback.password == nil,
              callback.path == "/api/" + provider + "/callback" else {
            call.reject("The provider authorization address is invalid.", "start_failed")
            return
        }
        var entry = URLComponents()
        entry.scheme = "https"
        entry.host = host
        entry.path = "/api/ios-provider"
        entry.queryItems = [URLQueryItem(name: "provider", value: provider), URLQueryItem(name: "authorize", value: raw)]
        guard let url = entry.url else { call.reject("Could not start authorization.", "start_failed"); return }
        DispatchQueue.main.async { [self] in
            guard self.authorization == nil, self.bridge?.viewController?.viewIfLoaded?.window != nil else {
                call.reject("Return to the app before starting another connection.", "busy")
                return
            }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "ovt-provider") { [weak self] returned, error in
                self?.authorization = nil
                if let error {
                    if let sessionError = error as? ASWebAuthenticationSessionError, sessionError.code == .canceledLogin {
                        call.reject("Provider authorization closed.", "closed")
                    } else {
                        call.reject("The provider authorization session failed.", "session_failed", error)
                    }
                    return
                }
                guard let returned, returned.scheme == "ovt-provider", returned.host == "completed",
                      let query = returned.query else { call.reject("Provider authorization closed.", "closed"); return }
                call.resolve(["search": query])
            }
            session.presentationContextProvider = self
            self.authorization = session
            if !session.start() {
                self.authorization = nil
                call.reject("Could not open the provider authorization session.", "start_failed")
            }
        }
    }

    /// kind: "tap" for a logged set, "done" for the end of a rest,
    /// "error" when a set can't be logged, "select" when a control changes.
    @objc func haptic(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? "tap"
        DispatchQueue.main.async {
            switch kind {
            case "done":
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "error":
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            case "select":
                // A control changed: the light tick iOS gives pickers.
                UISelectionFeedbackGenerator().selectionChanged()
            default:
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            }
            call.resolve()
        }
    }

    /// Resolves with `half`: true while the phone is partly folded, as it is
    /// when it stands on a bench. The page can measure everything else about
    /// how a Duo is held, but not that (src/duo/position.js). From the first
    /// call on, "fold" is sent with the same value whenever it changes.
    @objc func fold(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.watchHinge()
            call.resolve(["half": self?.halfFolded ?? false])
        }
    }

    /// The hinge came with the iOS 27.1 SDK. Xcode 27.0 has the same Swift
    /// without it, so what is checked is the version of UIKit the app is built
    /// against: 9127.0.85 in Xcode 27.1. Built with an older one, or running on
    /// an older iOS, the page never hears that the phone is half folded.
    @MainActor private func watchHinge() {
        #if canImport(UIKit, _version: 9127.0.85)
        guard #available(iOS 27.1, *), !watchingHinge, let view = bridge?.viewController?.viewIfLoaded else { return }
        watchingHinge = true
        view.addInteraction(UIHingeInteraction { [weak self] _, update in
            guard let self else { return }
            let half = update.hinge?.status == .partiallyOpen
            guard half != self.halfFolded else { return }
            self.halfFolded = half
            self.notifyListeners("fold", data: ["half": half])
        })
        #endif
    }

    @objc func keepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve()
        }
    }

    /// Loads the site again. The offline page calls this from its button and
    /// when the connection comes back.
    @objc func retry(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let bridge = self.bridge, let webView = bridge.webView else {
                call.reject("The app isn't ready yet.")
                return
            }
            webView.load(URLRequest(url: bridge.config.appStartServerURL))
            call.resolve()
        }
    }
}
