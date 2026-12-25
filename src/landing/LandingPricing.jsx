import { useRef, useState } from 'react';
import { usePlans } from '../app/usePlans';
import { money } from '../lib/format';

// Core, Pro, Elite, exactly as the app sells them: tiers and plans from the database
// (public.tiers, public.plans, seeded by supabase/schema.sql), read with usePlans like the in-app
// Plans screen. Nothing here is typed by hand: a missing or contradictory value is left out.
// /start reads no query string, so every button goes to /start as is.
const ENTER = '/start';
const INTERVALS = [
  { id: 'monthly', label: 'Monthly', unit: 'month' },
  { id: 'yearly', label: 'Annual', unit: 'year' },
];

/** Drop a feature line whose figure disagrees with the tier's own columns. */
function consistent(feature, tier) {
  const msgs = feature.match(/(\d+)\s+messages a day/);
  if (msgs && Number(msgs[1]) !== tier.tutor_daily_limit) return false;
  const deals = feature.match(/(\d+)\s+deals a week/);
  if (deals && Number(deals[1]) !== tier.weekly_problem_limit) return false;
  if (/unlimited deals/i.test(feature) && tier.weekly_problem_limit !== null) return false;
  return true;
}

/** Real saving of the annual plan against twelve monthly payments, or null if they don't compare. */
function saving(monthly, yearly) {
  if (!monthly || !yearly || monthly.currency !== yearly.currency) return null;
  return 1 - yearly.amount / (12 * monthly.amount);
}

export default function LandingPricing() {
  const { data, error } = usePlans();
  const [interval, setPeriod] = useState('monthly');
  const radios = useRef([]);

  if (error) return null; // no invented fallback prices

  const tiers = (data?.tiers ?? []).filter((t) => t.id !== 'free').sort((a, b) => a.rank - b.rank);
  const planOf = (tier, id) => data?.plans.find((p) => p.tier === tier && p.interval === id);
  const savings = tiers.map((t) => saving(planOf(t.id, 'monthly'), planOf(t.id, 'yearly')));
  const same = savings.length > 0 && savings.every((s) => s !== null && Math.round(s * 100) === Math.round(savings[0] * 100));
  const saveLabel = same && savings[0] > 0 ? `Save ${Math.round(savings[0] * 100)}%` : null;
  const currencies = [...new Set((data?.plans ?? []).map((p) => p.currency))];

  const pick = (i) => {
    setPeriod(INTERVALS[i].id);
    radios.current[i]?.focus();
  };
  const onKey = (e) => {
    const i = INTERVALS.findIndex((x) => x.id === interval);
    if (['ArrowRight', 'ArrowDown'].includes(e.key)) { e.preventDefault(); pick((i + 1) % INTERVALS.length); }
    if (['ArrowLeft', 'ArrowUp'].includes(e.key)) { e.preventDefault(); pick((i + INTERVALS.length - 1) % INTERVALS.length); }
  };

  return (
    <section className="lp-pricing" aria-labelledby="lp-pricing-title">
      <header className="lp-head lp-head--pricing">
        <h2 id="lp-pricing-title" className="lp-title">Pricing</h2>
        <p className="lp-sub">Core, Pro and Elite</p>
        <div className="lp-toggle" role="radiogroup" aria-label="Billing period" onKeyDown={onKey}>
          {INTERVALS.map((x, i) => (
            <button
              key={x.id}
              ref={(el) => (radios.current[i] = el)}
              type="button"
              role="radio"
              aria-checked={interval === x.id}
              tabIndex={interval === x.id ? 0 : -1}
              className="lp-toggle__opt"
              onClick={() => setPeriod(x.id)}
            >
              {x.label}
              {x.id === 'yearly' && saveLabel && <span className="lp-toggle__save">{saveLabel}</span>}
            </button>
          ))}
        </div>
      </header>

      <ol className="lp-plans" aria-busy={!data}>
        {(data ? tiers : [0, 1, 2]).map((tier, i) =>
          data ? (
            <li key={tier.id} className="lp-plan">
              <h3 className="lp-plan__name">{tier.name}</h3>
              <p className="lp-plan__tag">{tier.tagline}</p>
              <p className="lp-plan__price">
                {INTERVALS.map((x) => {
                  const plan = planOf(tier.id, x.id);
                  const on = x.id === interval;
                  return (
                    <span key={x.id} className="lp-plan__amount" data-on={on} aria-hidden={!on}>
                      {plan ? (
                        <>
                          <b>{money(plan.amount, plan.currency)}</b> <span>/ {x.unit}</span>
                        </>
                      ) : null}
                    </span>
                  );
                })}
              </p>
              <ul className="lp-plan__features">
                {tier.features.filter((f) => consistent(f, tier)).map((f) => <li key={f}>{f}</li>)}
              </ul>
              <a className="lp-btn lp-btn--ghost" href={ENTER} aria-label={`Enter VANTARIS to start, then choose ${tier.name}`}>Enter VANTARIS</a>
            </li>
          ) : (
            <li key={i} className="lp-plan lp-plan--wait" aria-hidden="true" />
          ),
        )}
      </ol>
      {data && currencies.length === 1 && <p className="lp-note">Prices in {currencies[0]}.</p>}
    </section>
  );
}

export function LandingFooter() {
  return (
    <footer className="lp-foot">
      <div className="lp-foot__cta">
        <p className="lp-foot__line"><span>Don’t study finance.</span> <span>Do finance.</span></p>
        <a className="lp-btn" href={ENTER}>ENTER</a>
      </div>
      <div className="lp-foot__base">
        <p className="lp-foot__brand">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3 4h3.6L12 16.2 17.4 4H21l-7.4 16h-3.2z" fill="currentColor" /></svg>
          VANTARIS
        </p>
        <nav aria-label="Legal">
          <ul className="lp-foot__links">
            <li><a href="/terms">Terms</a></li>
            <li><a href="/privacy">Privacy</a></li>
            <li><a href="/refund">Refund policy</a></li>
            <li><a href="/contact">Contact</a></li>
          </ul>
        </nav>
      </div>
    </footer>
  );
}
