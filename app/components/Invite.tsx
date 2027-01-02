'use client';
import { useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Copy } from './views';

export default function Invite({ u }: { u: boolean }) {
  const [role, setRole] = useState('Contractor');
  const [out, setOut] = useState<{ link?: string; error?: string; busy?: boolean }>({});
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    setOut({ busy: true });
    api.invite(values).then((link) => setOut({ link }), (x: Error) => setOut({ error: x.message }));
  };
  return (
    <div className="act"><h3>Invite someone</h3>
      <form id="inv" onSubmit={submit}>
        <label>Email<input name="email" type="email" required /></label>
        <label>Role<select name="role" value={role} onChange={(e) => setRole(e.target.value)}>{['Contractor', 'Accountant', 'Verifier', 'Payer', 'Agent'].map((o) => <option key={o}>{o}</option>)}</select></label>
        {role === 'Accountant' && <label>Access expiry<input name="expiry" type="date" required /></label>}<br />
        <button className="btn" disabled={!u || out.busy}>{out.busy ? 'Creating' : 'Create invite'}</button>
        <output>{out.link && <>Invite pending. Send this link by hand: {out.link} <Copy text={out.link} label="Copy link" /></>}{out.error}</output>
      </form>
    </div>
  );
}
