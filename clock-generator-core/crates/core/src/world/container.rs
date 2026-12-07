use super::{Inventory, Item};

/// The kind of a container's Storage: an infinity chest (components/constant-storage.ts), whose inventory is constant,
/// or a buffer chest of one item up to its capacity (components/single-item-storage.ts)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum ContainerKind {
    Constant,
    Single { item: Item, capacity: f64 },
    /// A car, tank or wagon (components/slot-storage.ts, state/slot-inventory.ts): fixed slots, no weight limit; the
    /// totals per item are the container's `inventory`. `put_in`: the items the build puts into it (itemsPutInto);
    /// `gives`: what it can give (SlotContainer.getItemFilters: contents, the slots' items, then `put_in`)
    Slots { slots: Vec<SlotCell>, stack_sizes: Vec<u32>, put_in: Vec<Item>, gives: Vec<Item> },
    /// A rocket silo taken as a chest (components/weight-storage.ts): its rocket inventory (world/silo.rs); the totals per item
    /// are the container's `inventory`
    Weight(crate::silo::WeightSlots),
}

/// A slot's filter (common/slot-filter.ts): free (null), the only item it takes, or blocked (BLOCKED_SLOT: none)
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SlotFilter {
    Free,
    Only(Item),
    Blocked,
}

impl SlotFilter {
    /// `slot.filter === item`
    pub fn is(self, item: Item) -> bool {
        self == SlotFilter::Only(item)
    }

    /// `slot.filter === null`
    pub fn is_free(self) -> bool {
        self == SlotFilter::Free
    }
}

/// One slot of a slot inventory: the only item it takes when filtered, and what it holds
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlotCell {
    pub filter: SlotFilter,
    pub item: Option<Item>,
    pub count: u32,
}

impl SlotCell {
    pub(crate) fn count_of(value: f64) -> Option<u32> {
        (value.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&value)).then(|| value as u32)
    }

    pub(crate) fn stack_size(value: f64) -> Option<u32> {
        Self::count_of(value).filter(|&n| n > 0)
    }

    /// The caller checked the whole transfer. Only the part fitting this cell is narrowed.
    pub(crate) fn fill(&mut self, item: Item, stack: u32, left: &mut f64) {
        if self.count >= stack { return; }
        let put = (*left).min(f64::from(stack - self.count)) as u32;
        if put != 0 {
            self.item = Some(item);
            self.count += put;
            *left -= f64::from(put);
        }
    }

    pub(crate) fn remove(slots: &mut [Self], item: Item, mut left: f64) {
        for slot in slots.iter_mut().rev() {
            if left == 0.0 { break; }
            if slot.item != Some(item) { continue; }
            let taken = left.min(f64::from(slot.count)) as u32;
            slot.count -= taken;
            left -= f64::from(taken);
            if slot.count == 0 { slot.item = None; }
        }
    }

    pub(crate) fn check_amount(operation: &str, item: Item, amount: f64) -> Result<(), String> {
        if amount >= 0.0 && amount.fract() == 0.0 { Ok(()) }
        else { Err(format!("physical slot {operation} of item {item} requires whole items, got {amount}")) }
    }

    pub(crate) fn check_take(slots: &[Self], item: Item, amount: f64) -> Result<(), String> {
        Self::check_amount("take", item, amount)?;
        let stock: f64 = slots.iter().filter(|s| s.item == Some(item)).map(|s| f64::from(s.count)).sum();
        if stock >= amount { Ok(()) } else { Err(format!("physical slots hold {stock} of item {item}, need {amount}")) }
    }
}

/// SlotInventoryState.roomFor without a weight limit
fn slot_room_for(slots: &[SlotCell], stack: u32, item: Item) -> f64 {
    let mut room = 0.0;
    for slot in slots {
        if slot.filter.is(item) || (slot.filter.is_free() && (slot.item.is_none() || slot.item == Some(item))) {
            room += f64::from(stack - if slot.item == Some(item) { slot.count } else { 0 });
        }
    }
    libm::fmaximum(0.0, room)
}

/// SlotInventoryState.addQuantity's slots: those filtered to the item, then unfiltered ones holding it, then empty
/// unfiltered ones, each in slot order
fn slot_add(slots: &mut [SlotCell], stack: u32, item: Item, amount: f64) {
    let mut left = amount;
    for slot in slots.iter_mut() {
        if left > 0.0 && slot.filter.is(item) {
            slot.fill(item, stack, &mut left);
        }
    }
    for slot in slots.iter_mut() {
        if left > 0.0 && slot.filter.is_free() && slot.item == Some(item) {
            slot.fill(item, stack, &mut left);
        }
    }
    for slot in slots.iter_mut() {
        if left > 0.0 && slot.filter.is_free() && slot.item.is_none() {
            slot.fill(item, stack, &mut left);
        }
    }
}

