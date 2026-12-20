// @vitest-environment happy-dom
import { itemRef as fixtureItem, sameItem } from "clock-generator/light";
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import factorioData from '../../../../clock-generator/resources/data-filtered.json?raw';
import { ChestFilterSlotSelector } from './fields/ChestFilterSlotSelector';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
    installRunBackend,
    ConfigSchema,
    FactorioDataService,
    validateConfig,
    type Config,
    type InserterCoverageIssue,
    type InserterFixOption,
    type OutputTransferSummary,
} from 'clock-generator/browser';
import { ChestType } from 'clock-generator/light';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { addChest, switchedChest, updateChest } from '@/utils/configForm/edits';
import { type ChestFormData, type ConfigFormData, type SlotFilterFormData, chestConfigItems } from '@/utils/configForm/formData';
import { readSavedConfig, serializeConfig } from '@/hooks/usePersistedConfigForm';
import { decodeShareLink, encodeShareLink, readShareHash } from '@/utils/shareLink';
import { containerChest, show, infinityChest, inserter, machine, bufferChest } from '@/test/fixtures';
import { ContainerChestSummary } from './fields/ContainerChestFields';
import { ChestFields } from './EntityFields';
import { paintSlotFilters, slotCountsText, containerSlotCount, shownSlotFilter, slotCounts, slotRange } from '@/utils/containerSlotFilters';
import { chestLabel } from '@/utils/entityLabel';
import { qualityLabel, MACHINE_QUALITIES } from '@/utils/machinePrototype';
import type { RecipeInfo } from '@/worker/types';
import { beltBufferConfig, beltBufferForm, mixedBeltForm, plainBufferForm } from '@/test/beltBufferBuild';
import { buildFlowGraph } from '@/utils/buildFlowGraph';
import { applyInserterFix } from '@/utils/configForm/inserterFix';
import { directReceiverRemovalOptions } from '@/utils/directReceiverRemoval';
import { inferInserterItems } from '@/utils/inferInserterItems';
import { entityOptionsOf } from '@/utils/inserterOptions';
import { parseFormConfig, readConfigFile } from '@/worker/formConfig';
import { configKeyOf } from '@/utils/resultsStaleness';
import { InfinityChestSettings } from './fields/InfinityChestSettings';

installBrowserSimulatorForTests(installRunBackend);

FactorioDataService.initialize(JSON.parse(factorioData));

/** Plates from an infinity chest into the container, from it into an assembler making gears, and out to a disposal chest */
function build(container: Record<string, unknown>): Config {
    return {
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 5, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 3.125, productivity: 0 }],
        inserters: [
            { id: 1, source: { type: 'chest', id: 10 }, sink: { type: 'chest', id: 1 }, stack_size: 16, filters: [fixtureItem("iron-plate")] },
            { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 },
            { id: 3, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 16 },
        ],
        belts: [],
        chests: [
            { id: 1, ...container } as NonNullable<Config['chests']>[number],
            { type: ChestType.INFINITY_CHEST, id: 2, item_filter: [], remove_unfiltered_items: true },
            { type: ChestType.INFINITY_CHEST, id: 10, item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 200 }] },
        ],
    };
}

// An unfinished saved row can reach the form before config validation.
const slotWithoutItem = (slot: number) => ({ slot, item: null }) as unknown as SlotFilterFormData;

const CONTAINERS = {
    car: { type: ChestType.CAR, slot_filters: [{ slot: 1, item: fixtureItem("iron-plate") }, { slot: 2, item: fixtureItem("copper-plate") }], contents: [{ slot: 3, item: fixtureItem("coal"), count: 50 }] },
    tank: { type: ChestType.TANK, contents: [{ slot: 80, item: fixtureItem("iron-plate"), count: 100 }] },
    wagon: { type: ChestType.CARGO_WAGON, quality: 'legendary', slot_filters: [{ slot: 100, item: fixtureItem("iron-plate") }] },
    silo: { type: ChestType.ROCKET_SILO, recipe_quality: 'rare', crafting_speed: 2.5, productivity: 10, contents: [{ item: fixtureItem("iron-plate"), count: 100 }] },
    blockedCar: { type: ChestType.CAR, slot_filters: [{ slot: 1, item: fixtureItem("iron-plate") }, { slot: 2, blocked: true }, { slot: 3, blocked: true }] },
};

