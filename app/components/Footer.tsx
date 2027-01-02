'use client';
import { useEffect, useRef } from 'react';

export default function Footer({ hidden }: { hidden: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current!;
    const g = c.getContext('2d')!;
    let id = 0;
    const ring = (t = 0) => {
      const w = (c.width = c.clientWidth), h = (c.height = c.clientHeight);
      g.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 46; i++) {
        g.beginPath();
        g.ellipse(w / 2, h * 0.5 + i * 0.5, w * (0.16 + i * 0.0068), h * (0.08 + i * 0.0075), 0, 0, 7);
        const x = w / 2 + (Math.cos(t / 2000 + i / 14) * w) / 2;
        const l = g.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
        l.addColorStop(0, '#ffe60005');
        l.addColorStop(0.5, i % 9 ? '#ffe60077' : '#fffde6');
        l.addColorStop(1, '#ffe60005');
        g.strokeStyle = l;
        g.lineWidth = i % 9 ? 1 : 2;
        g.stroke();
      }
      if (!matchMedia('(prefers-reduced-motion:reduce)').matches) id = requestAnimationFrame(ring);
    };
    ring();
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <footer hidden={hidden}>
      <canvas id="c" ref={canvas} />
      <div className="cta"><h2>Pay privately on Lo</h2><p className="mute">Amounts stay encrypted. Totals stay checkable.</p><br /><a className="btn" href="#payer">Start now</a></div>
      <div className="cols">
        <div><div className="logo">L<i>o</i></div><p className="mute">Private payroll and credit for contractors, on BNB Smart Chain testnet with test money.</p></div>
        <div><h3>Roles</h3><a href="#payer">Payer</a><a href="#contractor">Contractor</a><a href="#lender">Lender</a><a href="#accountant">Accountant</a></div>
        <div><h3>Info</h3><a href="#issuer">Issuer</a><a href="#verifier">Verifier</a><a href="#verify">Public verify</a><a href="#demo">Demo</a></div>
        <div>
          <h3>Check a transaction</h3><p className="mute">Open any hash on the testnet explorer.</p>
          <form className="pill" id="tx" onSubmit={(e) => { e.preventDefault(); window.open('https://testnet.bscscan.com/tx/' + (e.currentTarget[0] as HTMLInputElement).value, '_blank'); }}>
            <input aria-label="Transaction hash" placeholder="Paste a hash" required pattern="0x[0-9a-fA-F]{64}" /><button aria-label="Open">→</button>
          </form>
        </div>
      </div>
      <div className="base">BSC testnet, chain 97. Test tokens only, with no real value.</div>
    </footer>
  );
}
