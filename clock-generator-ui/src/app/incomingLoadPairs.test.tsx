// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { useCallback, useLayoutEffect, useRef } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import logisticScaffold from 'clock-generator/resources/config-samples/science/logistic/logistic-240.scaffold?raw';
import { MessageProvider, MessageSlot } from '@/components/Messages';
import { DisplayPreferencesProvider } from '@/hooks/useDisplayPreferences';
import { useConfigForm } from '@/features/configuration';
import { ConfigImportExport, type BuildEntryHandle } from '@/features/import';
import { page_local } from '@/hooks/browserStorage';
import { useIncomingBuildLoad } from '@/hooks/useIncomingBuildLoad';
import { core_assets } from '@/test/coreWasm';
import { cableLayout, seedLayoutBuilds } from '@/test/layoutBuild';
import { backupKey, buildKey, LOAD_OTHER_TAB_LABEL } from '@/utils/buildLibrary';
import { configToFormData } from '@/utils/configForm/configMapping';
import { isBlankBuild } from '@/utils/introCard';
import { emptyLayoutForm, rowsWaitOf } from '@/utils/configForm/layoutForm';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from '@/worker/types';
import { page_builds } from './pageBuilds';
import { startingResearch } from './startingResearch';
import { useBuildEntryWiring } from './useBuildEntryWiring';

vi.setConfig({ testTimeout: 30_000 });

const { build: cableBuild, text: cable_text, inputs: cable_inputs } = cableLayout(engine);
const logistic_text = logisticScaffold.trim();

type Deferred<T = void> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };
function deferred<T = void>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

// Distinct rates so every Layout build action has an unambiguous identity and cached read.
const RATE_START = 10;
const RATE_NEXT = 11;
const RATE_OTHER_A = 12;
const RATE_OTHER_B = 13;
const RATE_OTHER_TAB = 15;
const RATE_FILE_0 = 20;
const RATE_FILE_1 = 21;
const RATE_EXAMPLE_0 = 5;
const RATE_EXAMPLE_1 = 7;
const SAVED_RATES = new Set([RATE_NEXT, RATE_OTHER_A, RATE_OTHER_B, RATE_OTHER_TAB]);

let cached_pastes: Map<string, EngineAnswers['layout-paste']>;
let cached_layout_reads: Map<number, EngineAnswers['layout-read']>;
let queryGate: ((query: EngineQuery) => Promise<void> | void) | undefined;
let layoutReadReply: ((query: Extract<EngineQuery, { kind: 'layout-read' }>) => EngineAnswers['layout-read'] | undefined) | undefined;

vi.mock('@/worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (queryGate) await queryGate(query);
        if (query.kind === 'layout-paste') {
            const hit = cached_pastes.get(query.text);
            if (!hit) throw new Error(`Unexpected blueprint text in test: ${query.text.slice(0, 20)}`);
            return structuredClone(hit);
        }
        if (query.kind === 'layout-read') {
            const custom = layoutReadReply?.(query);
            if (custom !== undefined) return custom;
            const build_obj = query.build as { setpoint?: { items_per_second?: unknown } };
            const rate = build_obj.setpoint?.items_per_second;
            const hit = typeof rate === 'number' ? cached_layout_reads.get(rate) : undefined;
            if (!hit) throw new Error(`Unexpected layout rate in test: ${String(rate)}`);
            return structuredClone(hit);
        }
        return new Promise(() => {});
    },
}));

const ACTIONS = ['paste', 'file', 'example', 'open-saved', 'delete-build', 'load-other-tab'] as const;
type ActionKind = (typeof ACTIONS)[number];
const ORDERS = ['first-first', 'second-first'] as const;
type AnswerOrder = (typeof ORDERS)[number];

interface PairCase {
    first: ActionKind;
    second: ActionKind;
    order: AnswerOrder;
    impossible_reason?: string;
}

const ALL_PAIRS: readonly PairCase[] = ACTIONS.flatMap(first =>
    ACTIONS.flatMap(second =>
        ORDERS.map(order => ({
            first,
            second,
            order,
            ...(first === 'load-other-tab' && second === 'load-other-tab' && {
                impossible_reason: 'Pressing "Load other tab\'s version" dismisses the conflict banner and ends the conflict episode, so a second press cannot happen without another tab saving again.',
            }),
        })),
    ),
);

