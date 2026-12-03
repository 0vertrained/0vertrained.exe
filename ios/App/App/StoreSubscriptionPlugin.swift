import Capacitor
import StoreKit
import UIKit

/// StoreKit signs each transaction for an athlete UUID. Finish only after
/// our server accepts it, so a dropped connection cannot lose a paid purchase.
@objc(StoreSubscriptionPlugin)
final class StoreSubscriptionPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "StoreSubscriptionPlugin"
    let jsName = "OTSubscriptions"
    let pluginMethods: [CAPPluginMethod] = ["products", "purchase", "current", "restore", "finish", "manage", "clearConfirmation", "eraseAccount"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let productIDs: Set<String> = [
        "com.ramimartinez.overtrained.pro.monthly", "com.ramimartinez.overtrained.pro.annual"
    ]
    private var updates: Task<Void, Never>?

    private var sandboxOnly: Bool { getConfig().getString("distribution") == "store-sandbox" }

    private func confirmationKey(_ owner: UUID) -> String {
        (sandboxOnly ? "ot.store.sandbox.confirmed." : "ot.store.confirmed.") + owner.uuidString
    }

    private func accepts(_ transaction: Transaction) -> Bool {
        productIDs.contains(transaction.productID) && (!sandboxOnly || transaction.environment == .sandbox)
    }

    override func load() {
        guard getConfig().getBoolean("billingEnabled", false) else { return }
        updates = Task { [weak self] in
            for await update in Transaction.updates {
                guard let self, !Task.isCancelled else { return }
                if case let .verified(tx) = update, accepts(tx) {
                    await MainActor.run { self.notifyListeners("changed", data: [:]) }
                }
            }
        }
    }
    deinit { updates?.cancel() }

    private func owner(_ call: CAPPluginCall) -> UUID? {
        guard let raw = call.getString("owner"), let owner = UUID(uuidString: raw) else {
            call.reject("Sign in to manage a subscription."); return nil
        }
        return owner
    }

    /// The billing period the App Store reports, such as ["unit": "month", "value": 3],
    /// so the offer names the period the athlete is charged for.
    private static func billingPeriod(_ product: Product) -> [String: Any]? {
        guard let period = product.subscription?.subscriptionPeriod else { return nil }
        let unit: String
        switch period.unit {
        case .day: unit = "day"
        case .week: unit = "week"
        case .month: unit = "month"
        case .year: unit = "year"
        default: return nil
        }
        return ["unit": unit, "value": period.value]
    }

    @objc func products(_ call: CAPPluginCall) {
        Task {
            do {
                let products = try await Product.products(for: productIDs)
                call.resolve(["products": products.filter { $0.type == .autoRenewable }.map { product -> [String: Any] in
                    var item: [String: Any] = ["id": product.id, "price": product.displayPrice, "name": product.displayName]
                    if let period = StoreSubscriptionPlugin.billingPeriod(product) { item["period"] = period }
                    return item
                }])
            } catch { call.reject("The App Store could not load prices. Try again.") }
        }
    }

    @objc func purchase(_ call: CAPPluginCall) {
        guard getConfig().getBoolean("billingEnabled", false) else { call.reject("Purchases are closed in this build."); return }
        guard let owner = owner(call) else { return }
        guard let id = call.getString("productId"), productIDs.contains(id) else { call.reject("Unknown subscription."); return }
        Task { @MainActor in
            do {
                if sandboxOnly {
                    guard case let .verified(app) = try await AppTransaction.shared, app.environment == .sandbox else {
                        call.reject("Install the sandbox build from TestFlight to test a purchase."); return
                    }
                }
                guard let product = try await Product.products(for: [id]).first, product.type == .autoRenewable else {
                    call.reject("This subscription is unavailable in your storefront."); return
                }
                switch try await product.purchase(options: [.appAccountToken(owner)]) {
                case .success(let result):
                    guard case .verified(let transaction) = result, accepts(transaction), transaction.appAccountToken == owner else {
                        call.reject("This Apple purchase could not be verified for this athlete."); return
                    }
                    call.resolve(["status": "purchased", "transaction": result.jwsRepresentation, "id": String(transaction.id)])
                case .pending: call.resolve(["status": "pending"])
                case .userCancelled: call.resolve(["status": "cancelled"])
                @unknown default: call.reject("Unknown purchase result. Try Restore Purchases.")
                }
            } catch { call.reject("Purchase could not complete. Try again or restore your purchases.") }
        }
    }

    private func sync(_ call: CAPPluginCall, restoring: Bool) {
        guard let owner = owner(call) else { return }
        Task {
            do {
                if restoring { try await AppStore.sync() }
                var transactions: [[String: Any]] = []
                var seen = [UInt64: Int]()
                func collect(_ signed: VerificationResult<Transaction>, current: Bool) {
                    guard case let .verified(tx) = signed, self.accepts(tx), tx.appAccountToken == owner else { return }
                    if let index = seen[tx.id] {
                        if !current { transactions[index]["unfinished"] = true }; return
                    }
                    seen[tx.id] = transactions.count
                    let expires = (tx.expirationDate?.timeIntervalSince1970 ?? 0) * 1000
                    let confirmation = UserDefaults.standard.dictionary(forKey: self.confirmationKey(owner))
                    let authorizedUntil = confirmation?["until"] as? Double ?? 0
                    transactions.append(["id": String(tx.id), "transaction": signed.jwsRepresentation,
                                         "productId": tx.productID, "expires": min(expires, authorizedUntil), "unfinished": !current,
                                         "confirmed": confirmation?["original"] as? String == String(tx.originalID),
                                         "active": current && tx.revocationDate == nil && !tx.isUpgraded && expires > Date().timeIntervalSince1970 * 1000])
                }
                for await signed in Transaction.currentEntitlements { collect(signed, current: true) }
                for await signed in Transaction.unfinished { collect(signed, current: false) }
                call.resolve(["transactions": transactions])
            } catch { call.reject("Restore could not complete. Check the App Store account and try again.") }
        }
    }

    @objc func current(_ call: CAPPluginCall) { sync(call, restoring: false) }
    @objc func restore(_ call: CAPPluginCall) { sync(call, restoring: true) }

    @objc func finish(_ call: CAPPluginCall) {
        guard let owner = owner(call) else { return }
        guard let id = call.getString("id").flatMap(UInt64.init) else { call.reject("Missing transaction."); return }
        let until = call.getDouble("activeUntil") ?? 0
        func remember(_ tx: Transaction) {
            let key = confirmationKey(owner)
            if until > Date().timeIntervalSince1970 * 1000 {
                UserDefaults.standard.set(["original": String(tx.originalID), "until": until], forKey: key)
            } else {
                UserDefaults.standard.removeObject(forKey: key)
            }
        }
        Task {
            for await result in Transaction.unfinished {
                if case let .verified(tx) = result, tx.id == id, tx.appAccountToken == owner, accepts(tx) {
                    remember(tx)
                    await tx.finish(); call.resolve(); return
                }
            }
            // A reinstall can restore an already finished subscription.
            for await result in Transaction.currentEntitlements {
                if case let .verified(tx) = result, tx.id == id, tx.appAccountToken == owner, accepts(tx) {
                    remember(tx)
                    break
                }
            }
            call.resolve()
        }
    }

    @objc func clearConfirmation(_ call: CAPPluginCall) { eraseAccount(call) }

    @objc func eraseAccount(_ call: CAPPluginCall) {
        guard let owner = owner(call) else { return }
        UserDefaults.standard.removeObject(forKey: confirmationKey(owner))
        call.resolve()
    }

    @objc func manage(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = self.bridge?.viewController?.viewIfLoaded?.window?.windowScene else {
                call.reject("Open the iPhone app to manage your subscription."); return
            }
            do { try await AppStore.showManageSubscriptions(in: scene); call.resolve() }
            catch { call.reject("Open Subscriptions in your Apple Account settings to manage this subscription.") }
        }
    }
}
