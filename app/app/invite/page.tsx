'use client';
import { useEffect, useState } from 'react';
import LoApp from '@/components/LoApp';

// Invite magic links point at /invite?token=... (lib/invites.ts). The
// supplied frontend is a hash SPA, so this thin route preserves the
// token in the query string, moves to the supplied #invite screen, and
// renders the supplied app. No separate invite design.
export default function InvitePage() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (location.hash !== '#invite') {
      history.replaceState(
        null,
        '',
        `${location.pathname}${location.search}#invite`,
      );
    }
    setReady(true);
  }, []);
  return ready ? <LoApp /> : null;
}
