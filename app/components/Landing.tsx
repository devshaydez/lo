'use client';
import { useEffect, useState, type CSSProperties } from 'react';
import { R, I, PUB } from '@/lib/data';
import type { Store, Actions } from '@/lib/store';

const cl = (x: number) => Math.min(1, Math.max(0, x));

/** Scroll progress for the pinned sections, plus the dotted globe. */
function useScrollMotion() {
  useEffect(() => {
    let id = 0;
    const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
    const fx = (now: number) => {
      document.querySelectorAll<HTMLElement>('.pin').forEach((el) => {
        const r = el.getBoundingClientRect(), H = innerHeight, p = cl(-r.top / (r.height - H));
        el.style.setProperty('--p', String(still ? 1 : p));
        el.style.setProperty('--o', String(still ? 1 : Math.min(cl(((H - r.top) / H) * 1.3 - 0.3), cl((1 - p) * 7 + 0.05))));
      });
      const m = document.querySelector<HTMLCanvasElement>('#gl');
      if (m && m.clientWidth) {
        const k = Math.min(devicePixelRatio || 1, 1.5), w = m.clientWidth, h = m.clientHeight;
        if (m.width !== Math.round(w * k)) { m.width = w * k; m.height = h * k; }
        const g = m.getContext('2d')!;
        g.setTransform(k, 0, 0, k, 0, 0);
        g.clearRect(0, 0, w, h);
        const R0 = Math.min(w * 0.34, h * 0.85), spin = still ? 0 : now / 5000;
        for (let i = 0; i < 1700; i++) {
          const v = 1 - (2 * (i + 0.5)) / 1700, q = Math.sqrt(1 - v * v), o = i * 2.39996 + spin, z = Math.cos(o) * q;
          if (z < 0) continue;
          const isLand = Math.sin(o * 3 - spin * 3 + v * 5) + Math.cos(v * 9) > 0.1;
          g.fillStyle = `rgba(255,230,0,${isLand ? 0.35 + z * 0.65 : 0.12})`;
          g.fillRect(w / 2 + Math.sin(o) * q * R0, R0 + 8 + v * R0, 2.2, 2.2);
        }
      }
      id = requestAnimationFrame(fx);
    };
    id = requestAnimationFrame(fx);
    return () => cancelAnimationFrame(id);
  }, []);
}

function RevealDots({ a }: { a: Actions }) {
  const [text, setText] = useState('••••••');
  const reveal = () => {
    let n = 0;
    const t = setInterval(() => {
      setText(Array.from({ length: 6 }, () => '0123456789ABCDEF'[(Math.random() * 16) | 0]).join(''));
      if (++n > 12) {
        clearInterval(t);
        setText('••••••');
        a.signIn('contractor', 'Sign in to decrypt your balance. There is no wallet to manage.');
      }
    }, 70);
  };
  return <button className="val" onClick={reveal} aria-label="Reveal balance" style={{ border: '1px solid #ffe60066', borderRadius: 99, padding: '6px 18px', minWidth: 180 }}>{text}</button>;
}

export default function Landing({ S, a }: { S: Store; a: Actions }) {
  useScrollMotion();
  return (
    <>
      <nav>
        <a className="logo" href="#home">L<i>o</i></a>
        {S.u && (<><a className="l" href="#payer">Payer</a><a className="l" href="#contractor">Contractor</a><a className="l" href="#lender">Lender</a></>)}
        <a className="l" href="#demo">Demo</a><a className="l" href="#verify">Public verify</a>
        <button className="btn" onClick={() => (S.u ? a.signOut() : a.signIn())}>{S.u ? 'Sign out' : 'Sign in'}</button>
      </nav>
      <section className="hero">
        <div className="arc" />
        <div className="logo" style={{ position: 'relative', fontSize: 'clamp(68px,min(11vw,17vh),132px)', lineHeight: 1, marginBottom: 14 }}>L<i>o</i></div>
        <h1>Private contractor payments and credit</h1>
        <button className="btn" onClick={() => document.querySelector('#how')!.scrollIntoView({ behavior: 'smooth' })}>See how it works</button>
        <small>BSC testnet, test money</small>
      </section>
      <section className="sec" id="how">
        <div className="split rv">
          <div style={{ maxWidth: 440, zIndex: 1 }}>
            <h2>Paid.<br />Private.<br />Provable.</h2>
            <p>Amounts, balances, vendor lists and spending limits are encrypted on BNB Smart Chain testnet using Zama FHE. Sign in with email or Google, with no wallet screens.</p><br />
            <a className="btn" href="#contractor">Open contractor</a>
          </div>
          <div className="phone">
            <div className="logo">L<i>o</i></div>
            <div className="orb" style={{ width: 130, margin: '40px auto' }} />
            <RevealDots a={a} /><br />
            <small className="mute">Tap to reveal. Only you can.</small>
          </div>
        </div>
      </section>
      <section className="pin"><div className="st">
        <div className="ball"><i /><h2>Data protection</h2><p>Amounts, balances and limits are encrypted on-chain with Zama FHE.</p></div>
        <div className="duo">
          <div><div className="radar"><i /><i /><i /></div><h3>No wallet to manage</h3><p>Sign in with email or Google. Your account is created for you.</p></div>
          <div>
            <div className="lattice"><u /><u /><u /><u /><b><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#000" strokeWidth="2" aria-hidden="true"><path d="M6 11h12v9H6zM9 11V8a3 3 0 016 0v3" /></svg></b></div>
            <h3>The pool lends blind</h3><p>It advances money without ever seeing an amount.</p>
          </div>
        </div>
      </div></section>
      <section className="pin"><div className="st">
        <div className="ecl" /><h2>Only you see your figures</h2><p>Who paid whom, and when, stays public.</p>
        <div className="five">{['Amounts', 'Balances', 'Vendor lists', 'Spending limits', 'Income'].map((x, i) => <div key={x} style={{ '--i': i } as CSSProperties}><b>••••</b>{x}</div>)}</div>
      </div></section>
      <section className="pin"><div className="st">
        <div className="world"><canvas id="gl" /><div className="call l"><b>2×</b>advance limit on income received</div><div className="call r"><b>5%</b>advance fee, up front</div></div>
        <h2>Anyone can verify</h2><p>Period totals and pool health, without seeing a payment.</p>
      </div></section>
      <section className="sec"><div className="cards">
        {Object.entries(R).slice(1, 9).map(([k, r]) => (
          <a key={k} className="rv" href={'#' + k}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={I[k]} /></svg>
            <div><h3>{r[1]}</h3><p>{r[2]}</p><small>{PUB.includes(k) ? 'Open to everyone' : S.u ? 'Open' : 'Sign in to open'}<b aria-hidden="true">↗</b></small></div>
          </a>
        ))}
      </div></section>
    </>
  );
}