const containerOf = (form: ConfigFormData) => form.chests[0];
const formChest = (container: Record<string, unknown>) => containerOf(configToFormData(build(container)));

describe('cars, tanks, cargo wagons and rocket silos in the form', () => {
    it('preserves each container through files, saved builds and share links', async () => {
        for (const [, container] of Object.entries(CONTAINERS)) {
            const config = build(container);
            expect(ConfigSchema.parse(config)).toEqual(config);
            expect((readConfigFile(JSON.stringify(config)) as Config).chests![0]).toMatchObject({ id: 1, ...container });
            const saved = readSavedConfig(serializeConfig(configToFormData(config)))!;
            expect(formDataToConfig(saved)).toEqual(config);
            expect(JSON.stringify(formDataToConfig(saved).chests![0])).toBe(JSON.stringify({ id: 1, ...container }));
            const link = readShareHash(new URL(await encodeShareLink({ name: 'Container', config }, 'https://example.com/')).hash);
            if (link.kind !== 'link') throw new Error('not a share link');
            const shared = await decodeShareLink(link);
            if (shared.kind !== 'build') throw new Error('not a build');
            expect(shared.config).toEqual({ format: 2, ...config });
        }
    });

    it('adds each supported container to a config the generator accepts', () => {
        for (const type of [ChestType.CAR, ChestType.TANK, ChestType.CARGO_WAGON, ChestType.ROCKET_SILO]) {
            const form = addChest({ ...configToFormData(build(CONTAINERS.car)), chests: [] }, type);
            expect(formDataToConfig(form).chests).toEqual([{ id: 1, type }]);
            const config = { ...build(CONTAINERS.car), chests: [...formDataToConfig(form).chests!, ...build(CONTAINERS.car).chests!.slice(1)] };
            expect(() => validateConfig(ConfigSchema.parse(config))).not.toThrow();
        }
    });

    it('leaves out rows without an item and fields left unset, and keeps the rows the player filled in', () => {
        let form = configToFormData(build({ type: ChestType.CAR }));
        form = updateChest(form, 0, { slot_filters: [slotWithoutItem(1), { slot: 2, item: fixtureItem("iron-plate") }], contents: [{ slot: 3, item: null, count: 1 }] } as Partial<ChestFormData>);
        expect(formDataToConfig(form).chests![0]).toEqual({ id: 1, type: ChestType.CAR, slot_filters: [{ slot: 2, item: { name: "iron-plate", quality: "normal" } }], contents: [] });
        let silo = configToFormData(build(CONTAINERS.silo));
        silo = updateChest(silo, 0, { crafting_speed: undefined, productivity: undefined } as Partial<ChestFormData>);
        expect(Object.keys(formDataToConfig(silo).chests![0]).sort()).toEqual(['contents', 'id', 'recipe_quality', 'type']);
    });

    it('lets the generator say what is wrong with a slot, unchanged by the form', () => {
        const form = configToFormData(build({ type: ChestType.CAR, contents: [{ slot: 81, item: fixtureItem("iron-plate"), count: 10 }] }));
        expect(() => validateConfig(ConfigSchema.parse(formDataToConfig(form)))).toThrow('contents in slot 81, past its 80 slots');
        const refused = ConfigSchema.safeParse({ ...build(CONTAINERS.silo), chests: [{ ...CONTAINERS.silo, id: 1, storage_size: 4 }] });
        expect(refused.success).toBe(false);
        expect(refused.error?.issues[0].message).toContain('`storage_size` is refused on a car, a tank, a cargo wagon or a rocket silo');
    });
});

