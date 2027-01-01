import { createContext, useContext } from 'react';

/** Minimum height (px) for tappable controls below `md` (900 px). */
export const TOUCH_TARGET_PX = 40;

export const TouchTargetsContext = createContext(false);

export function useTouchTargets(): boolean {
    return useContext(TouchTargetsContext);
}
