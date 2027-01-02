import { page_local } from '@/hooks/browserStorage';
import { useCallback, useState } from 'react';
import { readIntroDismissed, shouldShowIntro, writeIntroDismissed } from '@/utils/introCard';

/**
 * Whether the intro card shows, and what hides or shows it. `blank`: nothing has been entered in the build yet.
 *  - `dismiss`: the close button; remembered in this browser
 *  - `buildByHand`: hidden for that build only (a new empty build after deleting the last one shows the card again)
 *  - `close`: closes one that "Getting started" shows; whether it shows on a blank build stays
 *  - `show`: "Getting started" in the ⋮ menu; shows it whatever the rest says, until it is closed again
 *  - `afterReset`: the build was reset, so a card hidden by `buildByHand` comes back (one closed stays closed)
 */
export function useIntroCard(blank: boolean, build_id: string) {
    const [dismissed, setDismissed] = useState(() => readIntroDismissed(page_local));
    const [built_by_hand_id, setBuiltByHandId] = useState<string | null>(null);
    const [forced, setForced] = useState(false);

    const dismiss = useCallback(() => {
        writeIntroDismissed(page_local);
        setDismissed(true);
        setForced(false);
    }, []);
    const buildByHand = useCallback((for_build_id: string) => {
        setBuiltByHandId(for_build_id);
        setForced(false);
    }, []);
    const close = useCallback(() => setForced(false), []);
    const show = useCallback(() => setForced(true), []);
    const afterReset = useCallback(() => setBuiltByHandId(null), []);

    const built_by_hand = built_by_hand_id === build_id;
    return { visible: shouldShowIntro({ dismissed, built_by_hand, forced, blank }), builtByHand: built_by_hand, dismiss, buildByHand, close, show, afterReset };
}