/// A container's Storage (components/container-storage.ts)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Container {
    pub kind: ContainerKind,
    pub inventory: Inventory,
    /// The supply gate (state/supply-gate.ts): what it withholds and refuses; empty in every run served here
    pub withheld: Vec<Item>,
    pub refused: Vec<Item>,
}

impl Container {
    /// What it gives of the item: a constant one nothing of an item withheld; a buffer chest what it holds
    pub fn current_quantity(&self, item: Item) -> f64 {
        match self.kind {
            ContainerKind::Constant if self.withheld.contains(&item) => 0.0,
            _ => self.inventory.get(item),
        }
    }

    /// `getAvailableSpace()` without an item: a slot storage the most room of its fullness items (the items put into it,
    /// else those it gives; `Math.max(0, ...)`, slot-storage.ts 43-51 and 105-107)
    fn available_space(&self) -> f64 {
        if !self.refused.is_empty() {
            return 0.0;
        }
        match &self.kind {
            ContainerKind::Constant => f64::INFINITY,
            ContainerKind::Single { item, capacity } => capacity - self.inventory.get(*item),
            ContainerKind::Slots { slots, stack_sizes, put_in, gives } => {
                let fullness = if put_in.is_empty() { gives } else { put_in };
                fullness.iter().fold(0.0, |most, &item| libm::fmaximum(most, slot_room_for(slots, stack_sizes[item], item)))
            }
            // weight-storage.ts 48-57: the most room of the items put in, else of those it gives
            ContainerKind::Weight(w) => {
                let fullness = if w.put_in.is_empty() { &w.gives } else { &w.put_in };
                fullness.iter().fold(0.0, |most, &item| libm::fmaximum(most, w.room_for(item)))
            }
        }
    }

    /// `isEmpty()`: a constant one where its inventory totals 0 (InventoryState.isEmpty), a buffer chest where it holds
    /// nothing of its item (SingleItemStorage), a slot storage where its totals are at or below 0 (SlotStorage)
    pub fn is_empty(&self) -> bool {
        match self.kind {
            ContainerKind::Constant => self.inventory.records.iter().map(|r| r.1).sum::<f64>() == 0.0,
            ContainerKind::Single { item, .. } => self.inventory.get(item) <= 0.0,
            ContainerKind::Slots { .. } => self.inventory.records.iter().fold(0.0, |sum, r| sum + r.1) <= 0.0,
            // the rocket inventory's total (weight-storage.ts 63-65): every item of the build goes into it
            ContainerKind::Weight(_) => self.inventory.records.iter().fold(0.0, |sum, r| sum + r.1) <= 0.0,
        }
    }

    /// `getCurrentQuantity()` without an item: a buffer chest what it holds of its item (single-item-storage.ts 36-38);
    /// a constant or slot storage its totals, the records summed in their order from 0 (`getTotalQuantity`)
    pub fn current_total(&self) -> f64 {
        match self.kind {
            ContainerKind::Single { item, .. } => self.inventory.get(item),
            ContainerKind::Constant | ContainerKind::Slots { .. } => self.inventory.records.iter().fold(0.0, |sum, r| sum + r.1),
            ContainerKind::Weight(_) => self.inventory.records.iter().fold(0.0, |sum, r| sum + r.1),
        }
    }

    pub fn is_full(&self) -> bool {
        match self.kind {
            ContainerKind::Constant => !self.refused.is_empty(),
            ContainerKind::Single { .. } | ContainerKind::Slots { .. } => self.available_space() <= 0.0,
            ContainerKind::Weight(_) => self.available_space() <= 0.0,
        }
    }

    /// `getAvailableSpace(item)`: a slot storage 0 while its gate refuses anything, else its slots' room for the item
    /// (slot-storage.ts 43-49); a constant or buffer chest ignores the item (`getAvailableSpace()`, constant-storage.ts
    /// 46-48, single-item-storage.ts 40-42)
    pub fn space_for(&self, item: Item) -> f64 {
        match &self.kind {
            ContainerKind::Slots { slots, stack_sizes, .. } => {
                if self.refused.is_empty() { slot_room_for(slots, stack_sizes[item], item) } else { 0.0 }
            }
            ContainerKind::Weight(w) => {
                if self.refused.is_empty() { w.room_for(item) } else { 0.0 }
            }
            _ => self.available_space(),
        }
    }

