import type { Data } from './api';
export type Store = { data: Data; page: string | null; u: boolean; done: Record<string, boolean>; min: boolean; tab: string };
export type Actions = {
  render: () => void;
  refresh: () => void;
  signIn: (next?: string, sub?: string) => void;
  signOut: () => void;
  openAction: (group: string, i: number) => void;
};
