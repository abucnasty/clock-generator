// @vitest-environment happy-dom
import { act, fireEvent, isInaccessible, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { belt, build, infinityChest, inserter, machine } from './test/fixtures';
import './test/mockBuildPanels';
import { AUTOMATION_240, viewsOf } from './test/checkedLanesFixtures';
import { LEGACY_BUILD_KEY } from './utils/buildLibrary';
import { serializeConfig } from './hooks/usePersistedConfigForm';
import { MessageProvider } from './components/Messages';
import type { ClockAlternativeView, WorkerRequest, WorkerResponse } from './worker/types';
import App from './App';

vi.mock('./components/InsertersForm', () => ({ InsertersForm: () => null }));

/** The plan of the check the worker passes */
const VALIDATION = { output_swings_per_cycle: 2, cycle_ticks: 60, used_lcm: 1, window_cycle_ticks: 60, transfer_plan: { entities: [], computed_lcm: 1 } };

/** The clock the worker's plan gives */
const planned = vi.hoisted(() => ({ view: undefined as unknown }));

// The page with no engine: a saved build is read as it is, the lookups know one recipe, and the worker passes every check and
// plans the one clock of `planned`, with no task
vi.mock('./worker/coreClient', () => ({ generationCore: () => Promise.resolve({ module: 'test' }) }));
vi.mock('./worker/engineClient', () => ({
    askEngine: async (query: { kind: string; config?: Record<string, unknown> }) => {
        if (query.kind === 'saved-config') {
            const { format: _format, ...form } = query.config!;
            void _format;
            return { problem: null, form };
        }
        if (query.kind === 'lookups') {
            return { recipeNames: ['iron-gear-wheel'], hiddenRecipes: [], itemNames: ['iron-plate', 'iron-gear-wheel'], resourceNames: [],
                names: { item: {}, recipe: {} }, recipes: new Map([['iron-gear-wheel', { ingredients: ['iron-plate'], results: ['iron-gear-wheel'] }]]),
                craftingMachines: { machines: [], recipeCategories: {} } };
        }
        return new Promise(() => {});
    },
    createSimulationWorker: () => {
        const worker = {
            onmessage: null as null | ((event: { data: WorkerResponse }) => void), onerror: null, terminate() {},
            postMessage(message: WorkerRequest) {
                const send = (data: unknown) => queueMicrotask(() => worker.onmessage?.({ data: data as WorkerResponse }));
                if (message.type === 'initialize') send({ type: 'initialized' });
                if (message.type === 'validate') send({ type: 'validated', requestId: message.requestId, validation: VALIDATION });
                if (message.type === 'plan') {
                    send({ type: 'planned', runId: message.runId, primarySignature: 'primary', context: {}, assumptions: { startDependenceRequested: false }, tasks: [] });
                    send({ type: 'primary-completed', runId: message.runId, primary: { signature: 'primary', alternatives: [planned.view] } });
                }
            },
        };
        return worker;
    },
    loadFactorioData: () => Promise.resolve('{}'),
}));
vi.mock('./utils/resultsStore', () => ({
    openResultsStore: async () => ({ entries: () => [], put: async () => {}, setPick: async () => {} }),
    readShownMarker: () => null, writeShownMarker: () => {},
}));

/** A clock as the worker posts it: with its blueprint, and with no enable windows when `none` */
function clock(none: boolean): ClockAlternativeView {
    const view = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
    // the parts of a posted clock a kept result does not carry, empty
    const history = { total_duration_ticks: 60, entities: [] };
    return { ...view, blueprintString: '0eNoBAAAA', install: { book: false, wiring: [], drills: [], lines: {} }, transferHistory: history, stateTransitionHistory: history,
        clockWindows: none ? {} : { 'inserter:1': [{ start: 0, end: 5 }] },
        ranking: { ...view.ranking, ...(none && { no_enable_windows: true }) } } as unknown as ClockAlternativeView;
}

beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    // a gear wheel from a belt of iron plates into a chest
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({
        machines: [machine(1)], belts: [belt(1)], chests: [infinityChest(1)],
        inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }), inserter(2)],
    })));
});

/** Opens the page on its saved build and generates; gives once the clock is on screen */
async function generated(view: ClockAlternativeView) {
    planned.view = view;
    const page = render(<MessageProvider><App /></MessageProvider>);
    await act(async () => {});
    const header = within(page.container.querySelector('header')!);
    await act(async () => { fireEvent.click(header.getByText('Generate', { selector: 'button' })); });
    expect(page.container.querySelector('[data-clock-header] [data-clock-name]')).not.toBeNull();
}

const installGuide = () => screen.queryByRole('button', { name: 'Install guide' });
const copyAction = () => Array.from(document.querySelectorAll('button, [role="button"]'))
    .filter(button => /^Copy/.test(button.textContent ?? '') && !isInaccessible(button));

describe('the page\'s blueprint of a selected clock with no enable windows', () => {
    it('is not offered: no Install guide, no Copy', async () => {
        await generated(clock(true));
        expect({ installGuide: installGuide() !== null, copy: copyAction().length > 0 }).toEqual({ installGuide: false, copy: false });
    });

    // control
    it('is offered for a clock with enable windows', async () => {
        await generated(clock(false));
        expect({ installGuide: installGuide() !== null, copy: copyAction().length > 0 }).toEqual({ installGuide: true, copy: true });
    });
});

describe('the page footer', () => {
    it.each(['Paste', 'Configure', 'Results'])('offers changelog, credits and support on %s', async (stage) => {
        if (stage === 'Results') {
            await generated(clock(false));
        } else {
            if (stage === 'Paste') localStorage.clear();
            render(<MessageProvider><App /></MessageProvider>);
            await act(async () => {});
            expect(screen.queryByRole('region', { name: 'Make a clock for your build' }) !== null).toBe(stage === 'Paste');
        }
        const footer = within(screen.getByRole('contentinfo'));
        const changelog = footer.getByRole('button', { name: `v${__APP_VERSION__} · Changelog` });
        expect(footer.getByText(/Created by/).textContent).toBe('Created by abucnasty');
        expect(footer.getByRole('link', { name: 'abucnasty' }).getAttribute('href')).toBe('https://www.youtube.com/@abucnasty');
        expect(footer.getByRole('link', { name: 'Support me on Ko-fi' }).getAttribute('href')).toBe('https://ko-fi.com/J6D4284EZ5');
        fireEvent.click(changelog);
        expect(await screen.findByRole('dialog', { name: 'Changelog' })).toBeTruthy();
    });
});

describe('the blank build introduction', () => {
    it.each(['Build by hand', 'Hide this introduction'])('reveals Build check when choosing %s', async (action) => {
        localStorage.clear();
        const { container } = render(<MessageProvider><App /></MessageProvider>);
        await act(async () => {});
        const intro = screen.getByRole('region', { name: 'Make a clock for your build' });
        expect({
            buildCheck: container.querySelector('#build-validation') !== null,
            startNote: container.querySelector('#workflow-block-reason') !== null,
        }).toEqual({ buildCheck: false, startNote: false });
        fireEvent.click(within(intro).getByRole('button', { name: action }));
        expect(container.querySelector('#intro-card')).toBeNull();
        expect(container.querySelector('#build-validation')).toBe(screen.getByRole('region', { name: 'Build check' }));
        expect(container.querySelector('#workflow-block-reason')).not.toBeNull();
    });
});
