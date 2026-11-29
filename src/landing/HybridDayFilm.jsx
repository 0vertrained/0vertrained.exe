import { useEffect, useRef, useState } from "react";
import "./hybridDayFilm.css";

const POSTER = "/media/hybrid-day-poster.webp";
const FILM = "/media/hybrid-day.mp4";

export function HybridDayFilm() {
  const frame = useRef(null);
  const video = useRef(null);
  const [allowMotion, setAllowMotion] = useState(false);
  const [inView, setInView] = useState(false);
  const [visited, setVisited] = useState(false);
  const [pausedByUser, setPausedByUser] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const data = window.matchMedia?.("(prefers-reduced-data: reduce)");
    const connection = navigator.connection;
    function checkPreferences() {
      setAllowMotion(!motion?.matches && !data?.matches && !connection?.saveData &&
        !["2g", "slow-2g"].includes(connection?.effectiveType));
    }
    checkPreferences();
    const sources = [motion, data, connection];
    sources.forEach(source => source?.addEventListener?.("change", checkPreferences));
    return () => sources.forEach(source => source?.removeEventListener?.("change", checkPreferences));
  }, []);

  useEffect(() => {
    if (!allowMotion) return;
    let visible = !window.IntersectionObserver;
    function update() {
      const active = visible && document.visibilityState !== "hidden";
      setInView(active);
      if (active) setVisited(true);
    }
    const observer = window.IntersectionObserver && new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    }, { threshold: 0.1 });
    observer?.observe(frame.current);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [allowMotion]);

  const loadFilm = allowMotion && visited && !failed;
  useEffect(() => {
    const player = video.current;
    if (!player) return;
    if (inView && !pausedByUser && !ended) {
      // Low Power Mode can require a tap before Safari allows playback.
      player.play()?.catch(() => {});
    } else if (!player.paused) {
      player.pause();
    }
  }, [loadFilm, inView, pausedByUser, ended]);

  function togglePlayback() {
    const player = video.current;
    if (!player) return;
    if (!player.paused) {
      setPausedByUser(true);
      player.pause();
      return;
    }
    if (player.ended) player.currentTime = 0;
    setEnded(false);
    setPausedByUser(false);
    player.play()?.catch(() => {});
  }

  const action = playing ? "Pause film" : ended ? "Replay film" : "Play film";
  return (
    <div className="ld-film" ref={frame}>
      <img className="ld-film-poster" src={POSTER} width="1280" height="720"
        alt="A trail runner pushes off a gravel path in the last light of the day."
        fetchpriority="high" />
      {loadFilm && <>
        <video className="ld-film-player" data-ended={ended || undefined} ref={video} src={FILM} poster={POSTER}
          muted playsInline preload="none" aria-hidden="true" disablePictureInPicture
          onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setEnded(true); }}
          onError={() => setFailed(true)} />
        <button className="ld-film-control" type="button" onClick={togglePlayback}>
          <span aria-hidden="true">{playing ? "Ⅱ" : ended ? "↻" : "▶"}</span> {action}
        </button>
      </>}
    </div>
  );
}
