// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { FactorioData, LayoutBuild } from 'clock-generator/browser';
import { setEntityAdditions } from 'clock-generator/light';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageProvider } from '@/components/Messages';
import { cableLayout } from '@/test/layoutBuild';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { editLayout, layoutForm, undoLayout, withLayoutRead } from '@/utils/configForm/layoutForm';
import type { LayoutRead } from '@/worker/layoutTypes';
import type { EngineQuery } from '@/worker/types';
import { useLayoutReads } from './useLayoutReads';

const factorio_data = JSON.parse(dataJson) as FactorioData;
const { build: cableBuild, edit_data } = cableLayout(engine);

interface Deferred {
    build: LayoutBuild;
    resolve: (read: LayoutRead) => void;
}

const pending: Deferred[] = [];

vi.mock('@/worker/engineClient', () => ({
    askEngine: (query: EngineQuery) => new Promise<LayoutRead>(resolve => {
        if (query.kind !== 'layout-read') throw new Error(`unexpected query ${query.kind}`);
        pending.push({ build: query.build as LayoutBuild, resolve });
    }),
}));

function editSpeed(build: LayoutBuild, speed: number): LayoutBuild {
    const machine = build.entities.find(entity => entity.kind === 'machine')!;
    const out = setEntityAdditions([machine.entity_number], { crafting_speed: speed })(build, edit_data);
    if (out.kind !== 'edited') throw new Error(out.reason);
    return out.build;
}

function readSync(build: LayoutBuild): LayoutRead {
    return engine.readLayoutBuild(build, factorio_data);
}

describe('useLayoutReads ordering', () => {
    beforeEach(() => {
        pending.length = 0;
    });

    it('sends one read per edit and never shows an older answer after two quick edits', async () => {
        const initial = cableBuild();
        const wrapper = ({ children }: { children: React.ReactNode }) => <MessageProvider>{children}</MessageProvider>;
        const { result } = renderHook(() => {
            const [form, setForm] = useState<ConfigFormData>(() => layoutForm(initial, null));
            const form_ref = useRef(form);
            form_ref.current = form;
            const applyRead = (build: LayoutBuild, read: LayoutRead) => {
                setForm(prev => {
                    const next = withLayoutRead(prev, build, read);
                    form_ref.current = next;
                    return next;
                });
            };
            useLayoutReads(form, form_ref, applyRead, () => {});
            return { form, setForm, form_ref };
        }, { wrapper });

        expect(pending).toHaveLength(1);
        await act(async () => { pending[0].resolve(readSync(pending[0].build)); });
        expect(result.current.form._layout?.read?.kind).toBe('read');

        // Two quick edits: edit 1 (speed 5), then edit 2 (speed 9) before answer 1 arrives
        const b1 = editSpeed(result.current.form._layout!.build, 5);
        const b2 = editSpeed(b1, 9);
        await act(async () => {
            const f1 = editLayout(result.current.form_ref.current, b1);
            result.current.form_ref.current = f1;
            result.current.setForm(f1);
        });
        expect(pending).toHaveLength(2);

        await act(async () => {
            const f2 = editLayout(result.current.form_ref.current, b2);
            result.current.form_ref.current = f2;
            result.current.setForm(f2);
        });
        // While edit 1's read is still in flight, only one read runs at a time
        expect(pending).toHaveLength(2);

        // Answer 1 arrives late: MUST be dropped, then edit 2's read starts automatically
        await act(async () => { pending[1].resolve(readSync(b1)); });
        expect(result.current.form.machines[0].crafting_speed).not.toBe(5);
        expect(pending).toHaveLength(3);

        await act(async () => { pending[2].resolve(readSync(b2)); });
        expect(result.current.form.machines[0].crafting_speed).toBe(9);
        expect(result.current.form._layout?.read?.kind).toBe('read');
    });

    it('drops a stale answer after an edit followed immediately by Undo', async () => {
        const initial = cableBuild();
        const wrapper = ({ children }: { children: React.ReactNode }) => <MessageProvider>{children}</MessageProvider>;
        const { result } = renderHook(() => {
            const [form, setForm] = useState<ConfigFormData>(() => layoutForm(initial, null));
            const form_ref = useRef(form);
            form_ref.current = form;
            const applyRead = (build: LayoutBuild, read: LayoutRead) => {
                setForm(prev => {
                    const next = withLayoutRead(prev, build, read);
                    form_ref.current = next;
                    return next;
                });
            };
            useLayoutReads(form, form_ref, applyRead, () => {});
            return { form, setForm, form_ref };
        }, { wrapper });

        await act(async () => { pending[0].resolve(readSync(pending[0].build)); });
        const original_speed = result.current.form.machines[0].crafting_speed;

        // Edit to 12.5, then immediately Undo before its read resolves
        const b1 = editSpeed(result.current.form._layout!.build, 12.5);
        await act(async () => {
            const f1 = editLayout(result.current.form_ref.current, b1);
            result.current.form_ref.current = f1;
            result.current.setForm(f1);
        });
        expect(pending).toHaveLength(2);
        await act(async () => {
            const undone = undoLayout(result.current.form_ref.current);
            result.current.form_ref.current = undone;
            result.current.setForm(undone);
        });

        // Stale answer for speed 12.5 arrives: MUST be dropped!
        await act(async () => { pending[1].resolve(readSync(b1)); });
        expect(result.current.form.machines[0].crafting_speed).toBe(original_speed);
        expect(pending).toHaveLength(3);

        await act(async () => { pending[2].resolve(readSync(pending[2].build)); });
        expect(result.current.form.machines[0].crafting_speed).toBe(original_speed);
    });
});
