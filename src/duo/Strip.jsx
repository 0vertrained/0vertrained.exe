// src/duo/Strip.jsx
// The strip beside the iPhone Duo's camera. iOS keeps that column for its
// clock and battery and leaves the rest of it empty, so the app's controls
// move into it: the tabs, Log, and one large button that is always the next
// thing to do. Opened upright, iOS puts its bar back along the top, and the
// strip lies along the bottom instead. Where it sits is up to duo.css.
import { Icon, TAB_ICONS } from "../ui/ledger";
import { selectionHaptic } from "../native";

export function Strip({ children, ink = null, className = "", ...rest }) {
  return (
    <div className={`d-strip${className ? ` ${className}` : ""}`} {...rest}>
      {ink != null && <span className="d-strip-ink" aria-hidden="true" style={{ "--ink-level": ink }} />}
      {children}
    </div>
  );
}

export function StripTabs({ tabs, current, onChange }) {
  return (
    <nav className="d-tabs" aria-label="Primary">
      {tabs.map((tab) => (
        <button key={tab} type="button" className="d-tab" id={`tab-${tab}`} aria-current={current === tab ? "page" : undefined}
          onClick={() => { if (current !== tab) selectionHaptic(); onChange(tab); }}>
          <Icon name={TAB_ICONS[tab]} />{tab}
        </button>
      ))}
    </nav>
  );
}

/** A small control: Exit, Options. */
export function StripButton({ icon, children, ...rest }) {
  return <button type="button" className="d-mini" {...rest}><Icon name={icon} />{children}</button>;
}

/**
 * The next thing to do. `words` is what fits on it; `label` says all of it.
 * The strip stays 84 points wide whatever the text size, so the longest word
 * sets how large they are drawn.
 */
export function StripAction({ icon, words, label = words, disabled = false, onClick, ...rest }) {
  const longest = Math.max(...words.split(/[ -]/).map((word) => word.length));
  return (
    <button type="button" className="d-act" aria-label={label} aria-disabled={disabled || undefined} style={{ "--chars": longest }}
      onClick={() => { if (!disabled) onClick?.(); }} {...rest}>
      <Icon name={icon} /><span>{words}</span>
    </button>
  );
}

/** The strip on the app's own screens. */
export function AppStrip({ tabs, current, onChange, onLog, action = null }) {
  return (
    <Strip>
      <StripTabs tabs={tabs} current={current} onChange={onChange} />
      <span className="d-strip-gap" />
      <button type="button" className="d-plus" aria-label="Log" aria-haspopup="dialog" onClick={onLog}><Icon name="plus" /></button>
      {action && <StripAction {...action} />}
    </Strip>
  );
}
