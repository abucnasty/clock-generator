// @vitest-environment happy-dom
import { itemRef as fixtureItem } from "clock-generator/light";
import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import ironScaffold from 'clock-generator/resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.scaffold?raw';
import stoneScaffold from 'clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.scaffold?raw';
import { applyResearch, BeltConfigSchema, ChestConfigSchema, importBlueprint, InserterConfigSchema, MachineConfigurationSchema, MiningDrillConfigSchema, researchDifferences, type Config, type FactorioData } from 'clock-generator/browser';
import { show } from '../test/fixtures';
import { readSavedConfig, serializeConfig } from '@/features/configuration/build/savedBuild';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import { createDefaultConfig, type ConfigFormData } from '../utils/configForm/formData';
import { encodeShareLink } from '@/test/shareLink';
import { decodeShareLink, readShareHash } from '../utils/shareLink';
import type { EngineQuery } from '../worker/types';
import { RESEARCH_LINE } from '../utils/researchLine';
import { openProfileStore } from '../utils/researchProfiles';
import { BuildResearchLine } from './BuildResearchLine';

const data = JSON.parse(factorioData) as FactorioData;
/** Set, the next research-differences answer waits on it: the worker is slow */
const slow: { next: Promise<void> | null } = { next: null };
// the worker, which alone holds the data
vi.mock('../worker/engineClient', () => ({
    askEngine: async (query: EngineQuery) => {
        if (query.kind === 'apply-research') return applyResearch(query.build, query.base, query.choice, data);
        if (query.kind !== 'research-differences') return null;
        const wait = slow.next;
        slow.next = null;
        if (wait) await wait;
        return researchDifferences(query.build, data);
    },
}));

const none = { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} };

/** The numbers All research held in a build saved before its mining number changed: written out here, not read from the templates */
const SAVED_RECIPES = [
    'carbonic-asteroid-crushing', 'oxide-asteroid-crushing', 'metallic-asteroid-crushing',
    'advanced-carbonic-asteroid-crushing', 'advanced-oxide-asteroid-crushing', 'advanced-metallic-asteroid-crushing',
    'processing-unit', 'scrap-recycling', 'steel-plate', 'casting-steel', 'low-density-structure', 'casting-low-density-structure',
    'plastic-bar', 'bioplastic', 'rocket-fuel', 'rocket-fuel-from-jelly', 'ammonia-rocket-fuel', 'rocket-part',
];
const saved_all_research = {
    profile: 'All research', template: 'all-finite-research' as const,
    bonuses: {
        mining_drill_productivity_bonus: 20, inserter_stack_size_bonus: 3, bulk_inserter_capacity_bonus: 11, belt_stack_size_bonus: 3,
        recipes: Object.fromEntries(SAVED_RECIPES.map(recipe => [recipe, { productivity_bonus: 300 }])),
    },
};

/** The iron build pasted as a blueprint with No research, as the paste writes it into a new build */
function pastedIron(research: Parameters<typeof importBlueprint>[1]['research'] = { profile: 'No research', template: 'no-research', bonuses: none }): ConfigFormData {
    return pastedBuild(ironScaffold, fixtureItem("iron-plate"), research, { 'drill-ore:1': fixtureItem("iron-ore") });
}

function pastedBuild(scaffold: string, item: Config['setpoint']['item'], research: Parameters<typeof importBlueprint>[1]['research'], answers: Parameters<typeof importBlueprint>[1]['answers']): ConfigFormData {
    const outcome = importBlueprint(scaffold.trim(), { research, answers }, data);
    if (outcome.kind !== 'build') throw new Error('no build');
    // with the defaults of the schema, as a saved build holds them
    const config: Config = {
        setpoint: { item, items_per_second: 1, copies: 1, ...(outcome.copy_offset && { copy_offset: outcome.copy_offset }) },
        machines: outcome.machines.map(row => MachineConfigurationSchema.parse(row)),
        ...(outcome.drills.length > 0 && { drills: { configs: outcome.drills.map(row => MiningDrillConfigSchema.parse(row)) } }),
        inserters: outcome.inserters.map(row => InserterConfigSchema.parse(row)),
        belts: outcome.belts.map(row => BeltConfigSchema.parse(row)),
        chests: outcome.chests.map(row => ChestConfigSchema.parse(row)),
        research: outcome.research,
    };
    return configToFormData(config, 'blueprint');
}

