// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { itemRef, placeEntities, setEntityAdditions } from 'clock-generator/light';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild, LayoutBuildOutcome } from 'clock-generator/browser';
import { useConfigForm } from '@/features/configuration';
import { cableLayout, recordIn, withRecord } from '@/test/layoutBuild';
import { backupKey, buildKey, LIBRARY_KEY, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { MessageInput } from '@/utils/messages';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { configToFormData } from '@/utils/configForm/configMapping';
import { emptyLayoutForm, rowsWaitOf } from '@/utils/configForm/layoutForm';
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
const numberedChests = ({ entities }: LayoutBuild) => entities.filter(({ kind, number }) => kind === 'chest' && number !== undefined).length;
const speed = (page: Page) => page.result.current.config.machines[0].crafting_speed;

it('keeps every part of a build saved as its entities through an edit, a reload, a switch and a copy, also while a read still runs', async () => {
    const page = await open({ cable: saved_build, other: cableBuild(2) });
    expect(page.result.current.config).toMatchObject({ setpoint: { item: itemRef('copper-cable'), items_per_second: 4 }, machines: [{ id: 1 }] });
    expect(page.result.current.config.inserters).toHaveLength(4);
    expect(stored('cable')).toEqual(saved_build);

    is_holding = true;
    setSpeed(page, 12.5);
    // saved before the worker answers
    const edited = withRecord(saved_build, 1, { overrides: { ...recordIn(saved_build, 1).overrides, crafting_speed: 12.5 } });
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

it('takes edits back and does them again with all that is stated, and counts no read as a step', async () => {
    const page = await open();
    const rows = page.result.current.config.chests.map(row => row._uuid);
    setSpeed(page, 12.5);
    await settle();
    place(page, 3);
    await settle();
    // the read gave the new chest its number, which is stored with the build
    const placed = layoutOf(page).build;
    expect(numberedChests(placed)).toBe(4);
    expect(page.result.current.config.chests.map(row => row._uuid)).toEqual(rows);

    act(() => layoutOf(page).undo());
    await settle();
    expect(numberedChests(stored('cable')!)).toBe(3);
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
    await settle();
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
    expect(numberedChests(layoutOf(page).build)).toBe(4);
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
    expect(numberedChests(stored('cable')!)).toBe(4);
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
    expect(recordIn(stored('cable'), 1).overrides).toMatchObject({ crafting_speed: 12.5 });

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
    const page = await open({ cable: { ...saved_build, section: { entities: [999] } } });
    expect(page.result.current.layout?.build.entities).toEqual([]);
    expect(page.result.current.load_notice).not.toBeNull();
    expect(JSON.parse(localStorage.getItem(backupKey('cable'))!)).toEqual({ ...saved_build, section: { entities: [999] } });
});

it('changes the build and not its rows alone', async () => {
    const page = await open();
    const { build } = layoutOf(page);
    act(() => page.result.current.patchMachine(1, { crafting_speed: 3 } as never));
    expect(layoutOf(page).build).toBe(build);
    expect(speed(page)).not.toBe(3);
    act(() => page.result.current.updateOverrides('search_for_fewer_wake_ups', true));
    await settle();
    expect(layoutOf(page)).toMatchObject({ can_undo: true, build: { advanced: { search_for_fewer_wake_ups: true } } });
    expect(page.result.current.engine_config.overrides).toEqual({ search_for_fewer_wake_ups: true });
});

/** Another tab saves the build, or deletes it with null */
function otherTab(id: string, build: LayoutBuild | null) {
    const text = build === null ? null : JSON.stringify(build);
    if (text === null) localStorage.removeItem(buildKey(id));
    else localStorage.setItem(buildKey(id), text);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: buildKey(id), newValue: text, storageArea: localStorage })); });
}
/** As a paste is saved before its first read, so each read has numbers to add */
const unnumbered = (items_per_second?: number): LayoutBuild => { const build = cableBuild(items_per_second); return { ...build, entities: build.entities.map(({ number: _number, ...record }) => { void _number; return record as LayoutBuild['entities'][number]; }) }; };

