// The plan a visitor picked on the landing (tier + billing cycle), carried through sign-up to the checkout:
// /plans opens on that tier and that cycle. Session storage only (it belongs to this visit), never required.
const KEY = 'vantaris.planIntent';
const CYCLES = new Set(['monthly', 'yearly']);

export function savePlanIntent(tier, cycle) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ tier, cycle }));
  } catch {
    /* private mode: the query string still carries it */
  }
}

/** { tier, cycle } or null. `?plan=&cycle=` (the landing's sign-up link) wins over the stored one. */
export function readPlanIntent(search = typeof location === 'undefined' ? '' : location.search) {
  const q = new URLSearchParams(search);
  const fromQuery = q.get('plan') ? { tier: q.get('plan'), cycle: q.get('cycle') === 'annual' ? 'yearly' : 'monthly' } : null;
  let stored = null;
  try {
    stored = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
  } catch {
    stored = null;
  }
  const intent = fromQuery ?? stored;
  return intent && typeof intent.tier === 'string' && CYCLES.has(intent.cycle) ? intent : null;
}
