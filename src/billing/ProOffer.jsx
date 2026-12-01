import { useEffect, useState } from "react";
import { TERMS_HREF, PRIVACY_HREF } from "../landing/PublicFooter";
import { PRO_ANNUAL, PRO_MONTHLY } from "./products";
import { usePro } from "./useProSubscription";

// The billing period the App Store reports for a product, as
// { unit: "day" | "week" | "month" | "year", value }. Without one, the
// product id says it.
const PERIOD_UNITS = ["day", "week", "month", "year"];
export function periodLabel(product) {
  const { unit, value = 1 } = product?.period || {};
  if (PERIOD_UNITS.includes(unit) && Number.isInteger(value) && value >= 1) return value === 1 ? unit : `${value} ${unit}s`;
  return product?.id === PRO_MONTHLY ? "month" : product?.id === PRO_ANNUAL ? "year" : null;
}

export function ProOffer() {
  const pro = usePro();
  useEffect(() => {
    if (pro.required && pro.native) void pro.controller.loadProducts();
  }, [pro.required, pro.native, pro.controller]);
  if (!pro.required) return null;
  return <section className="card" aria-label="0vertrained Pro subscription" style={{ display: "grid", gap: 8, padding: 12 }}>
    <h2 className="t-h">0vertrained Pro</h2>
    <p className="t-b">Adjust your custom plan’s sets and weights as you train, and rehearse race courses indoors with Race the Climb.</p>
    {pro.allowed && <p className="t-s good">Pro access through {new Date(pro.activeUntil).toLocaleDateString()}.</p>}
    {!pro.allowed && pro.native && <>
      {pro.products.length > 0 && <p className="t-s c2">Apple charges your account at confirmation. Your subscription renews automatically until you cancel in Apple Subscriptions. Workout logging and your history stay available after expiry.</p>}
      {[PRO_MONTHLY, PRO_ANNUAL].map(id => {
        const product = pro.products.find(p => p.id === id);
        return product && <button type="button" className="btn btn-p btn-b" key={id} disabled={!pro.ready || pro.busy}
          onClick={() => pro.controller.buy(id)}>Subscribe · {product.price} / {periodLabel(product)}</button>;
      })}
      {!pro.products.length && !pro.busy && <button type="button" className="btn btn-s" onClick={() => pro.controller.loadProducts()}>Check App Store prices</button>}
    </>}
    {!pro.native && !pro.allowed && <p className="t-s c2">Use the iPhone app to subscribe or restore purchases with this athlete account.</p>}
    <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
      {pro.native && <button type="button" className="btn btn-s" disabled={pro.busy} onClick={() => pro.controller.restore()}>Restore Purchases</button>}
      {pro.native ? <button type="button" className="btn btn-s" disabled={pro.busy} onClick={() => pro.controller.manage()}>Manage Subscription</button> :
        <a href="https://apps.apple.com/account/subscriptions" target="_blank" rel="noreferrer">Manage Apple subscriptions</a>}
    </div>
    {!pro.ready && pro.message && <button type="button" className="btn btn-s" disabled={pro.busy} onClick={() => pro.controller.refresh()}>Retry subscription check</button>}
    {pro.message && <p className="t-s" role="status">{pro.message}</p>}
    <p className="t-s"><a href={TERMS_HREF}>Terms of Service</a> · <a href={PRIVACY_HREF}>Privacy Policy</a></p>
  </section>;
}

export function PreviewProOffer() {
  const pro = usePro();
  const [open, setOpen] = useState(false);
  if (!pro.required || pro.allowed) return null;
  return <div>
    <button type="button" className="btn btn-g" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? "Hide Pro options" : "Explore adaptive planning with Pro"}
    </button>
    {open && <ProOffer />}
  </div>;
}
