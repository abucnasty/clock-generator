// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigForm } from '@/features/configuration';
import { savedFormatProblem, serializeConfig } from '@/features/configuration/build/savedBuild';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { backupKey, buildKey, LIBRARY_KEY, REFUSED_BUILD_LABELS, refusedOpenNotice, refusedStartNotice } from '@/utils/buildLibrary';
import { page_builds } from './pageBuilds';

const { ask, notify, quiet } = vi.hoisted(() => ({ ask: vi.fn(), notify: vi.fn(), quiet: vi.fn() }));
vi.mock('@/worker/engineClient', () => ({ askEngine: ask }));
vi.mock('@/hooks/useMessages', () => ({ useNotify: () => notify, useDismissMessage: () => quiet, useAnnounce: () => quiet, useAnnounceMessage: () => quiet }));

const gears = { ...createDefaultConfig(), setpoint: { item: fixtureItem('iron-gear-wheel'), items_per_second: 1, copies: 1 } };
/** A build saved before the format had a number: the same form, without the key */
const old_text = JSON.stringify(gears);
/** A build saved so long ago that it has none of the parts the form state has now */
const ancient_text = JSON.stringify({ target_output: { recipe: 'iron-gear-wheel', items_per_second: 1 } });
const index = (ids: string[]) => JSON.stringify({ version: 1, builds: ids.map((id, n) => ({ id, name: `Build ${id}`, recipe: '', createdAt: n, openedAt: n })) });
const tick = () => act(() => Promise.resolve());

/** The form the worker loads: without the format of its saved text */
const unmarked = (config: unknown) => { const { format: _format, ...form } = config as Record<string, unknown>; void _format; return form; };
beforeEach(() => {
    localStorage.clear(); sessionStorage.clear(); ask.mockReset(); notify.mockReset();
    ask.mockImplementation(async (query: { kind: string; config?: unknown }) => query.kind === 'saved-config' ? { problem: null, form: unmarked(query.config) } : null);
});

describe('savedFormatProblem', () => {
    it('reads the format before checking the build and writes it first on save', () => {
        expect(savedFormatProblem(serializeConfig(gears))).toBeNull();
        expect(savedFormatProblem(old_text)).toBe('old');
        expect(savedFormatProblem(ancient_text)).toBe('old');
        expect(savedFormatProblem(JSON.stringify({ format: 4, ...gears }))).toBe('newer');
        expect(savedFormatProblem(JSON.stringify({ format: 3, ...gears }))).toBe('draft');
        expect(savedFormatProblem('not json')).toBeNull();
        expect(savedFormatProblem('[1]')).toBeNull();
        expect(Object.keys(JSON.parse(serializeConfig(gears)))[0]).toBe('format');
    });
});

describe('a saved build made before this format', () => {
    it.each([['an old build', old_text], ['an old build without the parts the form has now', ancient_text]])(
        'opening first, opens a new untitled build, keeps %s listed, and says so once', async (_name, text) => {
            localStorage.setItem(LIBRARY_KEY, index(['old']));
            localStorage.setItem(buildKey('old'), text);
            const { result } = renderHook(() => useConfigForm(page_builds));
            await tick();
            const hook = result.current;
            expect(hook.library.current_id).not.toBe('old');
            expect(hook.config.setpoint.item).toBe(null);
            expect(hook.config._layout?.build.entities).toEqual([]);
            expect(hook.load_notice).toBe(refusedStartNotice('old'));
            expect(hook.library.builds.map(build => build.id)).toEqual(['old', hook.library.current_id]);
            expect(hook.library.refused.get('old')).toEqual({ problem: 'old', text });
            // not loaded, not overwritten, not backed up
            expect(localStorage.getItem(buildKey('old'))).toBe(text);
            expect(localStorage.getItem(backupKey('old'))).toBeNull();
            expect(ask).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'saved-config' }));
        });

    it('refuses to open an old build and allows removing it from the list', async () => {
        localStorage.setItem(LIBRARY_KEY, index(['old', 'new']));
        localStorage.setItem(buildKey('old'), old_text);
        localStorage.setItem(buildKey('new'), serializeConfig(gears));
        const { result } = renderHook(() => useConfigForm(page_builds));
        await tick();
        expect(result.current.library.current_id).toBe('new');
        expect(result.current.config.setpoint.item).toEqual({ name: "iron-gear-wheel", quality: "normal" });
        let opened: boolean | undefined;
        await act(async () => { opened = await result.current.library.openBuild('old'); });
        expect(opened).toBe(false);
        expect(result.current.library.current_id).toBe('new');
        expect(result.current.load_notice).toBe(refusedOpenNotice('old'));
        expect(localStorage.getItem(buildKey('old'))).toBe(old_text);
        expect(localStorage.getItem(backupKey('old'))).toBeNull();

        act(() => result.current.library.removeRefused('old'));
        expect(localStorage.getItem(buildKey('old'))).toBeNull();
        expect(result.current.library.builds.map(build => build.id)).toEqual(['new']);
        expect(result.current.library.refused.size).toBe(0);
    });

    it('of a newer version is kept and listed the same way', async () => {
        const newer = JSON.stringify({ format: 4, ...gears });
        localStorage.setItem(LIBRARY_KEY, index(['later']));
        localStorage.setItem(buildKey('later'), newer);
        const { result } = renderHook(() => useConfigForm(page_builds));
        await tick();
        expect(result.current.load_notice).toBe(refusedStartNotice('newer', newer));
        expect(result.current.library.refused.get('later')?.problem).toBe('newer');
        expect(REFUSED_BUILD_LABELS[result.current.library.refused.get('later')!.problem]).toBe(REFUSED_BUILD_LABELS.newer);
        expect(localStorage.getItem(buildKey('later'))).toBe(newer);
    });
});