describe('switching chest types', () => {
    it('keeps the slot filters and contents from a car to a tank or a wagon, and the wagon quality back from a car', () => {
        const car = formChest(CONTAINERS.car);
        const wagon = switchedChest(car, ChestType.CARGO_WAGON);
        expect(wagon).toMatchObject({ type: ChestType.CARGO_WAGON, slot_filters: CONTAINERS.car.slot_filters, contents: CONTAINERS.car.contents });
        const legendary = { ...wagon, quality: 'legendary' } as ChestFormData;
        const tank = switchedChest(legendary, ChestType.TANK);
        expect(tank).not.toHaveProperty('quality');
        expect(switchedChest(tank, ChestType.CARGO_WAGON)).toMatchObject({ quality: 'legendary', slot_filters: CONTAINERS.car.slot_filters });
    });

    it('keeps a silo\'s settings and a buffer chest\'s through a switch to the other and back', () => {
        const silo = formChest(CONTAINERS.silo);
        const buffer = switchedChest(silo, ChestType.BUFFER_CHEST);
        expect(buffer).toMatchObject({ type: ChestType.BUFFER_CHEST, storage_size: 1, item_filter: null });
        const filled = { ...buffer, item_filter: fixtureItem("iron-plate"), storage_size: 8 } as ChestFormData;
        const back = switchedChest(filled, ChestType.ROCKET_SILO);
        const { _chest_settings: _memory, _uuid: _id, ...fields } = back;
        void _memory; void _id;
        expect(fields).toEqual({ id: 1, ...CONTAINERS.silo });
        expect(switchedChest(back, ChestType.BUFFER_CHEST)).toMatchObject({ item_filter: fixtureItem("iron-plate"), storage_size: 8 });
        const infinity = switchedChest(back, ChestType.INFINITY_CHEST);
        expect(infinity).toMatchObject({ type: ChestType.INFINITY_CHEST, item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 1 }] });
    });

    it('saves none of what it remembers', () => {
        const switched = switchedChest(switchedChest(formChest(CONTAINERS.car), ChestType.ROCKET_SILO), ChestType.CAR);
        const config = formDataToConfig({ ...configToFormData(build(CONTAINERS.car)), chests: [switched] });
        expect(config.chests).toEqual([{ id: 1, ...CONTAINERS.car }]);
    });
});

