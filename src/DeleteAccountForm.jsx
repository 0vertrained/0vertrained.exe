import { BILLING_ENABLED } from "./billing/subscription";
import { useEffect, useRef, useState } from "react";

export function AccountDeletion({ onDelete, demoMode }) {
  const [confirm, setConfirm] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const focusTarget = useRef(null);
  const moved = useRef(false);
  const showConfirmation = next => { moved.current = true; setConfirm(next); };
  useEffect(() => {
    if (moved.current) focusTarget.current?.focus();
    moved.current = false;
  }, [confirm]);
  if (demoMode) return <p className="t-s c2">Account deletion is available in your signed-in profile.</p>;
  if (!confirm) return <button type="button" className="btn btn-s btn-b" ref={focusTarget} onClick={() => showConfirmation(true)}>Delete my account</button>;
  const submit = async event => {
    event.preventDefault();
    if (running.current || !password) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await onDelete(password);
    } catch (cause) {
      setPassword("");
      setError(cause?.message || "Couldn't confirm deletion. Try again.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return <form onSubmit={submit} className="card" style={{ display: "grid", gap: 12 }} aria-label="Delete my account">
    <h2 ref={focusTarget} tabIndex={-1} className="t-title">Permanently delete your account?</h2>
    <p className="t-b">This erases your sign-in, synced workouts, plans and connected data from 0VERTRAINED. Export a backup first if you want to keep them. This cannot be undone.</p>
    <p className="t-s c2">This device clears its saved data. A paired Watch clears this athlete’s local workouts when it reconnects.</p>
    <p className="t-s c2">Data stored by Apple Health or your wearable provider stays with that service.</p>
    {BILLING_ENABLED && <p className="t-s c2">Apple manages subscription billing separately. To stop renewals, open <a href="https://apps.apple.com/account/subscriptions" target="_blank" rel="noreferrer">Apple Subscriptions</a> before or after deleting your account.</p>}
    <label className="field"><span className="lbl">Current password</span><input className="input" type="password" required maxLength={72} autoComplete="current-password" value={password} disabled={busy} onChange={event => setPassword(event.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <button type="button" className="btn btn-s" disabled={busy} onClick={() => { showConfirmation(false); setPassword(""); setError(""); }}>Keep my account</button>
    <button type="submit" className="btn btn-p" disabled={busy || !password}>{busy ? "Deleting account…" : "Permanently delete my account"}</button>
  </form>;
}
