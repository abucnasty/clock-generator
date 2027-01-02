// @vitest-environment happy-dom
import { itemRef as fixtureItem, configFormatProblem, Option } from "clock-generator/light";
import { page_local } from '@/hooks/browserStorage';
import { core_assets } from '@/test/coreWasm';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigImportExport } from './ConfigImportExport';
import type { BuildEntryHandle } from './configImportExportHelpers';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { REFUSED_CONFIG_ERRORS, type EngineQuery, type PastedEntities, type WorkerRequest, type WorkerResponse } from '@/worker/types';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { encodeBlueprintFileBrowser, parseConfigFromJson, withConfigFormat } from 'clock-generator/browser';
import { openProfileStore } from '@/utils/researchProfiles';
import { researchChoiceOf } from '@/utils/researchLine';
import { PASTE_PROMPTS } from '@/utils/wayIn';
import ironFluidChain from 'clock-generator/test-data/import/fluid-rate/iron.json';
import copperFluidChain from 'clock-generator/test-data/import/fluid-rate/copper.json';
import { fluidRateHandConfig } from 'clock-generator/test-data';
import { selectedPasteCauses } from '@/utils/pasteBlockers';
import { workerAnswerOf } from '@/test/madeBuild';
import { MessageActionsContext } from '@/hooks/useMessages';

const validate = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useDisplayPreferences', () => ({ useDisplayPreferences: () => ({ scheme: 'dark', setScheme: vi.fn() }) }));
vi.mock('@/worker/engineClient', () => ({ askEngine: (request: EngineQuery) => validate(request) }));

type Props = Parameters<typeof ConfigImportExport>[0];
let props: Props, incoming: PastedEntities, entry: { current: BuildEntryHandle | null };

function Render() {
    const view = render(<ConfigImportExport {...props} />);
    return { user: userEvent.setup(), container: view.container };
}
const test_page = window.location.href;
/** Copies the text in the game and pastes it from the intro card */
async function pasteText(text: string) {
    await navigator.clipboard.writeText(text);
    act(() => entry.current!.pasteFromFactorio());
}
/** An entity of a blueprint, at its position */
const at = (entity_number: number, name: string, x: number, y: number, more: object = {}) => ({ entity_number, name, position: { x, y }, ...more });
/** The text of a blueprint of the entities, as the game copies it */
const blueprintOf = (entities: object[], more: object = {}) =>
    encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities, ...more } } as never);
function resetBuildEntry() {
    // Happy DOM follows the mocked download links to blob URLs.
    if (window.location.href !== test_page) {
        (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(test_page);
    }
    vi.clearAllMocks(); entry = { current: null };
    const current_form = createDefaultConfig();
    current_form.inserters = [{ id: 1, _uuid: 'existing-inserter', source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 0 } }];
    incoming = { machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: 'assembling-machine-1' }],
        drills: [], inserters: [], belts: [], chests: [], guidance: Option.none, suggested_target: Option.none };
    validate.mockResolvedValue(incoming);
    props = { ref: entry, profile_storage: page_local, config: null, current_form, target: current_form.setpoint, onImport: vi.fn(), onApplyPaste: vi.fn(), onReset: vi.fn(), onBuildReplaced: vi.fn(), onUndoable: vi.fn(), onShowIntro: vi.fn(),
        paste_is_next_step: false, build_title: 'Test build' };
}
beforeEach(resetBuildEntry);

it('shows the Research profiles item after Copy configuration when given its prop, and calls it, and no item for a link', async () => {
    const onOpenResearchProfiles = vi.fn();
    props = { ...props, onOpenResearchProfiles };
    const { user } = Render();
    await user.click(screen.getByRole('button', { name: 'More options' }));
    const names = screen.getAllByRole('menuitem').map(item => item.textContent);
    expect(names.indexOf('Research profiles…')).toBe(names.indexOf('Copy build as text') + 1);
    expect(names.filter(name => /link/i.test(name ?? ''))).toEqual([]);
    await user.click(screen.getByRole('menuitem', { name: 'Research profiles…' }));
    expect(onOpenResearchProfiles).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
});

