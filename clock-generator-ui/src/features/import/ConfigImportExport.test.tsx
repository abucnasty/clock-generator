// @vitest-environment happy-dom
import { itemRef as fixtureItem, configFormatProblem, researchTemplateOf } from "clock-generator/light";
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import { page_local } from '@/hooks/browserStorage';
import { core_assets } from '@/test/coreWasm';
import { show } from '@/test/fixtures';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigImportExport } from './ConfigImportExport';
import type { BuildEntryHandle } from './configImportExportHelpers';
import { PasteFromFactorioDialog } from './PasteFromFactorioDialog';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { parseConfigFromJson, withConfigFormat } from 'clock-generator/browser';
import { BLUEPRINT_COPY_STEPS } from '@/utils/blueprintPaste';
import { PASTE_PROMPTS } from '@/utils/wayIn';
import ironFluidChain from 'clock-generator/test-data/import/fluid-rate/iron.json';
import copperFluidChain from 'clock-generator/test-data/import/fluid-rate/copper.json';
import { fluidRateHandConfig } from 'clock-generator/test-data';
import { MessageActionsContext } from '@/hooks/useMessages';

const validate = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useDisplayPreferences', () => ({ useDisplayPreferences: () => ({ scheme: 'dark', setScheme: vi.fn() }) }));
vi.mock('@/worker/engineClient', () => ({ askEngine: (request: EngineQuery) => validate(request) }));

type Props = Parameters<typeof ConfigImportExport>[0];
let props: Props, entry: { current: BuildEntryHandle | null };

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
function resetBuildEntry() {
    // Happy DOM follows the mocked download links to blob URLs.
    if (window.location.href !== test_page) {
        (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(test_page);
    }
    vi.clearAllMocks(); entry = { current: null };
    validate.mockResolvedValue({ setpoint: { item: fixtureItem('iron-gear-wheel'), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] });
    props = { ref: entry, profile_storage: page_local, config: null, onOpenIncoming: vi.fn(() => true), onReset: vi.fn(), onBuildReplaced: vi.fn(), onUndoable: vi.fn(), onShowIntro: vi.fn(),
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

describe('the Paste from Factorio guide', () => {
    it('says how to copy a blueprint, and leads to no mod', () => {
        show(<PasteFromFactorioDialog prompt={null} prompt_id={0} onSubmit={vi.fn()} onClose={vi.fn()} />);
        const dialog = screen.getByRole('dialog');
        const text = dialog.textContent ?? '';
        for (const step of BLUEPRINT_COPY_STEPS) expect(text).toContain(step);
        expect(text).not.toContain('Sidecar');
        // case-sensitive: the copy step "click Export to string" stays
        expect(text).not.toContain('export');
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('sends a blueprint pasted into its box at once', async () => {
        const onSubmit = vi.fn();
        const { user } = show(<PasteFromFactorioDialog prompt={null} prompt_id={0} onSubmit={onSubmit} onClose={vi.fn()} />);
        await user.click(screen.getByRole('textbox'));
        await user.paste('0eNqblueprint');
        expect(onSubmit).toHaveBeenCalledWith('0eNqblueprint');
    });
});

// ---------------------------------------------------------------- a pasted blueprint

describe('a pasted blueprint', () => {
    const pastePrompt = () => screen.findByRole('dialog', { name: 'Paste from Factorio' });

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
    const layout = JSON.stringify(emptyLayoutForm({ profile: 'No research', template: 'no-research', bonuses: researchTemplateOf('no-research')!.bonuses })._layout!.build);
    validate.mockImplementation(async (query: { build: object }) => ({ kind: 'read', status: 'incomplete', build: { ...query.build, machines: [], inserters: [], belts: [], chests: [], drills: [] } }));
    const second = new File([layout], 'second.json');
    await act(async () => { fireEvent.change(input, { target: { files: [second] } }); });
    expect(props.onOpenIncoming).toHaveBeenCalledOnce();
    await act(async () => finish(layout));
    expect(props.onOpenIncoming).toHaveBeenCalledOnce();
});

describe('a configuration of another format', () => {
    const old = { setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 }, machines: [] };
    it.each(['old', 'newer'] as const)('opened as a file (%s), says so in place of the build, with Paste a blueprint', async problem => {
        const { container } = render(<ConfigImportExport {...props} />);
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
        fireEvent.change(input, { target: { files: [new File([JSON.stringify(problem === 'old' ? old : { format: 4, ...old })], 'build.json')] } });
        const dialog = await screen.findByRole('dialog', { name: problem === 'old' ? 'This build is no longer supported' : 'This build was made by a newer version of the site' });
        expect(within(dialog).getByRole('button', { name: 'Paste a blueprint' })).toBeDefined();
        expect(props.onOpenIncoming).not.toHaveBeenCalled();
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

    it('pasted, tells the user to open the file when it is a build of the Layout view', async () => {
        Render();
        await pasteText(JSON.stringify({ ...old, format: '3.0' }));
        expect(await screen.findByText(PASTE_PROMPTS['build-file'].text)).toBeDefined();
        expect(screen.queryByRole('dialog', { name: 'This build is no longer supported' })).toBeNull();
    });
});

describe('a build made before the Layout view', () => {
    const before_layout = 'It was made before the Layout view. Copy the build as a blueprint in Factorio and paste it here.';
    const whole = { format: 2, setpoint: { item: fixtureItem('iron-plate'), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] };
    const texts = [['whole', whole], ['damaged', { format: 2, machines: 7 }], ['with a setting of its own time', { ...whole, overrides: { lcm: 3 } }]] as const;

    it.each(texts)('opened as a file (%s), is refused for its format without asking the engine', async (_name, value) => {
        const { container } = Render();
        fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File([JSON.stringify(value)], 'build.json')] } });
        expect((await screen.findByRole('dialog', { name: 'This build is no longer supported' })).textContent).toContain(before_layout);
        expect(validate).not.toHaveBeenCalled();
        expect(props.onOpenIncoming).not.toHaveBeenCalled();
    });

    it.each(texts)('pasted as text (%s), is refused the same way', async (_name, value) => {
        Render();
        await pasteText(JSON.stringify(value));
        expect((await screen.findByRole('dialog', { name: 'This build is no longer supported' })).textContent).toContain(before_layout);
        expect(screen.queryByText(PASTE_PROMPTS['build-file'].text)).toBeNull();
        expect(validate).not.toHaveBeenCalled();
    });
});
