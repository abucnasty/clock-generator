import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { defaultBuildViewContext, knownSection, readBuildViewContext, removeBuildViewContext, restoreBuildViewContext, writeBuildViewContext, selectBuildEntity, type BuildAnchor, type BuildViewContext } from './buildViewContext';

export interface BuildContextReady { build_id: string; form_key: string; replacement_revision: number }
export function sameBuildOpening(a: BuildContextReady | null | undefined, b: BuildContextReady | null | undefined): boolean {
    return !!a && !!b && a.build_id === b.build_id && a.form_key === b.form_key && a.replacement_revision === b.replacement_revision;
}
type Patch = Partial<BuildViewContext>;
function storage(): Storage | null { try { return window.localStorage; } catch { return null; } }
function stickyHeight(): number { return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-header-height')) || 0; }
function visibleAnchors(view: BuildViewContext['view']): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>(`[data-build-view="${view}"] [data-build-anchor], [data-build-view="${view}"][data-build-anchor]`)].filter(element => element.getClientRects().length > 0);
}
function pagePosition(view: BuildViewContext['view']): BuildViewContext['position'][typeof view] {
    const anchors = visibleAnchors(view);
    const line = stickyHeight() + 8;
    const anchor = [...anchors].reverse().find(element => element.getBoundingClientRect().top <= line) ?? anchors[0];
    return anchor ? { anchor: anchor.dataset.buildAnchor as BuildAnchor, offset: Math.max(-4000, Math.min(4000, line - anchor.getBoundingClientRect().top)) } : undefined;
}
/** Source of truth for navigation on each build opening. Undo can restore the same form under a new revision. */
export function useBuildViewContext({ build_id, ready, form, form_key, has_results, has_fuel, replacement_revision, insight_ids }: {
    build_id: string; ready: BuildContextReady | null; form: ConfigFormData; form_key: string; has_results: boolean; has_fuel: boolean; replacement_revision: number; insight_ids: readonly string[];
}) {
    const owner_key = `${build_id}:${replacement_revision}`;
    const structure = JSON.stringify([form.machines, form.inserters, form.belts, form.chests, form.drills?.configs ?? []].map(rows => rows.map(row => [row.id, row._uuid])));
    // a build that is saved as its entities opens first where it is edited
    const first_view = form._layout === undefined ? 'list' : 'layout';
    const defaultForForm = (): BuildViewContext => ({ ...defaultBuildViewContext(), configView: first_view });
    const [state, setState] = useState<{ owner: string; hydrated: boolean; structure: string; context: BuildViewContext }>(() => ({ owner: owner_key, hydrated: false, structure, context: defaultForForm() }));
    let context = state.owner === owner_key ? state.context : defaultForForm();
    if (state.owner === owner_key && (state.structure !== structure || (context.entity && selectBuildEntity(form, context.entity)?.signature !== context.entity.signature))) {
        context = { ...context, entity: null, position: {}, sections: Object.fromEntries(Object.entries(context.sections).filter(([key]) => !key.startsWith('machine-facts:'))) };
        setState({ ...state, structure, context });
    }
    const latest = useRef({ buildId: build_id, ownerKey: owner_key, revision: replacement_revision, formKey: form_key, structure, context, ready });
    useLayoutEffect(() => { latest.current = { buildId: build_id, ownerKey: owner_key, revision: replacement_revision, formKey: form_key, structure, context, ready }; }, [build_id, owner_key, replacement_revision, form_key, structure, context, ready]);
    const hydrated = useRef<string | null>(null);
    const pending_patch = useRef<{ owner: string; patch: Patch } | null>(null);
    const replacement = useRef<{ owner: string; context: BuildViewContext } | null>(null);
    const restore = useRef<{ owner: string; cancelled: boolean; pending: boolean }>({ owner: owner_key, cancelled: false, pending: false });
    const positions = useRef<{ owner: string; structure: string; value: BuildViewContext['position'] }>({ owner: owner_key, structure, value: {} });
    useLayoutEffect(() => {
        if (positions.current.owner === owner_key && positions.current.structure !== structure) positions.current = { owner: owner_key, structure, value: {} };
    }, [owner_key, structure]);
    const cancelRestore = useCallback(() => {
        const current = latest.current;
        restore.current = { owner: current.ownerKey, cancelled: true, pending: false };
    }, []);
    const patch = useCallback((change: Patch) => {
        cancelRestore();
        const current = latest.current;
        if (hydrated.current !== current.ownerKey) {
            const pending = pending_patch.current?.owner === current.ownerKey ? pending_patch.current.patch : {};
            const sections = change.sections ? { ...pending.sections, ...change.sections } : pending.sections;
            pending_patch.current = { owner: current.ownerKey, patch: { ...pending, ...change, ...(sections ? { sections } : {}) } };
        }
        let position = positions.current.owner === current.ownerKey ? positions.current.value : current.context.position;
        if (hydrated.current === current.ownerKey && !restore.current.pending && change.view && change.view !== current.context.view) {
            const departing = pagePosition(current.context.view);
            if (departing) position = { ...position, [current.context.view]: departing };
        }
        positions.current = { owner: current.ownerKey, structure: current.structure, value: position };
        const next = { ...current.context, position, ...change, ...(change.sections ? { sections: { ...current.context.sections, ...change.sections } } : {}) };
        latest.current = { ...current, context: next };
        setState({ owner: current.ownerKey, hydrated: hydrated.current === current.ownerKey, structure: current.structure, context: next });
    }, [cancelRestore]);
    const readSavedView = useCallback((owner: string, id: string) => replacement.current?.owner === owner
        ? replacement.current.context : readBuildViewContext(storage(), id, first_view), [first_view]);
    const withPendingEdits = useCallback((owner: string, saved: BuildViewContext) => {
        const edits = pending_patch.current?.owner === owner ? pending_patch.current.patch : {};
        return { ...saved, ...edits, sections: { ...saved.sections, ...edits.sections } };
    }, []);
    // No passive save may run for a different/unhydrated owner, including StrictMode effect replay.
    useLayoutEffect(() => {
        if (!sameBuildOpening(ready, { build_id, form_key, replacement_revision }) || hydrated.current === owner_key) return;
        const saved = readSavedView(owner_key, build_id);
        const loaded = restoreBuildViewContext(saved, form, has_results, has_fuel, insight_ids);
        const next = withPendingEdits(owner_key, loaded);
        hydrated.current = owner_key;
        positions.current = { owner: owner_key, structure, value: next.position };
        pending_patch.current = null;
        replacement.current = null;
        const cancelled = restore.current.owner === owner_key && restore.current.cancelled;
        restore.current = { owner: owner_key, cancelled, pending: !cancelled };
        latest.current = { ...latest.current, context: next };
        setState({ owner: owner_key, hydrated: true, structure, context: next });
    }, [ready, build_id, form_key, form, has_results, has_fuel, replacement_revision, owner_key, insight_ids, structure, readSavedView, withPendingEdits]);
    const saveDeparture = useCallback(() => {
        const current = latest.current;
        if (hydrated.current !== current.ownerKey) {
            // Without current results we cannot prune saved details or measure their scroll position.
            if (pending_patch.current?.owner === current.ownerKey) {
                const saved = readSavedView(current.ownerKey, current.buildId);
                writeBuildViewContext(storage(), current.buildId, withPendingEdits(current.ownerKey, saved));
            }
            return;
        }
        const position = restore.current.pending ? undefined : pagePosition(current.context.view);
        const previous = positions.current.owner === current.ownerKey ? positions.current.value : current.context.position;
        const updated = position ? { ...previous, [current.context.view]: position } : previous;
        positions.current = { owner: current.ownerKey, structure: current.structure, value: updated };
        const value = { ...current.context, entityConfigKey: current.formKey, position: updated };
        writeBuildViewContext(storage(), current.buildId, value);
    }, [readSavedView, withPendingEdits]);
    useEffect(() => {
        if (state.owner === owner_key && state.hydrated && hydrated.current === owner_key) saveDeparture();
    }, [state, owner_key, form_key, saveDeparture]);
    // Two completed layout frames after hydration; restoring never moves keyboard focus.
    useEffect(() => {
        if (state.owner !== owner_key || !state.hydrated || hydrated.current !== owner_key || !restore.current.pending) return;
        let first = 0, second = 0;
        first = requestAnimationFrame(() => { second = requestAnimationFrame(() => {
            const current = latest.current;
            if (current.ownerKey !== owner_key || restore.current.cancelled || !restore.current.pending) return;
            restore.current.pending = false;
            const position = current.context.position[current.context.view] ?? { anchor: current.context.view, offset: 0 };
            const anchors = visibleAnchors(current.context.view);
            const exact = anchors.find(element => element.dataset.buildAnchor === position.anchor);
            const parent: Partial<Record<BuildAnchor, BuildAnchor>> = { details: 'clock-context', 'clock-context': 'selected-clock', comparison: 'selected-clock', 'selected-clock': 'results', developer: 'results', advanced: 'build', build: 'configure', target: 'configure' };
            let fallback = position.anchor;
            let anchor = exact;
            while (!anchor && parent[fallback]) {
                fallback = parent[fallback]!;
                anchor = anchors.find(element => element.dataset.buildAnchor === fallback);
            }
            anchor ??= anchors[0];
            if (!anchor) return;
            const offset = exact ? Math.min(position.offset, Math.max(0, anchor.getBoundingClientRect().height - 1)) : 0;
            const top = window.scrollY + anchor.getBoundingClientRect().top + offset - stickyHeight() - 8;
            window.scrollTo({ top: Math.max(0, Math.min(document.documentElement.scrollHeight - window.innerHeight, top)), behavior: 'instant' });
        }); });
        return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
    }, [state, owner_key]);
    useEffect(() => {
        const cancel = () => cancelRestore();
        const scroll = () => { cancelRestore(); if (hydrated.current === latest.current.ownerKey) saveDeparture(); };
        const leave = () => saveDeparture();
        window.addEventListener('wheel', cancel, { passive: true });
        window.addEventListener('touchstart', cancel, { passive: true });
        window.addEventListener('pointerdown', cancel, true);
        window.addEventListener('keydown', cancel, true);
        window.addEventListener('scroll', scroll, { passive: true });
        window.addEventListener('pagehide', leave);
        return () => {
            window.removeEventListener('wheel', cancel); window.removeEventListener('touchstart', cancel);
            window.removeEventListener('pointerdown', cancel, true); window.removeEventListener('keydown', cancel, true);
            window.removeEventListener('scroll', scroll); window.removeEventListener('pagehide', leave);
        };
    }, [cancelRestore, saveDeparture]);
    const resetForReplacement = useCallback((change?: Pick<BuildViewContext, 'configView'>) => {
        cancelRestore();
        const current = latest.current;
        // The caller increments the same revision synchronously with its authoritative replacement.
        const next_owner = `${current.buildId}:${current.revision + 1}`;
        const next = { ...current.context, view: 'configure' as const, entity: null, entityConfigKey: null, position: {}, sections: { ...current.context.sections, advanced: false }, ...change };
        replacement.current = { owner: next_owner, context: next };
        hydrated.current = null;
        setState({ owner: next_owner, hydrated: false, structure: current.structure, context: next });
    }, [cancelRestore]);
    const setSection = useCallback((key: string, open: boolean) => {
        if (knownSection(key)) patch({ sections: { [key]: open } });
    }, [patch]);
    const sections = useMemo(() => ({ sections: context.sections, canStore: knownSection, onSectionChange: setSection }), [context.sections, setSection]);
    const forgetBuild = useCallback((id: string) => { removeBuildViewContext(storage(), id); }, []);
    return { context, patch, sections, cancelRestore, saveDeparture, resetForReplacement, forgetBuild };
}
