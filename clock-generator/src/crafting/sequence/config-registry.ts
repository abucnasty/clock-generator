import { itemLabel } from "../../data/item-ref";
import { sameItem } from "../../data/item-ref";
import assert from "../../common/assert";
import { orderByMachineDependencies } from "../../common/order-by-machine-dependencies";
import type { Config } from "../../config";
import { assertBlacklistedBeltSinks } from "../../config/inserter-scope";
import { withBurnedFuels } from "../../config/supplied-fuel";
import { withBeltBuffers } from "../../config/modelled-chest";
import { Belt, Chest, Entity, EntityId, EntityRegistry, Inserter, InserterFactory, Machine } from "../../entities";
import { itemsPutInto, type PutIntoView } from "../../entities/chest/items-put-into";
import { FactorioDataService } from "../../data/factorio-data-service";
import { MiningDrill } from "../../entities/drill/mining-drill";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { type BuildCopies, copyEntriesOf, twinOf } from "./build-copies";

interface KeptRegistry {
    revision: number;
    members: readonly (readonly [string, unknown])[];
    registry: EntityRegistry;
}

/** The registries made while a generation runs, by the machine list of their config */
let kept: WeakMap<object, KeptRegistry[]> | undefined;

/**
 * Keeps the registries made while `work` runs: a config whose members are the ones a registry was made of gets that
 * registry again. `work` must not change a config in place.
 */
export function withRegistriesKept<T>(work: () => T): T {
    if (kept !== undefined) return work();
    kept = new WeakMap();
    try {
        return work();
    } finally {
        kept = undefined;
    }
}

/**
 * The entities of a config: belts, machines, chests, inserters and drills, without any state; with `copies`, each later
 * copy's entities after the config's own (build-copies.ts). It is only read: a generation shares it between its readers
 */
export function createEntityRegistryFromConfig(config: Config, copies?: BuildCopies): EntityRegistry {
    if (kept === undefined || copies !== undefined) return madeRegistry(config, copies);
    const members = Object.entries(config);
    const revision = FactorioDataService.data_revision;
    const of_machines = kept.get(config.machines) ?? [];
    const same = of_machines.find(it => it.revision === revision && it.members.length === members.length
        && it.members.every(([name, value], index) => name === members[index][0] && value === members[index][1]));
    if (same !== undefined) return same.registry;
    const registry = madeRegistry(config);
    if (of_machines.length >= MAX_KEPT_OF_MACHINES) of_machines.shift();
    of_machines.push({ revision, members, registry });
    kept.set(config.machines, of_machines);
    return registry;
}

const MAX_KEPT_OF_MACHINES = 16;

function madeRegistry(given: Config, copies?: BuildCopies): EntityRegistry {
    assertBlacklistedBeltSinks(given);
    // a burner that names no fuel burns the one the build supplies to it (supplied-fuel.ts); a later copy's entry keeps it.
    // An infinity chest that keeps what a belt pickup gives it is a chest of that item, in every copy (modelled-chest.ts)
    const config = withBeltBuffers(withBurnedFuels(given));
    const made = config.setpoint.counts === "destroyed" ? undefined : config.setpoint.item;
    const entity_registry = new EntityRegistry();

    const facts = laneFactsOfConfig(config);
    const inserter_factory = new InserterFactory(entity_registry, facts);

    config.belts.forEach(belt_config => {
        entity_registry.add(Belt.fromConfig(belt_config));
    })

    config.machines.forEach(machine_config => {
        entity_registry.add(Machine.fromConfig(machine_config, made))
    });

    const chests = config.chests

    if (chests) {
        chests.forEach(chest_config => {
            entity_registry.add(Chest.fromConfig(chest_config, itemsPutInto(config, chest_config.id, registryPutIntoView(entity_registry))))
        })
    }

    config.inserters.forEach((inserter_config, index) => {
        entity_registry.add(inserter_factory.fromConfig(inserter_config.id ?? (index + 1), inserter_config))
    });

    const drills = config.drills

    if (drills) {
        drills.configs.forEach(drill_config => {
            entity_registry.add(MiningDrill.fromConfig(drill_config))
        })
    }

    // a later copy's belt has the lane facts of the config's belt it copies
    const twin = (belt_id: number) => twinOf(EntityId.forBelt(belt_id)).number;
    const copy_factory = new InserterFactory(entity_registry, {
        of: (belt_id, lane) => facts.of(twin(belt_id), lane),
        lanesOf: belt_id => facts.lanesOf(twin(belt_id)),
    });
    copies?.later.forEach((holds, index) => {
        const entries = copyEntriesOf(config, index + 1, holds);
        entries.belts.forEach(belt => entity_registry.add(Belt.fromConfig(belt)));
        entries.machines.forEach(machine => entity_registry.add(Machine.fromConfig(machine, made)));
        entries.chests.forEach(chest => entity_registry.add(Chest.fromConfig(chest,
            itemsPutInto(config, twinOf(EntityId.forChest(chest.id)).number, registryPutIntoView(entity_registry)))));
        entries.inserters.forEach(({ id, entry }) => entity_registry.add(copy_factory.fromConfig(id, entry)));
        entries.drills.forEach(drill => entity_registry.add(MiningDrill.fromConfig(drill)));
    });

    for (const source of entity_registry.getAll().filter(Entity.isMachine)) {
        const target = source.result_target === undefined ? null : entity_registry.getEntityById(source.result_target);
        if (target === null || !Entity.isMachine(target)) continue;
        for (const output of source.outputs.filter(output => target.inputs.has(output.item_name))) {
            const another = entity_registry.getAll().some(entity =>
                Entity.isInserter(entity) ? entity.sink.entity_id.id === target.entity_id.id && entity.filtered_items.has(output.item_name)
                    : Entity.isDrill(entity) ? entity.sink_id.id === target.entity_id.id && sameItem(entity.item.name, output.item_name)
                        : Entity.isMachine(entity) && entity !== source && entity.result_target?.id === target.entity_id.id
                            && entity.outputs.some(result => sameItem(result.item_name, output.item_name)));
            assert(!another, `Machine ${target.entity_id.number} gets ${itemLabel(output.item_name)} from Machine ${source.entity_id.number} and another source. `
                + "A clock for several sources of an item placed directly into a machine is not planned yet.");
        }
    }
    return entity_registry;
}

/** The machines' products and the belts' lanes as the entities of the registry give them */
function registryPutIntoView(entity_registry: EntityRegistry): PutIntoView {
    return {
        machineOutputs: id => {
            const machine = entity_registry.getEntityById(EntityId.forMachine(id));
            return machine !== null && Entity.isMachine(machine) ? machine.outputs.map(output => output.item_name) : [];
        },
        beltItems: id => {
            const belt = entity_registry.getEntityById(EntityId.forBelt(id));
            return belt !== null && Entity.isBelt(belt) ? belt.lanes.map(lane => lane.ingredient_name) : [];
        },
    };
}

/**
 * Orders inserters so that every inserter pulling from a machine is updated before any inserter
 * feeding that machine. Otherwise an input inserter evaluated earlier in the same tick still sees
 * the machine as output blocked. The registry uses this order when listing the machine's inserters.
 */
export function orderInsertersDownstreamFirst<T>(items: readonly T[], inserterOf: (item: T) => Inserter): T[] {
    return orderByMachineDependencies(items,
        item => EntityId.isMachine(inserterOf(item).source.entity_id) ? inserterOf(item).source.entity_id.id : undefined,
        item => inserterOf(item).sink.entity_id.id);
}
