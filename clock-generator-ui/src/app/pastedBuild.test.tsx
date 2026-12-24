// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Config } from 'clock-generator/browser';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { MessageProvider } from '@/components/Messages';
import { entityNumbers, pastedUnits, SAMPLE_BLUEPRINT } from '@/test/pastedBuild';
import { startWorker } from '@/test/simulationWorker';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import type { EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';

// These tests mount the full page on the real worker and can check a build on a shared CI runner.
vi.setConfig({ testTimeout: 20_000 });

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
vi.mock('@/worker/coreClient', () => ({ generationCore: async () => ({ module: 'test' }) }));
vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        const response = await worker({ type: 'query', requestId: 1, query: structuredClone(query) });
        if (response.type !== 'answer') throw new Error((response as { message: string }).message);
        return response.answer;
    },
    createSimulationWorker: () => {
        const port = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                const answer = message.type === 'initialize' ? Promise.resolve<WorkerResponse>({ type: 'initialized' }) : worker(message);
                void answer.then(data => port.onmessage?.({ data }));
            },
        };
        return port;
    },
    loadFactorioData: async () => '{}',
}));

beforeAll(async () => {
    const start = await startWorker([]);
    vi.unstubAllGlobals();
    // one request at a time, so that each is given its own answer
    let last: Promise<unknown> = Promise.resolve();
    worker = request => {
        const answer = last.then(() => start(request));
        last = answer.catch(() => {});
        return answer;
    };
});

let blobs: Blob[];
beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    blobs = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:saved'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    localStorage.clear();
    sessionStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const click = (element: Element) => act(async () => { fireEvent.click(element); });
const header = () => within(document.querySelector('header')!);
const choose = async (menu: string | RegExp, entry: string) => {
    await click(header().getByLabelText(menu));
    await click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText(entry));
};
const activeKey = () => buildKey(sessionStorage.getItem(TAB_BUILD_KEY)!);
const stored = () => JSON.parse(localStorage.getItem(activeKey()) ?? '{}') as Config;
/** The build as the browser holds it, once `ready` */
async function storedOnce(ready: (build: Config) => void) {
    await waitFor(() => ready(stored()), { timeout: 5000 });
    return stored();
}

async function openPage() {
    render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
}
async function openFile(config: object) {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => { fireEvent.change(input, { target: { files: [new File([JSON.stringify({ format: 2, ...config })], 'build.json')] } }); });
    return storedOnce(build => expect(build.machines).toHaveLength((config as Config).machines.length));
}
async function savedFile() {
    await choose('More options', 'Save configuration file');
    await waitFor(() => expect(blobs).toHaveLength(1));
    return JSON.parse(await blobs[0].text()) as Config;
}

it.each(['car', 'buffer-chest'] as const)('keeps the pasted blueprint through a file, a reload, a duplicate and the saved file (%s)', async chest => {
    const pasted = { ...pastedUnits(chest), pasted_build: { blueprint: SAMPLE_BLUEPRINT, changed: true as const } };
    const kept = (build: Config) => {
        expect(build.pasted_build).toEqual(pasted.pasted_build);
        expect(entityNumbers(build)).toEqual(entityNumbers(pasted));
    };
    await openPage();
    kept(await openFile(pasted));

    cleanup();
    await openPage();
    await waitFor(() => expect(document.body.textContent).toContain('Chests (4)'), { timeout: 5000 });
    const original = activeKey();
    await choose(/^Build: /, 'Duplicate build');
    expect(activeKey()).not.toBe(original);
    kept(await storedOnce(kept));
    kept(JSON.parse(localStorage.getItem(original)!) as Config);

    const file = await savedFile();
    kept(file);
    expect(file).toHaveProperty('format', 2);
});

it.each(['car', 'cargo-wagon', 'buffer-chest'] as const)('converts the repeated copies after a check: each kept row keeps its own number (%s)', async chest => {
    await openPage();
    await openFile(pastedUnits(chest));
    await choose('More options', 'Check only');
    await click(await screen.findByRole('button', { name: 'Use 1 machine × 4 copies' }, { timeout: 10_000 }));
    const converted = await storedOnce(build => expect(build.machines).toHaveLength(1));
    expect(converted.setpoint.copies).toBe(4);
    expect(entityNumbers(converted)).toEqual({ machines: [101], inserters: [201, 301], belts: [7], chests: [401], drills: [] });
    expect(converted.pasted_build).toEqual({ blueprint: SAMPLE_BLUEPRINT });
});

it('opens a saved draft with a damaged blueprint and wrong numbers without them, and says nothing', async () => {
    const build = pastedUnits();
    const draft = { format: 2, ...build, setpoint: { ...build.setpoint, item: null },
        machines: build.machines.map((machine, index) => index === 0 ? { ...machine, entity_number: -1 } : machine),
        pasted_build: { blueprint: SAMPLE_BLUEPRINT.slice(0, 200) } };
    localStorage.setItem(buildKey('default'), JSON.stringify(draft));
    await openPage();
    const opened = await storedOnce(saved => expect(saved).not.toHaveProperty('pasted_build'));
    expect(opened.setpoint.item).toBeNull();
    expect(entityNumbers(opened)).toEqual({ ...entityNumbers(build), machines: [undefined, 102, 103, 104] });
    expect(document.body.textContent).not.toMatch(/blueprint (?:cannot|could not)|pasted_build|invalid/i);
});
