// src/duo/Page.jsx
// What the iPhone Duo's pages are made of: a heading with the date and the
// way into Profile, and the ruled line. Every line is 44 px, which is also
// the smallest thing there is to tap, so two facing pages stay level.
import { Icon, SyncStatus } from "../ui/ledger";

/**
 * A page's heading. `shell` is given to the one heading on a screen that
 * carries what the phone keeps in its top bar: sync, when there is something
 * to say about it, and Profile. It is also the screen's h1.
 */
export function DuoHead({ title, note = null, shell = null, main = Boolean(shell), children }) {
  const Title = main ? "h1" : "h2";
  return (
    <header className="d-head">
      <Title tabIndex={main ? -1 : undefined}>{title}</Title>
      {shell && shell.status.key !== "synced" && <SyncStatus status={shell.status} />}
      {note && <span className="n-s">{note}</span>}
      {children}
      {shell && <button type="button" className="ibtn" aria-label="Profile and settings" onClick={shell.onProfile}><Icon name="user" /></button>}
    </header>
  );
}

/**
 * One line of the day: a ring that is grey while it is planned and ticked
 * once it is done, what it is, and where it stands.
 */
export function Entry({ icon = null, name, value = null, done = false, big = false, onClick, label = null, ...rest }) {
  return (
    <button type="button" className={`d-line d-entry${big ? " d-entry-big" : ""}`} data-done={done || undefined} aria-label={label || undefined} onClick={onClick} {...rest}>
      <Icon name={icon || (done ? "done" : "open")} className={done ? "good" : "d-edge"} />
      <span className="grow">{name}{!label && !icon && <span className="sr">{done ? ", done" : ", planned"}</span>}</span>
      {value !== null && value !== "" && <span className="n-s">{value}</span>}
    </button>
  );
}

/** The rest of a page, ruled to its foot. */
export const Ruled = () => <div className="d-ruled" aria-hidden="true" />;
