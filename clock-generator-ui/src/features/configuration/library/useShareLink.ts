import { useCallback, useEffect, useState } from 'react';
import type { RefusedConfig } from '@/components/RefusedConfigDialog';
import { isShareHash } from '@/utils/shareLink';

const LINK: RefusedConfig = { kind: 'link' };

/**
 * Whether the page was opened with a share link, or got one in the address bar since (`hashchange`). Every link holds a
 * build from before the Layout view, so none is read: once the page is `ready` it says so, until `close`. The hash is
 * removed at once, so a reload does not say it again.
 */
export function useShareLink(ready: boolean): { refused: RefusedConfig | null; close: () => void } {
    // read while rendering, taken out of the address bar once mounted
    const [is_there, setIsThere] = useState(() => isShareHash(window.location.hash));
    useEffect(() => {
        const take = () => {
            if (!isShareHash(window.location.hash)) return;
            setIsThere(true);
            try {
                window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
            } catch {
                // the hash stays: a reload says it again
            }
        };
        take();
        window.addEventListener('hashchange', take);
        return () => window.removeEventListener('hashchange', take);
    }, []);
    const close = useCallback(() => setIsThere(false), []);
    return { refused: ready && is_there ? LINK : null, close };
}
