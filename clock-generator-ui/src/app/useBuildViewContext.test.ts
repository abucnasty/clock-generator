// @vitest-environment happy-dom
import { Activity, createElement, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { contextKeyOf, defaultBuildViewContext, readBuildViewContext, writeBuildViewContext } from './buildViewContext';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { useBuildViewContext } from './useBuildViewContext';

let options: Omit<Parameters<typeof useBuildViewContext>[0], 'form_key'>;
let frames: Map<number, FrameRequestCallback>, next_frame: number;
let scroll_to: ReturnType<typeof vi.fn>, visible: boolean;
// StrictMode replays the effects on mount; hiding and showing the Activity replays them later in the hook's life.
const wrapper = ({ children }: { children: ReactNode }) => createElement(Activity, { mode: visible ? 'visible' : 'hidden', children });
const mount = () => renderHook(() => useBuildViewContext({ ...options, form_key: serializeConfig(options.form) }), { wrapper, reactStrictMode: true });
const replay = (hook: ReturnType<typeof mount>) => { visible = false; hook.rerender(); visible = true; hook.rerender(); };
const complete = (hook: ReturnType<typeof mount>) => {
    options = { ...options, ready: { build_id: options.build_id, form_key: serializeConfig(options.form), replacement_revision: options.replacement_revision } };
    hook.rerender(); return hook.result.current;
};
const runFrames = () => { for (let round = 0; round < 2; round++) { const pending = [...frames.values()]; frames.clear(); pending.forEach(frame => frame(round)); } };
beforeEach(() => {
    localStorage.clear(); frames = new Map(); next_frame = 0; visible = true;
    scroll_to = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    vi.stubGlobal('innerHeight', 700);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(3000);
    const anchor = { dataset: { buildAnchor: 'build' }, getClientRects: () => [1], getBoundingClientRect: () => ({ top: 400, height: 800 }) };
    vi.spyOn(document, 'querySelectorAll').mockReturnValue([anchor] as unknown as NodeListOf<Element>);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ getPropertyValue: () => '80' } as unknown as CSSStyleDeclaration);
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => { frames.set(++next_frame, frame); return next_frame; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    options = { build_id: 'one', ready: null, form: createDefaultConfig(), has_results: true, has_fuel: false, replacement_revision: 0, insight_ids: [] };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('working-context hydration and pending restoration', () => {
    it('never writes defaults before matching build/form/cache completion, including effect replay and same-config build switches', () => {
        const saved = { ...defaultBuildViewContext(), resultDetail: 'timeline' as const, configView: 'diagram' as const, entityConfigKey: serializeConfig(options.form) };
        writeBuildViewContext(localStorage, 'one', saved);
        const original = localStorage.getItem(contextKeyOf('one'));
        const hook = mount(); hook.rerender();
        expect(localStorage.getItem(contextKeyOf('one'))).toBe(original);
        options.ready = { build_id: 'other', form_key: serializeConfig(options.form), replacement_revision: 0 };
        hook.rerender(); expect(localStorage.getItem(contextKeyOf('one'))).toBe(original);
        options.ready = { build_id: 'one', form_key: 'wrong-form', replacement_revision: 0 };
        hook.rerender(); expect(localStorage.getItem(contextKeyOf('one'))).toBe(original);
        // A deliberate pre-ready navigation wins while unrelated saved choices still hydrate.
        act(() => hook.result.current.patch({ view: 'results' }));
        expect(complete(hook).context).toMatchObject({ view: 'results', configView: 'diagram', resultDetail: 'timeline' });
        replay(hook);
        localStorage.setItem(contextKeyOf('two'), JSON.stringify({ ...saved, configView: 'list', resultDetail: 'wake' }));
        options = { ...options, build_id: 'two' }; // The form is intentionally identical.
        hook.rerender(); expect(readBuildViewContext(localStorage, 'two').resultDetail).toBe('timeline');
        expect(complete(hook).context).toMatchObject({ configView: 'list', resultDetail: 'timeline' });
    });

    it('saves only explicit changes on unhydrated departure, using the replacement view when available', () => {
        const saved = { ...defaultBuildViewContext(), view: 'results' as const, detailsTab: 'fuel' as const,
            sections: { advanced: true, 'transfer-plan': true }, position: { configure: { anchor: 'build' as const, offset: 30 } } };
        writeBuildViewContext(localStorage, 'one', saved);
        const hook = mount();
        act(() => {
            hook.result.current.sections.onSectionChange('model-assumptions', true);
            hook.result.current.sections.onSectionChange('insights-build', true);
            hook.result.current.sections.onSectionChange('unknown-section', true);
        });
        expect(hook.result.current.sections.canStore('insight:spare-time')).toBe(true);
        expect(hook.result.current.sections.canStore('machine-facts:1')).toBe(false);
        expect(hook.result.current.sections.canStore('unknown-section')).toBe(false);
        window.dispatchEvent(new Event('scroll'));
        expect(readBuildViewContext(localStorage, 'one')).toEqual(saved);
        window.dispatchEvent(new Event('pagehide'));
        expect(readBuildViewContext(localStorage, 'one')).toEqual({
            ...saved, sections: { ...saved.sections, 'model-assumptions': true, 'insights-build': true },
        });

        complete(hook);
        act(() => hook.result.current.resetForReplacement());
        options = { ...options, ready: null, replacement_revision: 1 };
        hook.rerender();
        act(() => hook.result.current.patch({ configView: 'diagram' }));
        hook.result.current.saveDeparture();
        expect(readBuildViewContext(localStorage, 'one')).toMatchObject({
            view: 'configure', configView: 'diagram', sections: { advanced: false, 'transfer-plan': true }, position: {},
        });
    });

    it('restores once without focus changes and cancels delayed position for explicit navigation or native input', () => {
        const saved = { ...defaultBuildViewContext(), entityConfigKey: serializeConfig(options.form), position: { configure: { anchor: 'build' as const, offset: 20 } } };
        writeBuildViewContext(localStorage, 'one', saved);
        const hook = mount();
        complete(hook); runFrames(); expect(scroll_to).toHaveBeenCalledExactlyOnceWith({ top: 332, behavior: 'instant' });
        hook.rerender(); runFrames(); expect(scroll_to).toHaveBeenCalledOnce();
        window.dispatchEvent(new Event('scroll'));
        act(() => hook.result.current.patch({ view: 'results' }));
        act(() => hook.result.current.patch({ resultDetail: 'timeline' }));
        expect(readBuildViewContext(localStorage, 'one').position).toEqual({ configure: { anchor: 'build', offset: -312 }, results: { anchor: 'build', offset: -312 } });
        options = { ...options, build_id: 'two', ready: null };
        writeBuildViewContext(localStorage, 'two', saved); hook.rerender(); complete(hook);
        window.dispatchEvent(new Event('wheel')); runFrames(); expect(scroll_to).toHaveBeenCalledOnce();
        options = { ...options, build_id: 'three', ready: null };
        writeBuildViewContext(localStorage, 'three', saved); hook.rerender(); complete(hook);
        act(() => hook.result.current.patch({ configView: 'diagram' }));
        runFrames(); expect(scroll_to).toHaveBeenCalledOnce();
        expect(readBuildViewContext(localStorage, 'three').configView).toBe('diagram');
        // A fresh destination has no saved offset: it starts at the containing heading, once, instead of leaking the previous page position.
        options = { ...options, build_id: 'fresh', ready: null }; hook.rerender(); complete(hook); runFrames();
        expect(scroll_to).toHaveBeenLastCalledWith({ top: 312, behavior: 'instant' });
        expect(scroll_to).toHaveBeenCalledTimes(2);
        hook.rerender(); runFrames(); expect(scroll_to).toHaveBeenCalledTimes(2);
    });
});

describe('the view of the build', () => {
    it('saves and loads the layout view, and still loads a saved list or diagram', () => {
        const hook = mount();
        complete(hook);
        act(() => hook.result.current.patch({ configView: 'layout' }));
        expect(readBuildViewContext(localStorage, 'one').configView).toBe('layout');
        // reopening the same build opens on it
        options = { ...options, build_id: 'again', ready: null };
        writeBuildViewContext(localStorage, 'again', { ...defaultBuildViewContext(), configView: 'layout', entityConfigKey: serializeConfig(options.form) });
        hook.rerender();
        expect(complete(hook).context.configView).toBe('layout');
        for (const view of ['list', 'diagram'] as const) {
            localStorage.setItem(contextKeyOf('old'), JSON.stringify({ version: 1, configView: view }));
            expect(readBuildViewContext(localStorage, 'old').configView).toBe(view);
        }
        // a view this site does not know opens as the list
        localStorage.setItem(contextKeyOf('old'), JSON.stringify({ version: 1, configView: 'map' }));
        expect(readBuildViewContext(localStorage, 'old').configView).toBe('list');
    });
});
