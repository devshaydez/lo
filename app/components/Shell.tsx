'use client';
import { R, P, N, PUB } from '@/lib/data';
import type { Store, Actions } from '@/lib/store';
import Body from './Body';
import { Copy, Figure } from './views';

export default function Shell({ S, a }: { S: Store; a: Actions }) {
  const p = S.page!;
  return (
    <div className={`app ${S.min ? 'min' : ''}`}>
      <aside><div className="in">
        <button aria-label="Collapse sidebar" onClick={() => { S.min = !S.min; a.render(); }}><b>{S.min ? '›' : '‹'}</b><span>Collapse</span></button>
        {Object.entries(R).filter(([k]) => S.u || PUB.includes(k)).map(([k, r]) => (
          <a key={k} href={'#' + k} className={k === p ? 'on' : ''} title={r[1]}><b>{r[0]}</b><span>{r[1]}</span></a>
        ))}
      </div></aside>
      <main key={p}>
        <div className="top">
          <span className="chip on">BSC testnet 97, test money</span>
          <div className="row">
            {S.u && S.data.address && <><span className="chip" style={{ userSelect: 'all' }} title="Your Lo account address">{S.data.address.slice(0, 8)}…{S.data.address.slice(-6)}</span><Copy text={S.data.address} label="Copy" /></>}
            <button className="btn" onClick={() => (S.u ? a.signOut() : a.signIn())}>{S.u ? 'Sign out' : 'Sign in with email or Google'}</button>
          </div>
        </div>
        <div className="layout" style={P[p] ? undefined : { gridTemplateColumns: '1fr' }}>
          <div className="panel">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
              <div><h1>{R[p][1]}</h1><p>{R[p][2]}</p></div>
              <div className="row" style={{ gap: 24 }}>{(N[p] || []).map((n) => <div className="stat" key={n[1]}>{n[0]}<small>{n[1]}</small></div>)}</div>
            </div>
            <Body S={S} a={a} />
          </div>
          {P[p] && (
            <div className="side">{P[p].map((n, i) => <Figure key={p + n} name={n} value={S.data.figures[n]} u={S.u} dark={!i} />)}</div>
          )}
        </div>
      </main>
    </div>
  );
}

