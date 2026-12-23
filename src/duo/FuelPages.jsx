// src/duo/FuelPages.jsx
// Fuel on the iPhone Duo. Folded, it is the gap as one number and one food
// that closes most of it, which the strip's button logs. Open, what was eaten
// faces what is left, both added up, and foods can be ticked to see where
// they would leave the day before any of them is logged.
//
// FuelTab works out the numbers and does the logging. Its own screen, with
// carbs, fat, water, the meal plan and targets, is one level down.
import { useEffect, useState } from "react";
import { leftAfter } from "../fuelPicks";
import { Icon, Sheet } from "../ui/ledger";
import { useStripAction } from "../ui/shell";
import { DuoHead, Ruled } from "./Page";
import { isOpen } from "./position";

const NBSP = "\u00a0";
const fmt = (value) => Math.round(value).toLocaleString("en-US").replace("-", "−");
const GAPS = {
  protein: { title: "Protein", words: "grams to go" },
  calories: { title: "Calories", words: "calories to go" },
  water: { title: "Water", words: "ounces to go" },
};
const GLASS = 16;
const worth = (food) => `${fmt(food.protein)}${NBSP}g, ${fmt(food.calories)}${NBSP}kcal`;
const both = (foods) => ({ protein: foods.reduce((sum, food) => sum + food.protein, 0), calories: foods.reduce((sum, food) => sum + food.calories, 0) });

function GapPage({ fuel, shell, more, offered, drink, onElse }) {
  const { gap, needs } = fuel;
  const named = offered.length > 1 ? `${offered[0].name} and ${offered.length - 1} more` : offered[0]?.name;
  return (
    <section className="d-page d-full d-fuel" aria-labelledby="gap">
      <DuoHead title={gap ? GAPS[gap.key].title : "Fuel"} note={gap ? `${fmt(gap.now)} of ${fmt(gap.target)}${NBSP}${gap.unit}` : null} shell={shell}>{more}</DuoHead>
      {gap ? (
        <h2 id="gap" className="d-gap-words" style={{ "--n": fmt(gap.left).length }}>
          <span className="d-gap-n">{fmt(gap.left)}</span> <span>{GAPS[gap.key].words}</span>
        </h2>
      ) : <h2 id="gap" className="d-words"><span>Done.</span> <span>Protein, calories and water are in for today.</span></h2>}
      {gap?.key === "protein" && needs.calories > 0 && <p className="c2">and {fmt(needs.calories)}{NBSP}kcal</p>}
      <div className="d-foot">
        {drink ? <h3>A glass of water</h3> : <h3>{named || "Log what you eat next"}</h3>}
        <div className="d-foot-line">
          <span className="c2 grow">{drink ? `${GLASS}${NBSP}oz` : offered.length ? worth(both(offered)) : "Search, scan or add it by hand"}</span>
          {(drink || offered.length > 0) && <button type="button" className="d-link" aria-haspopup="dialog" onClick={onElse}>Something else</button>}
        </div>
      </div>
    </section>
  );
}

function EatenPage({ fuel, more }) {
  const { foods, extra, totals } = fuel;
  return (
    <section className="d-page" aria-label="Eaten">
      <DuoHead title="Eaten" note={fuel.date}>{more}</DuoHead>
      <div className="d-line d-columns" aria-hidden="true"><span className="grow" /><span>Protein, g</span><span>kcal</span></div>
      {foods.map((food) => (
        <button key={food.id} type="button" className="d-line d-food" aria-label={`${food.name}, ${worth(food)}. Change or remove.`} onClick={() => fuel.edit(food.id)}>
          <span className="grow d-name">{food.name}</span><span className="d-fig">{fmt(food.protein)}</span><span className="d-fig">{fmt(food.calories)}</span>
        </button>
      ))}
      {extra && <div className="d-line d-food"><span className="grow d-name c2">Entered as totals</span><span className="d-fig">{fmt(extra.protein)}</span><span className="d-fig">{fmt(extra.calories)}</span></div>}
      {!foods.length && !extra && <div className="d-line"><span className="c2">Nothing logged yet</span></div>}
      <Ruled />
      <div className="d-sums">
        <div className="d-total d-sum"><span className="grow">So far</span><span className="d-fig">{fmt(totals.protein)}</span><span className="d-fig">{fmt(totals.calories)}</span></div>
        <button type="button" className="d-line" onClick={fuel.openLog}><Icon name="plus" /><span className="t-bs">Log something you ate</span></button>
      </div>
    </section>
  );
}

