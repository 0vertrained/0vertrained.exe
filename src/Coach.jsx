import { appApiFetch } from "./appApi";
import { useState, useRef, useEffect, useCallback } from "react";
import { useMediaQuery, BROADSHEET_QUERY } from "./ui/useMediaQuery";
import { supabase } from "./supabaseClient";
import { buildSlice, COACH_SHARING_VERSION } from "./coachSharing";
import { MarkdownMessage } from "./MarkdownMessage";
import { Icon } from "./ui/ledger";
import { useSheetDrag } from "./ui/sheetDrag";
export { buildSlice } from "./coachSharing";

// Persisted conversation cap — keep the thread useful without unbounded growth.
const HISTORY_LIMIT = 40;
const historyKey = (userId) => (typeof userId === "string" && userId.trim()) ? `ovt_coach_history_${userId}` : null;

function loadHistory(userId) {
  try {
    const key = historyKey(userId);
    if (!key) return [];
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-HISTORY_LIMIT) : [];
  } catch { return []; }
}
function saveHistory(userId, msgs) {
  try {
    const key = historyKey(userId);
    if (!key) return;
    localStorage.setItem(key, JSON.stringify(msgs.slice(-HISTORY_LIMIT)));
  } catch {}
}

const suggestions = ["How should I choose a working weight?", "How do I balance a long run with leg day?", "How am I doing against my nutrition targets?"];

