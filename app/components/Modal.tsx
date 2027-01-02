'use client';
import { forwardRef, useState, type FormEvent } from 'react';
import { A } from '@/lib/data';
import { api } from '@/lib/api';
import { Tx } from './views';
import type { Store, Actions } from '@/lib/store';

export type ModalState =
  | { type: 'auth'; sub?: string; key: number }
  | { type: 'action'; page: string; group: string; i: number; key: number }
  | null;

type Props = { state: ModalState; S: Store; a: Actions; close: () => void; signedIn: (email?: string, method?: 'wallet') => void };
type Run = { m: number; rows: number; hashes: string[]; error?: string };

function ActionForm({ state, S, a, close }: { state: Extract<ModalState, { type: 'action' }> } & Pick<Props, 'S' | 'a' | 'close'>) {
  const [n, t, f, tx] = A[state.page][state.group][state.i].split('|');
  const v = A[state.page][state.group][state.i].split('|')[4];
  const [run, setRun] = useState<Run | null>(null);
  const busy = !!run && !run.error && run.hashes.length < run.m;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const values: Record<string, unknown> = Object.fromEntries(new FormData(form));
    const file = form.querySelector<HTMLInputElement>('[type=file]')?.files?.[0];
    const rows = file ? Math.max(1, (await file.text()).trim().split('\n').length - 1) : 0;
    const m = Number(tx) || Math.ceil(rows / 2);
    const hashes: string[] = [];
    const show = (error?: string) => setRun({ m, rows, hashes: [...hashes], error });
    show();
    try {
      await api.send(`${state.page}:${n}`, values, m, (h) => { hashes.push(h); show(); });
      S.done[state.page + n] = true;
      a.refresh();
    } catch (x) { show((x as Error).message); }
  };

  const title = !run ? '' : run.error ? run.error : busy ? 'Encrypting and sending from your account' : 'Done';
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}><h2>{n}</h2><button data-a="x" aria-label="Close" onClick={close}>✕</button></div>
      <p>{t}</p>
      {!S.data.available && <p className="act">This action is unavailable because contracts or configuration are missing.</p>}
      <form id="act" onSubmit={submit}>
        <fieldset disabled={!S.u || busy || !S.data.available} style={{ border: 0, padding: 0 }}>
          {f.split(',').filter(Boolean).map((raw) => {
            const enc = raw.endsWith('*'), x = raw.replace('*', '');
            const type = /date|Deadline|Expiry/.test(x) ? 'date' : /email/.test(x) ? 'email' : x === 'CSV file' ? 'file' : undefined;
            return <label key={x}>{x}{enc ? ' 🔒 encrypted' : ''}<input name={x} required type={type} accept={type === 'file' ? '.csv' : undefined} /></label>;
          })}
          {/Take an advance|Advance on invoice/.test(n) && <p className="act">All or nothing: above the available liquidity or your ceiling, it pays zero and you can retry.</p>}
          <br /><button className="btn y">{n}</button>
        </fieldset>
      </form>
      {!S.u && <p>Sign in to use this action. <button className="chip" onClick={() => a.signIn()}>Sign in</button></p>}
      <div id="st" aria-live="polite">
        {run && (
          <>
            <progress max={run.m} value={run.hashes.length} />
            <p><b>{title}</b><br />{run.hashes.length} of {run.m} transactions confirmed</p>
            {run.hashes.map((h, i) => <p key={h}>Transaction {i + 1}: <Tx hash={h} /></p>)}
            {run.rows > 0 && Array.from({ length: run.m }, (_, i) => <p key={i}>Batch {i + 1}, {Math.min(2, run.rows - i * 2)} rows: {i < run.hashes.length ? 'confirmed' : run.error ? `failed: ${run.error}` : 'waiting'}</p>)}
          </>
        )}
      </div>
      <h3 style={{ marginTop: 18 }}>Who sees what</h3>
      <table><tbody>{['Issuer', 'Counterparty', 'Auditor', 'Lender', 'Public'].map((who, j) => (
        <tr key={who}><td>{who}</td><td className={+v[j] ? 'y' : 'n'}>{+v[j] ? 'Can see the figure' : 'No figures. Activity is public'}</td></tr>
      ))}</tbody></table>
    </>
  );
}

const Modal = forwardRef<HTMLDialogElement, Props>(function Modal({ state, S, a, close, signedIn }, ref) {
  return (
    <dialog id="d" ref={ref}>
      {state?.type === 'auth' && (
        <div className="auth" key={state.key}>
          <h2>Sign in to Lo</h2>
          <p className="sub">{state.sub ?? 'Sign in with email, Google, or your own wallet. Your funds and history come with your wallet.'}</p>
          <form id="in" onSubmit={(e) => { e.preventDefault(); signedIn(String(new FormData(e.currentTarget).get('email'))); }}>
            <label>Email<input name="email" type="email" required /></label>
            <button className="btn y">Continue with email</button>
            <button type="button" className="chip" onClick={() => signedIn()}>Continue with Google</button>
            <button type="button" className="chip" onClick={() => signedIn(undefined, 'wallet')}>Continue with wallet</button>
            <button type="button" data-a="x" onClick={close}>Cancel</button>
          </form>
        </div>
      )}
      {state?.type === 'action' && <ActionForm key={state.key} state={state} S={S} a={a} close={close} />}
    </dialog>
  );
});
export default Modal;
