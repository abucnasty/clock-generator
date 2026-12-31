import { useCallback, useEffect, useRef, useState } from 'react';
import type { Config } from 'clock-generator/browser';
import { askEngine } from '@/worker/engineClient';
import { refusedConfigOf } from '@/worker/types';
import { retiredPeriodSettingsOf, retiredPeriodSettingsSentence } from 'clock-generator/light';
import { decodeShareLink, readShareHash, shareInvalidMessage, shareRetiredMessage, SHARE_PROBLEM_MESSAGES, type SharedBuild } from '@/utils/shareLink';
import { readConfigFile } from '@/utils/configForm/formConfig';
import { formatSentence } from '@/utils/formatProblem';
import type { RefusedConfig } from '@/components/RefusedConfigDialog';
import { useNotify } from '@/hooks/useMessages';

interface QueuedLink {
    version: string;
    data: string;
    /** A new one each time, so the same link twice is opened twice */
    id: number;
}

let next_link_id = 0;

/** The share link in the address bar, taken out of it so a reload does not ask again; null when there is none */
function takeShareHash(): QueuedLink | null {
    const read = readShareHash(window.location.hash);
    if (read.kind === 'none') return null;
    try {
        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    } catch {
        // the hash stays: a reload asks again
    }
    return { version: read.version, data: read.data, id: ++next_link_id };
}

/**
 * A share link the page was opened with, or that was put in the address bar since (`hashchange`): once the page is
 * `ready`, it is decoded and checked as a build file is, then `pending` until the player opens it (`accept`) or not
 * (`cancel`). A link that cannot be opened says why in a message, and nothing else happens; one whose build is of another
 * format is `refused`, for the page to say so in place of the build, until `closeRefused`. The hash is removed at
 * once, so a reload doesn't ask again and the address bar doesn't keep a build that may since have been edited.
 */
export function useSharedBuildLink(ready: boolean) {
    const notify = useNotify();
    // read while rendering, taken out of the address bar once mounted
    const [queued, setQueued] = useState<QueuedLink | null>(() => {
        const read = readShareHash(window.location.hash);
        return read.kind === 'link' ? { version: read.version, data: read.data, id: ++next_link_id } : null;
    });
    const [pending, setPending] = useState<SharedBuild | null>(null);
    // a link whose build the site does not read for its format: the page shows the message in place of the build
    const [refused, setRefused] = useState<RefusedConfig | null>(null);
    const pending_ref = useRef(pending);
    useEffect(() => {
        pending_ref.current = pending;
    }, [pending]);

    useEffect(() => {
        takeShareHash();
        const onHashChange = () => {
            const link = takeShareHash();
            if (link) setQueued(link);
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
    }, []);

    useEffect(() => {
        if (!ready || queued === null) return;
        let alive = true;
        (async () => {
            const decoded = await decodeShareLink(queued);
            if (!alive) return;
            if (decoded.kind === 'problem') {
                notify({ severity: 'error', text: SHARE_PROBLEM_MESSAGES[decoded.problem] });
                return;
            }
            // a removed setting is named on its own: the file message's "remove it from the file" is not something a link allows
            const retired = retiredPeriodSettingsOf(decoded.config);
            if (retired.length > 0) {
                notify({ severity: 'error', text: shareRetiredMessage(retiredPeriodSettingsSentence(retired)) });
                return;
            }
            let config: Config;
            try {
                // checked as an opened build file is
                config = await askEngine({ kind: 'config-file', config: readConfigFile(JSON.stringify(decoded.config)) });
            } catch (error) {
                const refusal = refusedConfigOf(error);
                if (refusal !== null) {
                    if (alive) setRefused({ kind: refusal, sentence: formatSentence(decoded.config) });
                    return;
                }
                if (alive) notify({ severity: 'error', text: shareInvalidMessage(error instanceof Error ? error.message : String(error)) });
                return;
            }
            // a second link while one waits takes its place
            if (alive) setPending({ name: decoded.name, config });
        })().finally(() => {
            if (alive) setQueued((current) => (current?.id === queued.id ? null : current));
        });
        return () => {
            alive = false;
        };
    }, [ready, queued, notify]);

    const accept = useCallback((): SharedBuild | null => {
        const build = pending_ref.current;
        setPending(null);
        return build;
    }, []);
    const cancel = useCallback(() => setPending(null), []);
    const closeRefused = useCallback(() => setRefused(null), []);

    return { pending, accept, cancel, refused, closeRefused };
}
