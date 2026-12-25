import { CHAPTERS } from '../content/path';
import { CAREER } from '../lib/career';
import { usePlans } from '../app/usePlans';

// The Path: the four floors as the app runs them.
// - what you do: the Deal Path chapters of the level (src/content/path.js) and its deals
//   (scripts/content.json, counted at build time);
// - what opens the next floor: the points threshold (src/lib/career.js, mirrors level_for_points())
//   and the plan whose max_level first includes the level (public.tiers, read with usePlans).
const STEPS = [
  { level: 'Analyst', mark: '01', line: 'Read the company before you price it.', img: '/assets/posters/vale-01-analyst.webp', alt: 'Vale as an Analyst, standing in the floor 01 office.' },
  { level: 'Associate', mark: '02', line: 'Build the model, then defend it.', img: '/assets/posters/vale-02-associate.webp', alt: 'Vale as an Associate, standing in the floor 02 office.' },
  { level: 'VP', mark: '03', line: 'Run the deal from first call to close.', img: '/assets/posters/vale-03-vp.webp', alt: 'Vale as a Vice President, standing in the floor 03 office.' },
  { level: 'MD', mark: 'MD', line: 'Price the deal backwards from the return.', img: '/assets/posters/plan-04-suite.webp', alt: 'The Managing Director’s suite at the top of the tower.' },
];
const RANK = Object.fromEntries(CAREER.map((c, i) => [c.level, i]));

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function planFor(level, tiers) {
  const t = [...(tiers ?? [])].sort((a, b) => a.rank - b.rank).find((x) => RANK[x.max_level] >= RANK[level]);
  return t?.name ?? null;
}

export default function LandingPath() {
  const { data } = usePlans();
  return (
    <section className="lp-path" aria-labelledby="lp-path-title">
      <header className="lp-head">
        <h2 id="lp-path-title" className="lp-title">The Path</h2>
        <p className="lp-sub">From Analyst to MD</p>
      </header>
      <ol className="lp-steps">
        {STEPS.map((step, i) => {
          const career = CAREER[RANK[step.level]];
          const next = CAREER[RANK[step.level] + 1];
          const chapters = CHAPTERS.filter((c) => c.level === step.level).map((c) => c.title);
          const deals = __DEALS_PER_LEVEL__[step.level] ?? 0;
          const plan = planFor(step.level, data?.tiers);
          const opens = plan && (i === 0 ? `Open on the ${plan} plan.` : `These desks open with ${plan}.`);
          return (
            <li key={step.level} className={`lp-step lp-step--${i + 1}`}>
              <figure className="lp-step__media">
                <img src={step.img} alt={step.alt} loading="lazy" decoding="async" />
              </figure>
              <div className="lp-step__text">
                <p className="lp-step__mark" aria-hidden="true">{step.mark}</p>
                <h3 className="lp-step__role">{career.name}</h3>
                <p className="lp-step__line">{step.line}</p>
                <p className="lp-step__body">{count(deals, 'deal', 'deals')} and {count(chapters.length, 'lesson', 'lessons')}:</p>
                <ul className="lp-step__chapters">
                  {chapters.map((t) => <li key={t}>{t}</li>)}
                </ul>
                <p className="lp-step__next">
                  {next ? `Promotion to ${next.name} at ${next.floor} points.` : `Reached at ${career.floor} points. The top floor.`}
                  {opens && <> {opens}</>}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
