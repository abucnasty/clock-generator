import { itemLabel } from "../../data/item-ref";
import { sameItem, type ItemRef } from "../../data/item-ref";
import assert from "../../common/assert";
import { orderByMachineDependencies } from "../../common/order-by-machine-dependencies";
import type { Config, RocketSiloConfig } from "../../config";
import { assertBlacklistedBeltSinks } from "../../config/inserter-scope";
import { withByProductLanes } from "../../config/by-product-lanes";
import { withGameSpeeds } from "../../config/game-speeds";
import { withBurnedFuels } from "../../config/supplied-fuel";
import { withBeltBuffers } from "../../config/modelled-chest";
import { Belt, Chest, Entity, EntityId, EntityRegistry, Inserter, InserterFactory, Machine } from "../../entities";
import { RocketSiloChest } from "../../entities/chest/rocket-silo-chest";
import { itemsPutInto, type PutIntoView } from "../../entities/chest/items-put-into";
import { MiningDrill } from "../../entities/drill/mining-drill";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { type BuildCopies, copyEntriesOf, twinOf } from "./build-copies";

/**
 * The entities of a config: belts, machines, chests, inserters and drills, without any state; with `copies`, each later
 * copy's entities after the config's own (build-copies.ts)
 */
export function createEntityRegistryFromConfig(given: Config, copies?: BuildCopies): EntityRegistry {
    assertBlacklistedBeltSinks(given);
    // a burner that names no fuel burns the one the build supplies to it (supplied-fuel.ts); a later copy's entry keeps it.
    // An infinity chest that keeps what a belt pickup gives it is a chest of that item, in every copy (modelled-chest.ts).
    // A rounded crafting speed is the game's (game-speeds.ts)
    const config = withBeltBuffers(withBurnedFuels(withGameSpeeds(withByProductLanes(given))));
    const made = config.setpoint.counts === "destroyed" ? undefined : config.setpoint.item;
    const entity_registry = new EntityRegistry();
    entity_registry.made_target = made;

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
        chests.forEach((chest_config, index) => {
            const items_put_in = itemsPutInto(config, chest_config.id, registryPutIntoView(entity_registry));
            const silo = given.chests![index];
            if (silo.type === "rocket-silo" && silo.remove_cargo === true) assertOnlyCargo(silo, items_put_in);
            entity_registry.add(Chest.fromConfig(chest_config, items_put_in));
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

/** Refuses what a rocket silo whose cargo is taken out continuously does not take as cargo, as the engine does for a silo that keeps it */
function assertOnlyCargo(config: RocketSiloConfig, items_put_in: readonly ItemRef[]): void {
    assert(config.contents === undefined, `Rocket silo ${config.id} has contents at the start, which is not supported yet: the silo must start empty.`);
    const silo = RocketSiloChest.fromConfig(config);
    for (const item of items_put_in) {
        assert(!silo.toInput(item), `Rocket silo ${config.id} uses ${itemLabel(item)} for rocket parts, which is not modelled yet. Only its cargo is taken out continuously.`);
        assert(silo.getCapacity(item) > 0, `${itemLabel(item)} is too heavy for the rocket of rocket silo ${config.id}.`);
    }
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