    /// `isFull(item)`: a slot storage by the room of the item (none while its gate refuses anything); a constant or
    /// buffer chest ignores the item (`isFull()`)
    pub fn is_full_for(&self, item: Item) -> bool {
        match &self.kind {
            ContainerKind::Slots { slots, stack_sizes, .. } => {
                let space = if self.refused.is_empty() { slot_room_for(slots, stack_sizes[item], item) } else { 0.0 };
                space <= 0.0
            }
            // weight-storage.ts 59-61
            ContainerKind::Weight(w) => {
                let space = if self.refused.is_empty() { w.room_for(item) } else { 0.0 };
                space <= 0.0
            }
            _ => self.is_full(),
        }
    }

    /// `acceptsHand(held, carried)`: a slot storage by the held item, else by any carried item not full (slot-storage.ts
    /// 75-85); a constant or buffer chest by `isFull()`
    pub fn accepts_hand(&self, held: Option<Item>, carried: &[Item]) -> bool {
        match self.kind {
            ContainerKind::Slots { .. } => match held {
                Some(item) => !self.is_full_for(item),
                None => carried.iter().any(|&item| !self.is_full_for(item)),
            },
            // weight-storage.ts 82-92
            ContainerKind::Weight(_) => match held {
                Some(item) => !self.is_full_for(item),
                None => carried.iter().any(|&item| !self.is_full_for(item)),
            },
            _ => !self.is_full(),
        }
    }

    /// `accepts(item, held, PLACER)`: a slot storage as much as its slots have room for (slot-storage.ts 66-68), any
    /// other as `accepts`
    pub fn accepts_item(&self, item: Item, held: f64) -> f64 {
        match &self.kind {
            ContainerKind::Slots { slots, stack_sizes, .. } => {
                let space = if self.refused.is_empty() { slot_room_for(slots, stack_sizes[item], item) } else { 0.0 };
                libm::fminimum(held, libm::fmaximum(0.0, space))
            }
            // weight-storage.ts 72-74
            ContainerKind::Weight(w) => {
                let space = if self.refused.is_empty() { w.room_for(item) } else { 0.0 };
                libm::fminimum(held, libm::fmaximum(0.0, space))
            }
            _ => self.accepts(held),
        }
    }

    /// MixedStorage.nextPickupItem: the item of the last slot holding one that `allowed` lets through
    pub fn slot_items_last_first(&self) -> Vec<Item> {
        match &self.kind {
            ContainerKind::Slots { slots, .. } => slots.iter().rev().filter_map(|s| s.item).collect(),
            ContainerKind::Weight(w) => w.items_last_first(),
            _ => panic!("a mixed pickup from a container without slots"),
        }
    }

    pub fn has(&self, item: Item) -> bool {
        self.current_quantity(item) >= 1.0
    }

    /// From a hand or a placer alike: all that is held, while its gate refuses nothing
    pub fn accepts(&self, held: f64) -> f64 {
        libm::fminimum(held, libm::fmaximum(0.0, self.available_space()))
    }

    pub(super) fn check_insert(&self, item: Item, amount: f64) -> Result<(), String> {
        if matches!(self.kind, ContainerKind::Slots { .. } | ContainerKind::Weight(_)) {
            SlotCell::check_amount("add", item, amount)?;
        }
        Ok(())
    }

    pub(super) fn check_take(&self, item: Item, amount: f64) -> Result<(), String> {
        match &self.kind {
            ContainerKind::Slots { slots, .. } => SlotCell::check_take(slots, item, amount),
            ContainerKind::Weight(w) => SlotCell::check_take(&w.slots, item, amount),
            _ => Ok(()),
        }
    }

    pub fn insert(&mut self, item: Item, amount: f64) -> Result<(), String> {
        if let ContainerKind::Slots { slots, stack_sizes, .. } = &mut self.kind {
            assert!(amount >= 0.0, "Cannot add negative amount: {amount}");
            let room = slot_room_for(slots, stack_sizes[item], item);
            assert!(amount <= room, "No room for {amount} of item {item}: {room} fit");
            SlotCell::check_amount("add", item, amount)?;
            slot_add(slots, stack_sizes[item], item, amount);
        }
        // the rocket inventory's slots and weight, in the same call as the counted write of its totals below
        if let ContainerKind::Weight(w) = &mut self.kind {
            w.add(item, amount)?;
        }
        self.inventory.add(item, amount);
        Ok(())
    }

