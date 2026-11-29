import { useState } from "react";
import { Icon } from "../ui/ledger";
import "./hybridDaySamples.css";

export function HybridDaySample() {
  const [moved, setMoved] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  function moveRun() {
    setMoved(!moved);
    setAnnouncement(moved ? "Trail run restored to Friday PM." : "Trail run moved to Saturday PM.");
  }

  return (
    <div className="hybrid-sample hybrid-sample--day" role="group" aria-label="Hybrid day example">
      <div className="hybrid-sample__intro">
        <p className="hybrid-sample__kicker">Sample training day</p>
        <h3>The double day.</h3>
        <p className="hybrid-sample__description">
          Your morning lift is in the books. Friday night filled up? Give the trail run its own day.
        </p>
      </div>
      <div className="hybrid-sample__schedule">
        <div className="hybrid-sample__session">
          <div className="hybrid-sample__session-head">
            <p className="hybrid-sample__time">Friday AM</p>
            <p className="hybrid-sample__status"><Icon name="check" size="xs" /> Logged</p>
          </div>
          <div className="hybrid-sample__session-body">
            <h4>Back squat</h4>
            <p className="hybrid-sample__prescription"><strong>3 × 6</strong> at 80 kg</p>
          </div>
        </div>
        <div className="hybrid-sample__session">
          <div className="hybrid-sample__session-head">
            <p key={moved} className="hybrid-sample__time hybrid-sample__date">{moved ? "Saturday PM" : "Friday PM"}</p>
            <p className="hybrid-sample__status"><Icon name="today" size="xs" /> Planned</p>
          </div>
          <div className="hybrid-sample__session-body">
            <h4>Trail run</h4>
            <p className="hybrid-sample__prescription"><strong>40</strong> min easy</p>
          </div>
          <button className="hybrid-sample__move" type="button" onClick={moveRun}>
            {moved ? "Undo move" : "Move PM run to Saturday"}
            <Icon name={moved ? "back" : "next"} size="xs" />
          </button>
        </div>
      </div>
      <p className="sr" role="status">{announcement}</p>
    </div>
  );
}

export function WatchSetSample() {
  const [saved, setSaved] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  function toggleSet() {
    setSaved(!saved);
    setAnnouncement(saved ? "Set removed. Ready for review." : "Set saved on Watch. Six reps at 80 kilograms.");
  }

  return (
    <div className="hybrid-sample hybrid-sample--watch" role="group" aria-label="Apple Watch set example">
      <div className="hybrid-sample__intro">
        <p className="hybrid-sample__kicker">Apple Watch · Free lifting</p>
        <h3>Log a set on your wrist.</h3>
        <p className="hybrid-sample__description">
          The Watch estimates your reps and shows the weight you last logged. Confirm the sample set with your phone offline.
        </p>
      </div>
      <div className="hybrid-sample__watch-stage">
        <div className="hybrid-sample__watch-case">
          <div className="hybrid-sample__watch-face">
            <div className="hybrid-sample__watch-top">
              <span><Icon name="offline" size="xs" /> Offline</span>
              <time dateTime="07:14">7:14</time>
            </div>
            <div key={saved} className="hybrid-sample__watch-details">
              <p className="hybrid-sample__watch-status">{saved ? "Saved on Watch" : "Set detected"}</p>
              <h4>Back squat</h4>
              <dl className="hybrid-sample__metrics">
                <div><dt>{saved ? "Reps" : "Est. reps"}</dt><dd>6</dd></div>
                <div><dt>{saved ? "Load" : "Last load"}</dt><dd>80 <small>kg</small></dd></div>
              </dl>
            </div>
            <button type="button" className="hybrid-sample__confirm" onClick={toggleSet}>
              <Icon name={saved ? "back" : "check"} size="s" />{saved ? "Undo set" : "Confirm set"}
            </button>
          </div>
        </div>
      </div>
      <p className="sr" role="status">{announcement}</p>
    </div>
  );
}
