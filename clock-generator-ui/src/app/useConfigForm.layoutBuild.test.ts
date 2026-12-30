// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { itemRef, placeEntities, setEntityAdditions } from 'clock-generator/light';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild, LayoutBuildOutcome } from 'clock-generator/browser';
import { useConfigForm } from '@/features/configuration';
import { cableLayout } from '@/test/layoutBuild';
import { backupKey, buildKey, LIBRARY_KEY, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { MessageInput } from '@/utils/messages';
import { page_builds } from './pageBuilds';

const { ask, notify, dismiss } = vi.hoisted(() => ({ ask: vi.fn(), notify: vi.fn<(input: unknown) => number>(), dismiss: vi.fn() }));
vi.mock('@/worker/engineClient', () => ({ askEngine: ask }));
vi.mock('@/hooks/useMessages', () => ({ useNotify: () => notify, useDismissMessage: () => dismiss, useAnnounce: () => dismiss, useAnnounceMessage: () => dismiss }));

const { build: cableBuild, edit_data, factorio_data } = cableLayout(engine);

/** A read that the worker was asked for and that waits for the test */
interface HeldRead { build: LayoutBuild; answer: () => Promise<void>; fail: (message: string) => Promise<void> }
let held: HeldRead[];
let is_holding: boolean;
const settle = () => act(async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); });

const saved_build = cableBuild();
const index = (ids: string[]) => JSON.stringify({ version: 1, builds: ids.map((id, n) => ({ id, name: `Build ${id}`, item: null, createdAt: n, openedAt: n })) });
const stored = (id: string) => JSON.parse(localStorage.getItem(buildKey(id)) ?? 'null') as LayoutBuild | null;

beforeEach(() => {
    localStorage.clear(); sessionStorage.clear(); ask.mockReset(); notify.mockReset(); dismiss.mockReset();
    held = [];
    is_holding = false;
    let message = 0;
    notify.mockImplementation(() => ++message);
    ask.mockImplementation((query: { kind: string; build: unknown }) => {
        if (query.kind !== 'layout-read') return Promise.reject(new Error(`unexpected ${query.kind}`));
        const build = structuredClone(query.build) as LayoutBuild;
        const read = () => structuredClone(engine.readLayoutBuild(build, factorio_data));
        if (!is_holding) return Promise.resolve(read());
        return new Promise<LayoutBuildOutcome>((resolve, reject) => held.push({
            build,
            answer: async () => { resolve(read()); await settle(); },
            fail: async message => { reject(new Error(message)); await settle(); },
        }));
    });
});
afterEach(() => { vi.useRealTimers(); });

async function open(builds: Record<string, unknown> = { cable: saved_build }) {
    localStorage.setItem(LIBRARY_KEY, index(Object.keys(builds)));
    for (const [id, build] of Object.entries(builds)) localStorage.setItem(buildKey(id), JSON.stringify(build));
    sessionStorage.setItem(TAB_BUILD_KEY, Object.keys(builds)[0]);
    const page = renderHook(() => useConfigForm(page_builds));
    await settle();
    return page;
}
type Page = Awaited<ReturnType<typeof open>>;
const layoutOf = (page: Page) => page.result.current.layout!;
const chest = (x: number) => placeEntities([{ name: 'steel-chest', position: { x: x + 0.5, y: 60.5 } }]);
const place = (page: Page, x: number) => act(() => { expect(layoutOf(page).edit(build => chest(x)(build, edit_data))?.kind).toBe('edited'); });
const setSpeed = (page: Page, crafting_speed: number) => act(() => {
    expect(layoutOf(page).edit(build => setEntityAdditions([1], { crafting_speed })(build, edit_data))?.kind).toBe('edited');
});
const speed = (page: Page) => page.result.current.config.machines[0].crafting_speed;

it('keeps every part of a build saved as its blueprint through an edit, a reload, a switch and a copy, also while a read still runs', async () => {
    const page = await open({ cable: saved_build, other: cableBuild(2) });
    expect(page.result.current.config).toMatchObject({ setpoint: { item: itemRef('copper-cable'), items_per_second: 4 }, machines: [{ id: 1 }] });
    expect(page.result.current.config.inserters).toHaveLength(4);
    expect(stored('cable')).toEqual(saved_build);

    is_holding = true;
    setSpeed(page, 12.5);
    // saved before the worker answers
    const edited = { ...saved_build, additions: { ...saved_build.additions, entities: { ...saved_build.additions?.entities, 1: { ...saved_build.additions?.entities?.[1], crafting_speed: 12.5 } } } };
    expect(held).toHaveLength(1);
    expect(stored('cable')).toEqual(edited);

    is_holding = false;
    await act(async () => { expect(await page.result.current.library.openBuild('other')).toBe(true); });
    expect(page.result.current.config.setpoint.items_per_second).toBe(2);
    await held[0].answer();
    expect(page.result.current.config.setpoint.items_per_second).toBe(2);
    expect(stored('other')).toEqual(cableBuild(2));
    await act(async () => { expect(await page.result.current.library.openBuild('cable')).toBe(true); });
    expect(speed(page)).toBe(12.5);

    let copy = '';
    act(() => { copy = page.result.current.library.duplicateBuild().id; });
    await settle();
    expect(stored(copy)).toEqual(edited);
    expect(speed(page)).toBe(12.5);
    page.unmount();

    const again = renderHook(() => useConfigForm(page_builds));
    await settle();
    expect(again.result.current.library.current_id).toBe(copy);
    expect(again.result.current.layout?.build).toEqual(edited);
    expect(speed(again)).toBe(12.5);
    expect(localStorage.getItem(backupKey('cable'))).toBeNull();
});