const EXAMPLE_MANIFEST = [
    {
        id: 'grenade',
        file: 'grenade.json',
        item: itemRef('grenade'),
        items_per_second: 10,
        copies: 1,
        machines: 1,
        inserters: 2,
        belts: 1,
        chests: 1,
        layout: { file: `layout-${RATE_EXAMPLE_0}.json`, copies: 1, machines: 1, inserters: 2, belts: 2, chests: 0 },
    },
    {
        id: 'plastic-bar',
        file: 'plastic-bar.json',
        item: itemRef('plastic-bar'),
        items_per_second: 10,
        copies: 1,
        machines: 1,
        inserters: 2,
        belts: 1,
        chests: 1,
        layout: { file: `layout-${RATE_EXAMPLE_1}.json`, copies: 1, machines: 1, inserters: 2, belts: 2, chests: 0 },
    },
];

interface HarnessHandle {
    currentId: () => string;
    currentItem: () => string | null;
    currentRate: () => number | null;
    isLayout: () => boolean;
    isGenerateDisabled: () => boolean;
    tryGenerate: () => boolean;
    runs: string[];
    clearCount: () => number;
    loadNotice: () => string | null;
    entry: () => BuildEntryHandle;
    openSaved: (id: string) => void;
    deleteBuild: () => void;
    newBuild: () => void;
    duplicateBuild: () => void;
}

/**
 * Owner-level harness composing the real `useIncomingBuildLoad`, `useConfigForm`, `useBuildEntryWiring`
 * (the same wiring hook used by `App`), `ConfigImportExport`, and `MessageSlot`.
 * `isGenerateDisabled` and `tryGenerate` inspect the shared load state directly; full Generate and Check only
 * button behavior is verified in `App.incomingLoad.test.tsx`.
 */
function OwnersHarness({ onHandle }: { onHandle: (handle: HarnessHandle) => void }) {
    const incoming_load = useIncomingBuildLoad();
    const open = useConfigForm(page_builds, incoming_load.begin);
    const { config, replaceConfig: setConfig, resetConfig, is_loaded, load_notice, library, layout, captureBuildMutation } = open;
    const runs_ref = useRef<string[]>([]);
    const clear_count_ref = useRef(0);
    const emptyLayout = useCallback(() => emptyLayoutForm(startingResearch()), []);
    const itemLabel = useCallback((id: string | { name: string }) => (typeof id === 'string' ? id : id.name), []);
    const onBuildCleared = useCallback(() => { clear_count_ref.current++; }, []);

    const {
        build_entry_ref,
        builds,
        offerUndoOfBuild,
        handleBuildReplaced,
        watchEdits,
        handleEntryStart,
        openIncomingBuild,
    } = useBuildEntryWiring({
        config,
        is_layout: layout !== null,
        blank_build: layout === null && isBlankBuild(config),
        is_config_loaded: is_loaded,
        is_initialized: is_loaded,
        library,
        replaceConfig: setConfig,
        captureBuildMutation,
        emptyLayout,
        itemLabel,
        onBuildCleared,
    });

    const onImport = useCallback((parsed: engine.Config, source?: 'sample') => {
        setConfig(configToFormData(parsed, source));
    }, [setConfig]);

    const rows_wait = rowsWaitOf(config);
    const generate_disabled = incoming_load.loading || rows_wait === 'reading';

    useLayoutEffect(() => {
        onHandle({
            currentId: () => library.current_id,
            currentItem: () => config.setpoint.item?.name ?? null,
            currentRate: () => (typeof config.setpoint.items_per_second === 'number' ? config.setpoint.items_per_second : null),
            isLayout: () => config._layout !== undefined,
            isGenerateDisabled: () => generate_disabled,
            tryGenerate: () => {
                if (incoming_load.isLoading() || rowsWaitOf(config) === 'reading') return false;
                runs_ref.current.push(`${library.current_id}:${config.setpoint.item?.name ?? 'none'}`);
                return true;
            },
            runs: runs_ref.current,
            clearCount: () => clear_count_ref.current,
            loadNotice: () => load_notice,
            entry: () => build_entry_ref.current!,
            openSaved: (id: string) => { void builds.switcher.onOpen(id); },
            deleteBuild: () => { void builds.switcher.onDelete(); },
            newBuild: () => { builds.switcher.onNew(); },
            duplicateBuild: () => { builds.switcher.onDuplicate(); },
        });
    });

    return (
        <>
            <MessageSlot active />
            <ConfigImportExport
                ref={build_entry_ref}
                profile_storage={page_local}
                onEntryStart={handleEntryStart}
                onBeginIncomingLoad={incoming_load.begin}
                config={null}
                onImport={onImport}
                onOpenIncoming={openIncomingBuild}
                watchEdits={watchEdits}
                onReset={resetConfig}
                onBuildReplaced={handleBuildReplaced}
                onUndoable={offerUndoOfBuild}
                onShowIntro={() => {}}
                paste_is_next_step={false}
                build_title={builds.current_title}
            />
        </>
    );
}

