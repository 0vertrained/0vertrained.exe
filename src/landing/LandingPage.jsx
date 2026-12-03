import { Wordmark } from "../ui/ledger";
import { HybridDayFilm } from "./HybridDayFilm";
import { HybridDaySample, WatchSetSample } from "./HybridDaySample";
import { SampleMornings } from "./ReadinessSpecimen";
import { PRIVACY_HREF, PublicFooter, TERMS_HREF } from "./PublicFooter";
import "./landingPage.css";

export const ABSTRACT_TEXT =
  "One private training log for your lifts, runs, food and recovery. Plan both sessions together and see how hard to go each morning.";

const FEATURES = [
  ["Today", "Get a morning training call and see the recovery and training load behind it."],
  ["Train", "Build your lifting week around your race plan, from a 5K to a half marathon."],
  ["Fuel", "Track protein and calories, then find a meal that fits what you have left."],
  ["Progress", "Follow your strength, running and body trends over weeks and months."],
  ["Coach", "Ask an AI coach about your own training. Access is by invitation."],
];

const SOURCES = [
  ["Typed in", "Enter your sessions, food and recovery by hand. You can use the app without connecting a device."],
  ["Oura and Whoop", "Connect a wearable to bring in sleep, heart rate variability and resting heart rate. Other measures vary by device."],
  ["Strava", "Import runs and rides with distance, pace and elevation."],
];

const AVAILABILITY = {
  checking: "Checking signup availability…",
  paused: "New accounts are paused right now.",
  closed: "New accounts are paused right now.",
  unavailable: "Couldn’t check signup availability.",
};

function EntryLinks({ capacity, onRetryCapacity }) {
  return (
    <div className="ld-entry">
      <div className="ld-actions">
        <a className="btn btn-p ld-demo-link" href="#/demo">Try the demo <span aria-hidden="true">→</span></a>
        {capacity === "open" && <a className="btn btn-s ld-signup-link" href="#signup">Create an account</a>}
        {capacity === "unavailable" && onRetryCapacity && (
          <button type="button" className="ld-retry" onClick={onRetryCapacity}>Retry availability check</button>
        )}
      </div>
      <p className="ld-entry-note">No account needed for the demo. <span role="status">{AVAILABILITY[capacity]}</span></p>
    </div>
  );
}

export default function LandingPage({ capacity = "unavailable", onRetryCapacity }) {
  return (
    <div className="ld-page">
      <a className="skip" href="#home-main">Skip to content</a>
      <header className="ld-masthead">
        <Wordmark />
        <nav aria-label="Home navigation" className="ld-nav">
          <a className="ld-section-link" href="#home-day">Training day</a>
          <a className="ld-section-link" href="#home-morning">Morning call</a>
          <a className="ld-signin" href="#signin">Sign in</a>
        </nav>
      </header>
      <main id="home-main" tabIndex={-1}>
        <section className="ld-hero" aria-labelledby="home-title">
          <div className="ld-hero-copy">
            <p className="ld-kicker ld-hero-kicker">Strength &amp; endurance</p>
            <h1 id="home-title" className="ld-title" tabIndex={-1}>Lift this morning. <em>Run tonight.</em></h1>
            <p className="ld-lede">{ABSTRACT_TEXT}</p>
            <EntryLinks capacity={capacity} onRetryCapacity={onRetryCapacity} />
          </div>
          <div className="ld-film-slot"><HybridDayFilm /></div>
        </section>

        <section id="home-day" className="ld-day" aria-labelledby="home-day-title" tabIndex={-1}>
          <div className="ld-section-intro">
            <h2 id="home-day-title" className="ld-heading">Try a training day.</h2>
            <p className="ld-support">Move a run around a finished lift. Then log a set from your wrist. Both examples use sample data.</p>
          </div>
          <div className="ld-samples"><HybridDaySample /><WatchSetSample /></div>
        </section>

        <section id="home-morning" className="ld-spread ld-chapter" aria-labelledby="home-morning-title" tabIndex={-1}>
          <div className="ld-chapter-copy">
            <p className="ld-kicker">Morning call</p>
            <h2 id="home-morning-title" className="ld-heading">How hard should today be?</h2>
            <p className="ld-support">A solid night’s sleep and a heavy week can point in different directions. Try four sample mornings to see how recovery and recent training load shape the call.</p>
          </div>
          <div className="ld-morning-card"><SampleMornings /></div>
        </section>

        <section className="ld-spread ld-chapter" aria-labelledby="home-features">
          <h2 id="home-features" className="ld-heading">Inside the training log.</h2>
          <dl className="ld-data-rows">
            {FEATURES.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}
          </dl>
        </section>

        <div className="ld-details">
          <section aria-labelledby="home-sources">
            <h2 id="home-sources" className="ld-detail-heading">Where the numbers come from</h2>
            <dl className="ld-sources">
              {SOURCES.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}
            </dl>
          </section>
          <section aria-labelledby="home-private">
            <h2 id="home-private" className="ld-detail-heading">Private by design</h2>
            <ul className="ld-privacy">
              <li>No feed, no leaderboards, no ads.</li>
              <li>Sign up with a username, password and recovery phrase. No email needed.</li>
              <li>Wearable tokens stay on the server and are deleted when you disconnect.</li>
              <li>Export your data at any time.</li>
            </ul>
            <p className="ld-legal"><a className="u" href={PRIVACY_HREF}>Privacy policy</a><a className="u" href={TERMS_HREF}>Terms of service</a></p>
          </section>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