describe('the fields of each type', () => {
    const showFields = (chest: ChestFormData, dialog = false, onChange = vi.fn()) =>
        ({ ...show(<ChestFields chest={chest} item_names={['iron-plate', 'coal']} dialog={dialog} onChange={onChange} onSwitchType={vi.fn()} />), onChange });
    const slots = () => screen.getAllByRole('button', { name: /^Slot \d+: / });

    it.each([
        { type: 'car', items: ['coal'], quality: [] },
        { type: 'tank', items: ['iron-plate'], quality: [] },
        { type: 'wagon', items: [], quality: [qualityLabel('legendary')] },
    ] as const)('offers slot filters and contents on a $type, and the quality of a wagon only', ({ type, items, quality }) => {
        const chest = formChest(CONTAINERS[type]), name = chestLabel(chest);
        showFields(chest);
        expect(screen.getByRole('group', { name: `Filtered slots, ${name}` }).textContent).toMatch(/^Filtered slots.*Shift \+ right-click copies/);
        expect(screen.getByRole('button', { name: 'Fill unfiltered slots' })).toBeDefined();
        expect(screen.getByRole('group', { name: 'Contents' })).toBeDefined();
        expect(screen.queryAllByRole<HTMLInputElement>('button', { name: `Item of contents 1, ${name}` }).map(field => field.value)).toEqual(items);
        expect(screen.queryAllByRole('combobox', { name: `Quality, ${name}` }).map(field => field.textContent)).toEqual(quality);
    });

    it('offers a silo its recipe quality, crafting speed, productivity and contents, without slot filters', () => {
        const chest = formChest(CONTAINERS.silo);
        showFields(chest, true);
        expect(screen.getByRole('combobox', { name: `Recipe quality, ${chestLabel(chest)}` }).textContent).toBe(qualityLabel('rare'));
        expect(['Crafting Speed', 'Productivity (%)'].map(name => screen.getByRole<HTMLInputElement>('spinbutton', { name }).value)).toEqual(['2.5', '10']);
        expect(screen.getByRole('button', { name: 'Add contents' })).toBeDefined();
        expect(screen.queryByText('Filtered slots')).toBeNull();
    });

    it('shows the whole inventory and keeps filters beyond a downgraded wagon visible for correction', async () => {
        const { unmount } = showFields(formChest(CONTAINERS.car));
        expect(slots()).toHaveLength(80);
        expect(slots().at(-1)).toBe(screen.getByRole('button', { name: 'Slot 80: Unfiltered' }));
        unmount();

        const { user, onChange } = showFields(formChest({ ...CONTAINERS.wagon, quality: 'normal' }));
        expect(slots()).toHaveLength(40);
        expect(slots().at(-1)).toBe(screen.getByRole('button', { name: 'Slot 40: Unfiltered' }));
        expect(screen.getByText(/^Some filters are outside this inventory/)).toBeDefined();
        await user.click(screen.getByRole('button', { name: 'Remove filter for slot 100' }));
        expect(onChange).toHaveBeenCalledExactlyOnceWith({ slot_filters: [] });
    });

    it('says nothing of unfiltered slots when every slot is filtered or blocked', () => {
        showFields(containerChest(1, ChestType.CAR, { slot_filters: [...Array.from({ length: 5 }, (_, i) => ({ slot: i + 1, item: fixtureItem("iron-plate") })),
            ...Array.from({ length: 75 }, (_, i) => ({ slot: i + 6, blocked: true as const }))] }));
        expect(screen.getByText(slotCountsText({ filtered: 5, blocked: 75, free: 0 }))).toBeDefined();
        expect(screen.queryByText(/Unfiltered slots accept any item/)).toBeNull();
    });

    it('shows a slot blocked in the config as No item, and offers a way to block the remaining slots', async () => {
        const chest = formChest(CONTAINERS.blockedCar);
        const { user, onChange, announce } = showFields(chest);
        expect(slots().slice(1, 3)).toEqual(['Slot 2: Blocked (no-item)', 'Slot 3: Blocked (no-item)'].map(name => screen.getByRole('button', { name })));
        expect(screen.getByText(`${slotCountsText({ filtered: 1, blocked: 2, free: 77 })} · Unfiltered slots accept any item`)).toBeDefined();
        // the game draws no number in an empty slot's corner, and a filter faded
        expect(slots().map(slot => slot.textContent).join('')).toBe('');
        expect(getComputedStyle(slots()[0].firstElementChild!).opacity).toBe('0.45');
        expect(screen.getByText(/Middle-click a slot to set its filter, as in the game\./)).toBeDefined();
        await user.click(screen.getByRole('button', { name: 'Block unfiltered slots' }));
        expect(onChange).toHaveBeenCalledExactlyOnceWith({ slot_filters: [...CONTAINERS.blockedCar.slot_filters,
            ...Array.from({ length: 77 }, (_, i) => ({ slot: i + 4, blocked: true, _marker: 'no-item' }))] });
        expect(announce).toHaveBeenCalledWith(`Set no-item on 77 slots, ${chestLabel(chest)}.`);
        expect(() => validateConfig(ConfigSchema.parse(build(CONTAINERS.blockedCar)))).not.toThrow();
    });

    it('keeps the marker painted on a blocked slot in the form and saved builds, and saves it as blocked: true', () => {
        const car = formChest(CONTAINERS.car);
        if (car.type !== ChestType.CAR) throw new Error('not a car');
        const painted = { ...car, slot_filters: paintSlotFilters(paintSlotFilters(car.slot_filters ?? [], [2], fixtureItem("deconstruction-planner")), [3], fixtureItem("no-item")) };
        showFields(painted);
        expect(screen.getByRole('button', { name: 'Slot 2: Blocked (deconstruction-planner)' })).toBeDefined();
        expect(screen.getByRole('button', { name: 'Slot 3: Blocked (no-item)' })).toBeDefined();
        const saved = readSavedConfig(serializeConfig({ ...configToFormData(build(CONTAINERS.car)), chests: [painted] }))!;
        expect(containerOf(saved)).toMatchObject({ slot_filters: [{ slot: 1, item: { name: "iron-plate", quality: "normal" } }, { slot: 2, blocked: true, _marker: 'deconstruction-planner' }, { slot: 3, blocked: true, _marker: 'no-item' }] });
        expect(formDataToConfig(saved).chests![0]).toEqual({ ...build(CONTAINERS.car).chests![0],
            slot_filters: [{ slot: 1, item: { name: "iron-plate", quality: "normal" } }, { slot: 2, blocked: true }, { slot: 3, blocked: true }] });
    });

    it('shows a slot filter that names a marker as its item as that item filter, as its counts and the generator read it', () => {
        const chest = containerChest(1, ChestType.CAR, { slot_filters: [{ slot: 1, item: fixtureItem("iron-plate") }, { slot: 2, item: fixtureItem("deconstruction-planner") },
            { slot: 3, item: fixtureItem("no-item") }, { slot: 4, blocked: true }] });
        showFields(chest);
        expect(slots().slice(0, 4)).toEqual(['Slot 1: iron-plate filter', 'Slot 2: deconstruction-planner filter', 'Slot 3: no-item filter',
            'Slot 4: Blocked (no-item)'].map(name => screen.getByRole('button', { name })));
        expect(screen.getByText(/^3 filtered · 1 blocked · 76 free/)).toBeDefined();
    });
});