beforeAll(async () => {
    const responses = new Map<number | undefined, WorkerResponse>();
    const port = {
        postMessage: (response: WorkerResponse) => responses.set('requestId' in response ? response.requestId : undefined, response),
        onmessage: null as null | ((event: { data: WorkerRequest }) => Promise<void>),
    };
    vi.stubGlobal('self', port);
    try {
        await import('@/worker/simulation.worker');
    } finally {
        vi.unstubAllGlobals();
    }
    let next_id = 0;
    const askWorker = async <K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> => {
        const request_id = --next_id;
        await port.onmessage!({ data: { type: 'query', requestId: request_id, query } });
        const response = responses.get(request_id);
        responses.delete(request_id);
        if (!response || response.type !== 'answer') throw new Error(`Worker query failed: ${JSON.stringify(response)}`);
        return response.answer as EngineAnswers[K];
    };
    await port.onmessage!({ data: { type: 'initialize', factorioData, core: core_assets } });

    const { research } = cable_inputs;
    cached_pastes = new Map([
        [cable_text, await askWorker({ kind: 'layout-paste', text: cable_text, research })],
        [logistic_text, await askWorker({ kind: 'layout-paste', text: logistic_text, research })],
    ]);
    cached_layout_reads = new Map([
        [1, await askWorker({ kind: 'layout-read', build: emptyLayoutForm(startingResearch())._layout!.build })],
    ]);
    for (const rate of [4, RATE_EXAMPLE_0, RATE_EXAMPLE_1, RATE_START, RATE_NEXT, RATE_OTHER_A, RATE_OTHER_B, RATE_OTHER_TAB, RATE_FILE_0, RATE_FILE_1]) {
        cached_layout_reads.set(rate, await askWorker({ kind: 'layout-read', build: cableBuild(rate) }));
    }
});

const flush = () => act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
});

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    queryGate = undefined;
    layoutReadReply = undefined;
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function seedLibrary() {
    seedLayoutBuilds([
        { id: 'start', name: 'Start', build: cableBuild(RATE_START), created_at: 40, opened_at: 40 },
        { id: 'next', name: 'Next', build: cableBuild(RATE_NEXT), created_at: 30, opened_at: 30 },
        { id: 'other-a', name: 'Other A', build: cableBuild(RATE_OTHER_A), created_at: 20, opened_at: 20 },
        { id: 'other-b', name: 'Other B', build: cableBuild(RATE_OTHER_B), created_at: 10, opened_at: 10 },
    ], 'start');
}

function raiseOtherTabConflict(rate = RATE_OTHER_TAB) {
    const new_text = JSON.stringify(cableBuild(rate));
    localStorage.setItem(buildKey('start'), new_text);
    const event = new StorageEvent('storage', { key: buildKey('start'), newValue: new_text, storageArea: window.localStorage });
    act(() => { window.dispatchEvent(event); });
}

interface StartedAction {
    kind: ActionKind;
    variant: 0 | 1;
    release: () => Promise<void>;
    assertWon: (h: HarnessHandle) => Promise<void>;
    assertDidNotWin: (h: HarnessHandle) => void;
}