function pastedStone(research: Parameters<typeof importBlueprint>[1]['research'] = saved_all_research): ConfigFormData {
    const form = pastedBuild(stoneScaffold, fixtureItem("stone-brick"), research, { 'drill-ore:3': fixtureItem("stone") });
    expect(form.drills?.configs[0].target.type).toBe('machine');
    return { ...form, setpoint: { item: fixtureItem("stone-brick"), items_per_second: 2, copies: 1 } };
}

/** A storage that keeps what is written to it, for a profile store in a test */
function memory() {
    const items = new Map<string, string>();
    const setItem = vi.fn((key: string, value: string) => { items.set(key, value); });
    return { setItem, storage: { getItem: (key: string) => items.get(key) ?? null, setItem, removeItem: (key: string) => { items.delete(key); },
        key: (i: number) => [...items.keys()][i] ?? null, get length() { return items.size; } } };
}

const line = () => screen.getByText((_, element) => element?.hasAttribute('data-research-line') ?? false);
const settled = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

describe('the research line of an open build', () => {
    let onApply: ReturnType<typeof vi.fn<(next: ConfigFormData, message: string, asked: ConfigFormData) => void>>;
    beforeEach(() => { onApply = vi.fn<(next: ConfigFormData, message: string, asked: ConfigFormData) => void>(); });

    it('pastes a drill-to-machine margin from the selected research profile', () => {
        const pasted = pastedStone({ profile: 'No research', template: 'no-research', bonuses: none });
        expect(formDataToConfig(pasted).drills?.configs[0].target).toMatchObject({ stop_margin: 20 });
    });

    it('R1 carries the picked drill stop margin to the generation worker and clears it at All research', async () => {
        const { core_assets } = await import('../test/coreWasm');
        const { planCoreRequests } = await import('../test/coreGeneration');
        const form = pastedStone();
        const { storage } = memory();
        const view = show(<BuildResearchLine form={form} onApply={onApply} storage={storage} />);
        const pick = async (name: RegExp) => {
            await view.user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
            await view.user.click(await screen.findByRole('option', { name }));
            await settled();
        };
        const simulatorTargets = async (picked: ConfigFormData) => {
            try {
                const requests = await planCoreRequests(formDataToConfig(picked), core_assets);
                return requests.flatMap(text => {
                    const { config } = JSON.parse(text) as { config?: string };
                    if (config === undefined) return [];
                    const { drills } = JSON.parse(config) as Config;
                    return drills?.configs.map(drill => drill.target) ?? [];
                });
            } finally {
                vi.unstubAllGlobals();
            }
        };
        expect(form.drills?.configs[0].target).not.toHaveProperty('stop_margin');
        await pick(/^No research/);
        expect(onApply).toHaveBeenCalledOnce();
        const no_research = onApply.mock.calls[0][0];
        const no_research_targets = await simulatorTargets(no_research);
        expect(no_research_targets[0]).toMatchObject({ type: 'machine', stop_margin: 20 });
        expect(no_research_targets.every(target => target.type === 'machine' && target.stop_margin === 20)).toBe(true);
        view.rerender(<BuildResearchLine form={no_research} onApply={onApply} storage={storage} />);
        await pick(/^All research/);
        expect(onApply).toHaveBeenCalledTimes(2);
        const all_research = onApply.mock.calls[1][0];
        const targets = await simulatorTargets(all_research);
        expect(targets).toContainEqual({ type: 'machine', id: form.drills!.configs[0].target.id });
        expect(targets.every(target => !('stop_margin' in target))).toBe(true);
    });

    it.each([
        [RESEARCH_LINE.keepMine, { stop_margin: 37 }],
        [RESEARCH_LINE.useProfile, {}],
    ] as const)('R2 keeps legacy omission on load and offers %s for an explicit drill margin', async (button, expected) => {
        const form = pastedStone({ profile: 'No research', template: 'no-research', bonuses: none });
        const drill = form.drills!.configs[0];
        drill.target = { type: 'machine', id: drill.target.id };
        const legacy = readSavedConfig(serializeConfig(form))!;
        const { storage } = memory();
        const view = show(<BuildResearchLine form={legacy} onApply={onApply} storage={storage} />);
        await settled();
        expect(formDataToConfig(legacy).drills?.configs[0].target).toEqual(drill.target);
        expect(line().querySelector('[data-research-edited]')).toBeNull();
        expect(onApply).not.toHaveBeenCalled();

        const edited_drill = { ...drill, target: { ...drill.target, stop_margin: 37 } };
        const edited = { ...legacy, drills: { ...legacy.drills, configs: [edited_drill] } };
        view.rerender(<BuildResearchLine form={edited} onApply={onApply} storage={storage} />);
        await view.user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await view.user.click(await screen.findByRole('option', { name: /^All research/ }));
        const dialog = await screen.findByRole('dialog', { name: RESEARCH_LINE.questionTitle });
        expect(dialog.textContent).toContain(`drill ${drill.id} stop margin 64 items (yours 37 items)`);
        expect(onApply).not.toHaveBeenCalled();
        await view.user.click(within(dialog).getByRole('button', { name: button }));
        expect(onApply).toHaveBeenCalledOnce();
        expect(formDataToConfig(onApply.mock.calls[0][0]).drills?.configs[0].target).toEqual({ ...drill.target, ...expected });
    });

    it('says the research numbers are not recorded for a build with no block, with no chooser', () => {
        show(<BuildResearchLine form={createDefaultConfig()} onApply={onApply} storage={memory().storage} />);
        expect(line().textContent).toBe(RESEARCH_LINE.notRecorded);
        expect(screen.queryByRole('combobox')).toBeNull();
    });

    it('shows the values changed by hand and the rows not from the blueprint, worked out on load', async () => {
        const form = pastedIron();
        form.machines = [{ ...form.machines[0], productivity: 250 }, ...form.machines.slice(1), { ...form.machines[0], id: 99, _uuid: 'by-hand' }];
        show(<BuildResearchLine form={form} onApply={onApply} storage={memory().storage} />);
        await settled();
        expect(line().querySelector('[data-research-edited]')!.textContent).toBe(`1 value changed by hand: machine ${form.machines[0].id} productivity 250 %`);
        expect(line().querySelector('[data-research-outside]')!.textContent).toBe('Not from the blueprint: machine 99 (a profile does not change them)');
    });

    it('puts another profile on at once, as one step, where nothing was changed by hand', async () => {
        const form = pastedIron();
        const { user } = show(<BuildResearchLine form={form} onApply={onApply} storage={memory().storage} />);
        await settled();
        await user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await user.click(await screen.findByRole('option', { name: /All research/ }));
        await settled();
        expect(onApply).toHaveBeenCalledOnce();
        const [next, message] = onApply.mock.calls[0];
        expect(message).toBe('Research profile set to "All research".');
        expect(next.research).toMatchObject({ profile: 'All research', template: 'all-finite-research', base: form.research!.base });
        expect(next.drills!.configs.map(drill => drill.productivity)).toEqual(form.drills!.configs.map(drill => drill.productivity + 30000));
        expect(next.belts.flatMap(belt => belt.lanes.map(lane => lane.stack_size))).toEqual(form.belts.flatMap(belt => belt.lanes.map(() => 4)));
        // each row keeps what only the form holds
        expect(next.machines.map(machine => machine._uuid)).toEqual(form.machines.map(machine => machine._uuid));
        expect(next.machines.map(machine => machine._prototype_source)).toEqual(form.machines.map(machine => machine._prototype_source));
    });

    it('keeps the numbers of a build saved on All research at mining 20 without repeating them under the selector', async () => {
        const form = pastedIron(saved_all_research);
        const view = show(<BuildResearchLine form={form} onApply={onApply} storage={memory().storage} />);
        await settled();
        expect(screen.getByRole('combobox', { name: RESEARCH_LINE.label }).textContent).toBe('All research');
        expect(line().textContent).not.toContain('numbers used:');
        expect(onApply).not.toHaveBeenCalled();
        const user = view.user;
        await user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await user.click(await screen.findByRole('option', { name: /^No research/ }));
        await settled();
        expect(onApply).toHaveBeenCalledOnce();
        const with_none = onApply.mock.calls[0][0];
        expect(with_none.research).toMatchObject({ profile: 'No research', template: 'no-research' });
        view.rerender(<BuildResearchLine form={with_none} onApply={onApply} storage={memory().storage} />);
        await settled();
        await user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await user.click(await screen.findByRole('option', { name: /^All research/ }));
        await settled();
        expect(onApply).toHaveBeenCalledTimes(2);
        const next = onApply.mock.calls[1][0];
        expect(next.research).toMatchObject({ profile: 'All research', template: 'all-finite-research', bonuses: { mining_drill_productivity_bonus: 30000 } });
        with_none.drills!.configs.forEach((drill, index) => expect(next.drills!.configs[index].productivity).toBeCloseTo(drill.productivity + 30000, 6));
    });

    it.each([
        ['Cancel', null],
        ['Keep mine', 'kept'],
        ["Use the profile's", 'overwritten'],
    ] as const)('asks first where a value was changed by hand: %s', async (button, outcome) => {
        const form = pastedIron();
        const drill = form.drills!.configs[0];
        form.drills = { configs: [{ ...drill, productivity: drill.productivity + 5 }, ...form.drills!.configs.slice(1)] };
        const { user } = show(<BuildResearchLine form={form} onApply={onApply} storage={memory().storage} />);
        await settled();
        await user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await user.click(await screen.findByRole('option', { name: /All research/ }));
        const dialog = await screen.findByRole('dialog', { name: RESEARCH_LINE.questionTitle });
        expect(dialog.textContent).toContain('1 value was changed by hand. The profile "All research" gives:');
        expect(dialog.textContent).toContain(`drill ${drill.id} productivity ${drill.productivity + 30000} % (yours ${drill.productivity + 5} %)`);
        expect(onApply).not.toHaveBeenCalled();
        await user.click(within(dialog).getByRole('button', { name: button }));
        if (outcome === null) {
            expect(onApply).not.toHaveBeenCalled();
            return;
        }
        expect(onApply).toHaveBeenCalledOnce();
        const next = onApply.mock.calls[0][0];
        expect(next.research!.profile).toBe('All research');
        expect(next.drills!.configs[0].productivity).toBe(outcome === 'kept' ? drill.productivity + 5 : drill.productivity + 30000);
        expect(next.belts[0].lanes[0].stack_size).toBe(4);
    });

    it('asks first where a value was changed by hand, also when the profile is chosen before the line shows the change', async () => {
        const form = pastedIron();
        const drill = form.drills!.configs[0];
        form.drills = { configs: [{ ...drill, productivity: drill.productivity + 5 }, ...form.drills!.configs.slice(1)] };
        slow.next = new Promise(() => {});
        const { user } = show(<BuildResearchLine form={form} onApply={onApply} storage={memory().storage} />);
        await settled();
        expect(line().querySelector('[data-research-edited]')).toBeNull();
        await user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await user.click(await screen.findByRole('option', { name: /All research/ }));
        expect(await screen.findByRole('dialog', { name: RESEARCH_LINE.questionTitle })).toBeDefined();
        expect(onApply).not.toHaveBeenCalled();
    });

    /** Picks a profile whose answer is held back until the function that it gives is called */
    const pickHeld = async (user: ReturnType<typeof show>['user'], name: RegExp) => {
        let release!: () => void;
        slow.next = new Promise(resolve => { release = resolve; });
        await user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await user.click(await screen.findByRole('option', { name }));
        return async () => { release(); await settled(); };
    };

    it('drops the answer for a build that was edited after the choice', async () => {
        const form = pastedIron(), { storage } = memory();
        const view = show(<BuildResearchLine form={form} onApply={onApply} storage={storage} />);
        await settled();
        const release = await pickHeld(view.user, /^All research/);
        const edited = { ...form, setpoint: { ...form.setpoint, copies: 2 } };
        view.rerender(<BuildResearchLine form={edited} onApply={onApply} storage={storage} />);
        await release();
        expect(onApply).not.toHaveBeenCalled();
        expect(screen.getByRole('combobox', { name: RESEARCH_LINE.label }).textContent).toBe('No research');

        // a choice made on the edited build still goes on it
        await view.user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await view.user.click(await screen.findByRole('option', { name: /^All research/ }));
        await settled();
        expect(onApply).toHaveBeenCalledOnce();
        const [next, , asked] = onApply.mock.calls[0];
        expect(next.research).toMatchObject({ profile: 'All research', template: 'all-finite-research' });
        expect(next.setpoint.copies).toBe(2);
        expect(asked).toBe(edited);
    });

    it.each(['first', 'last'])('uses the last of two choices when its answer comes %s', async order => {
        const form = pastedIron({ profile: 'My base', template: null, bonuses: none });
        const { user } = show(<BuildResearchLine form={form} onApply={onApply} storage={memory().storage} />);
        await settled();
        const releases = [await pickHeld(user, /^All research/), await pickHeld(user, /^No research/)];
        for (const release of order === 'first' ? releases.reverse() : releases) await release();
        expect(onApply.mock.calls.map(([next]) => next.research!.profile)).toEqual(['No research']);
    });

    it('counts the profile that the build has as the last choice when it is picked again before the answer', async () => {
        const { storage } = memory();
        const { user } = show(<BuildResearchLine form={pastedIron()} onApply={onApply} storage={storage} />);
        await settled();
        const release = await pickHeld(user, /^All research/);
        await user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await user.click(await screen.findByRole('option', { name: /^No research/ }));
        await release();
        expect(onApply).not.toHaveBeenCalled();
        const profiles = openProfileStore(storage);
        expect(profiles.find(profiles.startingId())!.name).toBe('No research');
    });

    it('closes the question when the build under it changes, and does not ask again when the build is as before', async () => {
        const form = pastedIron(), { storage } = memory();
        form.drills = { configs: form.drills!.configs.map(drill => ({ ...drill, productivity: drill.productivity + 5 })) };
        const view = show(<BuildResearchLine form={form} onApply={onApply} storage={storage} />);
        await view.user.click(screen.getByRole('combobox', { name: RESEARCH_LINE.label }));
        await view.user.click(await screen.findByRole('option', { name: /^All research/ }));
        await screen.findByRole('dialog', { name: RESEARCH_LINE.questionTitle });
        view.rerender(<BuildResearchLine form={{ ...form }} onApply={onApply} storage={storage} />);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        view.rerender(<BuildResearchLine form={form} onApply={onApply} storage={storage} />);
        await settled();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(onApply).not.toHaveBeenCalled();
    });

    it('gives the same marks to the build saved and reopened, and to the build opened from a share link', async () => {
        const form = pastedIron();
        form.machines = [{ ...form.machines[0], productivity: 250 }, ...form.machines.slice(1), { ...form.machines[0], id: 99, _uuid: 'by-hand' }];
        const saved = readSavedConfig(serializeConfig(form))!;
        const link = await encodeShareLink({ name: null, config: formDataToConfig(form) }, 'https://example.test/');
        const shared = await decodeShareLink(readShareHash(link.slice(link.indexOf('#'))) as { version: string; data: string });
        if (shared.kind !== 'build') throw new Error('no build');
        const marks = async (build: ConfigFormData) => {
            const view = show(<BuildResearchLine form={build} onApply={onApply} storage={memory().storage} />);
            await settled();
            const text = [...view.container.querySelectorAll('[data-research-edited], [data-research-outside]')].map(element => element.textContent);
            view.unmount();
            return text;
        };
        const opened = await marks(form);
        expect(opened.length).toBe(2);
        expect(await marks(saved)).toEqual(opened);
        expect(await marks(configToFormData(shared.config as Config))).toEqual(opened);
    });
});
