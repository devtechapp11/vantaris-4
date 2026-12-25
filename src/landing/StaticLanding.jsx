import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import MARKUP from './static/landing.html?raw';
import { fieldBus } from '../fx/field/fieldBus';
import './static/host.css';
import LandingFacts from './LandingFacts';
import LandingPath from './LandingPath';
import LandingPricing, { LandingFooter } from './LandingPricing';
import './static/sections.css';

// The public home page (signed-out visitors on / and /welcome): the static,
// video-scrubbed landing delivered in public/assets/ (see its INTEGRATION.md).
// It runs as delivered: its own markup, stylesheet and ES modules, untouched.
//
// Isolation from the app:
// - the markup goes first in <body>, outside #root, so the landing's fixed and
//   sticky layers sit on the page itself and its `.skip` link is the one its
//   script finds;
// - its stylesheet is linked only while this route is shown;
// - its scripts listen to window scroll and resize and have no teardown, so once
//   they have run, leaving this route reloads the page at its new address. The
//   app's screens never run with the landing's listeners or styles.
const CSS = '/assets/css/main.css';
const JS = '/assets/js/main.js';

export default function StaticLanding() {
  // The parts that read the app's data are React, rendered into the static markup through portals.
  const [host, setHost] = useState(null);
  useLayoutEffect(() => {
    const host = document.createElement('div');
    host.dataset.staticLanding = '';
    host.style.visibility = 'hidden'; // until the stylesheet is in: no unstyled flash
    host.innerHTML = MARKUP;
    document.body.prepend(host);
    setHost(host);

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = CSS;
    document.head.append(link);

    const fieldWas = fieldBus.visible;
    fieldBus.visible = false; // the landing's films are the background

    let alive = true;
    let booted = false;
    const boot = () => {
      if (!alive || booted) return;
      host.style.visibility = '';
      booted = true;
      const script = document.createElement('script');
      script.type = 'module';
      script.src = JS;
      document.body.append(script);
    };
    // The script measures the stage on start, so it runs once the styles apply.
    link.addEventListener('load', boot, { once: true });
    link.addEventListener('error', boot, { once: true });

    return () => {
      alive = false;
      if (booted) {
        window.location.reload();
        return;
      }
      setHost(null);
      host.remove();
      link.remove();
      fieldBus.visible = fieldWas;
    };
  }, []);

  if (!host) return null;
  const after = host.querySelector('[data-after]');
  return (
    <>
      <LandingFacts host={host} />
      {after && createPortal(<><LandingPath /><LandingPricing /><LandingFooter /></>, after)}
    </>
  );
}
