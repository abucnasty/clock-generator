//! A rocket silo taken as a chest (entities/chest/rocket-silo-chest.ts, components/weight-storage.ts): its rocket
//! inventory, a slot inventory that grows a slot at a time and is filled up to the weight the rocket lifts
//! (state/slot-inventory.ts with `weight_limit` and no `slot_filters`). The input slots are refused by name before the
//! run (config.rs), so every item the build brings goes into the rocket inventory, and its totals are the container's
//! `inventory`.
#![forbid(unsafe_code)]

use crate::numbers::{js_max, js_min};
use crate::world::{Item, SlotCell, SlotFilter};

/// The rocket inventory's slots and weight (SlotInventoryState, growing, with a weight limit), and what the build puts
/// in and takes out (as the slot chest's `put_in` and `gives`)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct WeightSlots {
    /// Every slot pushed so far, in order; an emptied slot stays (item None)
    pub slots: Vec<SlotCell>,
    /// The stack of every item of the build
    pub stack_sizes: Vec<f64>,
    /// An item's weight in 1/65536 parts (`weightUnitsOf`), None where the data has none (no such item reaches it)
    pub weights: Vec<Option<f64>>,
    /// The rocket's lift weight in 1/65536 parts (`weightUnits(lift_weight)`)
    pub lift: f64,
    /// The weight held, in the same parts
    pub used: f64,
    /// The items the build puts into it (itemsPutInto): its fullness reads them
    pub put_in: Vec<Item>,
    /// What it gives (`getItemFilters`: its contents, none, then the items put in, input items refused)
    pub gives: Vec<Item>,
    /// The record's bound on its slots (record.rs, layout.mjs); not state
    pub slot_cap: usize,
}

impl WeightSlots {
    fn weight_of(&self, item: Item) -> f64 {
        self.weights[item].expect("a rocket silo asked of an item without a weight (refused at the config)")
    }

    /// `roomFor` of a growing inventory with a weight limit: `max(0, min(Infinity, floor((limit - used) / weight)))`
    pub fn room_for(&self, item: Item) -> f64 {
        let room = js_min(f64::INFINITY, ((self.lift - self.used) / self.weight_of(item)).floor());
        js_max(0.0, room)
    }

    /// `addQuantity`: the slots holding the item topped up, then the empty slots filled, then new slots pushed, each in
    /// slot order; the weight held grows by weight times amount
    pub fn add(&mut self, item: Item, amount: f64) {
        assert!(amount >= 0.0, "Cannot add negative amount: {amount}");
        let room = self.room_for(item);
        assert!(amount <= room, "No room for {amount} of item {item}: {room} fit");
        let stack = self.stack_sizes[item];
        let mut left = amount;
        let fill = |slot: &mut SlotCell, left: &mut f64| {
            let put = js_min(*left, stack - slot.count);
            if put > 0.0 {
                slot.item = Some(item);
                slot.count += put;
                *left -= put;
            }
        };
        for slot in self.slots.iter_mut() {
            if left > 0.0 && slot.item == Some(item) {
                fill(slot, &mut left);
            }
        }
        for slot in self.slots.iter_mut() {
            if left > 0.0 && slot.item.is_none() {
                fill(slot, &mut left);
            }
        }
        while left > 0.0 {
            self.slots.push(SlotCell { filter: SlotFilter::Free, item: None, count: 0.0 });
            let last = self.slots.len() - 1;
            fill(&mut self.slots[last], &mut left);
        }
        self.used += self.weight_of(item) * amount;
    }

    /// `removeQuantity`: from the last slot holding the item backwards, an emptied slot kept; the caller checked the
    /// totals hold the amount
    pub fn remove(&mut self, item: Item, amount: f64) {
        assert!(amount >= 0.0, "Cannot remove negative amount: {amount}");
        let mut left = amount;
        for slot in self.slots.iter_mut().rev() {
            if left <= 0.0 {
                break;
            }
            if slot.item != Some(item) {
                continue;
            }
            let taken = js_min(left, slot.count);
            slot.count -= taken;
            left -= taken;
            if slot.count == 0.0 {
                slot.item = None;
            }
        }
        self.used -= self.weight_of(item) * amount;
    }