describe('belt-fed buffer chests', () => {
    const recipes: Record<string, RecipeInfo> = { 'iron-gear-wheel': { ingredients: [fixtureItem("iron-plate")], results: [fixtureItem("iron-gear-wheel")] } };
    const recipeInfo = ({ name }: import('clock-generator/light').RecipeRef) => recipes[name] ?? null;
    const itemsOf = (form: ConfigFormData, id: number) =>
        inferInserterItems(form.inserters.find(it => it.id === id)!, form.machines, form.belts, form.chests, recipeInfo, form.inserters);

    describe('an empty infinity chest that a belt arm fills', () => {
        describe('the items an arm shows', () => {
            it('infers the incoming belt item only for the intended empty chest', () => {
                expect(itemsOf(beltBufferForm(), 1)).toEqual([{ name: "iron-plate", quality: "normal" }]);
                expect(itemsOf(beltBufferForm(), 2)).toEqual([{ name: "iron-plate", quality: "normal" }]);

                expect(itemsOf(mixedBeltForm(), 1)).toEqual([]);
                expect(itemsOf(plainBufferForm(), 2)).toEqual([{ name: "iron-plate", quality: "normal" }]);

                const form = beltBufferForm({ chests: [infinityChest(1, { remove_unfiltered_items: false, item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 0 }] })] });
                form.inserters = form.inserters.filter(it => it.id !== 1);
                expect(itemsOf(form, 2)).toEqual([]);
            });
        });

        it('shows its item on its node in the flow graph, and says it holds it', () => {
            const form = beltBufferForm();
            const node = buildFlowGraph(form.machines, form.inserters, form.belts, form.chests).nodes.find(it => it.id === 'chest-1')!;
            expect(node.data.filter_icons).toEqual([fixtureItem("iron-plate")]);
            expect(node.ariaLabel).toContain('holds iron-plate');
        });

        it('names its item in the picker', () => {
            const form = beltBufferForm();
            const option = entityOptionsOf(form.machines, form.belts, form.chests, id => id.name,
                { inserters: form.inserters }).find(it => it.type === 'chest' && it.id === 1)!;
            expect(option.ingredient_icons).toEqual([fixtureItem("iron-plate")]);
        });

        describe('the items the timeline gives the chest', () => {
            it('are the belt\'s item', () => {
                const config = beltBufferConfig();
                expect(chestConfigItems(config.chests![0], config)).toEqual([fixtureItem("iron-plate")]);
            });

            it('are the filter rows of an infinity chest that no belt arm fills, as before', () => {
                const config = beltBufferConfig();
                const kept = { type: 'infinity-chest', id: 1, item_filter: [{ item_name: fixtureItem("copper-plate"), request_count: 0 }] } as NonNullable<Config['chests']>[number];
                const idle = { ...config, inserters: config.inserters.filter(it => it.id !== 1), chests: [kept] };
                expect(chestConfigItems(kept, idle)).toEqual([fixtureItem("copper-plate")]);
            });
        });

        describe('the repair that turns removal on for a recycler placing its results into the chest', () => {
            const recycler = (form: ConfigFormData): ConfigFormData => ({ ...form,
                machines: [...form.machines, machine(2, { recipe: { name: 'copper-cable-recycling', quality: 'normal' as const }, result_target: { type: 'chest', id: 1 } })] });
            const issue: InserterCoverageIssue = { kind: 'missing_output_inserter', machine_id: 2, recipe: { name: 'copper-cable-recycling', quality: 'normal' as const }, item_name: fixtureItem("copper-cable"), fix_options: [] };
            const transfer: OutputTransferSummary = { source: { type: 'machine', id: 2 }, mechanism: 'result-placement', status: 'known', physical_target: { type: 'chest', id: 1 },
                results: [{ item_name: fixtureItem("copper-cable"), direct: 'rejected', coverage: 'missing', inserters: [] }] };
            const options = (form: ConfigFormData) =>
                (directReceiverRemovalOptions as (...args: unknown[]) => unknown[])([issue], [transfer], form.chests, { inserters: form.inserters, belts: form.belts });

            it('offers the removal repair only where a belt arm does not fill the chest', () => {
                expect(options(recycler(beltBufferForm()))).toEqual([]);

                const form = recycler(beltBufferForm());
                const idle = { ...form, inserters: form.inserters.filter(it => it.id !== 1) };
                expect(options(idle)).toEqual([{ chest: idle.chests[0], index: 0 }]);
            });
        });

        describe('a repair clicked again while coverage still describes the old form', () => {
            const missing: InserterCoverageIssue = { kind: 'missing_input_inserter', machine_id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, item_name: fixtureItem("iron-plate"), fix_options: [] };
            const fixes: InserterFixOption[] = [{ type: 'new_belt', item_name: fixtureItem("iron-plate") }, { type: 'infinity_chest', item_name: fixtureItem("iron-plate") }];
            const taker = (fields: object) => (form: ConfigFormData): ConfigFormData => ({ ...form,
                inserters: form.inserters.map(it => it.id === 2 ? inserter(2, { ...it, ...fields }) : it) });

            it('rechecks a repair against the taker\'s current filter', () => {
                for (const fix of fixes) {
                    const prev = beltBufferForm();
                    expect(applyInserterFix(prev, missing, fix)).toBe(prev);
                    const allows = taker({ filters: [fixtureItem("copper-plate")], filter_mode: 'blacklist' })(beltBufferForm());
                    expect(applyInserterFix(allows, missing, fix)).toBe(allows);
                }

                for (const fix of fixes) {
                    const prev = taker({ filters: [fixtureItem("iron-plate")], filter_mode: 'blacklist' })(beltBufferForm());
                    expect(applyInserterFix(prev, missing, fix)).not.toBe(prev);
                }
            });
        });
    });
});

