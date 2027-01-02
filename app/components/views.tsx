'use client';
import { useEffect, useState } from 'react';
import { C } from '@/lib/data';
import { api, type Data } from '@/lib/api';

const money = (v: string) => /^[\d,]+( \/ [\d,]+)?$/.test(v);
const Amount = ({ v }: { v: string }) => <>{v}{money(v) && <span className="unit">test USDT</span>}</>;
const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;
export const Tx = ({ hash }: { hash: string }) => <a target="_blank" rel="noopener" href={`https://testnet.bscscan.com/tx/${hash}`}><u>{short(hash)}</u></a>;

export function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="chip" onClick={() => navigator.clipboard?.writeText(text).then(() => setDone(true)).catch(() => {})}>{done ? 'Copied' : label}</button>;
}

export function Figure({ name, value, u, dark }: { name: string; value?: string; u: boolean; dark: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className={dark ? 'dk' : 'act'} style={{ margin: 0 }}>
      <small>{name}</small><div className={shown && value ? 'val num' : 'val'}>{shown && value ? (name.startsWith('Credentials') ? value : <Amount v={value} />) : '••••••'}</div>
      {u && value ? <button className="chip" style={{ color: '#000' }} onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Reveal'}</button> : <small>{u ? 'Encrypted' : 'Sign in to decrypt.'}</small>}
    </div>
  );
}

const Table = ({ rows, empty }: { rows: React.ReactNode[][]; empty: string }) => rows.length === 0 ? <p className="act">{empty}</p> : (
  <div className="scroll" style={{ margin: '12px 0' }}><table><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>
);
const Stats = ({ stats, cash }: { stats: [string, string][]; cash?: boolean }) => <div className="grid" style={{ margin: '12px 0' }}>{stats.map(([k, v]) => <div className="tile" key={k}><small>{k}</small><b className="stat">{cash ? <Amount v={v} /> : v}</b></div>)}</div>;

export const Invoices = ({ data }: { data: Data }) => <><h3>Invoices</h3><Table empty="No invoices yet." rows={data.invoices.map((i) => [i.id, `Due ${i.due}`, i.status, i.amount ? <Amount v={i.amount} /> : '••••••'])} /></>;
export const Credentials = ({ data }: { data: Data }) => <><h3>Credentials you issued</h3><Table empty="No credentials issued yet." rows={data.credentials.map((c) => [c.subject, c.approved ? 'Approved' : 'Not approved', `Tier ${c.tier}`])} /></>;

export function PoolHealth({ data }: { data: Data }) {
  return <div className="act"><h3>Pool health</h3>{data.pool ? <Stats cash stats={data.pool.stats} /> : <p>Figures appear after an epoch is finalised.</p>}</div>;
}

export function Accountant({ data }: { data: Data }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const { state, expiresAt = 0 } = data.access;
  const left = Math.max(0, expiresAt - now), live = state === 'live' && left > 0;
  const csv = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data.books.map((r) => r.map((c) => `"${c}"`).join(',')).join('\n')], { type: 'text/csv' }));
    a.download = 'lo-books.csv'; a.click();
  };
  const parts: [string, number][] = [['days', Math.floor(left / 864e5)], ['hours', Math.floor(left / 36e5) % 24], ['minutes', Math.floor(left / 6e4) % 60]];
  return (
    <>
      <div className="act"><h3>Access expiry</h3>
        {live ? <Stats stats={parts.map(([k, v]) => [k, String(v)])} /> : <p>{state === 'none' ? 'No delegation found for this account yet. Ask the owner to invite you with an expiry.' : 'Your access has ended. Ask the owner for a new grant.'}</p>}
      </div>
      <h3>Books</h3>
      <Table empty="Nothing to read." rows={live ? data.books.map(([k, v]) => [k, <Amount key={k} v={v} />]) : []} />
      {live && <button className="btn y" onClick={csv}>Export</button>}
    </>
  );
}

export function Verifier({ data }: { data: Data }) {
  const p = data.proof;
  if (!p) return <div className="act"><h3>No proof yet</h3><p>A proof sent to you will appear here.</p></div>;
  const ok = p.valid && new Date(p.expiry).getTime() + 864e5 > Date.now();
  return (
    <div className="dk" style={{ textAlign: 'center', padding: 36 }}>
      <small>{p.label}</small>
      <div className="stat" style={{ fontSize: 96, color: ok ? '#ffe600' : '#777' }}>{ok ? (p.result ? 'Yes' : 'No') : '—'}</div>
      <span className="chip" style={{ color: '#000', display: 'inline-block', margin: '8px 0 14px' }}>{ok ? 'Valid' : p.valid ? 'Expired' : 'Revoked'}</span>
      <p>Expires {p.expiry}. The amount is never revealed.</p>
    </div>
  );
}

export function Verify({ data }: { data: Data }) {
  return (
    <>
      <h3>Period totals</h3><Table empty="No period has been finalised." rows={data.totals.map((t) => [t.period, <Amount key={t.period} v={t.total} />])} />
      <PoolHealth data={data} />
      <p>The lent-within-deposits flag compares gross outstanding with deposits only. It cannot detect a defaulting payer, so read liquidity and utilisation too.</p>
      <h3 style={{ marginTop: 20 }}>Lo contracts</h3>
      <Table empty="" rows={C.split(',').map((x) => { const [n, h] = x.split(':'); return [n, <a key={n} target="_blank" rel="noopener" href={`https://testnet.bscscan.com/address/0x${h}`}>0x{h}</a>, data.codeHashes[n] ?? '—']; })} />
      <h3>Zama infrastructure on BSC testnet</h3><p>Zama contracts, not Lo deployments.</p><Table empty="" rows={data.zama} />
      <h3>Recorded transactions</h3><Table empty="No transactions recorded yet." rows={data.txs.map((t) => [t.label, <Tx key={t.hash} hash={t.hash} />])} />
      <div className="dk"><h3>Leak audit</h3><p>Check what each audience can see, then run the verifier.</p><code>npm run verify</code> <Copy text="npm run verify" label="Copy command" /></div>
    </>
  );
}

export function Accept({ u, signIn }: { u: boolean; signIn: () => void }) {
  const [s, setS] = useState<'loading' | 'idle' | 'busy' | 'done' | 'error'>('loading');
  const [error, setError] = useState('');
  useEffect(() => { const t = setTimeout(() => setS('idle'), 600); return () => clearTimeout(t); }, []);
  const bind = () => { setS('busy'); api.bind().then(() => setS('done'), (e: Error) => { setError(e.message); setS('error'); }); };
  return (
    <>
      <p>Sign in with the invited email, then bind the invite. The token works once; the on-chain step follows.</p><br />
      {s === 'loading' ? <progress /> : s === 'done' ? <p className="act"><b>Invite bound.</b> Your account is ready.</p> : <button className="btn y" disabled={s === 'busy'} onClick={u ? bind : signIn}>{!u ? 'Sign in' : s === 'busy' ? 'Binding' : 'Bind invite'}</button>}
      {s === 'error' && <p className="act">{error}</p>}
    </>
  );
}