    /// The item of each slot that holds one, last slot first (`lastItemAmong`)
    pub fn items_last_first(&self) -> Vec<Item> {
        self.slots.iter().rev().filter_map(|s| s.item).collect()
    }

    /// The record's bound on its slots: over the items it gives, the slots its whole lift fills of each, one more each
    pub fn slot_cap_of(lift: f64, gives: &[Item], weights: &[Option<f64>], stack_sizes: &[f64]) -> usize {
        gives
            .iter()
            .map(|&i| weights[i].map_or(0.0, |w| ((lift / w).floor() / stack_sizes[i]).ceil()) as usize + 1)
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two items: 0 of stack 50 and weight 4000 kg, 1 of stack 100 and weight 2000 kg, a lift of 1,000,000 kg (the
    /// cases of weight-storage's and slot-inventory's TypeScript tests, in the game's units)
    fn silo() -> WeightSlots {
        WeightSlots {
            slots: vec![],
            stack_sizes: vec![50.0, 100.0],
            weights: vec![Some(4000.0 * 65536.0), Some(2000.0 * 65536.0)],
            lift: 1_000_000.0 * 65536.0,
            used: 0.0,
            put_in: vec![0, 1],
            gives: vec![0, 1],
            slot_cap: 0,
        }
    }

    #[test]
    fn a_rocket_inventory_grows_by_weight_and_gives_from_its_last_slot() {
        let mut s = silo();
        assert_eq!(s.room_for(0), 250.0);
        assert_eq!(s.room_for(1), 500.0);
        s.add(0, 0.0);
        assert!(s.slots.is_empty(), "an add of 0 pushes no slot");
        s.add(0, 16.0);
        s.add(1, 120.0);
        s.add(0, 40.0);
        // item 0 tops up its slot (16 + 34), then a new slot (6); item 1 filled one slot (100) and a new one (20)
        let held: Vec<(Option<Item>, f64)> = s.slots.iter().map(|c| (c.item, c.count)).collect();
        assert_eq!(held, vec![(Some(0), 50.0), (Some(1), 100.0), (Some(1), 20.0), (Some(0), 6.0)]);
        assert_eq!(s.used, (56.0 * 4000.0 + 120.0 * 2000.0) * 65536.0);
        assert_eq!(s.room_for(0), ((1_000_000.0 - 224_000.0 - 240_000.0) / 4000.0_f64).floor());
        assert_eq!(s.items_last_first(), vec![0, 1, 1, 0]);
        s.remove(0, 10.0);
        // the last slot of item 0 first (6), then back to the first (4 of 50)
        let held: Vec<(Option<Item>, f64)> = s.slots.iter().map(|c| (c.item, c.count)).collect();
        assert_eq!(held, vec![(Some(0), 46.0), (Some(1), 100.0), (Some(1), 20.0), (None, 0.0)]);
        // an emptied slot stays, and is filled before a new one is pushed
        s.add(1, 90.0);
        let held: Vec<(Option<Item>, f64)> = s.slots.iter().map(|c| (c.item, c.count)).collect();
        assert_eq!(held, vec![(Some(0), 46.0), (Some(1), 100.0), (Some(1), 100.0), (Some(1), 10.0)]);
        assert_eq!(s.items_last_first(), vec![1, 1, 1, 0]);
    }

    /// A silo as a container of the World, of items with these (stack, weight in kg), all put in by the build
    fn container(items: &[(f64, f64)]) -> crate::world::Container {
        let all: Vec<Item> = (0..items.len()).collect();
        crate::world::Container {
            kind: crate::world::ContainerKind::Weight(WeightSlots {
                slots: vec![],
                stack_sizes: items.iter().map(|i| i.0).collect(),
                weights: items.iter().map(|i| Some(crate::numbers::js_round(i.1 * 65536.0))).collect(),
                lift: 1_000_000.0 * 65536.0,
                used: 0.0,
                put_in: all.clone(),
                gives: all.clone(),
                slot_cap: 0,
            }),
            inventory: crate::world::Inventory { records: all.iter().map(|&i| (i, 0.0)).collect(), constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        }
    }

    /// weight-storage.test.ts "takes any other item into its rocket inventory up to the weight the rocket lifts, in part
    /// when a hand does not fit" (iron plate: stack 100, 1000 kg)
    #[test]
    fn a_silo_takes_a_hand_in_part_at_the_weight_the_rocket_lifts() {
        let mut c = container(&[(100.0, 1000.0)]);
        for _ in 0..62 {
            c.insert(0, 16.0);
        }
        assert_eq!(c.accepts_item(0, 16.0), 8.0);
        assert_eq!(c.accepts(16.0), 8.0);
        assert_eq!(c.space_for(0), 8.0);
        assert!(c.accepts_hand(Some(0), &[0]));
        c.insert(0, 8.0);
        assert!(c.is_full_for(0));
        assert!(c.is_full());
        assert!(!c.accepts_hand(None, &[0]));
        assert_eq!(c.current_quantity(0), 1000.0);
        assert_eq!(c.current_total(), 1000.0);
    }

    /// weight-storage.test.ts "puts the ingredients into the rocket inventory when its recipe is of another quality":
    /// iron plate 50, processing unit 48, low density structure 48, rocket fuel 55 end at exactly the lift weight (the
    /// processing unit's weight is 3333.3333282470703 kg in the data)
    #[test]
    fn four_items_end_at_exactly_the_lift_weight() {
        let mut c = container(&[(100.0, 1000.0), (100.0, 3333.3333282470703), (50.0, 5000.0), (20.0, 10000.0)]);
        assert_eq!(c.space_for(1), 300.0);
        for (item, amount) in [(0, 50.0), (1, 48.0), (2, 48.0), (3, 55.0)] {
            c.insert(item, amount);
        }
        for item in 0..4 {
            assert_eq!(c.space_for(item), 0.0, "item {item}");
        }
        assert_eq!(c.current_quantity(3), 55.0);
        // the last slot's item is given first, and an emptied slot gives the one before it
        assert_eq!(c.slot_items_last_first()[0], 3);
        c.take(3, 55.0);
        assert_eq!(c.slot_items_last_first()[0], 2);
        assert!(!c.is_empty());
    }

    /// weight-storage.test.ts "gives the item of its rocket inventory's last slot first": iron plate 100, copper plate 40,
    /// gears 20 in that order, the gears given first, then the copper; a take of an item it does not hold throws
    #[test]
    fn a_silo_gives_its_last_slots_item_first() {
        let mut c = container(&[(100.0, 1000.0), (100.0, 1000.0), (100.0, 1000.0)]);
        c.insert(0, 100.0);
        c.insert(1, 40.0);
        c.insert(2, 20.0);
        assert_eq!(c.slot_items_last_first(), vec![2, 1, 0]);
        c.take(2, 20.0);
        assert_eq!(c.slot_items_last_first(), vec![1, 0]);
        let taken = std::panic::catch_unwind(move || {
            let mut c = c;
            c.take(2, 1.0)
        });
        assert!(taken.is_err(), "a take of what it does not hold throws (removeQuantity)");
    }

    #[test]
    fn recorded_weight_slots_keep_their_totals_and_clone_independently() {
        let make = || container(&[(100.0, 1000.0), (100.0, 3333.3333282470703), (50.0, 5000.0), (20.0, 10000.0)]);
        let mut c = make();
        assert_eq!((0..4).map(|i| c.space_for(i)).collect::<Vec<_>>(), [1000.0, 300.0, 200.0, 100.0]);
        c.insert(0, 480.0);
        let crate::world::ContainerKind::Weight(w) = &c.kind else { unreachable!() };
        assert_eq!(w.slots.len(), 5);
        let mut mixed = make();
        for (item, amount) in [(0, 50.0), (1, 48.0), (2, 48.0), (3, 55.0)] {
            mixed.insert(item, amount);
        }
        assert!((0..4).all(|i| mixed.space_for(i) == 0.0));
        mixed.take(3, 1.0);
        assert_eq!(mixed.space_for(0), 10.0);
        let mut original = make();
        original.insert(0, 900.0);
        let mut copy = original.clone();
        copy.insert(0, 100.0);
        assert_eq!(original.current_quantity(0), 900.0);
        assert_eq!(copy.space_for(0), 0.0);
        assert_eq!(original.space_for(0), 100.0);
    }

    /// weight-storage.ts 48-61 with more than one item put in: room is the most room of any item put in, so a silo too
    /// full for a heavy item is not full while a light one fits; `isFull(item)` and `acceptsHand` go by the item
    #[test]
    fn a_silo_is_full_only_when_no_item_put_in_fits() {
        // a heavy item (stack 10, 400,000 kg) and a light one (stack 100, 1000 kg); 2 heavy leave 200,000 kg
        let mut c = container(&[(10.0, 400_000.0), (100.0, 1000.0)]);
        c.insert(0, 2.0);
        assert_eq!(c.space_for(0), 0.0);
        assert_eq!(c.space_for(1), 200.0);
        assert_eq!(c.accepts(1000.0), 200.0, "the most room of the items put in (getAvailableSpace())");
        assert!(!c.is_full());
        assert!(c.is_full_for(0));
        assert!(!c.accepts_hand(Some(0), &[0, 1]), "a held heavy item: full for it");
        assert!(c.accepts_hand(None, &[0, 1]), "an empty hand that carries the light item");
        assert!(!c.accepts_hand(None, &[0]));
        assert_eq!(c.accepts_item(1, 16.0), 16.0);
        c.insert(1, 200.0);
        assert_eq!(c.accepts(1000.0), 0.0);
        assert!(c.is_full());
        assert!(!c.accepts_hand(None, &[0, 1]));
    }

    /// Fullness reads the items it gives where nothing is put in (`items_put_in` empty: `getItemFilters`), and a supply
    /// gate that refuses anything leaves no room for any item (weight-storage.ts 49-51)
    #[test]
    fn a_silo_with_nothing_put_in_reads_what_it_gives_and_a_refusing_gate_leaves_no_room() {
        let mut c = container(&[(10.0, 400_000.0), (100.0, 1000.0)]);
        let crate::world::ContainerKind::Weight(w) = &mut c.kind else { unreachable!() };
        w.put_in = vec![];
        w.gives = vec![0];
        assert_eq!(c.accepts(1000.0), 2.0, "the room of the item it gives only");
        c.refused = vec![1];
        assert_eq!(c.space_for(1), 0.0);
        assert_eq!(c.accepts_item(1, 16.0), 0.0);
        assert!(c.is_full_for(1));
        assert_eq!(c.accepts(1000.0), 0.0);
        assert!(c.is_full());
    }

    #[test]
    fn a_rocket_inventory_takes_a_hand_in_part_at_its_lift() {
        let mut s = silo();
        s.add(0, 240.0);
        assert_eq!(s.room_for(0), 10.0, "a hand of 16 goes in as 10");
        s.add(0, 10.0);
        assert_eq!(s.room_for(0), 0.0);
        assert_eq!(s.room_for(1), 0.0);
        assert_eq!(s.slots.len(), 5);
        assert_eq!(WeightSlots::slot_cap_of(s.lift, &[0], &s.weights, &s.stack_sizes), 6);
    }
}
