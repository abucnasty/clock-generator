// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { build, machine } from './test/fixtures';
import { LEGACY_BUILD_KEY } from './utils/buildLibrary';
import { serializeConfig } from './hooks/usePersistedConfigForm';
import { MessageProvider } from './components/Messages';
import App from './App';

// The page with no engine: a saved build is read as it is, the lookups know one recipe, the workers start at once, and
// every other question is never answered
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
            onmessage: null as null | ((event: { data: unknown }) => void), onerror: null, terminate() {},
            postMessage(message: { type: string }) { if (message.type === 'initialize') setTimeout(() => worker.onmessage?.({ data: { type: 'initialized' } })); },
        };
        return worker;
    },
    loadFactorioData: () => Promise.resolve('{}'),
}));
vi.mock('./utils/resultsStore', () => ({
    openResultsStore: async () => ({ entries: () => [], put: async () => {}, setPick: async () => {} }),
    readShownMarker: () => null, writeShownMarker: () => {},
}));

beforeEach(() => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    // the least build the Layout view draws: one machine with a position
    localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({ machines: [machine(1, { prototype: 'assembling-machine-3', position: { x: 3.5, y: 0.5 } })] })));
});

/** Machine 1 of every build the page has saved */
const savedMachines = () => Object.keys(localStorage).filter(key => key === LEGACY_BUILD_KEY || key.startsWith('clock-generator-build:'))
    .filter(key => !key.endsWith('.backup'))
    .map(key => (JSON.parse(localStorage.getItem(key)!) as { machines: { id: number; crafting_speed: number }[] }).machines.find(it => it.id === 1));
const savedSpeeds = () => savedMachines().map(it => it?.crafting_speed);

/** Opens the page on its saved build, shows the view, and sets machine 1's crafting speed to 2 in the dialog that choosing it opens */
async function editSpeedFrom(view: 'Layout view' | 'Diagram beta view', choose: (user: ReturnType<typeof userEvent.setup>) => Promise<void>) {
    const page = render(<MessageProvider><App /></MessageProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: view }, { timeout: 5000 }));
    await choose(user);
    const dialog = await screen.findByRole('dialog', { name: 'Machine 1' });
    const speed = within(dialog).getByRole('textbox', { name: 'Crafting Speed' });
    await user.clear(speed);
    await user.type(speed, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Machine 1' })).toBeNull());
    return { user, page };
}

describe('the page\'s Layout view opens the edit dialog with the page\'s changes', () => {
    it('shows a note when a changed machine makes imported fluid connections unusable', async () => {
        const position = { x: 3.5, y: 0.5 };
        const current = build({ machines: [machine(1, { prototype: 'foundry', position })] });
        current.fluid_topology = {
            prototype_version: '2.1.24', prototype_build: 87808, blueprint_version: '2.1.24.0',
            machines: [{ entity_number: 10, machine_id: 1, prototype: 'foundry', recipe: 'casting-iron',
                quality: 'normal', recipe_quality: 'normal', crafting_speed: 1, productivity: 0,
                position, direction: 0, mirror: false, boxes: [] }],
            systems: [], segments: [], connections: [], pumps: [], boundaries: [], diagnostics: [],
        };
        localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(current));
        render(<MessageProvider><App /></MessageProvider>);
        const note = await screen.findByText('Dropped the imported fluid connections and storage because the machines changed.');
        expect(note.closest('[role="alert"]')).not.toBeNull();
    });

    it('saves an edit made from the Layout view to the build, as the same edit from the Diagram does', async () => {
        expect(savedSpeeds()).toEqual([1]);
        const { user, page } = await editSpeedFrom('Layout view', user => user.click(screen.getByRole('button', { name: 'Machine 1' })));
        await waitFor(() => expect(savedSpeeds()).toEqual([2]));
        const fromLayout = savedMachines();
        // the build itself changed: opened again from the Layout view, the dialog shows the new speed
        await user.click(screen.getByRole('button', { name: 'Machine 1' }));
        expect(within(await screen.findByRole('dialog', { name: 'Machine 1' })).getByRole('textbox', { name: 'Crafting Speed' })).toHaveProperty('value', '2');
        page.unmount();

        localStorage.clear();
        sessionStorage.clear();
        localStorage.setItem(LEGACY_BUILD_KEY, serializeConfig(build({ machines: [machine(1, { prototype: 'assembling-machine-3', position: { x: 3.5, y: 0.5 } })] })));
        await editSpeedFrom('Diagram beta view', async () => {
            const node = await waitFor(() => { const found = document.querySelector<HTMLElement>('.react-flow__node[data-id]'); expect(found).not.toBeNull(); return found!; });
            // a click alone: the Diagram's pan handler reads a mouse-down's window, which the test page's events lack
            fireEvent.click(node);
        });
        await waitFor(() => expect(savedSpeeds()).toEqual([2]));
        expect(savedMachines()).toEqual(fromLayout);
    });
});
