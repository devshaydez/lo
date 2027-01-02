'use client';
import { A, R, C } from '@/lib/data';
import type { Store, Actions } from '@/lib/store';
import Invite from './Invite';
import { Accept, Accountant, Credentials, Invoices, PoolHealth, Verifier, Verify } from './views';

const steps = 'Payer signs in:payer,Issuer approves:issuer,Policy and pay:payer,Take an advance:contractor,Next payment repays first:contractor,Accountant reads until expiry:accountant,Verifier sees one proof:verifier,Public verifies totals:verify';

export default function Body({ S, a }: { S: Store; a: Actions }) {
  const p = S.page!;
  if (p === 'home') return (
    <>
      <div className="act"><h3>Where to next</h3><div className="grid" style={{ marginTop: 12 }}>
        {['payer', 'contractor', 'lender', 'accountant', 'issuer', 'verifier'].map((k) => <a key={k} className="tile" style={{ background: '#fff' }} href={'#' + k}><b>{R[k][1]}</b><small>{R[k][2]}</small></a>)}
      </div></div>
      <div className="grid">
        <a className="tile" href="#verify"><b>Public verify</b><small>Totals and contracts anyone can check.</small></a>
        <a className="tile" href="#demo"><b>Demo walkthrough</b><small>Eight steps through every role.</small></a>
      </div>
    </>
  );
  if (p === 'verify') return <Verify data={S.data} />;
  if (p === 'demo') return (
    <>
      <p className="act">This explains each step and links to real screens. It does not fake balances, accounts or transactions.</p>
      <div className="grid">{steps.split(',').map((x, i) => { const [t, k] = x.split(':'); return <a key={t} className="tile" href={'#' + k}><b className="stat">{i + 1}</b>{t}<u>Open screen</u></a>; })}</div>
    </>
  );
  if (p === 'invite') return <Accept u={S.u} signIn={() => a.signIn()} />;
  if (p === 'accountant') return <Accountant data={S.data} />;
  if (p === 'verifier') return <Verifier data={S.data} />;

  const G = A[p], keys = Object.keys(G), T = keys.includes(S.tab) ? S.tab : 'All';
  return (
    <>
      <div className="row">{['All', ...keys].map((k) => <button key={k} className={`chip ${k === T ? 'on' : ''}`} onClick={() => { S.tab = k; a.render(); }}>{k}</button>)}</div>
      <div className="act">
        <h3>Your actions</h3><small>One block per action. Pick a block to open it; it turns black once run.</small>
        <div className="bars">{keys.map((k) => (
          <div className="bar" key={k}>
            {G[k].map((row, i) => { const n = row.split('|')[0]; return <button key={n} className={S.done[p + n] ? 'd' : ''} data-tip={n} aria-label={n} onClick={() => a.openAction(k, i)} />; })}
            <span>{k}</span>
          </div>
        ))}</div>
      </div>
      {p === 'lender' && <PoolHealth data={S.data} />}
      <div className="grid">{keys.filter((k) => T === 'All' || k === T).flatMap((k) => G[k].map((row, i) => {
        const [n, t] = row.split('|');
        return n === 'Finalise closed epoch' && !S.data.pool?.epochWaiting ? null : <button key={k + n} className="tile" onClick={() => a.openAction(k, i)}><b>{n}</b><small>{t}</small></button>;
      }))}</div>
      {p === 'payer' && <Invite u={S.u} />}
      {p === 'contractor' && <Invoices data={S.data} />}
      {p === 'issuer' && <Credentials data={S.data} />}
    </>
  );
}