it('copies the exact configuration file text and confirms the copy', async () => {
    const blobs: Blob[] = [];
    class MockURL extends URL {}
    Object.assign(MockURL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return 'blob:saved'; }, revokeObjectURL: vi.fn() });
    vi.stubGlobal('URL', MockURL);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const notify = vi.fn(() => 1);
    props = { ...props, config: { setpoint: { item: fixtureItem('iron-plate'), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] } };
    render(<MessageActionsContext.Provider value={{ notify, dismiss: vi.fn(), announceMessage: vi.fn(), announce: vi.fn() }}>
        <ConfigImportExport {...props} />
    </MessageActionsContext.Provider>);
    try {
        await user.click(screen.getByRole('button', { name: 'More options' }));
        const names = screen.getAllByRole('menuitem').map(item => item.textContent);
        expect(names.indexOf('Copy build as text')).toBe(names.indexOf('Save build file') + 1);
        await user.click(screen.getByRole('menuitem', { name: 'Copy build as text' }));

        expect(writeText).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith({ severity: 'success', text: 'Build copied as text.' });

        await user.click(screen.getByRole('button', { name: 'More options' }));
        await user.click(screen.getByRole('menuitem', { name: 'Save build file' }));
        const saved_text = await blobs[0].text();
        expect(writeText).toHaveBeenCalledWith(saved_text);
    } finally {
        vi.unstubAllGlobals();
        anchorClick.mockRestore();
        writeText.mockRestore();
    }
});

it('shows a plain error when copying the configuration fails', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    const notify = vi.fn(() => 1);
    props = { ...props, config: { setpoint: { item: fixtureItem('iron-plate'), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] } };
    const user = userEvent.setup();
    render(<MessageActionsContext.Provider value={{ notify, dismiss: vi.fn(), announceMessage: vi.fn(), announce: vi.fn() }}>
        <ConfigImportExport {...props} />
    </MessageActionsContext.Provider>);
    try {
        await user.click(screen.getByRole('button', { name: 'More options' }));
        await user.click(screen.getByRole('menuitem', { name: 'Copy build as text' }));
        await act(async () => { await Promise.resolve(); });
        expect(notify).toHaveBeenCalledWith({ severity: 'error', text: 'Could not copy the build. Check your clipboard permissions and try again.' });
    } finally {
        writeText.mockRestore();
    }
});

// ---------------------------------------------------------------- a pasted blueprint

