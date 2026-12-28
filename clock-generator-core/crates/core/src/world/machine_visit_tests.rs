//! The short ways through a machine's tick against its whole visit: `World::run_tick` takes the lean step or sleeps where
//! it may, `World::run_machine` never does. Both must leave every machine alike at every tick.
use super::tests::{buffer_chest, burner_machine, gear_machine, world_of};
use super::*;

/// A fixed sequence of numbers (xorshift64*)
struct Draw(u64);

impl Draw {
    fn below(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 33) % n
    }
}

/// Machines without a target (one with a productivity bar, one that burns fuel), one that places into a chest and one that
/// places into another machine. Items: 0 plate, 1 gear, 3 fuel
fn machines_of_each_kind() -> World {
    let mut burner = burner_machine(1.0);
    burner.crafting_speed = 40.0;
    let mut into_chest = gear_machine(0.7, 40.0);
    into_chest.results = vec![(1, 100.0)];
    into_chest.target = Some(Target::Container { container: 0, trunk_only: true });
    let mut into_machine = gear_machine(0.9, 0.0);
    into_machine.results = vec![(1, 100.0)];
    into_machine.target = Some(Target::Machine { machine: 4, inputs: vec![Some((InvKind::Inventory, 8.0))] });
    let mut chest = buffer_chest(5.0);
    chest.kind = ContainerKind::Single { item: 1, capacity: 5.0 };
    chest.inventory.records = vec![(1, 0.0)];
    let mut world = world_of(vec![gear_machine(0.8, 130.0), burner, into_chest, into_machine, gear_machine(0.3, 0.0)], vec![chest]);
    for machine in &mut world.machines {
        machine.bonus_margin = Some(Default::default());
    }
    world
}

/// What a hand may do between two machine passes: give ingredients or fuel, take a product, take from the chest
fn disturb(world: &mut World, kind: u64, m: usize, amount: f64) {
    let machine = &mut world.machines[m];
    match kind {
        0 | 1 => {
            for k in 0..machine.inputs.len() {
                let item = machine.inputs[k].item;
                if machine.inventory.get(item) < 60.0 {
                    machine.inventory.add(item, amount * 10.0);
                }
            }
        }
        2 | 3 => {
            let item = machine.output_item.unwrap();
            let taken = machine.inventory.get(item).min(amount);
            machine.inventory.remove(item, taken);
            machine.window_opening_take_decider = Some(1.0);
        }
        4 if machine.burner.is_some() => machine.fuel_inventory.add(3, 1.0),
        5 => {
            let taken = world.containers[0].inventory.get(1).min(amount);
            world.containers[0].inventory.remove(1, taken);
        }
        _ => {}
    }
}

#[test]
fn the_tick_leaves_every_machine_as_its_whole_visit_does() {
    for seed in 1..=8 {
        let mut draw = Draw(seed);
        let (mut world, mut whole) = (machines_of_each_kind(), machines_of_each_kind());
        for tick in 0..4000 {
            // quiet spells let machines sleep and crafts go on undisturbed
            if tick % 400 < 250 && draw.below(3) == 0 {
                let (kind, m, amount) = (draw.below(7), draw.below(5) as usize, (1 + draw.below(4)) as f64);
                disturb(&mut world, kind, m, amount);
                disturb(&mut whole, kind, m, amount);
            }
            world.run_tick().unwrap();
            for m in 0..whole.machines.len() {
                whole.run_machine(m).unwrap();
            }
            for (m, (a, b)) in world.machines.iter().zip(&whole.machines).enumerate() {
                assert_eq!(format!("{a:?}"), format!("{b:?}"), "seed {seed}, tick {tick}, machine {m}");
            }
            assert_eq!(format!("{:?}", world.containers), format!("{:?}", whole.containers), "seed {seed}, tick {tick}");
        }
        assert!(world.machines.iter().all(|m| m.craft_count > 0), "seed {seed}: every machine crafted");
    }
}

/// The place a record is looked for first is no promise: any place, and one that later writes made wrong, gives what the
/// search gives
#[test]
fn a_wrong_place_of_a_record_gives_the_same_quantity() {
    let mut inventory = Inventory { records: vec![(4, 1.0), (2, 2.0)], constant: false, writes: 0 };
    let same = |inventory: &Inventory| {
        for item in 0..6 {
            for near in [0, 1, 2, 3, usize::MAX] {
                assert_eq!(inventory.get_near(item, near), inventory.get(item), "item {item} at {near}");
            }
        }
    };
    same(&inventory);
    inventory.add(5, 3.0);
    same(&inventory);
    inventory.records.swap(0, 2);
    same(&inventory);
}