describe('inventory filter editing', () => {
    it('sizes slot grids from the supported game inventories and qualities', () => {
        for (const type of ['car', 'tank', 'cargo-wagon'] as const) {
            for (const quality of MACHINE_QUALITIES) {
                expect(containerSlotCount({ type, quality })).toBe(FactorioDataService.containerSlots(type, quality));
            }
        }
    });

    it('paints thirty slots in either drag direction, preserves other filters and does not mutate the original', () => {
        const filters = [{ slot: 1, item: fixtureItem("iron-plate") }, { slot: 50, item: fixtureItem("copper-plate") }];
        const forward = paintSlotFilters(filters, slotRange(1, 30), fixtureItem("lithium"));
        expect(forward).toEqual(paintSlotFilters(filters, slotRange(30, 1), fixtureItem("lithium")));
        expect(forward.filter(filter => sameItem(filter.item, fixtureItem("lithium"))).map(filter => filter.slot)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
        expect(forward.find(filter => filter.slot === 50)).toEqual(filters[1]);
        expect(filters).toEqual([{ slot: 1, item: fixtureItem("iron-plate") }, { slot: 50, item: fixtureItem("copper-plate") }]);
    });

    it('clears a chosen slot without renumbering the remaining filters or dropping filters past the current inventory', () => {
        const filters = [{ slot: 1, item: fixtureItem("lithium") }, { slot: 2, item: fixtureItem("iron-plate") }, { slot: 100, item: fixtureItem("copper-plate") }];
        expect(paintSlotFilters(filters, [1], null)).toEqual(filters.slice(1));
    });

    it('replaces a pasted filter instead of adding a duplicate slot', () => {
        const filters = [{ slot: 2, item: fixtureItem("iron-plate") }, { slot: 5, item: fixtureItem("lithium") }];
        const pasted = paintSlotFilters(filters, [2], filters[1].item);
        expect(pasted).toEqual([{ slot: 2, item: { name: "lithium", quality: "normal" } }, { slot: 5, item: { name: "lithium", quality: "normal" } }]);
        expect(paintSlotFilters(pasted, [2], fixtureItem("lithium"))).toEqual(pasted);
    });

    it('paints a marker as a blocked slot that remembers it, and shows a blocked slot of unknown marker as No item', () => {
        const painted = paintSlotFilters([{ slot: 1, item: fixtureItem("iron-plate") }], [2, 3], fixtureItem("deconstruction-planner"));
        expect(painted).toEqual([{ slot: 1, item: { name: "iron-plate", quality: "normal" } }, { slot: 2, blocked: true, _marker: 'deconstruction-planner' }, { slot: 3, blocked: true, _marker: 'deconstruction-planner' }]);
        expect(painted.map(shownSlotFilter)).toEqual([{ name: "iron-plate", quality: "normal" }, { name: "deconstruction-planner", quality: "normal" }, { name: "deconstruction-planner", quality: "normal" }]);
        expect(shownSlotFilter({ slot: 4, blocked: true })).toEqual(fixtureItem("no-item"));
        expect(paintSlotFilters(painted, [2], fixtureItem("coal"))[1]).toEqual({ slot: 2, item: { name: "coal", quality: "normal" } });
    });
});

describe('the count of an inventory', () => {
    it('counts each slot once, filtered, blocked or free, and none past the last', () => {
        const filters = [
            { slot: 1, item: fixtureItem("iron-plate") }, { slot: 2, item: fixtureItem("iron-plate") }, { slot: 3, blocked: true as const },
            slotWithoutItem(4), { slot: 41, item: fixtureItem("coal") }, { slot: 42, blocked: true as const },
        ];
        expect(slotCounts(filters, 40)).toEqual({ filtered: 2, blocked: 1, free: 37 });
        expect(slotCountsText(slotCounts(filters, 40))).toBe('2 filtered · 1 blocked · 37 free');
        // a wagon of 30 filtered and 10 blocked slots has none free (the UX review's wagon)
        const wagon = [...slotRange(1, 30).map(slot => ({ slot, item: fixtureItem("iron-ore") })), ...slotRange(31, 40).map(slot => ({ slot, blocked: true as const }))];
        expect(slotCountsText(slotCounts(wagon, 40))).toBe('30 filtered · 10 blocked · 0 free');
    });
});

describe('infinity chests', () => {
    const config: Config = {
        setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
        belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }, { ingredient: null, stack_size: 1 }] }],
        inserters: [{ id: 1, source: { type: 'belt', id: 1, pickup_length: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 4 }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
    };

    it('retains empty disposal filters and the removal switch through import, saved builds, export and share links', async () => {
        const form = configToFormData(config), saved = readSavedConfig(serializeConfig(form))!;
        expect(formDataToConfig(saved)).toEqual(config);
        expect(ConfigSchema.parse(formDataToConfig(saved))).toEqual(config);
        const link = readShareHash(new URL(await encodeShareLink({ name: 'Disposal', config }, 'https://example.com/')).hash);
        expect(link.kind).toBe('link');
        if (link.kind === 'link') {
            const result = await decodeShareLink(link);
            expect(result.kind).toBe('build');
            if (result.kind === 'build') expect(result.config).toEqual({ format: 2, ...config });
        }
    });

    it('keeps an unchecked empty chest as an editable saved draft while strict simulation validation explains how to fix it', () => {
        // fed by a machine's output: a belt pickup that moves an item into it would make it a chest of that item, which parses
        const draft = { ...config, inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 4 }],
            chests: [{ ...config.chests![0], remove_unfiltered_items: false }] } as Config;
        expect(ConfigSchema.safeParse(draft).success).toBe(false);
        expect(parseFormConfig(ConfigSchema, draft).success).toBe(true);
        const form = configToFormData(draft);
        expect(formDataToConfig(readSavedConfig(serializeConfig(form))!)).toEqual(draft);
        expect(configKeyOf(draft)).not.toBe(configKeyOf(config));
    });

    it('infers incoming items for disposal without inferring an arbitrary outgoing supply', () => {
        const form = configToFormData(config), route = form.inserters[0];
        expect(inferInserterItems(route, form.machines, form.belts, form.chests)).toEqual([{ name: "iron-gear-wheel", quality: "normal" }]);
        expect(inferInserterItems({ ...route, source: route.sink, sink: { type: 'belt', id: 1 } }, form.machines, form.belts, form.chests)).toEqual([]);
        expect(entityOptionsOf(form.machines, form.belts, form.chests, id => id.name).find(option => option.type === 'chest')?.sublabel).toBe('Removes all incoming items');
        const graph = buildFlowGraph(form.machines, form.inserters, form.belts, form.chests);
        expect(graph.nodes.find(node => node.id === 'chest-1')?.data.sublabel).toBe('Removes all incoming items');
    });

    it('remembers the removal switch through chest type changes without losing the previous buffer item', () => {
        const form = configToFormData(config);
        const buffer = switchedChest(form.chests[0], ChestType.BUFFER_CHEST);
        const restored = switchedChest(buffer, ChestType.INFINITY_CHEST);
        expect(restored).toMatchObject({ item_filter: [], remove_unfiltered_items: true });
        const old_buffer = bufferChest(2, { item_filter: fixtureItem("iron-plate") });
        expect(switchedChest(switchedChest(old_buffer, ChestType.INFINITY_CHEST, true), ChestType.BUFFER_CHEST)).toMatchObject(old_buffer);
    });

    const stock = [{ item_name: fixtureItem("iron-plate"), request_count: 100 }];
    it.each([
        { why: 'without filters', filters: [], remove: true },
        { why: 'with a filter, removal off', filters: stock, remove: false },
        { why: 'with a filter, removal on', filters: stock, remove: true },
    ])('keeps the shared editor focused on controls without repeating the category explanation, $why', async ({ filters, remove }) => {
        const onChange = vi.fn();
        const { user } = show(<InfinityChestSettings chest={infinityChest(1, { item_filter: filters, remove_unfiltered_items: remove })} onChange={onChange} />);
        const removal = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Also remove unfiltered items' });
        expect(removal.checked).toBe(remove);
        expect(screen.queryByText(/Maintains configured stock/)).toBeNull();
        expect(screen.queryAllByRole('button').filter(button => button.getAttribute('aria-haspopup') === 'dialog')).toEqual([]);
        await user.click(removal);
        expect(onChange).toHaveBeenCalledExactlyOnceWith(!remove);
    });

    it('normalizes omitted filters and strips empty UI slots without losing the disposal switch', () => {
        const parsed = ConfigSchema.parse({ ...config, chests: [{ id: 1, type: 'infinity-chest', remove_unfiltered_items: true }] });
        expect((parsed.chests![0] as { item_filter: unknown }).item_filter).toEqual([]);
        const form = configToFormData(parsed);
        form.chests[0] = { ...form.chests[0], type: 'infinity-chest', item_filter: [{ item_name: null, request_count: 1 }] };
        expect(formDataToConfig(form).chests![0]).toEqual({ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true });
    });
});

