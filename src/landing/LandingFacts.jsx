import { createPortal } from 'react-dom';
import { CHAPTERS } from '../content/path';

// Two figures per floor card, both from the app's own content:
// - deals: published practice problems of that level (scripts/content.json, counted at build time);
// - lessons: Deal Path chapters of that level (src/content/path.js).
const FLOORS = { '01': 'Analyst', '02': 'Associate', '03': 'VP' };
const lessons = (level) => CHAPTERS.filter((c) => c.level === level).length;

export default function LandingFacts({ host }) {
  return Object.entries(FLOORS).map(([floor, level]) => {
    const slot = host.querySelector(`[data-facts="${floor}"]`);
    if (!slot) return null;
    const deals = __DEALS_PER_LEVEL__[level] ?? 0;
    const chapters = lessons(level);
    return createPortal(
      <>
        {deals > 0 && (<><dt>{deals === 1 ? 'Deal' : 'Deals'}</dt><dd>{deals}</dd></>)}
        {chapters > 0 && (<><dt>{chapters === 1 ? 'Lesson' : 'Lessons'}</dt><dd>{chapters}</dd></>)}
      </>,
      slot,
      floor,
    );
  });
}
