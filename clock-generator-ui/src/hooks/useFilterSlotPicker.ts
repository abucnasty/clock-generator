import { useRef, useState } from 'react';

/** Tracks the open slot and the buttons that can take focus after a filter is removed. */
export function useFilterSlotPicker() {
    const [picker, setPicker] = useState<{ slot: number; anchor: HTMLButtonElement } | null>(null);
    const buttons = useRef<(HTMLButtonElement | null)[]>([]);
    const open = (slot: number, anchor: HTMLButtonElement) => setPicker({ slot, anchor });
    const close = () => setPicker(null);
    const clear = (remove: () => void, restoreIndex?: number) => {
        remove();
        close();
        if (restoreIndex !== undefined) requestAnimationFrame(() => buttons.current[restoreIndex]?.focus());
    };
    return { picker, buttons, open, close, clear };
}
