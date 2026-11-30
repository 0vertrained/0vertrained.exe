import { useId, useState } from "react";

import { PreviewProOffer } from "../billing/ProOffer";

export function NextSessionPreview({ build, onOpen }) {
  const [preview, setPreview] = useState(undefined);
  const id = useId();
  const open = preview !== undefined;
  function toggle() {
    if (open) { setPreview(undefined); return; }
    const next = build();
    setPreview(next);
    if (next) onOpen(next.rule);
  }
  return <div className="kv" style={{ gap: 8 }}>
    <button type="button" className="btn btn-s btn-b" aria-expanded={open} aria-controls={id} onClick={toggle}>
      {open ? "Hide next session" : "Preview my next session"}
    </button>
    {open && <section id={id} className="card" aria-label="Next session preview" style={{ padding: 12 }}>
      {preview ? <>
        <h3 className="t-h">{preview.title}</h3>
        {preview.date && <p className="t-s c2">{new Date(preview.date + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</p>}
        <ul className="rows">{preview.lines.map((line, index) => <li key={index} className="kv" style={{ padding: "8px 0", gap: 3 }}>
          <strong>{line.name}{line.target && " · " + line.target}</strong>
          {line.basis && <span className="t-ss c2">{line.basis}</span>}
          <span className="t-s">{line.reason}</span>
        </li>)}</ul>
        {preview.provisional && <p className="t-s c2">Your check-in on this training day can adjust these targets.</p>}
        <PreviewProOffer />
      </> : <p className="t-s">No upcoming session in the next two weeks. Check your training calendar or build a plan.</p>}
    </section>}
  </div>;
}