    pub fn take(&mut self, item: Item, amount: f64) -> Result<(), String> {
        if let ContainerKind::Slots { slots, .. } = &mut self.kind {
            assert!(amount >= 0.0, "Cannot remove negative amount: {amount}");
            let current = self.inventory.get(item);
            assert!(current >= amount, "Insufficient inventory: have {current}, need {amount} of item {item}");
            SlotCell::check_take(slots, item, amount)?;
            SlotCell::remove(slots, item, amount);
        }
        if let ContainerKind::Weight(w) = &mut self.kind {
            let current = self.inventory.get(item);
            assert!(current >= amount, "Insufficient inventory: have {current}, need {amount} of item {item}");
            w.remove(item, amount)?;
        }
        self.inventory.remove(item, amount);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::tests::{buffer_chest, slot_chest};

    /// The rule of `state/slot-inventory.ts` 32-40, values of its own: an item fills the slots filtered to it, then tops
    /// up unfiltered slots holding it, then empty unfiltered ones; a take empties the last slots first; a mixed pickup
    /// sees the item of the last slot
    #[test]
    fn slot_storage_fills_filtered_then_held_then_empty_slots_and_gives_from_the_last() {
        let cell = |filter: SlotFilter| SlotCell { filter, item: None, count: 0 };
        let (free, only) = (SlotFilter::Free, SlotFilter::Only);
        let mut chest = Container {
            kind: ContainerKind::Slots {
                slots: vec![cell(free), cell(only(0)), cell(free), cell(only(1))],
                stack_sizes: vec![50, 100],
                put_in: vec![],
                gives: vec![],
            },
            inventory: Inventory { records: vec![], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        assert_eq!(chest.accepts_item(0, 500.0), 150.0);
        chest.insert(0, 60.0).unwrap();
        chest.insert(1, 30.0).unwrap();
        let ContainerKind::Slots { slots, .. } = &chest.kind else { unreachable!() };
        let held: Vec<(Option<Item>, f64)> = slots.iter().map(|s| (s.item, f64::from(s.count))).collect();
        assert_eq!(held, vec![(Some(0), 10.0), (Some(0), 50.0), (None, 0.0), (Some(1), 30.0)]);
        assert_eq!(chest.slot_items_last_first(), vec![1, 0, 0]);
        // the filtered slot of 0 is full; the unfiltered slot holding 0 tops up first, then the empty one
        assert_eq!(chest.accepts_item(0, 500.0), 90.0);
        chest.take(0, 55.0).unwrap();
        let ContainerKind::Slots { slots, .. } = &chest.kind else { unreachable!() };
        let held: Vec<(Option<Item>, f64)> = slots.iter().map(|s| (s.item, f64::from(s.count))).collect();
        assert_eq!(held, vec![(Some(0), 5.0), (None, 0.0), (None, 0.0), (Some(1), 30.0)]);
        assert_eq!((chest.inventory.get(0), chest.inventory.get(1)), (5.0, 30.0));
    }

    /// slot-storage.ts 43-51, 66-85 and 105-107, values of its own: a blocked slot takes nothing; the room without an
    /// item is the most room of the items put in (else those it gives); full for an item by that item's room; a hand
    /// is accepted by its held item, an empty one by any carried item with room; empty by the totals
    #[test]
    fn a_slot_chest_answers_by_item_and_a_blocked_slot_takes_nothing() {
        let cell = |filter: SlotFilter| SlotCell { filter, item: None, count: 0 };
        let mut chest = Container {
            kind: ContainerKind::Slots {
                slots: vec![cell(SlotFilter::Only(0)), cell(SlotFilter::Blocked), cell(SlotFilter::Only(1))],
                stack_sizes: vec![50, 100, 10],
                put_in: vec![0],
                gives: vec![0, 1],
            },
            inventory: Inventory { records: vec![(0, 0.0), (1, 0.0)], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        assert!(chest.is_empty());
        // the blocked slot gives no room: 0 has its own slot alone
        assert_eq!(chest.accepts_item(0, 500.0), 50.0);
        assert_eq!(chest.accepts_item(2, 500.0), 0.0);
        chest.insert(0, 50.0).unwrap();
        assert!(!chest.is_empty());
        // full of 0 (the item put in), not of 1
        assert!(chest.is_full_for(0));
        assert!(!chest.is_full_for(1));
        assert!(chest.is_full());
        assert!(!chest.accepts_hand(Some(0), &[0, 1]));
        assert!(chest.accepts_hand(Some(1), &[0, 1]));
        assert!(chest.accepts_hand(None, &[0, 1]));
        assert!(!chest.accepts_hand(None, &[0]));
        // with nothing put in, the room without an item is the most of the items it gives
        if let ContainerKind::Slots { put_in, .. } = &mut chest.kind {
            put_in.clear();
        }
        assert!(!chest.is_full());
        // a gate that refuses anything leaves no room
        chest.refused.push(1);
        assert!(chest.is_full_for(1));
        assert!(chest.is_full());
    }

    /// "accepts from a hand or a placer as much of what is held as it has room for, and nothing once full"
    #[test]
    fn ts_a_buffer_chest_accepts_what_it_has_room_for() {
        let mut chest = buffer_chest(100.0);
        assert_eq!(chest.accepts(12.0), 12.0);
        chest.insert(0, 95.0).unwrap();
        assert_eq!(chest.accepts(12.0), 5.0);
        chest.insert(0, 5.0).unwrap();
        assert_eq!(chest.accepts(12.0), 0.0);
        assert!(chest.is_full());
        chest.take(0, 100.0).unwrap();
        assert!(!chest.has(0));
    }

    // The recorded car's item order, with copper-only slots 1 and 4 of a six-slot trunk.
    #[test]
    fn recorded_car_trunk_room_and_order() {
        const COPPER: Item = 0;
        const IRON: Item = 1;
        const WOOD: Item = 2;
        const COAL: Item = 3;
        let trunk = |contents: Vec<(Option<Item>, f64)>| {
            let mut chest = slot_chest(contents);
            if let ContainerKind::Slots { slots, stack_sizes, .. } = &mut chest.kind {
                *stack_sizes = vec![100, 100, 100, 50];
                for i in [0, 3] { slots[i].filter = SlotFilter::Only(COPPER); }
            }
            chest
        };
        let read = |chest: &Container| {
            let ContainerKind::Slots { slots, .. } = &chest.kind else { unreachable!() };
            slots.iter().map(|s| (s.item, f64::from(s.count))).collect::<Vec<_>>()
        };
        let empty = (None, 0.0);
        let copper = |n| (Some(COPPER), n);
        let wood = (Some(WOOD), 100.0);
        let mut chest = trunk(vec![empty, empty, copper(50.0), copper(30.0), wood, empty]);
        chest.insert(COPPER, 100.0).unwrap();
        assert_eq!(read(&chest), [copper(100.0), empty, copper(50.0), copper(30.0), wood, empty]);
        chest.insert(COPPER, 120.0).unwrap();
        assert_eq!(read(&chest), [copper(100.0), empty, copper(100.0), copper(100.0), wood, empty]);
        chest.insert(COPPER, 150.0).unwrap();
        assert_eq!(read(&chest), [copper(100.0), copper(100.0), copper(100.0), copper(100.0), wood, copper(50.0)]);
        assert_eq!(chest.current_quantity(COPPER), 450.0);

        let mut chest = trunk(vec![empty; 6]);
        assert_eq!(chest.space_for(IRON), 400.0);
        assert_eq!(chest.space_for(COPPER), 600.0);
        assert_eq!(chest.accepts_item(IRON, 401.0), 400.0);
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| chest.insert(IRON, 401.0))).is_err());
        chest.insert(IRON, 250.0).unwrap();
        chest.insert(COAL, 50.0).unwrap();
        assert_eq!(read(&chest), [empty, (Some(IRON), 100.0), (Some(IRON), 100.0), empty, (Some(IRON), 50.0), (Some(COAL), 50.0)]);
        assert_eq!((chest.space_for(COPPER), chest.space_for(IRON), chest.space_for(COAL)), (200.0, 50.0, 0.0));

        let gear = 2;
        let mut contents = vec![empty; 10];
        for (i, item, n) in [(0, IRON, 40.0), (1, COPPER, 100.0), (4, gear, 30.0), (8, IRON, 100.0)] {
            contents[i] = (Some(item), n);
        }
        let mut chest = slot_chest(contents);
        assert_eq!(chest.slot_items_last_first()[0], IRON);
        for _ in 0..6 { chest.take(IRON, 16.0).unwrap(); }
        assert_eq!(read(&chest)[8], (Some(IRON), 4.0));
        chest.take(IRON, 16.0).unwrap();
        assert_eq!(read(&chest)[0], (Some(IRON), 28.0));
        assert_eq!(read(&chest)[8], empty);
        assert_eq!(chest.slot_items_last_first()[0], gear);
        assert!(chest.slot_items_last_first().contains(&IRON));
        assert!(!chest.slot_items_last_first().contains(&3));
    }
}