it.each([['saved', cableBuild(7)], ['deleted', null]])('does not write a read over the build that another tab %s meanwhile, but does write the next edit', async (_what, other) => {
    const page = await open();
    is_holding = true;
    place(page, 3);
    otherTab('cable', other);
    await held[0].answer();
    expect(layoutOf(page).read?.kind).toBe('read');
    expect(stored('cable')).toEqual(other);
    if (other !== null) expect(page.result.current.library.conflict.status).toBe('raised');
    setSpeed(page, 12.5);
    expect(stored('cable')).toEqual(layoutOf(page).build);
});

it('does not write its first read over what another tab saved while the page started', async () => {
    is_holding = true;
    const page = await open({ cable: unnumbered() });
    otherTab('cable', cableBuild(7));
    await held[0].answer();
    expect(page.result.current.is_loaded).toBe(true);
    expect(stored('cable')).toEqual(cableBuild(7));
    expect(page.result.current.library.conflict.status).toBe('raised');
});

it('takes the record of an entity that the game data has only now as no change by the user', async () => {
    const { recipe, prototype, position, number } = recordIn(saved_build, 1);
    const older = { ...saved_build, entities: saved_build.entities.map(record => record.entity_number === 1 ? { kind: 'other', entity_number: 1, prototype, position, number, blueprint_rest: { recipe } } : record) } as LayoutBuild;
    const page = await open({ cable: older });
    expect(recordIn(layoutOf(page).build, 1)).toEqual({ kind: 'machine', entity_number: 1, prototype, position, number, recipe });
    expect(layoutOf(page).can_undo).toBe(false);
    page.unmount();

    is_holding = true;
    const again = await open({ cable: older });
    otherTab('cable', cableBuild(7));
    await held[0].answer();
    expect(recordIn(layoutOf(again).build, 1)).toMatchObject({ kind: 'machine' });
    expect(stored('cable')).toEqual(cableBuild(7));
});

it.each([['saved', cableBuild(7)], ['deleted', null]])('opens no earlier version of a build that another tab %s while it was read', async (_what, other) => {
    const page = await open({ cable: saved_build, other: unnumbered(2) });
    is_holding = true;
    let opened: boolean | undefined;
    act(() => { void page.result.current.library.openBuild('other').then(done => { opened = done; }); });
    otherTab('other', other);
    await held[0].answer();
    if (other !== null) await held[1].answer();
    expect(opened).toBe(other !== null);
    expect(page.result.current.config.setpoint.items_per_second).toBe(other === null ? 4 : 7);
    expect(stored('other')).toEqual(other);
});

it.each([{}, { setpoint: null }, { setpoint: { item: 5, items_per_second: 'x', copies: 1 } }, { setpoint: cableBuild().setpoint, advanced: 1 }])(
    'starts and backs up a saved build with entities and wrong or missing parts: %j', async parts => {
        const broken = { format: '3.0', entities: [], ...parts };
        const page = await open({ cable: broken });
        expect(page.result.current.is_loaded).toBe(true);
        expect(page.result.current.layout?.build.entities).toEqual([]);
        expect(JSON.parse(localStorage.getItem(backupKey('cable'))!)).toEqual(broken);
    });

/** The other format: the rows of the cable build */
const rowsText = (items_per_second: number) => {
    const read = engine.readLayoutBuild(cableBuild(items_per_second), factorio_data);
    if (read.kind !== 'read' || read.status !== 'ready') throw new Error('no rows');
    return serializeConfig(configToFormData(read.config));
};
/** Holds each check of a build saved as its rows; gives what answers the first one */
function holdRowChecks() {
    const checks: (() => Promise<void>)[] = [];
    const reads = ask.getMockImplementation()!;
    ask.mockImplementation((query: { kind: string; config?: { format?: number } }) => {
        if (query.kind !== 'saved-config') return reads(query);
        const { format: _format, ...form } = query.config!;
        void _format;
        return new Promise(resolve => checks.push(async () => { resolve({ problem: null, form }); await settle(); }));
    });
    return checks;
}

