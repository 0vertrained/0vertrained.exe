import UIKit
import WebKit
import Capacitor

/// The web view the app runs in. It registers the app's own plugins, which
/// live in this target rather than in npm packages so the project builds in
/// Xcode without Node.
class AppViewController: CAPBridgeViewController {
    /// The narrowest page the screens are laid out for, in CSS pixels.
    private static let narrowestPage: CGFloat = 320
    /// The most a larger text size enlarges the page.
    private static let largestZoom: CGFloat = 1.35

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(DevicePlugin())
        bridge?.registerPluginInstance(RestAlertPlugin())
        bridge?.registerPluginInstance(WatchPlugin())
        bridge?.registerPluginInstance(RunsPlugin())
        bridge?.registerPluginInstance(ClimbTreadmill())
        bridge?.registerPluginInstance(RemindersPlugin())
        bridge?.registerPluginInstance(HealthDailyPlugin())
        bridge?.registerPluginInstance(BarcodePlugin())
        bridge?.registerPluginInstance(WidgetPlugin())
        bridge?.registerPluginInstance(HealthWritePlugin())
        bridge?.registerPluginInstance(PhotosPlugin())
        bridge?.registerPluginInstance(WhoopBluetoothPlugin())
        bridge?.registerPluginInstance(StoreSubscriptionPlugin())

        applyPageBackground(for: preferredStatusBarStyle)

        // Pages bounce at their ends, as lists do in iOS apps. Capacitor turns
        // this off; the page allows it inside the app (html.native-app).
        webView?.scrollView.bounces = true
        webView?.scrollView.alwaysBounceVertical = true

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(textSizeChanged),
            name: UIContentSizeCategory.didChangeNotification,
            object: nil
        )
    }

    override func setStatusBarStyle(_ style: UIStatusBarStyle) {
        super.setStatusBarStyle(style)
        applyPageBackground(for: style)
    }

    // SystemBars sends the foreground style for the selected app theme.
    // Match the surfaces visible at the safe area and during scroll bounce.
    private func applyPageBackground(for style: UIStatusBarStyle) {
        guard let webView else { return }
        let palette = UIColor(named: "LaunchBackground") ?? .systemBackground
        let background: UIColor
        switch style {
        case .lightContent:
            background = palette.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))
        case .darkContent:
            background = palette.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
        default:
            background = palette // Follow the phone until the page selects its theme.
        }
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background
        webView.underPageBackgroundColor = background
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        applyTextSize()
    }

    @objc private func textSizeChanged() {
        applyTextSize()
    }

    /// A larger text size in Settings enlarges the page, as it enlarges the
    /// text in iOS apps. Smaller sizes leave the page as designed, and the
    /// page never gets narrower than the screens are laid out for.
    private func applyTextSize() {
        guard let webView else { return }
        let contentWidth = webView.safeAreaLayoutGuide.layoutFrame.width
        guard contentWidth > 0 else { return }
        let zoom = Self.pageZoom(
            for: webView.traitCollection.preferredContentSizeCategory,
            width: contentWidth
        )
        if abs(webView.pageZoom - zoom) > 0.001 {
            webView.pageZoom = zoom
        }
    }

    /// Body text at the default size is 17 points; the page is enlarged by
    /// the same ratio as body text at this size, within the limits above.
    static func pageZoom(for category: UIContentSizeCategory, width: CGFloat) -> CGFloat {
        let traits = UITraitCollection(preferredContentSizeCategory: category)
        let body = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits).pointSize
        let fits = width / narrowestPage
        return max(1, min(body / 17, largestZoom, fits))
    }
}
