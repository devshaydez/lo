'use client';
import { useEffect, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { R, PUB } from '@/lib/data';
import type { Store, Actions } from '@/lib/store';
import { api, empty, signOut as apiSignOut } from '@/lib/api';
import Landing from './Landing';
import Shell from './Shell';
import Footer from './Footer';
import Modal, { type ModalState } from './Modal';

const away = { opacity: 0, filter: 'blur(18px)', transform: 'translateY(-24px)' };
const here = { opacity: 1, filter: 'blur(0px)', transform: 'translateY(0)' };
const go = () => dispatchEvent(new Event('hashchange'));
const parts = (): Element[] => {
  const main = document.querySelector('main');
  if (main) return [main];
  return [...document.querySelector('#v')!.children, document.querySelector('footer')!]
    .filter((e) => e.tagName !== 'NAV' && !(e as HTMLElement).hidden);
};

export default function LoApp() {
  const S = useRef<Store>({ data: empty, page: null, u: false, done: {}, min: false, tab: 'All' }).current;
  const [, force] = useReducer((n: number) => n + 1, 0);
  const [modal, setModal] = useState<ModalState>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const next = useRef('');
  const opened = useRef(0);

  const render = () => {
    let p = location.hash.slice(1);
    if (!R[p] || (!S.u && !PUB.includes(p))) p = 'home';
    S.page = p;
    flushSync(force);
  };
  const refresh = () => { api.load().then((d) => { S.data = d; if (d.address) S.u = true; if (S.page) render(); }).catch(() => {}); };
  const show = (m: NonNullable<ModalState>) => {
    const d = dialog.current!;
    if (d.open) d.close();
    flushSync(() => setModal(m));
    d.showModal();
  };
  const close = () => { next.current = ''; dialog.current?.close(); };
  const signIn = (to?: string, sub?: string) => {
    if (to !== undefined) next.current = to;
    show({ type: 'auth', sub, key: ++opened.current });
  };
  const signedIn = async (email?: string, method?: 'wallet') => {
    dialog.current?.close();
    try { await api.signIn(email, method); } catch (x) { signIn(undefined, (x as Error).message); return; }
    S.u = true;
    refresh();
    dialog.current?.close();
    const n = next.current || (location.hash === '#invite' ? 'invite' : 'home');
    next.current = '';
    scrollTo(0, 0);
    if (location.hash !== '#' + n) location.hash = n; else go();
  };
  const actions: Actions = {
    render,
    refresh,
    signIn,
    signOut: () => { apiSignOut(); S.u = false; refresh(); if (location.hash === '#home') go(); else location.hash = 'home'; },
    openAction: (group, i) => show({ type: 'action', page: S.page!, group, i, key: ++opened.current }),
  };

  useEffect(() => {
    let seq = 0;
    const onHash = async () => {
      const id = ++seq;
      const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
      S.tab = 'All';
      dialog.current?.close();
      let out: Animation[] = [];
      if (!still) {
        out = parts().map((e) => e.animate([here, away], { duration: 260, easing: 'ease-in', fill: 'forwards' }));
        await Promise.all(out.map((a) => a.finished.catch(() => {})));
        if (id !== seq) return;
      }
      render();
      scrollTo(0, 0);
      out.forEach((a) => a.cancel());
      if (!still) parts().forEach((e) => e.animate([{ ...away, transform: 'translateY(36px)' }, here], { duration: 600, easing: 'cubic-bezier(.2,.8,.2,1)' }));
    };
    const onClick = (e: MouseEvent) => {
      const l = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
      if (l && !S.u && !PUB.includes(l.hash.slice(1))) { e.preventDefault(); signIn(l.hash.slice(1)); }
    };
    addEventListener('hashchange', onHash);
    document.addEventListener('click', onClick);
    queueMicrotask(render);
    refresh();
    return () => { removeEventListener('hashchange', onHash); document.removeEventListener('click', onClick); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const io = new IntersectionObserver((a) => a.forEach((x) => x.isIntersecting && x.target.classList.add('in')));
    document.querySelectorAll('.rv').forEach((e) => io.observe(e));
    return () => io.disconnect();
  });

  const land = S.page === 'home' && !S.u;
  return (
    <>
      <div id="v">{S.page === null ? null : land ? <Landing S={S} a={actions} /> : <Shell S={S} a={actions} />}</div>
      <Footer hidden={!land} />
      <Modal ref={dialog} state={modal} S={S} a={actions} close={close} signedIn={signedIn} />
    </>
  );
}
