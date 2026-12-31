import { useEffect, useState } from 'react';

/** Track `window.devicePixelRatio` across resolution and zoom changes. */
export function useDevicePixelRatio(): number {
    const [dpr, setDpr] = useState(() => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1));
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        let media: MediaQueryList | null = null;
        const update = () => {
            const next = window.devicePixelRatio || 1;
            setDpr(next);
            watch(next);
        };
        const watch = (ratio: number) => {
            try {
                media?.removeEventListener('change', update);
                media = window.matchMedia(`(resolution: ${ratio}dppx)`);
                media.addEventListener('change', update);
            } catch {
                media = null;
            }
        };
        watch(window.devicePixelRatio || 1);
        window.addEventListener('resize', update);
        return () => {
            window.removeEventListener('resize', update);
            try { media?.removeEventListener('change', update); } catch { /* ignore */ }
        };
    }, []);
    return dpr;
}
