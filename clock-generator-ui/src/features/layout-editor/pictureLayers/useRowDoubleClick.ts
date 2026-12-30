import { useEffect } from 'react';

/** As far and as long apart as the two clicks of a double click can be */
const NEAR_PX = 7, WITHIN_MS = 600;

/**
 * Calls `focus` for a double click on a row of the register. The first click opens the settings in the place of the rows, so
 * the second one lands on a field or a button there: it is kept from it.
 */
export function useRowDoubleClick(focus: () => void) {
    useEffect(() => {
        let first: { x: number; y: number; at: number } | null = null;
        const isSecond = ({ detail, clientX, clientY, timeStamp }: MouseEvent) =>
            first !== null && detail === 2 && Math.hypot(clientX - first.x, clientY - first.y) < NEAR_PX && timeStamp - first.at < WITHIN_MS;
        const keep = (event: MouseEvent) => { event.preventDefault(); event.stopImmediatePropagation(); };
        const onMouseDown = (event: MouseEvent) => { if (isSecond(event)) keep(event); };
        const onClick = (event: MouseEvent) => {
            const second = isSecond(event);
            const on_row = event.detail === 1 && event.target instanceof Element && event.target.closest('[data-register-row]') !== null;
            first = on_row ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
            if (!second) return;
            keep(event);
            focus();
        };
        document.addEventListener('mousedown', onMouseDown, true);
        document.addEventListener('click', onClick, true);
        return () => {
            document.removeEventListener('mousedown', onMouseDown, true);
            document.removeEventListener('click', onClick, true);
        };
    }, [focus]);
}
