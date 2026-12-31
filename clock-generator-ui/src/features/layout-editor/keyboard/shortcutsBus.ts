type ToggleListener = () => void;
const listeners = new Set<ToggleListener>();

export function subscribeKeyboardShortcuts(listener: ToggleListener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** Opens or closes the mounted Keyboard shortcuts dialog */
export function toggleKeyboardShortcuts(): boolean {
    if (listeners.size === 0) return false;
    for (const listener of listeners) listener();
    return true;
}