describe('ordered pairs of incoming build actions: newest press wins over both owners', () => {
    it.each(ALL_PAIRS)('$first -> $second ($order)', async ({ first, second, order, impossible_reason }) => {
        seedLibrary();
        const handle_ref: { current: HarnessHandle | null } = { current: null };

        // Queued gates so every action's held reply can be released in either order independently.
        const fetch_gates: Record<string, Deferred<string>> = {};
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            if (url === '/examples/index.json') return { ok: true, status: 200, text: async () => JSON.stringify(EXAMPLE_MANIFEST) };
            const gate = deferred<string>();
            fetch_gates[url] = gate;
            return { ok: true, status: 200, text: () => gate.promise };
        }));

        const clip_gates: Deferred<string>[] = [];
        vi.spyOn(navigator.clipboard, 'readText').mockImplementation(() => {
            const gate = deferred<string>();
            clip_gates.push(gate);
            return gate.promise;
        });

        const saved_gates: Deferred[] = [];
        const blueprint_gates: Deferred[] = [];
        let gate_saved = false;
        let gate_blueprint = false;
        queryGate = async (q) => {
            if (q.kind === 'layout-read' && gate_saved) {
                const rate = (q.build as { setpoint?: { items_per_second?: unknown } }).setpoint?.items_per_second;
                if (typeof rate === 'number' && SAVED_RATES.has(rate)) {
                    const gate = deferred();
                    saved_gates.push(gate);
                    await gate.promise;
                }
            }
            if (q.kind === 'layout-paste' && gate_blueprint) {
                const gate = deferred();
                blueprint_gates.push(gate);
                await gate.promise;
            }
        };

        const { container } = render(<DisplayPreferencesProvider><MessageProvider><OwnersHarness onHandle={(h) => { handle_ref.current = h; }} /></MessageProvider></DisplayPreferencesProvider>);
        await waitFor(() => expect(handle_ref.current?.currentRate()).toBe(RATE_START));

        // Raise a real other-tab conflict without a local edit so all 6 actions are clickable simultaneously.
        raiseOtherTabConflict(RATE_OTHER_TAB);
        await waitFor(() => expect(screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL })).not.toBeNull());

        gate_saved = true;
        gate_blueprint = true;

        const startAction = async (kind: ActionKind, variant: 0 | 1): Promise<StartedAction> => {
            const h = handle_ref.current!;
            if (kind === 'paste') {
                const before_len = clip_gates.length;
                const bp_text = variant === 0 ? cable_text : logistic_text;
                const item = variant === 0 ? 'copper-cable' : 'logistic-science-pack';
                const rate = variant === 0 ? 4 : null;
                act(() => { h.entry().pasteFromFactorio(); });
                expect(clip_gates.length).toBe(before_len + 1);
                const clip_gate = clip_gates[before_len];
                return {
                    kind,
                    variant,
                    release: async () => {
                        const bp_before = blueprint_gates.length;
                        await act(async () => { clip_gate.resolve(bp_text); });
                        await flush();
                        if (blueprint_gates.length > bp_before) {
                            expect(handle_ref.current!.isGenerateDisabled()).toBe(true);
                            expect(handle_ref.current!.tryGenerate()).toBe(false);
                            const bp_gate = blueprint_gates[bp_before];
                            await act(async () => { bp_gate.resolve(); });
                            await flush();
                        }
                    },
                    assertWon: async (now) => {
                        await waitFor(() => {
                            expect(now.currentItem()).toBe(item);
                            if (rate !== null) expect(now.currentRate()).toBe(rate);
                        });
                        expect(now.isLayout()).toBe(true);
                        expect(now.currentId()).not.toBe('start');
                        expect(screen.queryByRole('dialog')).toBeNull();
                    },
                    assertDidNotWin: (now) => {
                        if (rate !== null) expect(now.currentItem() === item && now.currentRate() === rate).toBe(false);
                        else expect(now.currentItem()).not.toBe(item);
                    },
                };
            }

            if (kind === 'file') {
                const rate = variant === 0 ? RATE_FILE_0 : RATE_FILE_1;
                const gate = deferred<string>();
                const file = { name: `cable-${rate}.json`, text: () => gate.promise } as unknown as File;
                const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
                act(() => { fireEvent.change(input, { target: { files: [file] } }); });
                return {
                    kind,
                    variant,
                    release: async () => {
                        await act(async () => { gate.resolve(JSON.stringify(cableBuild(rate))); });
                        await flush();
                    },
                    assertWon: async (now) => {
                        await waitFor(() => expect(now.currentRate()).toBe(rate));
                        expect(now.isLayout()).toBe(true);
                    },
                    assertDidNotWin: (now) => {
                        expect(now.currentRate()).not.toBe(rate);
                    },
                };
            }

            if (kind === 'example') {
                const rate = variant === 0 ? RATE_EXAMPLE_0 : RATE_EXAMPLE_1;
                const label = variant === 0 ? /grenade/i : /plastic bar/i;
                const url = `/examples/layout-${rate}.json`;
                act(() => { h.entry().openExamples(); });
                const dlg = await screen.findByRole('dialog', { name: 'Try an example' });
                await within(dlg).findByRole('button', { name: label });
                act(() => { fireEvent.click(within(dlg).getByRole('radio', { name: 'Layout view' })); });
                act(() => { fireEvent.click(within(dlg).getByRole('button', { name: label })); });
                await waitFor(() => expect(fetch_gates[url]).toBeDefined());
                const gate = fetch_gates[url];
                return {
                    kind,
                    variant,
                    release: async () => {
                        await act(async () => { gate.resolve(JSON.stringify(cableBuild(rate))); });
                        await flush();
                    },
                    assertWon: async (now) => {
                        await waitFor(() => expect(now.isLayout()).toBe(true));
                        await waitFor(() => expect(now.currentRate()).toBe(rate));
                    },
                    assertDidNotWin: (now) => {
                        expect(now.currentRate()).not.toBe(rate);
                    },
                };
            }

            if (kind === 'open-saved') {
                const id = variant === 0 ? 'other-a' : 'other-b';
                const rate = variant === 0 ? RATE_OTHER_A : RATE_OTHER_B;
                const before_len = saved_gates.length;
                act(() => { h.openSaved(id); });
                await waitFor(() => expect(saved_gates.length).toBe(before_len + 1));
                const gate = saved_gates[before_len];
                return {
                    kind,
                    variant,
                    release: async () => {
                        await act(async () => { gate.resolve(); });
                        await flush();
                    },
                    assertWon: async (now) => {
                        await waitFor(() => expect(now.currentId()).toBe(id));
                        expect(now.currentRate()).toBe(rate);
                    },
                    assertDidNotWin: (now) => {
                        expect(now.currentId()).not.toBe(id);
                    },
                };
            }

            if (kind === 'delete-build') {
                const before_len = saved_gates.length;
                act(() => { h.deleteBuild(); });
                await waitFor(() => expect(saved_gates.length).toBe(before_len + 1));
                const gate = saved_gates[before_len];
                return {
                    kind,
                    variant,
                    release: async () => {
                        await act(async () => { gate.resolve(); });
                        await flush();
                    },
                    assertWon: async (now) => {
                        await waitFor(() => expect(now.currentId()).toBe('next'));
                        expect(now.currentRate()).toBe(RATE_NEXT);
                        expect(localStorage.getItem(buildKey('start'))).toBeNull();
                        expect(now.clearCount()).toBe(1);
                    },
                    assertDidNotWin: (now) => {
                        expect(now.currentId()).not.toBe('next');
                        expect(localStorage.getItem(buildKey('start'))).not.toBeNull();
                    },
                };
            }

            // load-other-tab
            const before_len = saved_gates.length;
            const load_btn = screen.getByRole('button', { name: LOAD_OTHER_TAB_LABEL });
            act(() => { fireEvent.click(load_btn); });
            await waitFor(() => expect(saved_gates.length).toBe(before_len + 1));
            const gate = saved_gates[before_len];
            return {
                kind,
                variant,
                release: async () => {
                    await act(async () => { gate.resolve(); });
                    await flush();
                },
                assertWon: async (now) => {
                    await waitFor(() => expect(now.currentRate()).toBe(RATE_OTHER_TAB));
                    expect(now.currentId()).toBe('start');
                },
                assertDidNotWin: (now) => {
                    expect(now.currentRate()).not.toBe(RATE_OTHER_TAB);
                },
            };
        };

        const first_action = await startAction(first, 0);

        if (impossible_reason) {
            expect(screen.queryByRole('button', { name: LOAD_OTHER_TAB_LABEL })).toBeNull();
            await first_action.release();
            await first_action.assertWon(handle_ref.current!);
            expect(handle_ref.current!.isGenerateDisabled()).toBe(false);
            return;
        }

        const second_action = await startAction(second, 1);

        if (second === 'paste') {
            expect(handle_ref.current!.isGenerateDisabled()).toBe(false);
        } else {
            expect(handle_ref.current!.isGenerateDisabled()).toBe(true);
            expect(handle_ref.current!.tryGenerate()).toBe(false);
        }

        if (order === 'first-first') {
            await first_action.release();
            if (first !== second) first_action.assertDidNotWin(handle_ref.current!);
            if (second !== 'paste') {
                expect(handle_ref.current!.isGenerateDisabled()).toBe(true);
                expect(handle_ref.current!.tryGenerate()).toBe(false);
            }
            await second_action.release();
            await second_action.assertWon(handle_ref.current!);
        } else {
            await second_action.release();
            await second_action.assertWon(handle_ref.current!);
            expect(handle_ref.current!.isGenerateDisabled()).toBe(false);
            await first_action.release();
            await second_action.assertWon(handle_ref.current!);
        }

        expect(handle_ref.current!.isGenerateDisabled()).toBe(false);
        expect(handle_ref.current!.runs).toEqual([]);
    });

    it('cancels a pending clipboard paste at the press of New build, Duplicate, Undo, and Reset (real menu handler)', async () => {
        const triggerMenuReset = () => {
            act(() => { fireEvent.click(screen.getByLabelText('More options')); });
            act(() => { fireEvent.click(within(document.querySelector<HTMLElement>('[role="menu"]')!).getByText('Reset build')); });
        };

        for (const action of ['new', 'duplicate', 'undo', 'reset'] as const) {
            seedLibrary();
            const handle_ref: { current: HarnessHandle | null } = { current: null };
            const clip = deferred<string>();
            vi.spyOn(navigator.clipboard, 'readText').mockReturnValue(clip.promise);

            render(<DisplayPreferencesProvider><MessageProvider><OwnersHarness onHandle={(h) => { handle_ref.current = h; }} /></MessageProvider></DisplayPreferencesProvider>);
            await waitFor(() => expect(handle_ref.current?.currentRate()).toBe(RATE_START));

            if (action === 'undo') {
                triggerMenuReset();
                await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).not.toBeNull());
            }

            act(() => { handle_ref.current!.entry().pasteFromFactorio(); });
            expect(handle_ref.current!.isGenerateDisabled()).toBe(false);

            if (action === 'new') act(() => { handle_ref.current!.newBuild(); });
            else if (action === 'duplicate') act(() => { handle_ref.current!.duplicateBuild(); });
            else if (action === 'undo') act(() => { fireEvent.click(screen.getByRole('button', { name: 'Undo' })); });
            else triggerMenuReset();
            await flush();

            // Late clipboard text arrives after New / Duplicate / Undo / Reset -> must end quietly and open nothing.
            await act(async () => { clip.resolve(logistic_text); });
            await flush();
            expect(handle_ref.current!.currentItem()).not.toBe('logistic-science-pack');
            expect(screen.queryByRole('dialog')).toBeNull();
            await waitFor(() => expect(handle_ref.current!.isGenerateDisabled()).toBe(false));

            cleanup();
            localStorage.clear();
            sessionStorage.clear();
            vi.restoreAllMocks();
        }

        // Real Reset build menu handler also cancels a pending saved-build switch at the press via onEntryStart.
        {
            seedLibrary();
            const handle_ref: { current: HarnessHandle | null } = { current: null };
            const saved = deferred();
            let gate_saved = false;
            queryGate = async (q) => {
                if (q.kind === 'layout-read' && gate_saved) {
                    const rate = (q.build as { setpoint?: { items_per_second?: unknown } }).setpoint?.items_per_second;
                    if (rate === RATE_OTHER_A) await saved.promise;
                }
            };

            render(<DisplayPreferencesProvider><MessageProvider><OwnersHarness onHandle={(h) => { handle_ref.current = h; }} /></MessageProvider></DisplayPreferencesProvider>);
            await waitFor(() => expect(handle_ref.current?.currentRate()).toBe(RATE_START));
            gate_saved = true;

            act(() => { handle_ref.current!.openSaved('other-a'); });
            expect(handle_ref.current!.isGenerateDisabled()).toBe(true);

            triggerMenuReset();
            await flush();
            expect(handle_ref.current!.isGenerateDisabled()).toBe(false);

            await act(async () => { saved.resolve(); });
            await flush();
            expect(handle_ref.current!.currentId()).toBe('start');
            expect(handle_ref.current!.currentItem()).toBeNull();
        }
    });

    it('discards parked invalid startup without backing up when deleteBuild runs clearForBuildChange', async () => {
        seedLibrary();
        const handle_ref: { current: HarnessHandle | null } = { current: null };
        const saved_gates: Deferred[] = [];
        let call = 0;
        queryGate = async (q) => {
            if (q.kind === 'layout-read') {
                const gate = deferred();
                saved_gates.push(gate);
                await gate.promise;
            }
        };
        layoutReadReply = () => {
            call++;
            // First layout-read is startup for `start` (returns refused so completing it would back up and raise load_notice).
            return call === 1 ? { kind: 'refused', reason: 'invalid' } : undefined;
        };

        render(<DisplayPreferencesProvider><MessageProvider><OwnersHarness onHandle={(h) => { handle_ref.current = h; }} /></MessageProvider></DisplayPreferencesProvider>);
        await waitFor(() => expect(saved_gates.length).toBe(1));

        // Start deleting `start` before startup finishes -> checks `next` as saved_gates[1].
        act(() => { handle_ref.current!.deleteBuild(); });
        await waitFor(() => expect(saved_gates.length).toBe(2));

        // Startup for `start` settles first and parks in initial_completion_ref.
        await act(async () => { saved_gates[0].resolve(); });
        await flush();

        // Delete finishes -> beforeApply calls clearForBuildChange(), then show() opens `next`.
        await act(async () => { saved_gates[1].resolve(); });
        await waitFor(() => expect(handle_ref.current!.currentId()).toBe('next'));
        expect(localStorage.getItem(backupKey('start'))).toBeNull();
        expect(handle_ref.current!.loadNotice()).toBeNull();
    });

    it('drops a late clipboard rejection after a saved-build switch starts', async () => {
        seedLibrary();
        const handle_ref: { current: HarnessHandle | null } = { current: null };
        const clip = deferred<string>();
        vi.spyOn(navigator.clipboard, 'readText').mockReturnValue(clip.promise);
        const saved = deferred();
        let gate_saved = false;
        queryGate = async (q) => {
            if (q.kind === 'layout-read' && gate_saved) {
                const rate = (q.build as { setpoint?: { items_per_second?: unknown } }).setpoint?.items_per_second;
                if (rate === RATE_OTHER_A) await saved.promise;
            }
        };

        render(<DisplayPreferencesProvider><MessageProvider><OwnersHarness onHandle={(h) => { handle_ref.current = h; }} /></MessageProvider></DisplayPreferencesProvider>);
        await waitFor(() => expect(handle_ref.current?.currentRate()).toBe(RATE_START));
        gate_saved = true;

        act(() => { handle_ref.current!.entry().pasteFromFactorio(); });
        act(() => { handle_ref.current!.openSaved('other-a'); });
        expect(handle_ref.current!.isGenerateDisabled()).toBe(true);

        await act(async () => { clip.reject(new Error('denied')); });
        await flush();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(handle_ref.current!.isGenerateDisabled()).toBe(true);

        await act(async () => { saved.resolve(); });
        await waitFor(() => expect(handle_ref.current!.currentId()).toBe('other-a'));
        expect(handle_ref.current!.isGenerateDisabled()).toBe(false);
    });
});