export function Coach({ data, settings, todayKey, userId, open, onClose }) {
  const [permission, setPermission] = useState(false);
  const [strength, setStrength] = useState(false);
  const [nutrition, setNutrition] = useState(false);
  const [restrictions, setRestrictions] = useState(false);
  const [input, setInput]     = useState("");
  const [msgs, setMsgs]       = useState(() => loadHistory(userId));   // { role:'user'|'coach'|'error', text }
  const [busy, setBusy]       = useState(false);
  const isBroadsheet = useMediaQuery(BROADSHEET_QUERY); // slide-over
  const panelRef = useRef(null);
  const inputRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  // On a phone the panel closes by dragging its top down, like any sheet; the
  // conversation below scrolls on its own.
  useSheetDrag(panelRef, { onClose, enabled: Boolean(open) && !isBroadsheet, handleHeight: 64 });

  // A dialog at every size: focus starts in the question field, Tab stays
  // inside, Escape closes, and focus goes back to what opened it.
  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    const onKeyDown = (e) => {
      if (e.key === "Escape") { onCloseRef.current?.(); return; }
      if (e.key !== "Tab" || !panelRef.current) return;
      const items = panelRef.current.querySelectorAll("button:not([disabled]), [href], input:not([disabled]), summary, [tabindex]:not([tabindex='-1'])");
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
      requestAnimationFrame(() => opener?.isConnected && opener.focus?.());
    };
  }, [open]);

  const scrollRef = useRef(null);

  // The parent remounts this conversation for each owner and each new opening.
  useEffect(() => { if (userId) saveHistory(userId, msgs); }, [userId, msgs]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [msgs, busy, open]);

  const clearThread = useCallback(() => {
    setMsgs([]);
    try { localStorage.removeItem(historyKey(userId)); } catch {}
  }, [userId]);

  const send = useCallback(async (text) => {
    const question = (text ?? input).trim();
    if (!question || busy || !permission) return;
    setInput("");
    setMsgs(m => [...m, { role: "user", text: question }]);
    setBusy(true);
    try {
      // Attach the Supabase access token so the function can verify identity.
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token || sess.session.user?.id !== userId) {
        setMsgs(m => [...m, { role: "error", text: "Not logged in. Please sign in again." }]);
        setBusy(false);
        return;
      }
      const sharing = { version: COACH_SHARING_VERSION, strength, nutrition, restrictions };
      const attachments = buildSlice({ data, settings, todayKey, sharing });
      const res = await appApiFetch("/api/coach", {
        method: "POST",
        headers: { "content-type": "application/json", "authorization": `Bearer ${token}` },
        body: JSON.stringify({ question, sharing, attachments }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsgs(m => [...m, { role: "error", text: out?.error || `Coach error (${res.status}).` }]);
      } else {
        setMsgs(m => [...m, {
          role: "coach",
          text: out.reply || "(no response)",
          runId: out.runId || null,
          meta: out.meta || null,
          feedback: null,
        }]);
      }
    } catch (e) {
      setMsgs(m => [...m, { role: "error", text: "Network error reaching coach." }]);
    } finally {
      setBusy(false);
    }
  }, [input, busy, permission, strength, nutrition, restrictions, data, settings, todayKey, userId]);

  const submitFeedback = useCallback(async (messageIndex, value) => {
    const message = msgs[messageIndex];
    if (!message?.runId || ![-1, 1].includes(value)) return;
    setMsgs((current) => current.map((item, index) => index === messageIndex ? { ...item, feedback: value } : item));
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess?.session?.access_token;
      if (!token) return;
      await appApiFetch("/api/coach-feedback", {
        method: "POST",
        headers: { "content-type": "application/json", "authorization": `Bearer ${token}` },
        body: JSON.stringify({ runId: message.runId, rating: value }),
      });
    } catch { /* feedback is best-effort */ }
  }, [msgs]);

  if (!userId || !open) return null;
  // Phone: a sheet from the bottom. Wide screens: a panel down the right side.
  const panelStyle = {
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    ...(isBroadsheet
      ? { width: 480, maxWidth: "40vw", top: 0, bottom: 0, left: "auto", right: 0, margin: 0, height: "100dvh", maxHeight: "none", borderRadius: 0, borderLeft: "1px solid var(--line)" }
      : { maxWidth: "var(--ovt-content-width)", height: "calc(100dvh - 48px)" }),
  };
  return (
    <>
      <div className="scrim mo-scrim" aria-hidden="true" onClick={() => onClose?.()} />
      <section ref={panelRef} className="sheet mo-rise" role="dialog" aria-modal="true" aria-labelledby="coach-title" data-screen="coach" style={panelStyle}>
        {!isBroadsheet && <span className="grab" aria-hidden="true" />}
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h2 id="coach-title" className="t-h grow">Coach</h2>
          {msgs.length > 0 && <button type="button" className="btn btn-g btn-sm" onClick={clearThread}>Clear</button>}
          <button type="button" className="ibtn" aria-label="Close" onClick={() => onClose?.()}><Icon name="close" /></button>
        </div>

        <div ref={scrollRef} role="log" aria-label="Conversation" style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 16, paddingBottom: 4 }}>
          {msgs.length === 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <p className="t-b c2">Ask a training question or choose a starting point.</p>
              <ul className="rows" style={{ margin: 0, padding: 0, listStyle: "none" }}>
                {suggestions.map((ex) => (
                  <li key={ex}>
                    <button type="button" className="row" onClick={() => { setInput(ex); inputRef.current?.focus(); }}>
                      <span className="t-b grow" style={{ textAlign: "left" }}>{ex}</span>
                      <Icon name="next" size="s" className="c2" />
                    </button>
                  </li>
                ))}
              </ul>

            </div>
          )}
          {msgs.map((m, i) => {
            if (m.role === "user") {
              return <p key={i} className="t-b" style={{ alignSelf: "flex-end", maxWidth: "85%", padding: "8px 12px", borderRadius: 12, background: "var(--sunk)", overflowWrap: "anywhere" }}><span className="sr">You: </span>{m.text}</p>;
            }
            if (m.role === "error") {
              return <p key={i} className="err" role="alert"><Icon name="warn" size="s" /><span>{m.text}</span></p>;
            }
            const evidence = Array.isArray(m.meta?.evidenceUsed) ? m.meta.evidenceUsed : [];
            return (
              <article key={i} style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                <p className="t-c c2">Coach</p>
                <MarkdownMessage text={m.text} />
                {evidence.length > 0 && (
                  <details className="banner" style={{ flexDirection: "column", gap: 4 }}>
                    <summary className="t-ss" style={{ minHeight: 24, cursor: "pointer" }}>From your data, {evidence.length} {evidence.length === 1 ? "item" : "items"}</summary>
                    <ul className="lst" style={{ margin: "4px 0 0", padding: 0, listStyle: "none" }}>
                      {evidence.map((item) => (
                        <li key={item.id}><span className="n-s c2">{item.id}</span> {item.label}{item.dateRange ? `, ${item.dateRange}` : ""}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {m.runId && (
                  <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <span className="t-s c2 grow">Was this useful?</span>
                    <button type="button" className="btn btn-s btn-sm" aria-pressed={m.feedback === 1} onClick={() => submitFeedback(i, 1)}>Helpful</button>
                    <button type="button" className="btn btn-s btn-sm" aria-pressed={m.feedback === -1} onClick={() => submitFeedback(i, -1)}>Not helpful</button>
                  </div>
                )}
                {m.meta?.fallbackUsed && <p className="t-s c2">Answered by the backup model.</p>}
              </article>
            );
          })}
          {busy && <p className="t-s c2" role="status">The coach is thinking…</p>}
        </div>

        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="t-bs">Share with Ollama Cloud</legend>
          <label className="t-s"><input type="checkbox" checked={permission} disabled={busy} onChange={e => setPermission(e.target.checked)} /> Allow sending the question I type to Ollama Cloud for an AI reply.</label>
          <label className="t-s"><input type="checkbox" checked={strength} disabled={!permission || busy} onChange={e => setStrength(e.target.checked)} /> Include recent logged lifting sets (dates, exercise names, weights and reps)</label>
          <label className="t-s"><input type="checkbox" checked={nutrition} disabled={!permission || busy} onChange={e => setNutrition(e.target.checked)} /> Include today’s logged nutrition totals and macro targets</label>
          {settings?.coachingSystem?.clinicianGuardrails?.enabled && <label className="t-s"><input type="checkbox" checked={restrictions} disabled={!permission || busy} onChange={e => setRestrictions(e.target.checked)} /> Include my saved clinician instructions</label>}
          <p className="t-ss c2">These choices apply to each send while this chat is open. Your chat history stays on this device. <a href="/legal/privacy-policy.html">Privacy policy</a></p>
        </fieldset>
        <form onSubmit={(e) => { e.preventDefault(); send(); }} style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
          <label className="field grow">
            <span className="lbl">Ask the coach</span>
            <input ref={inputRef} className="input" autoComplete="off" enterKeyHint="send" value={input} onChange={(e) => setInput(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-p" disabled={busy || !permission || !input.trim()}>Send</button>
        </form>
      </section>
    </>
  );
}