function LeftPage({ fuel, shell, chosen, onTick }) {
  const { needs, picks, water } = fuel;
  const left = leftAfter(needs, chosen);
  return (
    <section className="d-page" aria-label="Left to eat">
      <DuoHead title="Left to eat" note={`${fmt(needs.protein)}${NBSP}g, ${fmt(needs.calories)}${NBSP}kcal`} shell={shell} />
      <div className="d-line d-columns"><span className="grow">{picks.length ? "Tick to see where it leaves you" : "Nothing left to close"}</span><span aria-hidden="true">g</span><span aria-hidden="true">kcal</span></div>
      {picks.map((pick) => {
        const on = chosen.includes(pick);
        return (
          <button key={pick.key} type="button" className="d-line d-food" aria-pressed={on} aria-label={`${pick.name}, ${worth(pick)}`} onClick={() => onTick(pick)}>
            <span className="d-tick" aria-hidden="true">{on && <Icon name="check" size="s" />}</span>
            <span className="grow d-name">{pick.name}</span><span className="d-fig">{fmt(pick.protein)}</span><span className="d-fig">{fmt(pick.calories)}</span>
          </button>
        );
      })}
      <button type="button" className="d-line" onClick={fuel.openLog}><Icon name="plus" className="d-edge" /><span className="c2">Another food</span></button>
      <div className="d-line">
        <span className="grow c2">Water, {fmt(water.now)} of {fmt(water.goal)}{NBSP}oz</span>
        <button type="button" className="d-link" aria-label={`Add ${GLASS} ounces of water`} onClick={() => water.add(GLASS)}>Add {GLASS}{NBSP}oz</button>
      </div>
      <Ruled />
      <div className="d-sums">
        <div className="d-total d-sum">
          <span className="grow">{chosen.length > 1 ? "Left after these" : chosen.length ? "Left after this" : "Left"}</span>
          <span className="d-fig">{fmt(left.protein)}</span><span className="d-fig">{fmt(left.calories)}</span>
        </div>
        <p className="d-says" role="status">{left.says}</p>
      </div>
    </section>
  );
}

export function FuelPages({ shell, fuel }) {
  const open = isOpen(shell.position);
  const { picks, gap } = fuel;
  const [asking, setAsking] = useState(false);
  // "Ate it" is under the thumb and the next food takes its place at once, so
  // the button rests for a moment instead of logging that one too.
  const [ate, setAte] = useState(false);
  useEffect(() => {
    if (!ate) return undefined;
    const timer = setTimeout(() => setAte(false), 1200);
    return () => clearTimeout(timer);
  }, [ate]);

  // The first pick is ticked until something else is.
  const chosen = fuel.ticked === null ? picks.slice(0, 1) : picks.filter((pick) => fuel.ticked.includes(pick.key));
  const offered = open || chosen.length ? chosen : picks.slice(0, 1);
  const drink = !open && gap?.key === "water" && !fuel.ticked?.length;
  useStripAction(ate ? { icon: "done", words: "Logged", disabled: true, onClick: () => {} }
    : drink ? { icon: "check", words: `Log ${GLASS}${NBSP}oz`, label: `Log ${GLASS} ounces of water`, onClick: () => { fuel.water.add(GLASS); setAte(true); } }
    : offered.length ? { icon: "check", words: `Ate${NBSP}it`, label: `Log ${offered.map((pick) => pick.name).join(" and ")}`, onClick: () => { fuel.eat(offered); setAte(true); } }
    : { icon: "plus", words: "Log food", onClick: fuel.openLog });

  const tick = (pick) => fuel.setTicked(chosen.includes(pick) ? chosen.filter((entry) => entry !== pick).map((entry) => entry.key) : [...chosen, pick].map((entry) => entry.key));
  const more = <button type="button" className="ibtn" aria-label="Macros, water, meal plan and targets" onClick={fuel.openAll}><Icon name="more" /></button>;
  return (
    <>
      {open
        ? <div className="d-spread d-balance"><EatenPage fuel={fuel} more={more} /><LeftPage fuel={fuel} shell={shell} chosen={chosen} onTick={tick} /></div>
        : <GapPage fuel={fuel} shell={shell} more={more} offered={offered} drink={drink} onElse={() => setAsking(true)} />}
      <Sheet open={asking && !open} title="Something else" onClose={() => setAsking(false)}>
        <ul className="rows">
          {picks.map((pick) => (
            <li key={pick.key}>
              <button type="button" className="row" style={{ minHeight: 56 }} aria-pressed={offered.includes(pick)} onClick={() => { fuel.setTicked([pick.key]); setAsking(false); }}>
                <span className="kv grow"><span className="t-bs clip">{pick.name}</span><span className="n-s c2">{worth(pick)}</span></span>
                {offered.includes(pick) && <Icon name="check" size="s" />}
              </button>
            </li>
          ))}
          <li>
            <button type="button" className="row" style={{ minHeight: 56 }} onClick={fuel.openLog}>
              <span className="kv grow"><span className="t-bs">Another food</span><span className="t-s c2">Search, scan a barcode or add it by hand</span></span>
              <Icon name="next" size="s" className="c2" />
            </button>
          </li>
        </ul>
      </Sheet>
    </>
  );
}

export default FuelPages;