it('takes edits back and does them again with all their additions, and counts no read as a step', async () => {
    const page = await open();
    const rows = page.result.current.config.chests.map(row => row._uuid);
    setSpeed(page, 12.5);
    await settle();
    place(page, 3);
    await settle();
    // the read gave the new chest its number, which is stored with the build
    const placed = layoutOf(page).build;
    expect(Object.keys(placed.numbers?.chests ?? {})).toHaveLength(4);
    expect(page.result.current.config.chests.map(row => row._uuid)).toEqual(rows);

    act(() => layoutOf(page).undo());
    await settle();
    expect(Object.keys(stored('cable')!.numbers!.chests!)).toHaveLength(3);
    expect(speed(page)).toBe(12.5);
    act(() => layoutOf(page).undo());
    await settle();
    expect(layoutOf(page)).toMatchObject({ can_undo: false, can_redo: true });
    expect(layoutOf(page).build).toEqual(saved_build);
    expect(stored('cable')).toEqual(saved_build);
    act(() => layoutOf(page).redo());
    act(() => layoutOf(page).redo());
    await settle();
    expect(layoutOf(page)).toMatchObject({ can_undo: true, can_redo: false, build: placed });
    expect(stored('cable')).toEqual(placed);

    // a new edit ends what Redo had
    act(() => layoutOf(page).undo());
    setSpeed(page, 9);
    expect(layoutOf(page).can_redo).toBe(false);
});

it('drops the rows and numbers of a read when the build was edited after it', async () => {
    const page = await open();
    const before = speed(page);
    is_holding = true;
    setSpeed(page, 5);
    place(page, 7);
    setSpeed(page, 12.5);
    // the reads between the first and the newest build are not asked for
    expect(held).toHaveLength(1);
    const newest = layoutOf(page).build;
    await held[0].answer();
    expect(layoutOf(page).build).toBe(newest);
    expect(layoutOf(page).read).toBeNull();
    expect(speed(page)).toBe(before);
    expect(held).toHaveLength(2);
    expect(held[1].build).toEqual(newest);
    await held[1].answer();
    expect(speed(page)).toBe(12.5);
    expect(Object.keys(layoutOf(page).build.numbers!.chests!)).toHaveLength(4);
    expect(stored('cable')).toEqual(layoutOf(page).build);
});

it('opens another build although a read of the open one arrives meanwhile', async () => {
    const page = await open({ cable: saved_build, other: cableBuild(2) });
    is_holding = true;
    place(page, 3);
    let opened: boolean | undefined;
    act(() => { void page.result.current.library.openBuild('other').then(done => { opened = done; }); });
    expect(held).toHaveLength(2);
    await held[0].answer();
    await held[1].answer();
    expect(opened).toBe(true);
    expect(page.result.current.config.setpoint.items_per_second).toBe(2);
    expect(Object.keys(stored('cable')!.numbers!.chests!)).toHaveLength(4);
});

it('says when the build could not be read and reads it again on demand', async () => {
    const page = await open();
    is_holding = true;
    setSpeed(page, 12.5);
    await held[0].fail('The worker stopped.');
    const message = notify.mock.lastCall![0] as MessageInput;
    expect(message).toMatchObject({ severity: 'error', duration_ms: null, action: { label: 'Read again' } });
    expect(message.text).toContain('The worker stopped.');
    expect(layoutOf(page).read).toEqual({ kind: 'failed', message: 'The worker stopped.' });
    expect(stored('cable')?.additions?.entities?.[1]?.crafting_speed).toBe(12.5);

    act(() => message.action!.onClick());
    expect(dismiss).toHaveBeenCalled();
    await held[1].answer();
    expect(layoutOf(page).read?.kind).toBe('read');
    expect(speed(page)).toBe(12.5);
});

it('says so when no answer comes, and still takes a late answer for the same build', async () => {
    const page = await open();
    is_holding = true;
    vi.useFakeTimers();
    setSpeed(page, 12.5);
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(layoutOf(page).read?.kind).toBe('failed');
    expect(notify).toHaveBeenCalledOnce();
    await held[0].answer();
    expect(speed(page)).toBe(12.5);
    expect(layoutOf(page).read?.kind).toBe('read');
});

it('keeps and backs up a build that the engine refuses', async () => {
    const page = await open({ cable: { ...saved_build, additions: { entities: { 999: { crafting_speed: 2 } } } } });
    expect(page.result.current.layout).toBeNull();
    expect(page.result.current.load_notice).not.toBeNull();
    expect(JSON.parse(localStorage.getItem(backupKey('cable'))!)).toMatchObject({ format: 3, additions: { entities: { 999: { crafting_speed: 2 } } } });
});

it('changes the build and not its rows alone', async () => {
    const page = await open();
    const { build } = layoutOf(page);
    act(() => page.result.current.patchMachine(1, { crafting_speed: 3 } as never));
    act(() => page.result.current.updateSetpoint('items_per_second' as never, 5 as never));
    expect(layoutOf(page).build).toBe(build);
    expect(page.result.current.config.setpoint.items_per_second).toBe(4);
    act(() => page.result.current.updateOverrides('search_for_fewer_wake_ups', true));
    await settle();
    expect(layoutOf(page)).toMatchObject({ can_undo: true, build: { advanced: { search_for_fewer_wake_ups: true } } });
    expect(page.result.current.engine_config.overrides).toEqual({ search_for_fewer_wake_ups: true });
});
