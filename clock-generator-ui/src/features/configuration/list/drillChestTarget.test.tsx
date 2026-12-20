// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { ConfigSchema, importBlueprint, type Config, type FactorioData } from 'clock-generator/browser';
import { expect, it, vi } from 'vitest';
import factorioData from '../../../../../clock-generator/resources/data-filtered.json?raw';
import stoneScaffold from '../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.scaffold?raw';
import { core_module } from '@/test/coreWasm';
import { show } from '@/test/fixtures';
import { openCoreJob } from '@/worker/coreSession';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { readSavedConfig, serializeConfig } from '../build/savedBuild';
import { removeChest, removeInserter, removeMachine, updateDrill } from '@/utils/configForm/edits';
import { RESEARCH_TEMPLATES as TEMPLATES } from 'clock-generator/light';
import { removalMessage } from '@/utils/undoSnapshot';
import { DrillsForm } from './DrillsForm';
import { configurationActions, configured } from '@/test/configured';
import type { ConfigurationActions } from '../configurationTypes';

// a big mining drill dropping into a car, which two inserters empty into a furnace
const config: Config = {
    setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: 5, productivity: 0, prototype: 'electric-furnace' }],
    drills: { configs: [
        { id: 1, type: 'big-mining-drill', mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus: 17.5, productivity: 80000, target: { type: 'chest', id: 1 } }] },
    belts: [],
    inserters: [{ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 }],
    chests: [{ id: 1, type: 'car' }],
};

it("keeps a drill's chest target through the form and a saved build", () => {
    const form = configToFormData(config), saved = readSavedConfig(serializeConfig(form))!;
    expect(formDataToConfig(saved)).toEqual(config);
    expect(ConfigSchema.parse(formDataToConfig(saved))).toEqual(config);
});

const showDrills = (form: ConfigFormData, onUpdate: ConfigurationActions['updateDrill'] = vi.fn()) => show(configured(<DrillsForm drills={form.drills!.configs}
    mined_item_names={['iron-ore', 'stone']} machines={form.machines} belts={form.belts} chests={form.chests} inserters={form.inserters} />,
{ config: form, actions: { ...configurationActions(), updateDrill: onUpdate } }));
const target = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Drop target, Drill 1' });
// the icons are drawn for the eye; the field says what they show
const pictures = () => screen.queryAllByRole('presentation', { hidden: true }).map(picture => picture.getAttribute('src'));

it("shows a drill's container in the one Target picker, with its icon and the ore it holds", async () => {
    const onUpdate = vi.fn();
    const { user } = showDrills(configToFormData(config), onUpdate);
    expect(screen.getAllByRole('combobox', { name: /target/i })).toEqual([target()]);
    expect(target().value).toBe('Car 1 - iron-ore');
    expect(target().getAttribute('aria-invalid')).toBe('false');
    expect(pictures()).toContain('/icons/car.png');
    // a picker to choose from, not a fixed chest or machine
    expect(document.body.textContent).not.toMatch(/Target (chest|machine)/i);
    expect(screen.queryAllByLabelText(/Target (chest|machine)/i)).toEqual([]);
    expect(['textbox', 'combobox', 'spinbutton'].flatMap(role => screen.queryAllByRole<HTMLInputElement>(role)).filter(field => field.readOnly)).toEqual([]);
    await user.click(target());
    await user.click(screen.getByRole('option', { name: /^Machine 1/ }));
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith(0, { target: { type: 'machine', id: 1 } });
});

