import { page_local } from '@/hooks/browserStorage';
import { useCallback, useState } from 'react';
import { readIntroDismissed, shouldShowIntro, writeIntroDismissed } from '@/utils/introCard';

/**
 * Whether the intro card shows, and what hides or shows it. `blank`: nothing has been entered in the build yet.
 *  - `dismiss`: the close button; remembered in this browser
 *  - `buildByHand`: hidden for this visit only
 *  - `close`: closes one that "Getting started" shows; whether it shows on a blank build stays
 *  - `show`: "Getting started" in the ⋮ menu; shows it whatever the rest says, until it is closed again
 *  - `afterReset`: the build was reset, so a card hidden by `buildByHand` comes back (one closed stays closed)
 */
export function useIntroCard(blank: boolean) {
    const [dismissed, setDismissed] = useState(() => readIntroDismissed(page_local));
    const [built_by_hand, setBuiltByHand] = useState(false);
    const [forced, setForced] = useState(false);

    const dismiss = useCallback(() => {
        writeIntroDismissed(page_local);
        setDismissed(true);
        setForced(false);
    }, []);
    const buildByHand = useCallback(() => {
        setBuiltByHand(true);
        setForced(false);
    }, []);
    const close = useCallback(() => setForced(false), []);
    const show = useCallback(() => setForced(true), []);
    const afterReset = useCallback(() => setBuiltByHand(false), []);

    return { visible: shouldShowIntro({ dismissed, built_by_hand, forced, blank }), builtByHand: built_by_hand, dismiss, buildByHand, close, show, afterReset };
}
