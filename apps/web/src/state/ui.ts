import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { persistOptions } from '@/state/persist.ts';

/** Layout choices that survive a reload (open tabs). */
export interface UiState {
  sideTab: 'moves' | 'maia';
  bottomTab: 'traps' | 'coach';
  setSideTab(tab: string): void;
  setBottomTab(tab: string): void;
}

type Saved = Pick<UiState, 'sideTab' | 'bottomTab'>;

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      sideTab: 'moves',
      bottomTab: 'traps',
      setSideTab: (tab) => set({ sideTab: tab as UiState['sideTab'] }),
      setBottomTab: (tab) => set({ bottomTab: tab as UiState['bottomTab'] }),
    }),
    persistOptions<UiState, Saved>('layout', { partialize: ({ sideTab, bottomTab }) => ({ sideTab, bottomTab }) }),
  ),
);