function pastedStoneBuild(): ConfigFormData {
    const data = JSON.parse(factorioData) as FactorioData;
    const research = { profile: 'No research', template: 'no-research' as const, bonuses: TEMPLATES[0].bonuses };
    const pasted = importBlueprint(stoneScaffold.trim(), { research, answers: { 'drill-ore:3': { name: "stone", quality: "normal" } } }, data);
    if (pasted.kind !== 'build') throw new Error('Expected the stone blueprint to import');
    return configToFormData(ConfigSchema.parse({
        setpoint: { item: { name: "rail", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [...pasted.machines, { id: 2, recipe: { name: 'rail', quality: 'normal' as const }, prototype: 'assembling-machine-1', crafting_speed: 0.5, productivity: 0 }],
        drills: { configs: pasted.drills },
        belts: pasted.belts, inserters: pasted.inserters, chests: pasted.chests, research: pasted.research,
    }));
}

function stoneInMachine(form: ConfigFormData, id: number): number {
    const edited: Record<string, unknown> = { ...formDataToConfig(form) };
    delete edited.research;
    const job = openCoreJob(core_module, factorioData);
    try {
        // Let the drill fill the assembler. With no steel or sticks supplied, the rail recipe cannot use the stone.
        const steps = [...Array.from({ length: 1200 }, () => ({ tick: {} })), { input: { machine: `machine:${id}`, item: { name: 'stone', quality: 'normal' } } }];
        const answer = JSON.parse(job.run(JSON.stringify({ kind: 'part', config: JSON.stringify(edited), options: '{}', steps })));
        expect(answer).toHaveProperty('ok', true);
        return answer.answers.at(-1);
    } finally {
        job.close();
    }
}

it('R3 keeps the pasted No research stop when the stone drill moves to a rail assembler', async () => {
    let form = pastedStoneBuild();
    expect(form.drills?.configs[0].target).toEqual({ type: 'machine', id: 1, stop_margin: 20 });
    const { user } = showDrills(form, (index, updates) => { form = updateDrill(form, index, updates); });
    await user.click(target());
    await user.click(screen.getByRole('option', { name: /^Machine 2/ }));

    expect(stoneInMachine(form, 2)).toBe(70);
    expect(form.drills?.configs[0].target).toEqual({ type: 'machine', id: 2, stop_margin: 20 });
});

it('R4 keeps the pasted No research stop after deleting the drill’s machine and picking another', async () => {
    const pasted = pastedStoneBuild();
    expect(pasted.drills?.configs[0].target).toEqual({ type: 'machine', id: 1, stop_margin: 20 });
    // Remove the old machine's output inserter too, so the remaining build can run.
    let form = removeInserter(removeMachine(pasted, 0), 0);
    const unset = form.drills?.configs[0].target;
    const { user } = showDrills(form, (index, updates) => { form = updateDrill(form, index, updates); });
    expect(target().value).toBe('');
    await user.click(target());
    await user.click(screen.getByRole('option', { name: /^Machine 1/ }));

    expect(stoneInMachine(form, 1)).toBe(70);
    expect(unset).toEqual({ type: 'machine', id: 0, stop_margin: 20 });
    expect(form.drills?.configs[0].target).toEqual({ type: 'machine', id: 1, stop_margin: 20 });
});

it.each([
    ['no-research', { type: 'machine', id: 1, stop_margin: 20 }],
    ['all-finite-research', { type: 'machine', id: 1 }],
] as const)('uses the build’s %s margin when a drill moves from a chest to a machine', (template_id, expected) => {
    const template = TEMPLATES.find(candidate => candidate.id === template_id)!;
    const form = configToFormData({ ...config, research: {
        profile: template.name, template: template.id, bonuses: template.bonuses,
        base: { machines: [], drills: [], silos: [], inserters: [], belts: [] },
    } });
    const edited = updateDrill(form, 0, { target: { type: 'machine', id: 1 } });
    expect(edited.drills?.configs[0].target).toEqual(expected);
});

it('marks an unset target', () => {
    showDrills(removeChest(configToFormData(config), 0));
    expect(target().value).toBe('');
    expect(target().getAttribute('aria-invalid')).toBe('true');
});

it('unsets the target of a drill whose chest is removed, and keeps it on a machine removed', () => {
    const form = configToFormData(config);
    expect(removeMachine(form, 0).drills!.configs[0].target).toEqual({ type: 'chest', id: 1 });
    expect(removeChest(form, 0).drills!.configs[0].target).toEqual({ type: 'chest', id: 0 });
    expect(removalMessage(form, 'chests', 0)).toBe('Deleted Car 1. Inserter 1 has no Source now. Drill 1 has no Target now.');
});