describe('a saved build of this format', () => {
    it('saves and loads again: the round trip of a saved build', async () => {
        localStorage.setItem(LIBRARY_KEY, index(['one']));
        localStorage.setItem(buildKey('one'), serializeConfig(gears));
        const { result } = renderHook(() => useConfigForm(page_builds));
        await tick();
        expect(result.current.library.current_id).toBe('one');
        expect(result.current.config.setpoint.item).toEqual({ name: "iron-gear-wheel", quality: "normal" });
        expect(result.current.load_notice).toBeNull();
        expect(result.current.library.refused.size).toBe(0);
    });
});

describe('a saved build of this format that states a retired period setting', () => {
    const retiredText = (overrides: object) => serializeConfig({ ...gears, overrides } as typeof gears);

    it('is read as refused before the worker is asked', () => {
        expect(savedFormatProblem(retiredText({ lcm: 3 }))).toBe('retired');
        expect(savedFormatProblem(retiredText({ ignored_lcm_ingredients: [] }))).toBe('retired');
        expect(savedFormatProblem(JSON.stringify({ ...gears, overrides: { lcm: 3 } }))).toBe('old');
    });

    it('opening first, opens a new build, keeps it listed with Download and Remove, and says so in plain sentences', async () => {
        const text = retiredText({ lcm: 3 });
        localStorage.setItem(LIBRARY_KEY, index(['pinned']));
        localStorage.setItem(buildKey('pinned'), text);
        const { result } = renderHook(() => useConfigForm(page_builds));
        await tick();
        const hook = result.current;
        expect(hook.library.current_id).not.toBe('pinned');
        expect(hook.load_notice).toBe('A new build is open. Your last build uses the LCM Override setting, which this version removed. '
            + 'Your builds lets you download it to edit its file, or remove it.');
        expect(hook.library.refused.get('pinned')).toEqual({ problem: 'retired', text });
        expect(REFUSED_BUILD_LABELS.retired).toBe('uses a setting this version removed');
        // not loaded, not overwritten, not backed up
        expect(hook.config._layout?.build.entities).toEqual([]);
        expect(localStorage.getItem(buildKey('pinned'))).toBe(text);
        expect(localStorage.getItem(backupKey('pinned'))).toBeNull();
        expect(ask).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'saved-config' }));
    });

    it('opened from the library, is not opened, names the setting, and can be removed', async () => {
        const text = retiredText({ ignored_lcm_ingredients: [fixtureItem('coal')] });
        localStorage.setItem(LIBRARY_KEY, index(['excluded', 'new']));
        localStorage.setItem(buildKey('excluded'), text);
        localStorage.setItem(buildKey('new'), serializeConfig(gears));
        const { result } = renderHook(() => useConfigForm(page_builds));
        await tick();
        expect(result.current.library.current_id).toBe('new');
        let opened: boolean | undefined;
        await act(async () => { opened = await result.current.library.openBuild('excluded'); });
        expect(opened).toBe(false);
        expect(result.current.library.current_id).toBe('new');
        expect(result.current.load_notice).toBe(refusedOpenNotice('retired', text));
        expect(result.current.load_notice).toBe('This build uses the Exclude from LCM setting, which this version removed. '
            + 'Your builds lets you download it to edit its file, or remove it.');
        expect(localStorage.getItem(buildKey('excluded'))).toBe(text);
        expect(localStorage.getItem(backupKey('excluded'))).toBeNull();

        act(() => result.current.library.removeRefused('excluded'));
        expect(localStorage.getItem(buildKey('excluded'))).toBeNull();
        expect(result.current.library.builds.map(build => build.id)).toEqual(['new']);
    });
});