it('keeps silo speed and productivity readable in the row summary', () => {
    const chest = { type: ChestType.ROCKET_SILO, id: 1, _uuid: 'silo-1', crafting_speed: 2.500000001, productivity: 0.0001 } as const;
    show(<ContainerChestSummary chest={chest} />);
    expect(screen.getByText(/Speed 2\.5× · Productivity 0\.0001%/)).toBeTruthy();
});

it('announces the Delete shortcut on filled chest filter slots', async () => {
    const onRemoveFilter = vi.fn();
    const { user } = show(<ChestFilterSlotSelector filters={[{ item_name: fixtureItem('iron-plate'), quantity: 5 }]}
        item_names={['iron-plate']} onFilterChange={vi.fn()} onRemoveFilter={onRemoveFilter} />);
    const filled = screen.getByRole('button', { name: /^Filter 1:/ });
    const empty = screen.getByRole('button', { name: 'Configure filter 2' });
    expect(filled.getAttribute('aria-keyshortcuts')).toBe('Delete');
    expect(empty.hasAttribute('aria-keyshortcuts')).toBe(false);
    await user.tab();
    expect(document.activeElement).toBe(filled);
    await user.keyboard('{Delete}');
    expect(onRemoveFilter).toHaveBeenCalledWith(0);
});