describe('a pasted blueprint', () => {
    it('retains an unknown recipe on a dependent cut and clears it for an independent cut', () => {
        const entities = [
            { entity_number: 11, name: 'foundry', position: { x: 0.5, y: 0.5 }, recipe: 'molten-copper' },
            { entity_number: 21, name: 'foundry', position: { x: 7.5, y: 0.5 }, recipe: 'casting-copper' },
            { entity_number: 31, name: 'assembling-machine-3', position: { x: 20.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
        ];
        const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never);
        const causes = (unit: number) => selectedPasteCauses(workerAnswerOf(text, { selection: [unit] }), null);
        expect(causes(21)).toMatchObject([{ code: 'unknown-recipe', entity_number: 11 }]);
        expect(causes(31)).toEqual([]);
    });

    const pastePrompt = () => screen.findByRole('dialog', { name: 'Paste from Factorio' });

    describe('circuit settings in a paste', () => {
        function beltBlacklist(filter: { name: string; quality?: string; comparator?: string }, mode = 'blacklist', slot = 1) {
            const stock = (name: string) => ({ infinity_settings: { filters: [{ index: 1, name, count: 100, mode: 'at-least' }] } });
            const entities = [
                at(1, 'infinity-chest', 0.5, -1.5, stock('iron-plate')),
                at(2, 'stack-inserter', 0.5, -0.5, { quality: 'legendary', direction: 0 }),
                ...[0, 1, 2].map(x => at(3 + x, 'turbo-transport-belt', x + 0.5, 0.5, { direction: 4 })),
                at(6, 'stack-inserter', 1.5, 1.5, {
                    direction: 0, quality: 'legendary', use_filters: true, filter_mode: mode,
                    filters: [{ index: slot, ...filter }],
                    control_behavior: { circuit_enabled: true, circuit_condition: { first_signal: { type: 'item', name: 'iron-plate' }, comparator: '>', constant: 0 } },
                }),
                at(7, 'assembling-machine-3', 1.5, 3.5, { recipe: 'iron-gear-wheel' }),
                at(8, 'stack-inserter', 1.5, 5.5, { quality: 'legendary', direction: 0 }),
                at(9, 'steel-chest', 1.5, 6.5),
                at(10, 'decider-combinator', 5.5, 1.5),
            ];
            return blueprintOf(entities, { wires: [[6, 1, 10, 1]] });
        }

        it.each(['whitelist', 'blacklist'])('keeps the original unsupported %s rows through worker re-asks', async mode => {
            const send = await answerWithRealWorker();
            const research = researchChoiceOf(openProfileStore(null).find('no-research')!);
            for (const [quality, comparator, code] of [
                ['uncommon', '≥', 'filter-comparator'],
                ['uncommon', '??', 'filter-comparator'],
                ['unknown-quality-in-fixture', '=', 'filter-quality'],
                ['quality-unknown', '=', 'filter-quality'],
            ]) {
                const text = beltBlacklist({ name: 'iron-plate', quality, comparator }, mode, 4);
                const cause = { code, entity_number: 6, index: 4, item: 'iron-plate', quality, comparator, mode };
                for (const setpoint of [undefined, { item: fixtureItem('iron-gear-wheel', 'uncommon'), copies: 2 }]) {
                    const result = await send({ type: 'query', requestId: 57, query: {
                        kind: 'pasted-blueprint', text, inputs: { research, answers: {}, setpoint },
                    } });
                    expect(result).toMatchObject({ type: 'answer', answer: { paste_causes: [cause] } });
                }
            }
        });
    });

    let worker_port: { postMessage: (response: WorkerResponse) => void; onmessage: ((event: { data: WorkerRequest }) => Promise<void>) | null } | undefined;
    let worker_response: WorkerResponse;
    /** Drives the real worker handler at the transport boundary, restoring the browser's self before React sees its answer. */
    async function answerWithRealWorker() {
        const browser_self = globalThis.self;
        if (!worker_port) {
            worker_port = { postMessage: response => { worker_response = response; }, onmessage: null };
            vi.stubGlobal('self', worker_port);
            try { await import('@/worker/simulation.worker'); } finally { vi.stubGlobal('self', browser_self); }
        }
        const send = async (request: WorkerRequest) => {
            vi.stubGlobal('self', worker_port);
            try { await worker_port!.onmessage!({ data: request }); return worker_response; }
            finally { vi.stubGlobal('self', browser_self); }
        };
        expect(await send({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
        validate.mockImplementation(async (query: EngineQuery) => {
            const result = await send({ type: 'query', requestId: 99, query });
            if (result.type !== 'answer') throw new Error(JSON.stringify(result));
            return result.answer;
        });
        return send;
    }

    const pooled_fixtures = [
        ['iron', ironFluidChain],
        ['copper', copperFluidChain],
    ] as const;
    const handFluidConfig = (metal: 'iron' | 'copper', copies = 1) =>
        parseConfigFromJson(JSON.stringify(withConfigFormat(fluidRateHandConfig(metal, copies))));

    it.each(pooled_fixtures)('refuses stale %s topology in Check and Generate', async metal => {
        const send = await answerWithRealWorker();
        const original = handFluidConfig(metal);
        const machines = original.machines.map(machine => machine.id === 2
            ? { ...machine, position: { x: 25, y: 25 } } : machine);
        const config = { ...original, machines };
        const message = 'Paste the build again: its fluid connections no longer match the machines.';
        expect(await send({ type: 'validate', requestId: 110, config })).toMatchObject({
            type: 'validation-failed', message,
            diagnostics: [{ kind: 'field', path: ['fluid_topology'], message }],
        });
        expect(await send({ type: 'plan', runId: 111, config, streamLogs: false })).toMatchObject({ type: 'error', message });
    });

    it('explains how to close an open fluid boundary in the WASM worker', async () => {
        const send = await answerWithRealWorker();
        const original = handFluidConfig('iron');
        const config = { ...original, fluid_topology: {
            ...original.fluid_topology!,
            boundaries: [{ entity_number: 20, kind: 'infinity-pipe' as const, segment: 'segment:20:1' }],
        } };
        const message = 'Close the open pipe end, or include the whole pipe system in the paste.';
        expect(await send({ type: 'validate', requestId: 112, config })).toMatchObject({
            type: 'validation-failed', message,
            diagnostics: [{ kind: 'field', path: ['fluid_topology'], message }],
        });
    });

    it('keeps the empty prompt for a blank text and asks nothing', async () => {
        Render();
        await pasteText('  \n ');
        expect((await pastePrompt()).textContent).toContain(PASTE_PROMPTS.empty.clipboard_text);
        expect(validate).not.toHaveBeenCalled();
    });
});

it('only opens the most recently chosen file, even if the first read finishes last', async () => {
    props.onEntryStart = vi.fn();
    const { container } = Render();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    let finish!: (text: string) => void;
    const first = new File([], 'first.json');
    vi.spyOn(first, 'text').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    fireEvent.change(input, { target: { files: [first] } });
    expect(props.onEntryStart).toHaveBeenCalledOnce();
    const second = new File(['{"format":2,"setpoint":{}}'], 'second.json');
    await act(async () => { fireEvent.change(input, { target: { files: [second] } }); });
    expect(props.onImport).toHaveBeenCalledOnce();
    await act(async () => finish('{"format":2,"setpoint":{}}'));
    expect(props.onImport).toHaveBeenCalledOnce();
    expect(props.onUndoable).toHaveBeenCalledOnce();
});

describe('a configuration of another format', () => {
    const old = { setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 }, machines: [] };
    // the worker refuses it at its door, before any check, with the message its answer carries
    const refusing = (problem: 'old' | 'newer') => validate.mockImplementation(async (request: EngineQuery) => {
        if (request.kind === 'config-file') throw new Error(REFUSED_CONFIG_ERRORS[problem]);
        return incoming;
    });

    it.each(['old', 'newer'] as const)('opened as a file (%s), says so in place of the build, with Paste a blueprint', async problem => {
        refusing(problem);
        const { container } = render(<ConfigImportExport {...props} />);
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
        fireEvent.change(input, { target: { files: [new File([JSON.stringify(old)], 'build.json')] } });
        const dialog = await screen.findByRole('dialog', { name: problem === 'old' ? 'This build is no longer supported' : 'This build was made by a newer version of the site' });
        expect(within(dialog).getByRole('button', { name: 'Paste a blueprint' })).toBeDefined();
        expect(props.onImport).not.toHaveBeenCalled();
        expect(props.onBuildReplaced).not.toHaveBeenCalled();
    });

    it('pasted, is refused for its format without asking the engine', async () => {
        Render();
        await pasteText(JSON.stringify(old));
        expect(await screen.findByRole('dialog', { name: 'This build is no longer supported' })).toBeDefined();
        expect(validate).not.toHaveBeenCalled();
    });

    it('is what Save build file writes: the format first, and the file opens again', async () => {
        const blobs: Blob[] = [];
        vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL: (blob: Blob) => { blobs.push(blob); return 'blob:saved'; }, revokeObjectURL: vi.fn() }));
        try {
            const build = { setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] };
            props = { ...props, config: build as never };
            const { user } = Render();
            await user.click(screen.getByRole('button', { name: 'More options' }));
            await user.click(screen.getByRole('menuitem', { name: 'Save build file' }));
            expect(blobs).toHaveLength(1);
            const saved = JSON.parse(await blobs[0].text()) as Record<string, unknown>;
            expect(Object.keys(saved)[0]).toBe('format');
            expect(saved.format).toBe(2);
            expect(configFormatProblem(saved)).toBeNull();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('pasted with this format, is a build file to open, as before', async () => {
        Render();
        await pasteText(JSON.stringify({ format: 2, ...old }));
        expect(await screen.findByText(PASTE_PROMPTS['build-file'].text)).toBeDefined();
        expect(screen.queryByRole('dialog', { name: 'This build is no longer supported' })).toBeNull();
    });

    it.each([['lcm', 3, 'LCM Override'], ['ignored_lcm_ingredients', [{ name: 'coal', quality: 'normal' }], 'Exclude from LCM']] as const)(
        'pasted with this format and the retired overrides.%s, names the setting, not the Open instruction', async (key, value, name) => {
            Render();
            await pasteText(JSON.stringify({ format: 2, ...old, overrides: { [key]: value } }));
            expect(await screen.findByText(new RegExp(`This build uses the ${name} setting, which this version removed\\. Remove it from the file to load the build\\.`))).toBeDefined();
            expect(screen.queryByText(PASTE_PROMPTS['build-file'].text)).toBeNull();
        });
});