it.each([['saved', cableBuild(7)], ['deleted', null]])('writes no late check of a build saved as its rows over the build that another tab %s', async (_what, other) => {
    const checks = holdRowChecks();
    const page = await open({ cable: JSON.parse(rowsText(2)) as unknown });
    otherTab('cable', other);
    await checks[0]();
    expect(page.result.current.is_loaded).toBe(true);
    expect(stored('cable')).toEqual(other);
    if (other !== null) expect(page.result.current.library.conflict.status).toBe('raised');
});

it('opens the newer build when another tab saved it as its blueprint during the check of its rows', async () => {
    const checks = holdRowChecks();
    const page = await open({ cable: saved_build, other: JSON.parse(rowsText(2)) as unknown });
    let opened: boolean | undefined;
    act(() => { void page.result.current.library.openBuild('other').then(done => { opened = done; }); });
    otherTab('other', cableBuild(7));
    await checks[0]();
    expect(opened).toBe(true);
    expect(layoutOf(page).build).toEqual(cableBuild(7));
    expect(stored('other')).toEqual(cableBuild(7));
});

it('does not put the defaults for a refused build over the one that another tab saved meanwhile', async () => {
    is_holding = true;
    const page = await open({ cable: { format: '3.0', entities: [] } });
    otherTab('cable', cableBuild(7));
    await held[0].answer();
    expect(page.result.current.is_loaded).toBe(true);
    expect(stored('cable')).toEqual(cableBuild(7));
    expect(page.result.current.library.conflict.status).toBe('raised');
});

it('does not bring back a build that another tab deleted after an edit of it could not be saved', async () => {
    const page = await open();
    is_holding = true;
    const full = vi.spyOn(page_builds, 'saveBuild').mockReturnValueOnce('failed');
    place(page, 3);
    full.mockRestore();
    otherTab('cable', null);
    await held[0].answer();
    expect(layoutOf(page).read?.kind).toBe('read');
    expect(stored('cable')).toBeNull();
    setSpeed(page, 12.5);
    expect(stored('cable')).toEqual(layoutOf(page).build);
    await held[1].answer();
});

it('keeps the setpoint in the build, one step for all that is typed in one field, and what is half typed through a read', async () => {
    const page = await open();
    const rate = (value: number, joins?: string) => act(() => page.result.current.updateSetpoint('items_per_second', value, joins));
    rate(1, 'rate');
    rate(12, 'rate');
    expect(layoutOf(page).build.setpoint.items_per_second).toBe(12);
    await settle();
    expect(stored('cable')).toMatchObject({ setpoint: { items_per_second: 12 } });
    act(() => layoutOf(page).undo());
    expect(layoutOf(page)).toMatchObject({ can_undo: false, build: { setpoint: { items_per_second: 4 } } });
    await settle();

    // the field is empty: the build keeps its rate, and the read of an earlier edit does not fill the field
    is_holding = true;
    setSpeed(page, 12.5);
    rate(0);
    act(() => page.result.current.updateSetpoint('copies', 0.5));
    await held[0].answer();
    expect(page.result.current.config.setpoint).toMatchObject({ items_per_second: 0, copies: 0.5 });
    expect(speed(page)).toBe(12.5);
    expect(rowsWaitOf(page.result.current.config)).toBe('incomplete');
    expect(layoutOf(page).build.setpoint).toMatchObject({ items_per_second: 4, copies: 1 });
});

it('starts a build with an empty grid, on which a first entity can be placed', async () => {
    const page = await open();
    act(() => page.result.current.replaceConfig(emptyLayoutForm(saved_build.research)));
    expect(layoutOf(page).build.entities).toEqual([]);
    place(page, 3);
    await settle();
    expect(layoutOf(page).build.entities).toHaveLength(1);
    expect(stored('cable')).toMatchObject({ research: saved_build.research, setpoint: { item: null } });
});
