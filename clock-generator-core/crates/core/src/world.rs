//! The world of one run and its tick: a port of the TypeScript engine's subset that a chest-fed electric machine runs
//! through. Each function names the TypeScript it mirrors (files under clock-generator/src/simulation unless named);
//! the order of every step and every double operation is the TypeScript's.
#![forbid(unsafe_code)]

use crate::belts::{Arm, Belts};
use crate::numbers::{js_max, js_min};
use crate::scheduling::{Scheduling, WaitList};
use crate::states::Reason;

// ---- status-codes.ts ----
pub const IDLE: u8 = 0;
pub const PICKUP: u8 = 1;
pub const SWING: u8 = 2;
pub const DROP: u8 = 3;
pub const TARGET_FULL: u8 = 4;
pub const WAITING_FOR_SINK: u8 = 5;
pub const DISABLED: u8 = 6;

pub const WORKING: u8 = 0;
pub const ITEM_INGREDIENT_SHORTAGE: u8 = 1;
pub const FULL_OUTPUT: u8 = 2;
pub const NO_FUEL: u8 = 3;

/// What a hand's rule returns when the hand stays in its phase (hand.ts STAY)
const STAY: i32 = -1;

/// yield.ts PROGRESS_EPSILON
const PROGRESS_EPSILON: f64 = 1e-9;

pub type Item = usize;

/// An inventory (state/inventory-state.ts InventoryState): one record per item in the order first written, a record of
/// 0 kept; or a constant one (state/constant-inventory-state.ts), whose writes do nothing
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Inventory {
    pub records: Vec<(Item, f64)>,
    pub constant: bool,
    /// The wake list's write count: one more at every add, set and remove that is not a constant inventory's (whatever
    /// it wrote, 0 included); a sleeping machine reads it to know nothing was written. No key or record reads it.
    pub writes: u32,
}

impl Inventory {
    /// One more write (wrapping: a sleeper compares it every tick, and no tick writes 2^32 times)
    fn wrote(&mut self) {
        self.writes = self.writes.wrapping_add(1);
    }

    pub fn record_of(&self, item: Item) -> Option<f64> {
        self.records.iter().find(|(i, _)| *i == item).map(|(_, q)| *q)
    }

    pub fn get(&self, item: Item) -> f64 {
        self.record_of(item).unwrap_or(0.0)
    }

    pub fn add(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot add negative amount: {amount}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 += amount,
            None => self.records.push((item, amount)),
        }
    }

    /// InventoryState.setQuantity (a constant inventory's writes do nothing)
    pub fn set(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot set negative amount: {amount}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 = amount,
            None => self.records.push((item, amount)),
        }
    }

    pub fn remove(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot remove negative amount: {amount}");
        }
        let current = self.get(item);
        if current < amount {
            panic!("Insufficient inventory: have {current}, need {amount} of item {item}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 -= amount,
            None => self.records.push((item, current - amount)),
        }
    }
}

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
    Slots { slots: Vec<SlotCell>, stack_sizes: Vec<f64>, put_in: Vec<Item>, gives: Vec<Item> },
    /// A rocket silo taken as a chest (components/weight-storage.ts): its rocket inventory (silo.rs); the totals per item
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
    pub count: f64,
}

/// SlotInventoryState.roomFor without a weight limit
fn slot_room_for(slots: &[SlotCell], stack: f64, item: Item) -> f64 {
    let mut room = 0.0;
    for slot in slots {
        if slot.filter.is(item) || (slot.filter.is_free() && (slot.item.is_none() || slot.item == Some(item))) {
            room += stack - if slot.item == Some(item) { slot.count } else { 0.0 };
        }
    }
    js_max(0.0, room)
}

/// SlotInventoryState.addQuantity's slots: those filtered to the item, then unfiltered ones holding it, then empty
/// unfiltered ones, each in slot order
fn slot_add(slots: &mut [SlotCell], stack: f64, item: Item, amount: f64) {
    let mut left = amount;
    let fill = |slot: &mut SlotCell, left: &mut f64| {
        let put = js_min(*left, stack - slot.count);
        if put > 0.0 {
            slot.item = Some(item);
            slot.count += put;
            *left -= put;
        }
    };
    for slot in slots.iter_mut() {
        if left > 0.0 && slot.filter.is(item) {
            fill(slot, &mut left);
        }
    }
    for slot in slots.iter_mut() {
        if left > 0.0 && slot.filter.is_free() && slot.item == Some(item) {
            fill(slot, &mut left);
        }
    }
    for slot in slots.iter_mut() {
        if left > 0.0 && slot.filter.is_free() && slot.item.is_none() {
            fill(slot, &mut left);
        }
    }
}

/// SlotInventoryState.removeQuantity's slots: from the last slot holding the item backwards
fn slot_remove(slots: &mut [SlotCell], item: Item, amount: f64) {
    let mut left = amount;
    for slot in slots.iter_mut().rev() {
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
                fullness.iter().fold(0.0, |most, &item| js_max(most, slot_room_for(slots, stack_sizes[item], item)))
            }
            // weight-storage.ts 48-57: the most room of the items put in, else of those it gives
            ContainerKind::Weight(w) => {
                let fullness = if w.put_in.is_empty() { &w.gives } else { &w.put_in };
                fullness.iter().fold(0.0, |most, &item| js_max(most, w.room_for(item)))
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
                js_min(held, js_max(0.0, space))
            }
            // weight-storage.ts 72-74
            ContainerKind::Weight(w) => {
                let space = if self.refused.is_empty() { w.room_for(item) } else { 0.0 };
                js_min(held, js_max(0.0, space))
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
        js_min(held, js_max(0.0, self.available_space()))
    }

    pub fn insert(&mut self, item: Item, amount: f64) {
        if let ContainerKind::Slots { slots, stack_sizes, .. } = &mut self.kind {
            assert!(amount >= 0.0, "Cannot add negative amount: {amount}");
            let room = slot_room_for(slots, stack_sizes[item], item);
            assert!(amount <= room, "No room for {amount} of item {item}: {room} fit");
            slot_add(slots, stack_sizes[item], item, amount);
        }
        // the rocket inventory's slots and weight, in the same call as the counted write of its totals below
        if let ContainerKind::Weight(w) = &mut self.kind {
            w.add(item, amount);
        }
        self.inventory.add(item, amount);
    }

    pub fn take(&mut self, item: Item, amount: f64) {
        if let ContainerKind::Slots { slots, .. } = &mut self.kind {
            assert!(amount >= 0.0, "Cannot remove negative amount: {amount}");
            let current = self.inventory.get(item);
            assert!(current >= amount, "Insufficient inventory: have {current}, need {amount} of item {item}");
            slot_remove(slots, item, amount);
        }
        if let ContainerKind::Weight(w) = &mut self.kind {
            let current = self.inventory.get(item);
            assert!(current >= amount, "Insufficient inventory: have {current}, need {amount} of item {item}");
            w.remove(item, amount);
        }
        self.inventory.remove(item, amount);
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum InvKind {
    Inventory,
    SelfIngredients,
}

#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct CraftNeed {
    pub inventory: InvKind,
    pub item: Item,
    pub required: f64,
}

#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct InputView {
    pub item: Item,
    pub limit: f64,
    pub self_kept: bool,
}

/// A by-product (yield.ts ByProduct): its item, stack, expected amount a craft and carry slot
#[derive(Debug, Clone, Copy)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct ByProduct {
    pub item: Item,
    pub max_stack_size: f64,
    pub amount_per_craft: f64,
    pub carry_slot: usize,
}

/// An item the machine takes from a hand (ingress.ts SlotKind with its ingredient view): only as an ingredient, as fuel
/// while the fuel slot is below its limit and as an ingredient after, or only as fuel
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Slot {
    Ingredient(usize),
    FuelAndIngredient(usize),
    Fuel,
}

/// burner-energy.ts ENERGY_EPSILON
const ENERGY_EPSILON: f64 = 1e-9;

/// A burner's energy (components/burner-energy.ts) and its fuel slot (the fuel branches of components/ingress.ts)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Burner {
    pub energy_remaining_mj: f64,
    pub energy_buffer_mj: f64,
    /// Fuel items taken from the slot, a running total
    pub fuel_taken: f64,
    /// Ingress.fuel_put_in: hands' drops into the fuel slot, a running total
    pub fuel_put_in: f64,
    pub fuel_item: Item,
    pub fuel_value_mj: f64,
    pub energy_per_tick: f64,
    /// fuel-slot.ts ENERGY_BUFFER_TICKS, 16 / 15 as the TypeScript's double
    pub buffer_ticks: f64,
    /// The fuel slot's automated insertion limit
    pub fuel_limit: f64,
}

/// Where a machine places its results (Placement's target): a machine through its placement port
/// (machine-placement-port.ts: per result, the inventory and the stop a placer fills the ingredient to, None for an item
/// it does not craft with) or a container through its own port
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum Target {
    Machine { machine: usize, inputs: Vec<Option<(InvKind, f64)>> },
    Container { container: usize },
}

/// An electric crafting machine: its state (state/machine-state.ts) with Crafting, Yield, Ingress, Wakes and
/// Placement (components/crafting.ts, yield.ts, ingress.ts, machine-wakes.ts, placement.ts)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Machine {
    pub inventory: Inventory,
    pub fuel_inventory: Inventory,
    pub self_inventory: Inventory,
    // Crafting
    pub seconds: f64,
    pub craft_count: i64,
    pub crafts_started: i64,
    pub total_crafted: f64,
    pub status: u8,
    pub recipe_seconds: f64,
    pub crafting_speed: f64,
    /// ElectricEnergy.poweredShare (a burner's is worked out from its buffer)
    pub powered_share: f64,
    /// The burner's energy and fuel slot; None for an electric machine
    pub burner: Option<Burner>,
    pub craft_needs: Vec<CraftNeed>,
    pub craft_takes: Vec<CraftNeed>,
    // Yield
    pub pending_output: f64,
    pub products_finished: i64,
    pub bonus_progress: f64,
    pub carry: Vec<f64>,
    pub output_item: Item,
    pub output_amount: f64,
    pub output_stack_size: f64,
    pub amount_per_bonus: f64,
    pub bonus_per_craft: f64,
    pub ingredients_blocked_at: f64,
    /// What a craft yields of the main product on average where it comes by chance (its fraction carried in slot 0)
    pub output_by_chance: Option<f64>,
    /// A machine that places its results itself: no stack size caps its output, a stack waiting stops it
    pub places_results: bool,
    /// A recipe of no ingredient: what does not fit under the stack size is lost
    pub discards_overflow: bool,
    /// Every result, the main product first: its item and its stack
    pub results: Vec<(Item, f64)>,
    pub by_products: Vec<ByProduct>,
    // Ingress
    pub inputs: Vec<InputView>,
    pub output_views: Vec<(Item, f64)>,
    /// Per slot, how it takes its item and its ingredient view
    pub slots: Vec<Slot>,
    pub slot_of: Vec<(Item, usize)>,
    pub self_ingredients: Vec<Item>,
    // Wakes
    pub output_blocked_after_last_tick: bool,
    pub finished_craft_in_last_tick: bool,
    pub started_craft_in_last_tick: bool,
    pub window_opening_take_decider: Option<f64>,
    pub crafts_seen: i64,
    pub starts_seen: i64,
    // Placement (components/placement.ts)
    pub results_placed: f64,
    pub target: Option<Target>,
    /// Results put in its own output count as placed (a machine that places its results, with no container target)
    pub counts_own_output: bool,
    // MachineNotifications: the channels subscribed to its inputs and outputs
    pub input_subscribers: Vec<usize>,
    pub output_subscribers: Vec<usize>,
}

impl Machine {
    fn acts_when_block_lifts(&self) -> bool {
        self.output_blocked_after_last_tick && self.finished_craft_in_last_tick
    }

    fn inv(&self, kind: InvKind) -> &Inventory {
        match kind {
            InvKind::Inventory => &self.inventory,
            InvKind::SelfIngredients => &self.self_inventory,
        }
    }

    fn inv_mut(&mut self, kind: InvKind) -> &mut Inventory {
        match kind {
            InvKind::Inventory => &mut self.inventory,
            InvKind::SelfIngredients => &mut self.self_inventory,
        }
    }

    // ---- MachineNotifications ----
    fn notify_inputs(&self, sched: &mut Scheduling) {
        for &channel in &self.input_subscribers {
            sched.notify(channel);
        }
    }

    pub(crate) fn notify_outputs(&self, sched: &mut Scheduling) {
        for &channel in &self.output_subscribers {
            sched.notify(channel);
        }
    }

    // ---- Ingress ----
    pub fn slot_of(&self, item: Item) -> isize {
        self.slot_of.iter().find(|(i, _)| *i == item).map(|(_, s)| *s as isize).unwrap_or(-1)
    }

    fn input_quantity(&self, input: usize) -> f64 {
        let view = &self.inputs[input];
        if view.self_kept {
            self.self_inventory.get(view.item)
        } else {
            self.inventory.get(view.item)
        }
    }

    /// Ingress.fuelIsBelowLimit: false for a machine that burns nothing
    fn fuel_is_below_limit(&self) -> bool {
        self.burner.as_ref().is_some_and(|b| self.fuel_inventory.get(b.fuel_item) < b.fuel_limit)
    }

    /// Ingress.blockedAt (the memo by mutation generations left out: it gives what asking again gives)
    pub fn blocked_at(&self, slot: isize) -> bool {
        if slot < 0 {
            return true;
        }
        let input = match self.slots[slot as usize] {
            Slot::Fuel => return !self.fuel_is_below_limit(),
            Slot::FuelAndIngredient(_) if self.fuel_is_below_limit() => return false,
            Slot::FuelAndIngredient(input) | Slot::Ingredient(input) => input,
        };
        self.output_blocked() || self.input_quantity(input) >= self.inputs[input].limit
    }

    /// Ingress.takesNothing
    pub fn takes_nothing(&self) -> bool {
        let mut answer = true;
        if self.fuel_is_below_limit() {
            answer = false;
        } else if !self.output_blocked() {
            for input in 0..self.inputs.len() {
                if self.input_quantity(input) < self.inputs[input].limit {
                    answer = false;
                    break;
                }
            }
        }
        answer
    }

    pub fn output_blocked(&self) -> bool {
        self.output_views.iter().any(|&(item, blocked_at)| self.inventory.get(item) >= blocked_at)
    }

    pub(crate) fn ingredient_inventory(&self, item: Item) -> InvKind {
        if self.self_ingredients.contains(&item) {
            InvKind::SelfIngredients
        } else {
            InvKind::Inventory
        }
    }

    /// Ingress.insertAt, and `insert` for an item the machine does not take (slot -1): fuel to the fuel slot (an item
    /// that is both while the slot is below its limit), everything else to the ingredients; fuel put in is counted and
    /// tells the output subscribers (`fuelPutIn`)
    pub fn insert_at(&mut self, slot: isize, item: Item, amount: f64, sched: &mut Scheduling) {
        let to_fuel = if slot < 0 {
            // `insert`: the fuel item when the machine has no ingredient view of it, or while the slot is below its limit
            let fuel_item = self.burner.as_ref().map(|b| b.fuel_item);
            fuel_item == Some(item) && (!self.inputs.iter().any(|i| i.item == item) || self.fuel_is_below_limit())
        } else {
            match self.slots[slot as usize] {
                Slot::Fuel => true,
                Slot::FuelAndIngredient(_) => self.fuel_is_below_limit(),
                Slot::Ingredient(_) => false,
            }
        };
        if to_fuel {
            self.fuel_inventory.add(item, amount);
            if amount > 0.0 {
                self.burner.as_mut().expect("fuel into a machine that burns nothing").fuel_put_in += 1.0;
                self.notify_outputs(sched);
            }
            return;
        }
        let kind = if slot < 0 {
            self.ingredient_inventory(item)
        } else {
            match self.slots[slot as usize] {
                Slot::Ingredient(input) | Slot::FuelAndIngredient(input) if self.inputs[input].self_kept => InvKind::SelfIngredients,
                Slot::Ingredient(_) | Slot::FuelAndIngredient(_) => InvKind::Inventory,
                Slot::Fuel => unreachable!("a fuel slot goes to the fuel inventory"),
            }
        };
        self.inv_mut(kind).add(item, amount);
    }

    // ---- MachineOutputPort ----
    pub fn take_output(&mut self, item: Item, amount: f64, sched: &mut Scheduling) {
        self.inventory.remove(item, amount);
        if amount > 0.0 {
            self.notify_inputs(sched); // outputRemoved tells the input subscribers
        }
    }

    // ---- Yield ----
    fn has_output_space_for(&self, amount: f64) -> bool {
        // a machine that places its results takes any number of stacks; one that discards never waits for room
        if self.places_results || self.discards_overflow {
            return true;
        }
        self.inventory.get(self.output_item) + amount <= self.output_stack_size
    }

    /// Yield.resultStackWaits: a stack of one of its results waits in its output
    fn result_stack_waits(&self) -> bool {
        self.results.iter().any(|&(item, stack)| self.inventory.get(item) >= stack)
    }

    /// A carried fraction; 0 for a slot not written yet
    fn carried(&self, slot: usize) -> f64 {
        let carried = self.carry[slot];
        if carried < 0.0 {
            0.0
        } else {
            carried
        }
    }

    fn by_products_have_space(&self) -> bool {
        if self.by_products.is_empty() {
            return true;
        }
        if self.places_results {
            return !self.result_stack_waits();
        }
        self.by_products.iter().all(|b| {
            let quantity = self.inventory.get(b.item);
            let next = (self.carried(b.carry_slot) + b.amount_per_craft + PROGRESS_EPSILON).floor();
            !(quantity >= b.max_stack_size || quantity + next > b.max_stack_size)
        })
    }

    /// Whole items of the main product where it comes by chance, the fraction carried on
    fn whole_of_main_product(&mut self, expected: f64) -> f64 {
        let total = self.carried(0) + expected;
        let whole = (total + PROGRESS_EPSILON).floor();
        self.carry[0] = js_max(0.0, total - whole);
        whole
    }

    /// Crafting.countPlacedInOutput -> Placement.countPlacedInOwnOutput
    fn count_placed_in_output(&mut self, amount: f64) {
        if self.counts_own_output {
            self.results_placed += amount;
        }
    }

    /// Yield.addByProducts: each at its expected amount, the fractions carried until they add up to a whole item
    fn add_by_products(&mut self, sched: &mut Scheduling) {
        for k in 0..self.by_products.len() {
            let ByProduct { item, amount_per_craft, carry_slot, .. } = self.by_products[k];
            let total = self.carried(carry_slot) + amount_per_craft;
            let whole = (total + PROGRESS_EPSILON).floor();
            if whole > 0.0 {
                self.inventory.add(item, whole);
                self.notify_outputs(sched);
                self.count_placed_in_output(whole);
            }
            self.carry[carry_slot] = js_max(0.0, total - whole);
        }
    }

    fn next_held_amount(&self) -> f64 {
        js_min(self.pending_output, self.output_amount)
    }

    pub fn holds_products(&self) -> bool {
        self.pending_output > 0.0 && !self.has_output_space_for(self.next_held_amount())
    }

    pub fn bar_waits(&self) -> bool {
        self.bonus_progress >= 1.0 - PROGRESS_EPSILON && !self.has_output_space_for(self.output_amount)
    }

    fn room_for_next_craft(&self) -> bool {
        if self.places_results && self.result_stack_waits() {
            return false;
        }
        !self.holds_products() && self.by_products_have_space()
    }

    /// Yield.outputFullCode() === NONE, its asks in its order
    fn output_full_code_is_none(&self) -> bool {
        if self.places_results && self.result_stack_waits() {
            return false;
        }
        if self.holds_products() {
            return false;
        }
        if !self.has_output_space_for(self.output_amount) {
            return false;
        }
        if !self.by_products_have_space() {
            return false;
        }
        !(self.inventory.get(self.output_item) >= self.ingredients_blocked_at)
    }

    fn add_output(&mut self, amount: f64, sched: &mut Scheduling) {
        let kept = if self.discards_overflow {
            js_min(amount, js_max(0.0, self.output_stack_size - self.inventory.get(self.output_item)))
        } else {
            amount
        };
        if kept > 0.0 {
            self.inventory.add(self.output_item, kept);
            self.notify_outputs(sched);
        }
        self.total_crafted += amount; // Crafting.countCrafted
        self.count_placed_in_output(amount);
    }

    fn put_held_products_in_output(&mut self, sched: &mut Scheduling) {
        while self.pending_output > 0.0 && self.has_output_space_for(self.next_held_amount()) {
            let amount = self.next_held_amount();
            self.add_output(amount, sched);
            self.pending_output -= amount;
        }
    }

    pub fn release(&mut self, sched: &mut Scheduling) {
        while self.bonus_progress >= 1.0 - PROGRESS_EPSILON && !self.bar_waits() {
            self.pending_output += match self.output_by_chance {
                None => self.amount_per_bonus,
                Some(_) => self.whole_of_main_product(self.amount_per_bonus),
            };
            self.products_finished += 1;
            self.bonus_progress = js_max(0.0, self.bonus_progress - 1.0);
            self.put_held_products_in_output(sched);
        }
        self.put_held_products_in_output(sched);
    }

    fn finish_craft(&mut self, sched: &mut Scheduling) {
        self.release(sched);
        self.pending_output += match self.output_by_chance {
            None => self.output_amount,
            Some(expected) => self.whole_of_main_product(expected),
        };
        self.release(sched);
        self.add_by_products(sched);
        self.products_finished += 1;
    }

    fn advance_bonus(&mut self, craft_progress: f64) {
        if self.bonus_per_craft <= 0.0 {
            return;
        }
        self.bonus_progress += craft_progress * self.bonus_per_craft;
    }

    // ---- Crafting ----
    fn can_start_craft(&self) -> bool {
        for need in &self.craft_needs {
            if self.inv(need.inventory).get(need.item) < need.required {
                return false;
            }
        }
        self.room_for_next_craft()
    }

    fn keeps_working(&self) -> bool {
        !self.holds_products() && (self.seconds > 0.0 || self.can_start_craft())
    }

    fn consume(&mut self, sched: &mut Scheduling) {
        self.crafts_started += 1;
        for k in 0..self.craft_takes.len() {
            let CraftNeed { inventory, item, required } = self.craft_takes[k];
            self.inv_mut(inventory).remove(item, required);
        }
        self.notify_inputs(sched); // ingredientsConsumed
    }

    // ---- Energy: ElectricEnergy (burner None) or BurnerEnergy ----

    /// Energy in the burning item plus the items waiting in the fuel slot, in MJ
    fn fuel_energy(&self, b: &Burner) -> f64 {
        b.energy_remaining_mj + self.fuel_inventory.get(b.fuel_item) * b.fuel_value_mj
    }

    fn powered_share_now(&self) -> f64 {
        match &self.burner {
            None => self.powered_share,
            Some(b) => js_min(1.0, b.energy_buffer_mj / b.energy_per_tick),
        }
    }

    fn has_fuel(&self) -> bool {
        match &self.burner {
            None => true,
            Some(b) => b.energy_buffer_mj + self.fuel_energy(b) > ENERGY_EPSILON,
        }
    }

    fn out_of_fuel(&self) -> bool {
        let Some(b) = &self.burner else { return false };
        if self.fuel_energy(b) > ENERGY_EPSILON {
            return false;
        }
        let buffer = b.energy_buffer_mj;
        if self.seconds > 0.0 && buffer > ENERGY_EPSILON {
            return false;
        }
        buffer < b.energy_per_tick - ENERGY_EPSILON
    }

    /// BurnerEnergy.spend: a tick of work drawn from the buffer, topped up from the fuel while the machine keeps working
    fn spend(&mut self, worked: bool, sched: &mut Scheduling) {
        let Some(b) = &self.burner else { return };
        let energy_per_tick = b.energy_per_tick;
        let mut buffer = b.energy_buffer_mj;
        if worked {
            buffer -= js_min(buffer, energy_per_tick);
        }
        if self.keeps_working() {
            let wanted = self.burner.as_ref().unwrap().buffer_ticks * energy_per_tick - buffer;
            buffer += self.burn_fuel(wanted, sched);
        }
        self.burner.as_mut().unwrap().energy_buffer_mj = buffer;
    }

    /// BurnerEnergy.burnFuel: up to `energy` MJ, lighting the next fuel item when the burning one runs out
    fn burn_fuel(&mut self, energy: f64, sched: &mut Scheduling) -> f64 {
        let b = self.burner.as_ref().unwrap();
        let mut required = js_min(energy, self.fuel_energy(b));
        let mut burned = 0.0;
        while required > ENERGY_EPSILON {
            let b = self.burner.as_mut().unwrap();
            if b.energy_remaining_mj <= ENERGY_EPSILON {
                let (item, value) = (b.fuel_item, b.fuel_value_mj);
                b.energy_remaining_mj = value;
                b.fuel_taken += 1.0;
                self.fuel_inventory.remove(item, 1.0);
                self.notify_inputs(sched); // on_fuel_taken -> MachineNotifications.fuelTaken
            }
            let b = self.burner.as_mut().unwrap();
            let spent = js_min(required, b.energy_remaining_mj);
            b.energy_remaining_mj -= spent;
            required -= spent;
            burned += spent;
        }
        burned
    }

    /// Crafting.statusRule: out of fuel first, then working while a craft can go on
    pub fn status_rule(&self) -> u8 {
        if self.out_of_fuel() {
            return NO_FUEL;
        }
        if self.keeps_working() && !self.bar_waits() && self.has_fuel() {
            return WORKING;
        }
        if !self.output_full_code_is_none() {
            FULL_OUTPUT
        } else {
            ITEM_INGREDIENT_SHORTAGE
        }
    }

    /// Crafting.tick
    pub fn crafting_tick(&mut self, sched: &mut Scheduling) {
        let recipe_seconds = self.recipe_seconds;
        let mut step = (self.crafting_speed * self.powered_share_now()) / 60.0;
        let mut worked = false;
        self.release(sched);
        while step > 0.0 && !self.holds_products() && !self.bar_waits() {
            let mut seconds = self.seconds;
            if seconds <= 0.0 {
                if !self.can_start_craft() || !self.has_fuel() {
                    break;
                }
                self.consume(sched);
                seconds = 0.0;
            }
            worked = true;
            let rest = recipe_seconds - seconds;
            if rest > step {
                self.seconds = seconds + step;
                self.advance_bonus(step / recipe_seconds);
                break;
            }
            self.advance_bonus(rest / recipe_seconds);
            self.seconds = recipe_seconds;
            self.finish_craft(sched);
            self.craft_count += 1;
            self.seconds = 0.0;
            step -= rest;
        }
        self.spend(worked, sched); // ElectricEnergy.spend does nothing
    }

    /// A working machine's visit where a craft goes on through the tick, written without the asks that cannot change it;
    /// false, with nothing written, where any test fails (the whole visit runs then). The caller holds that no inventory
    /// of the machine or of its target was written since the machine's last visit and that no take decider is set, so
    /// both places place nothing and the Wakes' output flag stands. Then, with a craft under way, nothing held back, the
    /// bar under its product, the seen counts equal to the counts, a burner with its burning item above empty and its
    /// buffer not below 0, a step above 0 that does not end the craft, and a burner's top-up of `wanted` no more than its
    /// burning item has left (or none): the status rule keeps WORKING (not out of fuel, has fuel, keeps working, the bar
    /// does not wait), `crafting_tick` adds the step to the craft and the bar and `spend` draws a tick and tops the buffer
    /// up from the burning item without lighting another, and the Wakes write both last-tick flags false. The same
    /// expressions in the same order as those calls, so the same bits.
    pub fn lean_step(&mut self) -> bool {
        if !(self.seconds > 0.0)
            || self.pending_output > 0.0
            || self.bonus_progress >= 1.0 - PROGRESS_EPSILON
            || self.craft_count != self.crafts_seen
            || self.crafts_started != self.starts_seen
        {
            return false;
        }
        if let Some(b) = &self.burner {
            if !(b.energy_remaining_mj > ENERGY_EPSILON) || !(b.energy_buffer_mj >= 0.0) {
                return false;
            }
        }
        let recipe_seconds = self.recipe_seconds;
        let step = (self.crafting_speed * self.powered_share_now()) / 60.0;
        if !(step > 0.0) {
            return false;
        }
        let seconds = self.seconds;
        let rest = recipe_seconds - seconds;
        if !(rest > step) {
            return false;
        }
        // `spend(true)`: `burn_fuel(wanted)` asks for `min(wanted, fuel_energy)`, which is `wanted` where the burning item
        // alone holds it; one pass of its loop then burns it all from that item
        let energy = match &self.burner {
            None => None,
            Some(b) => {
                let energy_per_tick = b.energy_per_tick;
                let mut buffer = b.energy_buffer_mj;
                buffer -= js_min(buffer, energy_per_tick);
                let wanted = b.buffer_ticks * energy_per_tick - buffer;
                let mut remaining = b.energy_remaining_mj;
                let mut burned = 0.0;
                if wanted > ENERGY_EPSILON {
                    if !(wanted <= remaining) {
                        return false;
                    }
                    remaining -= wanted;
                    burned += wanted;
                }
                buffer += burned;
                Some((buffer, remaining))
            }
        };
        self.seconds = seconds + step;
        self.advance_bonus(step / recipe_seconds);
        if let (Some((buffer, remaining)), Some(b)) = (energy, self.burner.as_mut()) {
            b.energy_buffer_mj = buffer;
            b.energy_remaining_mj = remaining;
        }
        self.finished_craft_in_last_tick = false;
        self.started_craft_in_last_tick = false;
        true
    }

    /// MachineWakes.endOfTick
    pub fn wakes_end_of_tick(&mut self) {
        self.finished_craft_in_last_tick = self.craft_count != self.crafts_seen;
        self.crafts_seen = self.craft_count;
        self.started_craft_in_last_tick = self.crafts_started != self.starts_seen;
        self.starts_seen = self.crafts_started;
        self.output_blocked_after_last_tick = self.output_blocked();
        self.window_opening_take_decider = None;
    }

    /// The middle of a machine's tick (tick-phases.ts runMachines): held products to the output, the status rule, the
    /// status's step. The world places before and after it (`World::run_machine`).
    pub fn work(&mut self, sched: &mut Scheduling) {
        self.status_change(sched);
        self.status_step(sched);
    }

    /// Held products to the output, then the status rule, the status written: the status it gives
    pub fn status_change(&mut self, sched: &mut Scheduling) -> u8 {
        self.release(sched); // putHeldProductsInOutput -> Yield.putHeldInOutput -> release
        let to = self.status_rule();
        if to != self.status {
            self.status = to;
        }
        to
    }

    /// The status's step: a working machine's crafting tick
    pub fn status_step(&mut self, sched: &mut Scheduling) {
        if self.status == WORKING {
            self.crafting_tick(sched);
        }
    }

    /// `Crafting.reasonOf` (crafting.ts 142-158) of a change from `from` to `to`, read off the machine as the status
    /// rule left it; `target` its result target (is a machine, World index)
    pub fn reason_of(&self, from: u8, to: u8, target: Option<(bool, usize)>) -> Reason {
        let quantity = self.inventory.get(self.output_item);
        match to {
            NO_FUEL => Reason::NoFuelToBurn,
            WORKING if from == FULL_OUTPUT => Reason::HasInputsAndRoom,
            WORKING if from == NO_FUEL => Reason::FuelArrivedWithInputs,
            WORKING => Reason::HasInputs,
            // Yield.outputFullText(outputFullCode()): its asks in its order
            FULL_OUTPUT => {
                if self.places_results && self.result_stack_waits() {
                    let item = self.results.iter().find(|&&(item, stack)| self.inventory.get(item) >= stack).expect("a waiting result").0;
                    Reason::ResultStackWaits { item, target }
                } else if self.holds_products() {
                    Reason::HoldsProducts { item: self.output_item, stack: self.output_stack_size }
                } else if !self.has_output_space_for(self.output_amount) {
                    Reason::NoRoomForCraft { amount: self.output_amount, item: self.output_item, stack: self.output_stack_size }
                } else if !self.by_products_have_space() {
                    Reason::ByProductFull
                } else {
                    Reason::AtOutputBlock { item: self.output_item, quantity, blocked_at: self.ingredients_blocked_at }
                }
            }
            _ if from == FULL_OUTPUT => Reason::OutputUnderBlock { item: self.output_item, quantity, blocked_at: self.ingredients_blocked_at },
            _ if from == NO_FUEL => Reason::FuelArrivedWithoutInputs,
            _ => Reason::NotEnoughInputs,
        }
    }

    /// A machine's tick without a result target (placing does nothing then)
    pub fn run_tick(&mut self, sched: &mut Scheduling) {
        assert!(self.target.is_none(), "a machine with a result target ticks in its world");
        self.work(sched);
        self.wakes_end_of_tick();
    }
}

/// A window clock whose position and inclusive bounds stay in floating-point ticks.
#[derive(Debug, Clone, PartialEq)]
pub struct FloatClock {
    pub period: f64,
    pub ranges: Vec<(f64, f64)>,
    pub offset: i64,
    pub dark_until: i64,
}

impl FloatClock {
    pub(crate) fn position(tick: f64, period: f64) -> f64 {
        let position = tick % period;
        let nearest = crate::numbers::js_round(position);
        let snapped = if (position - nearest).abs() < 1e-6 { nearest } else { position };
        if snapped >= period { 0.0 } else { snapped }
    }

    pub(crate) fn reset(&mut self, now: i64, dark_until: i64) {
        self.offset = -now;
        self.dark_until = dark_until;
    }

    fn enabled(&self, now: i64) -> bool {
        let local = now + self.offset;
        if (0..self.dark_until).contains(&local) {
            return false;
        }
        let pos = Self::position(local as f64, self.period);
        self.ranges.iter().any(|&(start, end)| start <= pos && pos <= end)
    }
}

/// A clock of the game (controls/enable-control.ts ClockedEnableControl over ClockWindows), or always on. The clock's
/// window cycle is `window_cycle_ticks / scale` ticks: scale 1 for a whole-tick cycle, q for a p/q-tick one, whose
/// windows are then in whole 1/q ticks (`SubtickPositions`: the bounds `wholeBounds` gave, the position `(t q) mod p`).
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum ControlKind {
    Always,
    Never,
    /// `memo` keeps the answer over the stretches last worked out (a cache, not state: `ClockMemo`)
    Clock { window_cycle_ticks: i64, scale: i64, starts: Vec<i64>, ends: Vec<i64>, offset: i64, dark_until: i64, memo: ClockMemo },
    FloatClock(FloatClock),
    /// The preparation's latch (inserter-interceptor.ts, LatchedEnableControl with release never): set at the first ask
    /// whose base holds, then set for good
    Latch { latched: bool, base: Base },
    /// A control of the planner (inserter-enable-control-factory.ts, planning.rs): a tree of nodes, the root first,
    /// children by index. It has no `isEnabledIn` (it does not look ahead) and is asked only where a hand's rule asks.
    Planned(Vec<Node>),
}

/// The inventory read by a chest-fed inserter's latch (`quantityPutInOf`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ChestInput {
    Ingredient,
    Fuel,
}

impl ChestInput {
    fn quantity(self, machine: &Machine, item: Item) -> f64 {
        match self {
            Self::Ingredient => machine.inventory.get(item),
            Self::Fuel => machine.fuel_inventory.get(item),
        }
    }
}

/// A node of a planner's control: the data forms of `EnableControl`, each leaf one site of
/// the factory's census
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum Node {
    /// AlwaysEnabledControl, NeverEnabledControl
    Fixed(bool),
    /// A planner clock (`clockedForCycle`): no latency, not a game clock; its tick is `now + offset` (every reset sets the
    /// offset to minus the tick). A whole-tick window cycle has scale 1 and whole bounds; a p/q-tick one (`SubtickPositions`)
    /// has `window_cycle_ticks` p, scale q and its bounds in whole subticks, as `ControlKind::Clock`
    Clock { window_cycle_ticks: i64, scale: i64, starts: Vec<i64>, ends: Vec<i64>, offset: i64 },
    FloatClock(FloatClock),
    /// LatchedEnableControl
    Latched { latched: bool, base: usize, release: usize },
    /// AllEnableControl, AnyEnableControl (short-circuit, in order)
    All(Vec<usize>),
    Any(Vec<usize>),
    /// `pickedUpAndNoMore`: every span of the run's ticks allows `items` more, enabled while the inserter picked up
    /// less than allowed and `slack`. `start` is the absolute tick the run's relative ticks count from.
    SpanBudget { items: f64, span_ticks: f64, slack: f64, span: Option<f64>, allowed: f64, start: i64 },
    /// `fromChestToMachineForItem`'s base: the chest gives the item and the machine holds less than `below` of it
    ChestFeeds { container: usize, machine: usize, input: ChestInput, item: Item, below: f64 },
    /// `fromChestToMachineForItem`'s release: the machine holds its limit of the item, or the chest is empty
    ChestStops { container: usize, machine: usize, input: ChestInput, item: Item, limit: f64 },
    /// `forDrill`'s base lambda: what the machine holds of the item (`quantityPutInOf`, inventory `kind`) less `minus` is
    /// below `below`
    PutInBelow { machine: usize, kind: InvKind, item: Item, minus: f64, below: f64 },
    /// `forDrill`'s release: the machine holds at least `at_least` of the item (`quantityPutInOf`, inventory `kind`)
    PutInAtLeast { machine: usize, kind: InvKind, item: Item, at_least: f64 },
    /// `sourceIsGreaterThan`: `floor(amount_per_craft + quantity) >= hand`, the machine's main product counted in
    /// its inventory, the sum a Fraction's
    OutputReady { machine: usize, item: Item, per_craft: crate::fraction::Fraction, hand: f64, kept: NodeMemo },
    /// The normal-mode output through a container: the container holds at least `at_least` of the item
    ChestHolds { container: usize, item: Item, at_least: f64 },
    /// `fromChestToChestSingleInserter`: the container holds at least `at_least` items in all (`getCurrentQuantity()`)
    ChestHoldsInAll { container: usize, at_least: f64 },
    /// `fromMachineToChest`'s base: the chest has room for `stack` of the item (`getAvailableSpace(item)`) and the
    /// machine holds `stack` of it (its `inventoryState`)
    ChestRoomAndHeld { container: usize, machine: usize, item: Item, stack: f64 },
    /// `fromMachineToChest`'s release: the chest is full for the item (`isFull(item)`)
    ChestFullFor { container: usize, item: Item },
    /// `fromBeltToMachine`'s count shared by an inserter's refills (`countDroppedHands`): the item it last saw in the hand
    /// and the hands of each item dropped so far, counted when the hand's item changes from it. In the tree, no node's child.
    HandsDropped { held: Option<Item>, counts: Vec<(Item, f64)> },
    /// `fromBeltToMachine`'s refill of one item (its lambda): on where what the machine holds of the item (`quantityPutInOf`,
    /// inventory `kind`) less `minus` falls below `below`, off at `limit` or once `planned` hands were dropped since it
    /// came on (`before` the count then). `counter` is the index of the inserter's `HandsDropped`.
    BeltRefill { counter: usize, machine: usize, kind: InvKind, item: Item, limit: f64, minus: f64, below: f64, planned: f64, refilling: bool, before: f64 },
    /// `latchedUntilLessThanMinimum`'s base: the machine holds at most `at_most` of the item (`quantityPutInOf`, inventory
    /// `kind`)
    PutInAtMost { machine: usize, kind: InvKind, item: Item, at_most: f64 },
}

/// The answer of node `i` of a planner's control, asked by an inserter that has picked up `picked` items so far and holds
/// `held` in its hand now
fn node_ask(nodes: &mut [Node], i: usize, machines: &[Machine], containers: &[Container], now: i64, picked: f64, held: Option<Item>) -> bool {
    let ask = |nodes: &mut [Node], j: usize| node_ask(nodes, j, machines, containers, now, picked, held);
    #[cfg(feature = "wakecount")]
    crate::wakecount::node_ask(match &nodes[i] {
        Node::Fixed(_) => 0,
        Node::Clock { .. } | Node::FloatClock(_) => 1,
        Node::Latched { .. } => 2,
        Node::All(_) => 3,
        Node::Any(_) => 4,
        Node::SpanBudget { .. } => 5,
        Node::ChestFeeds { .. } => 6,
        Node::ChestStops { .. } => 7,
        Node::PutInBelow { .. } => 8,
        Node::PutInAtLeast { .. } => 9,
        Node::OutputReady { .. } => 10,
        Node::ChestHolds { .. } | Node::ChestHoldsInAll { .. } => 11,
        Node::ChestRoomAndHeld { .. } => 12,
        Node::ChestFullFor { .. } => 13,
        Node::HandsDropped { .. } => 14,
        Node::BeltRefill { .. } | Node::PutInAtMost { .. } => 15,
    });
    if let Node::All(_) | Node::Any(_) = nodes[i] {
        // every / some, in order, stopping at the first answer that decides
        let all = matches!(nodes[i], Node::All(_));
        let mut k = 0;
        loop {
            let child = match &nodes[i] {
                Node::All(c) | Node::Any(c) => c.get(k).copied(),
                _ => unreachable!(),
            };
            let Some(child) = child else { return all };
            if ask(nodes, child) != all {
                return !all;
            }
            k += 1;
        }
    }
    match &mut nodes[i] {
        Node::Fixed(on) => *on,
        Node::FloatClock(clock) => clock.enabled(now),
        Node::Clock { window_cycle_ticks, scale, starts, ends, offset } => clock_ask(*window_cycle_ticks, *scale, starts, ends, now + *offset),
        &mut Node::Latched { latched, base, release } => {
            // LatchedEnableControl.isEnabled: the release asked twice where it holds
            let on = if latched && ask(nodes, release) {
                !ask(nodes, release)
            } else {
                ask(nodes, base) || latched
            };
            if let Node::Latched { latched, .. } = &mut nodes[i] {
                *latched = on;
            }
            on
        }
        Node::All(_) | Node::Any(_) => unreachable!(),
        Node::SpanBudget { items, span_ticks, slack, span, allowed, start } => {
            let current = ((now - *start) as f64 / *span_ticks).floor();
            if *span != Some(current) {
                // the ticks start over between the warm-up and the recorded run: one span more, as any other
                let passed = match *span {
                    Some(s) if current > s => current - s,
                    _ => 1.0,
                };
                *allowed = js_min(*allowed + passed * *items, picked + *items);
                *span = Some(current);
            }
            picked < *allowed + *slack
        }
        &mut Node::ChestFeeds { container, machine, input, item, below } => {
            containers[container].current_quantity(item) > 0.0 && input.quantity(&machines[machine], item) < below
        }
        &mut Node::ChestStops { container, machine, input, item, limit } => {
            input.quantity(&machines[machine], item) >= limit || containers[container].is_empty()
        }
        &mut Node::PutInBelow { machine, kind, item, minus, below } => machines[machine].inv(kind).get(item) - minus < below,
        &mut Node::PutInAtLeast { machine, kind, item, at_least } => machines[machine].inv(kind).get(item) >= at_least,
        Node::OutputReady { machine, item, per_craft, hand, kept } => {
            // Math.floor(amount_per_craft.add(quantity).toDecimal()): a count of items always reads as a fraction; a
            // function of the count's bits, so the last answer is kept by them
            let count = machines[*machine].inventory.get(*item);
            let worked_out = || {
                let quantity = crate::fraction::Fraction::parse(count).expect("a machine's count of its product as a fraction");
                per_craft.add(&quantity).expect("the product's count after the next craft").to_decimal().floor() >= *hand
            };
            match kept.0 {
                Some((bits, on)) if bits == count.to_bits() => {
                    #[cfg(feature = "wakecheck")]
                    assert_eq!(on, worked_out(), "OutputReady's kept answer for a count of {count}");
                    on
                }
                _ => {
                    let on = worked_out();
                    kept.0 = Some((count.to_bits(), on));
                    on
                }
            }
        }
        &mut Node::ChestHolds { container, item, at_least } => containers[container].current_quantity(item) >= at_least,
        &mut Node::ChestHoldsInAll { container, at_least } => containers[container].current_total() >= at_least,
        &mut Node::ChestRoomAndHeld { container, machine, item, stack } => {
            containers[container].space_for(item) >= stack && machines[machine].inventory.get(item) >= stack
        }
        &mut Node::ChestFullFor { container, item } => containers[container].is_full_for(item),
        // no node's child: never asked (its refills count through it)
        Node::HandsDropped { .. } => true,
        &mut Node::BeltRefill { counter, machine, kind, item, limit, minus, below, planned, refilling, before } => {
            // countDroppedHands: one hand of the item last seen where the hand now holds another or none
            let dropped = match &mut nodes[counter] {
                Node::HandsDropped { held: seen, counts } => {
                    if let Some(was) = *seen {
                        if held != Some(was) {
                            match counts.iter_mut().find(|(i, _)| *i == was) {
                                Some((_, n)) => *n += 1.0,
                                None => counts.push((was, 1.0)),
                            }
                        }
                    }
                    *seen = held;
                    counts.iter().find(|(i, _)| *i == item).map_or(0.0, |(_, n)| *n)
                }
                _ => 0.0,
            };
            let put_in = machines[machine].inv(kind).get(item);
            let on = if refilling { !(put_in >= limit || dropped - before >= planned) } else { put_in - minus < below };
            if let Node::BeltRefill { refilling: r, before: b, .. } = &mut nodes[i] {
                if !refilling && on {
                    *b = dropped;
                }
                *r = on;
            }
            on
        }
        &mut Node::PutInAtMost { machine, kind, item, at_most } => machines[machine].inv(kind).get(item) <= at_most,
    }
}

/// What a preparation latch waits for
#[derive(Debug, Clone, PartialEq)]
pub enum Base {
    /// A machine's status is FULL_OUTPUT
    OutputFull(usize),
    /// A finite container is full (`isFull()`)
    Full(usize),
    /// A chest of mixed items is full of every item taken (`isFull(item)` of each; none taken: `isFull()`;
    /// inserter-interceptor.ts 32-40)
    FullOf { container: usize, items: Vec<Item> },
}

/// An inserter's Control (components/control.ts)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Control {
    pub is_game_clock: bool,
    pub looks_ahead: bool,
    pub decider_build_order: Option<f64>,
    pub kind: ControlKind,
}

impl Control {
    /// AlwaysEnabledControl: looks ahead (it has `isEnabledIn`), no clock of the game
    pub fn always() -> Control {
        Control { is_game_clock: false, looks_ahead: true, decider_build_order: None, kind: ControlKind::Always }
    }

    /// NeverEnabledControl: looks ahead (it has `isEnabledIn`), no clock of the game
    pub fn never() -> Control {
        Control { is_game_clock: false, looks_ahead: true, decider_build_order: None, kind: ControlKind::Never }
    }

    /// A preparation latch: no `isEnabledIn`, so it does not look ahead
    pub fn latch(base: Base) -> Control {
        Control { is_game_clock: false, looks_ahead: false, decider_build_order: None, kind: ControlKind::Latch { latched: false, base } }
    }

    /// The answer of a control that answers from the tick alone (asked by drills and tests)
    pub fn enabled(&self, now: i64) -> bool {
        self.enabled_in(now, 0)
    }

    /// `Control.enabled()` where a hand's rule asks it: a latch sets here when its base holds, so it is asked exactly at
    /// the TypeScript's sites (hand.ts 408, 504, 540, 598, 618)
    pub fn ask(&mut self, machines: &[Machine], containers: &[Container], now: i64, picked: f64) -> bool {
        self.ask_holding(machines, containers, now, picked, None)
    }

    /// `ask` by an inserter whose hand holds `held` now (a belt refill's count reads it)
    pub fn ask_holding(&mut self, machines: &[Machine], containers: &[Container], now: i64, picked: f64, held: Option<Item>) -> bool {
        if let ControlKind::Planned(nodes) = &mut self.kind {
            return node_ask(nodes, 0, machines, containers, now, picked, held);
        }
        if let ControlKind::Latch { latched, base } = &mut self.kind {
            let holds = match base {
                Base::OutputFull(m) => machines[*m].status == FULL_OUTPUT,
                Base::Full(c) => containers[*c].is_full(),
                Base::FullOf { container, items } if items.is_empty() => containers[*container].is_full(),
                Base::FullOf { container, items } => items.iter().all(|&item| containers[*container].is_full_for(item)),
            };
            if holds {
                *latched = true;
            }
            return *latched;
        }
        self.enabled_kept(now, 0)
    }

    /// The answer `ticks` after `now`, worked out without the clock's kept stretches (shared access keeps nothing)
    pub fn enabled_in(&self, now: i64, ticks: i64) -> bool {
        match &self.kind {
            ControlKind::FloatClock(clock) => clock.enabled(now + ticks),
            ControlKind::Always => true,
            ControlKind::Never => false,
            ControlKind::Latch { .. } | ControlKind::Planned(_) => panic!("a latch or a planner's tree answers no tick ahead (no isEnabledIn)"),
            ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset, dark_until, .. } => {
                let (on, _) = clock_span(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now + ticks);
                #[cfg(feature = "wakecheck")]
                check_clock_answer(on, *window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now, ticks);
                on
            }
        }
    }

    /// `enabled_in`, answered from the clock's kept stretches where one holds `now + ticks`, else worked out and kept
    pub fn enabled_kept(&mut self, now: i64, ticks: i64) -> bool {
        match &mut self.kind {
            ControlKind::FloatClock(clock) => clock.enabled(now + ticks),
            ControlKind::Always => true,
            ControlKind::Never => false,
            ControlKind::Latch { .. } | ControlKind::Planned(_) => panic!("a latch or a planner's tree answers no tick ahead (no isEnabledIn)"),
            ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset, dark_until, memo } => {
                let (on, _) = memo.span_at(now + ticks, *offset, *dark_until, || clock_span(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now + ticks));
                #[cfg(feature = "wakecheck")]
                check_clock_answer(on, *window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now, ticks);
                on
            }
        }
    }
}

/// Check mode: a clock's answer, kept or worked out, against asking the clock at the tick
#[cfg(feature = "wakecheck")]
#[allow(clippy::too_many_arguments)]
fn check_clock_answer(on: bool, window_cycle_ticks: i64, scale: i64, starts: &[i64], ends: &[i64], offset: i64, dark_until: i64, now: i64, ticks: i64) {
    let tick = now + offset + ticks;
    let plain = !(tick < dark_until && tick >= 0) && clock_ask(window_cycle_ticks, scale, starts, ends, tick);
    assert_eq!(on, plain, "a clock's answer at tick {now} + {ticks} differs from asking it");
}

/// A clock's answer over the stretches last worked out: two stretches of World ticks `[from, until)`, each with the
/// answer the clock gives at every tick of it, and the offset and dark start they were made under (the only words of a
/// clock written in place). Written only through exclusive access, so a world can be shared between threads. A cache,
/// not state: two caches are always equal and none is printed, so no key, record, description or comparison sees it.
#[derive(Clone, Default)]
pub struct ClockMemo(Kept);

#[derive(Clone, Copy, Default)]
struct Kept {
    offset: i64,
    dark_until: i64,
    /// Each slot: from, until, the answer; an empty slot has `until <= from`
    spans: [(i64, i64, bool); 2],
    /// The slot the next stretch goes in (the older one)
    next: u8,
}

impl PartialEq for ClockMemo {
    fn eq(&self, _: &ClockMemo) -> bool {
        true
    }
}

impl std::fmt::Debug for ClockMemo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("_")
    }
}

/// A node's last answer by the bits of the count it read (`Node::OutputReady`): a cache, not state, equal to any other
/// and printed as nothing, as `ClockMemo`
#[derive(Clone, Default)]
pub struct NodeMemo(Option<(u64, bool)>);

impl PartialEq for NodeMemo {
    fn eq(&self, _: &NodeMemo) -> bool {
        true
    }
}

impl std::fmt::Debug for NodeMemo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("_")
    }
}

impl ClockMemo {
    /// The answer at World tick `t` and the end of its stretch: kept, or from `make` (`clock_span`), then kept
    fn span_at(&mut self, t: i64, offset: i64, dark_until: i64, make: impl FnOnce() -> (bool, i64)) -> (bool, i64) {
        let kept = &mut self.0;
        if kept.offset != offset || kept.dark_until != dark_until {
            *kept = Kept { offset, dark_until, ..Kept::default() };
        }
        for &(from, until, on) in &kept.spans {
            if from <= t && t < until {
                return (on, until);
            }
        }
        let (on, until) = make();
        kept.spans[kept.next as usize] = (t, until, on);
        kept.next ^= 1;
        (on, until)
    }
}

/// The clock's answer at World tick `t` (`enabled_in`'s: dark in the dark start, else `clock_ask`) and the end of the
/// stretch from `t` over which it holds, `next_change_after(t)`: one remainder and one search; at scale 1 no multiply or
/// divide. The windows are sorted, merged and disjoint (`clock_windows`), so the first window that ends at or after the
/// position holds it exactly where any window does.
fn clock_span(window_cycle_ticks: i64, scale: i64, starts: &[i64], ends: &[i64], offset: i64, dark_until: i64, t: i64) -> (bool, i64) {
    #[cfg(feature = "wakecount")]
    crate::wakecount::clock_ask(scale);
    let c = t + offset;
    if c < 0 {
        // no claim on the stretch; the ask panics there as it did
        return (clock_ask(window_cycle_ticks, scale, starts, ends, c), t + 1);
    }
    if c < dark_until {
        return (false, t + (dark_until - c));
    }
    if starts.is_empty() {
        return (false, i64::MAX);
    }
    let position = if scale == 1 { c % window_cycle_ticks } else { (c * scale) % window_cycle_ticks };
    let k = ends.partition_point(|&end| end < position);
    if k < ends.len() && starts[k] <= position {
        let end = ends[k].min(window_cycle_ticks - 1);
        let until = if scale == 1 { t + (end - position) + 1 } else { t + (end - position) / scale + 1 };
        return (true, until);
    }
    let next = if k < starts.len() { starts[k] } else { window_cycle_ticks };
    let until = if scale == 1 { t + (next - position) } else { t + (next - position + scale - 1) / scale };
    (false, until)
}

/// ClockWindows.ask for a whole tick from 0 on: the window the tick's place in the window cycle falls in. A whole-tick
/// cycle (scale 1) takes its whole-tick path, whose run cache answers at the whole ticks inside each window (`clock_windows`
/// rounds a bound between ticks inward); a p/q-tick cycle takes `SubtickPositions.ask`, which keeps no cache. In both the
/// position is a whole number below 2^53, so the double `%` of the TypeScript and this integer one agree.
pub fn clock_ask(window_cycle_ticks: i64, scale: i64, starts: &[i64], ends: &[i64], tick: i64) -> bool {
    assert!(tick >= 0, "a negative clock tick is outside the subset");
    #[cfg(feature = "wakecount")]
    crate::wakecount::clock_ask(scale);
    let position = (tick * scale) % window_cycle_ticks;
    let (mut low, mut high) = (0i64, starts.len() as i64 - 1);
    while low <= high {
        let mid = (low + high) >> 1;
        if position < starts[mid as usize] {
            high = mid - 1;
        } else if position > ends[mid as usize] {
            low = mid + 1;
        } else {
            return true;
        }
    }
    false
}

/// A bound of the next change of a clock's answer: some `e >= x + 1` such that the clock answers
/// at every tick of `[x, e - 1]` as at `x` (`enabled_in(t, 0)`, the dark start in it). It may come early (adjacent or
/// wrapped windows, a negative clock tick), never late. The arithmetic is `clock_ask`'s, on whole numbers only.
pub fn next_change_after(window_cycle_ticks: i64, scale: i64, starts: &[i64], ends: &[i64], offset: i64, dark_until: i64, x: i64) -> i64 {
    #[cfg(feature = "wakecount")]
    crate::wakecount::next_change(scale);
    let c = x + offset;
    if c < 0 {
        return x + 1;
    }
    if c < dark_until {
        return x + (dark_until - c);
    }
    if starts.is_empty() {
        return i64::MAX;
    }
    let position = (c * scale) % window_cycle_ticks;
    // the first window that ends at or after the position
    let k = ends.partition_point(|&end| end < position);
    if k < ends.len() && starts[k] <= position {
        // inside window k: positions `position + i scale` stay in it up to its end, and below the cycle (no wrap)
        let end = ends[k].min(window_cycle_ticks - 1);
        return x + (end - position) / scale + 1;
    }
    // in a gap: up to the next start, or to the wrap after the last window
    let next = if k < starts.len() { starts[k] } else { window_cycle_ticks };
    x + (next - position + scale - 1) / scale
}

/// The wake list's table: per inserter the next tick at which its Wakes or its control's
/// opening edge can change anything, kept lower than or at the true tick. A cache, not state: no key, record or
/// description reads it; empty (or of the wrong length) it means every inserter is due.
#[derive(Debug, Clone, Default)]
pub struct WakeTable {
    pub due: Vec<i64>,
    pub min_due: i64,
    /// Per machine, asleep: the write counts its visit read when it last wrote nothing; empty (or of
    /// the wrong length) every machine is awake
    pub machines: Vec<Option<MachineSeal>>,
    /// Per machine, working: the write counts its visit read when that visit ended with the machine working; equal
    /// again, its next visit reads the same inventories and may take the lean step of a craft going on
    /// (`Machine::lean_step`); emptied with `machines`
    pub crafting: Vec<Option<MachineSeal>>,
}

/// What a machine's visit reads that others write: the write counts of its three inventories, and of its result
/// target's (a machine's inventory and self-kept ingredients, a container's inventory). Equal to a sleeper's seal, its
/// visit reads what it read when it wrote nothing, and writes nothing again.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MachineSeal {
    own: [u32; 3],
    target: [u32; 2],
}

/// The tick after `now` from which an inserter's control can next change its Wakes or open:
/// `now + 1` where the answer changes between `now` and `now + 1`, else one before the next change after `now + 1`;
/// never for a control that answers no tick ahead or answers the same at every tick.
///
/// One bound, from `now`: with `e = next_change_after(now) >= now + 2` the clock answers at `now + 1` as at `now`, and
/// the bound from `now + 1` is the same `e` (inside a window, in a gap and in the dark start the arithmetic gives it; the
/// test below holds the two against each other), so `e - 1` is the tick the two asks and the second bound gave. With
/// `e = now + 1` the answer may change at `now + 1`: `now + 1` is due, which is that tick where it changes and an early
/// (spurious) due tick where the bound came early (adjacent or wrapped windows); never a later one.
pub fn next_due(control: &mut Control, now: i64) -> i64 {
    if !control.looks_ahead {
        return i64::MAX;
    }
    if matches!(control.kind, ControlKind::FloatClock(_)) {
        return now + 1;
    }
    let ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset, dark_until, memo } = &mut control.kind else { return i64::MAX };
    // the end of the kept stretch of `now`: from any tick of the stretch the bound is the same
    let (_, e) = memo.span_at(now, *offset, *dark_until, || clock_span(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now));
    #[cfg(feature = "wakecheck")]
    assert_eq!(e, next_change_after(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now), "a kept stretch's end at tick {now}");
    if e == i64::MAX {
        i64::MAX
    } else {
        e - 1 + i64::from(e == now + 1)
    }
}

#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum Pickup {
    /// ContainerHandPickup, or with `mixed` MixedContainerHandPickup (the item of the last slot that holds one it takes)
    Container { container: usize, offered: Vec<Item>, pick_order: Vec<usize>, mixed: bool },
    Machine { machine: usize, offered: Vec<Item> },
    /// BeltHandPickup: its reach on each lane of the belt (indices into the stocks), the lanes in the order it tries
    /// them, the arm's target radius by lane and whole position (bits from TypeScript; empty without an arm)
    Belt { belt: usize, stocks: Vec<usize>, lane_order: Vec<usize>, radius: Vec<Vec<f64>>, side_straight: bool, sink_is_chest: bool },
}

#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum Drop {
    Container { container: usize },
    Machine { machine: usize, slots: Vec<isize> },
    /// BeltHandDrop: the lane of its spot, or each lane of its own local tile, with the traffic it lands on
    Belt { belt: usize, lanes: Vec<usize>, traffics: Vec<usize>, spot_ticks: f64, at_spot: bool },
}

/// An inserter: its state (state/inserter-state.ts), its Hand and scratch (components/hand.ts), its ports and Control
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Inserter {
    pub index: usize,
    // InserterState
    pub held: Option<(Item, f64)>,
    pub items_picked_up: f64,
    pub items_dropped: f64,
    pub status: u8,
    pub waits_for_sink: bool,
    pub enabled: bool,
    pub inventory: Inventory,
    // Hand
    pub phase: u8,
    pub swings_part_hands: bool,
    pub swing_ticks: i64,
    pub notification_scheduling: bool,
    pub items: Vec<Item>,
    /// CarriedItems.handSizeOf, for every item of the build
    pub hand_size_of: Vec<f64>,
    // HandScratch
    pub pickup_ticks: i64,
    pub window_opened: bool,
    pub ticks_in_pickup: i64,
    pub drop_ticks: i64,
    pub saw_sink_blocked: bool,
    pub window_opens: bool,
    pub swing_entered_tick: Option<i64>,
    pub swing_from: Option<u8>,
    pub belt_grab_decided: bool,
    pub after_swap: bool,
    /// HandBinding.from_belt
    pub from_belt: bool,
    /// InserterState.pickup_arm
    pub arm: Option<Arm>,
    pub pickup: Pickup,
    pub drop: Drop,
    pub control: Control,
}

impl Inserter {
    fn index_of(&self, item: Item) -> isize {
        self.items.iter().position(|&i| i == item).map(|p| p as isize).unwrap_or(-1)
    }
}

/// What a hand reaches in a tick besides itself
pub struct Env<'a> {
    pub rule_read: Option<&'a std::cell::Cell<u8>>,
    pub machines: &'a mut [Machine],
    pub containers: &'a mut [Container],
    pub belts: &'a mut Belts,
    pub sched: &'a mut Scheduling,
    pub tick: i64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SleepReason {
    DestinationFull,
    ControlDisabled,
    DestinationRefused,
    SourceEmpty,
}

// ---- hand.ts: takeIntoHand, dropFromHand ----

fn take_into_hand(ins: &mut Inserter, env: &mut Env, item: Item, quantity: f64) {
    match &mut ins.held {
        Some((_, held)) => *held += quantity,
        None => ins.held = Some((item, quantity)),
    }
    ins.items_picked_up += quantity;
    ins.inventory.add(item, quantity);
    if quantity > 0.0 {
        env.sched.hand_transferred(ins.index);
    }
}

fn drop_from_hand(ins: &mut Inserter, env: &mut Env, amount: f64) {
    let (item, quantity) = ins.held.expect("Held item should not be null when dropping off");
    let actual = js_min(amount, quantity);
    ins.inventory.remove(item, actual);
    let left = quantity - actual;
    ins.items_dropped += actual;
    assert!(left >= 0.0, "Held item quantity went below 0");
    ins.held = if left == 0.0 { None } else { Some((item, left)) };
    if actual > 0.0 {
        env.sched.hand_transferred(ins.index);
    }
}

// ---- the drop ports: container-hand-drop.ts, machine-hand-drop.ts ----

fn drop_enter(ins: &mut Inserter) {
    match ins.drop {
        Drop::Belt { .. } => {}
        _ => ins.drop_ticks = 0,
    }
}

/// belt-hand-drop.ts laneForDrop: the lane of the held item, else the first lane of the largest stack
fn lane_for_drop(env: &Env, lanes: &[usize], item: Item) -> usize {
    if let Some(index) = lanes.iter().position(|&l| env.belts.lanes[l].item == item) {
        return index;
    }
    let mut max = 0;
    for index in 1..lanes.len() {
        if env.belts.lanes[lanes[index]].stack_size > env.belts.lanes[lanes[max]].stack_size {
            max = index;
        }
    }
    max
}

/// `drop.roomForStack?.()`: a belt's lane has room for a stack at the drop spot in this tick (it advances the traffic)
fn drop_room_for_stack(ins: &Inserter, env: &mut Env) -> Option<bool> {
    let Drop::Belt { lanes, traffics, spot_ticks, at_spot, .. } = &ins.drop else { return None };
    let index = if *at_spot || ins.held.is_none() { 0 } else { lane_for_drop(env, lanes, ins.held.unwrap().0) };
    Some(env.belts.traffic_has_room(traffics[index], env.tick, *spot_ticks))
}

pub(crate) fn drop_drop(ins: &mut Inserter, env: &mut Env) {
    // the drop is read in place (no clone): what the hand's steps below change is not the drop
    match &ins.drop {
        &Drop::Belt { belt, ref lanes, ref traffics, spot_ticks, at_spot } => {
            if let Some((item, _)) = ins.held {
                if env.belts.belts[belt].refused[item] {
                    return;
                }
            }
            let (item, _) = ins.held.expect("Held item should not be null when dropping off to belt");
            let index = if at_spot { 0 } else { lane_for_drop(env, lanes, item) };
            let (traffic, lane) = (traffics[index], lanes[index]);
            if env.belts.traffic_try_place_held(traffic, env.tick, spot_ticks, ins.held.map_or(0.0, |h| h.1), env.belts.lanes[lane].stack_size) {
                let stack = env.belts.lanes[lane].stack_size;
                drop_from_hand(ins, env, stack);
            }
        }
        &Drop::Container { container } => {
            if let Some((item, quantity)) = ins.held {
                // `sink.accepts(item, held, HAND)`: a slot storage by the room of the held item
                let amount = env.containers[container].accepts_item(item, quantity);
                if amount > 0.0 {
                    env.containers[container].insert(item, amount);
                    drop_from_hand(ins, env, amount);
                }
            }
            ins.drop_ticks += 1;
        }
        &Drop::Machine { machine, ref slots } => {
            let (item, quantity) = ins.held.expect("Held item should not be null when dropping off to machine");
            let amount = quantity; // Ingress.accepts by a hand: the whole hand
            let index = ins.index_of(item);
            let slot = if index >= 0 { slots[index as usize] } else { env.machines[machine].slot_of(item) };
            env.machines[machine].insert_at(slot, item, amount, env.sched);
            drop_from_hand(ins, env, amount);
            ins.drop_ticks += 1;
        }
    }
}

fn drop_accepts_hand(ins: &Inserter, env: &Env) -> bool {
    match &ins.drop {
        Drop::Container { container } => env.containers[*container].accepts_hand(ins.held.map(|h| h.0), &ins.items),
        Drop::Machine { machine, slots } => slots.iter().any(|&slot| !env.machines[*machine].blocked_at(slot)),
        Drop::Belt { .. } => true,
    }
}

fn drop_takes_at(ins: &Inserter, env: &Env, index: usize) -> bool {
    match &ins.drop {
        Drop::Container { .. } | Drop::Belt { .. } => true,
        Drop::Machine { machine, slots } => !env.machines[*machine].blocked_at(slots[index]),
    }
}

fn drop_takes(ins: &Inserter, env: &Env, item: Item) -> bool {
    match &ins.drop {
        Drop::Container { .. } | Drop::Belt { .. } => true,
        Drop::Machine { machine, slots } => {
            let index = ins.index_of(item);
            let m = &env.machines[*machine];
            if index >= 0 {
                !m.blocked_at(slots[index as usize])
            } else {
                !m.blocked_at(m.slot_of(item))
            }
        }
    }
}

/// `drop.fullFor(held item)`: a container by its room for the item (asked with a hand that holds one)
fn drop_full_for(ins: &Inserter, env: &Env) -> bool {
    match &ins.drop {
        Drop::Container { container } => env.containers[*container].is_full_for(ins.held.expect("fullFor asked of a held item").0),
        Drop::Machine { .. } | Drop::Belt { .. } => false,
    }
}

/// `drop.takesNothing?.()`: absent (None) for a container or a belt
fn drop_takes_nothing(ins: &Inserter, env: &Env) -> Option<bool> {
    match &ins.drop {
        Drop::Container { .. } | Drop::Belt { .. } => None,
        Drop::Machine { machine, .. } => Some(env.machines[*machine].takes_nothing()),
    }
}

/// The sink machine's Wakes a hand is bound to (HandBinding.sink_wakes), for a machine sink only
fn sink_machine(ins: &Inserter) -> Option<usize> {
    match ins.drop {
        Drop::Machine { machine, .. } => Some(machine),
        _ => None,
    }
}

// ---- the pickup ports: container-hand-pickup.ts, machine-hand-pickup.ts ----

fn pickup_enter(ins: &mut Inserter, env: &Env, from: u8) {
    match ins.pickup {
        Pickup::Container { .. } => ins.pickup_ticks = 0,
        Pickup::Machine { .. } => {
            ins.pickup_ticks = 0;
            ins.window_opened = from == DISABLED;
            ins.ticks_in_pickup = 0;
        }
        Pickup::Belt { .. } => {
            // BeltHandPickup.enter: a woken hand's first stack is decided, except in its first update after a swap
            if ins.notification_scheduling && !ins.after_swap {
                ins.belt_grab_decided = true;
                return;
            }
            let waited_in_idle = from == IDLE && ins.waits_for_sink;
            ins.belt_grab_decided = !(waited_in_idle || from == WAITING_FOR_SINK);
            if let Some(m) = sink_machine(ins).map(|m| &env.machines[m]) {
                // actsInTheTickTheBlockIsLifted, wokenByItsMachinesCraftStart (machine-wakes.ts 106, 123)
                if from == WAITING_FOR_SINK && m.acts_when_block_lifts() {
                    ins.belt_grab_decided = true;
                }
                if waited_in_idle && m.started_craft_in_last_tick && !m.output_blocked_after_last_tick {
                    ins.belt_grab_decided = true;
                }
            }
        }
    }
}

/// BeltHandPickup.takeFromBelt: one stack from the nearest lane of the item that has one in reach, none if the hand
/// took one in this tick; the arm, where there is one, must reach the stack first
fn take_from_belt(ins: &mut Inserter, env: &mut Env, item: Item, capacity: f64) -> f64 {
    if capacity <= 0.0 {
        return 0.0;
    }
    let Pickup::Belt { belt, stocks, lane_order, radius, .. } = &ins.pickup else { unreachable!() };
    let tick = env.tick;
    let Belts { belts, lanes, stocks: all_stocks, shared_lanes, arm_waits, .. } = &mut *env.belts;
    if stocks.iter().any(|&s| all_stocks[s].has_taken_at(tick)) {
        return 0.0;
    }
    let belt_lanes = &belts[*belt].lanes;
    let mut matching_lane = false;
    for &index in lane_order {
        if index >= belt_lanes.len() || lanes[belt_lanes[index]].item != item {
            continue;
        }
        matching_lane = true;
        let stock = &mut all_stocks[stocks[index]];
        if let Some(arm) = ins.arm.as_mut() {
            let Some((position, _)) = stock.peek_with(tick, shared_lanes) else { continue };
            let table = &radius[index];
            assert!(position >= 0.0 && position.fract() == 0.0 && (position as usize) < table.len(), "a stack at {position}, outside the radius table");
            if !arm.try_collect(tick, table[position as usize], ins.held.is_none()) {
                // the trace's `arm_travel` wait, where a part request watches the arms
                if let Some(waits) = arm_waits.as_mut() {
                    waits.push((ins.index, tick));
                }
                return 0.0;
            }
        }
        let lane = &mut lanes[belt_lanes[index]];
        let limit = js_min(lane.stack_size, capacity);
        let quantity = lane.take(stock, shared_lanes, tick, limit);
        if quantity > 0.0 {
            return quantity;
        }
    }
    assert!(matching_lane, "No belt lane found for item {item}");
    0.0
}

/// `pickup.linesStill?.()`: every lane at a straight side pickup is still now (it advances the lanes' motion)
fn pickup_lines_still(ins: &Inserter, env: &mut Env) -> Option<bool> {
    let Pickup::Belt { belt, side_straight, .. } = &ins.pickup else { return None };
    if !ins.notification_scheduling || !*side_straight {
        return None;
    }
    let Belts { belts, lanes, .. } = &mut *env.belts;
    for &lane in &belts[*belt].lanes {
        if lanes[lane].moving_at(env.tick) {
            return Some(false);
        }
    }
    Some(true)
}

fn pickup_starts(ins: &Inserter, env: &Env) -> bool {
    match &ins.pickup {
        Pickup::Belt { .. } => true,
        Pickup::Container { container, .. } => {
            let c = &env.containers[*container];
            ins.items.iter().any(|&item| c.current_quantity(item) >= 1.0)
        }
        Pickup::Machine { machine, .. } => {
            let m = &env.machines[*machine];
            if let Some((item, _)) = ins.held {
                return m.inventory.get(item) >= 1.0;
            }
            for &item in &ins.items {
                if m.inventory.get(item) >= 1.0 {
                    return true;
                }
            }
            false
        }
    }
}

fn machine_offers_anything(ins: &Inserter, m: &Machine, offered: &[Item]) -> bool {
    offered.iter().any(|&item| (ins.held.is_none() || ins.held.unwrap().0 == item) && m.inventory.get(item) >= 1.0)
}

/// `pickup.waitsForItems?.()`: absent (None) for a container
fn pickup_waits_for_items(ins: &Inserter, env: &Env) -> Option<bool> {
    match &ins.pickup {
        Pickup::Container { .. } | Pickup::Belt { .. } => None,
        Pickup::Machine { machine, offered } => Some(!machine_offers_anything(ins, &env.machines[*machine], offered)),
    }
}

pub(crate) fn pickup_pickup(ins: &mut Inserter, env: &mut Env) {
    if let Pickup::Belt { belt, sink_is_chest, .. } = ins.pickup {
        // BeltHandPickup.pickup
        assert!(sink_machine(ins).is_some() || sink_is_chest, "Inserter sink is not a machine");
        if let Some((item, quantity)) = ins.held {
            // a part hand from a belt stops at every grab while the machine cannot take its item
            if !drop_takes(ins, env, item) || env.belts.belts[belt].withheld[item] {
                return;
            }
            if !ins.belt_grab_decided {
                ins.belt_grab_decided = true;
                return;
            }
            let taken = take_from_belt(ins, env, item, ins.hand_size_of[item] - quantity);
            if taken <= 0.0 {
                return;
            }
            take_into_hand(ins, env, item, taken);
            return;
        }
        for index in 0..ins.items.len() {
            let item = ins.items[index];
            if !drop_takes_at(ins, env, index) || env.belts.belts[belt].withheld[item] {
                continue;
            }
            if !ins.belt_grab_decided {
                ins.belt_grab_decided = true;
                return;
            }
            let taken = take_from_belt(ins, env, item, ins.hand_size_of[item]);
            if taken == 0.0 {
                continue;
            }
            take_into_hand(ins, env, item, taken);
            return;
        }
        return;
    }
    // the pickup is read in place (no clone): what the hand's steps below change is not the pickup
    match &ins.pickup {
        Pickup::Belt { .. } => unreachable!(),
        &Pickup::Container { container, ref offered, ref pick_order, mixed } => {
            if !offered.iter().any(|&item| env.containers[container].has(item)) {
                ins.status = IDLE;
                return;
            }
            ins.pickup_ticks += 1;
            // take: the item of the last slot the sink takes now
            let mut next = None;
            if mixed {
                // MixedContainerHandPickup.takesFromSlot: an item the hand carries, the container has and the sink
                // takes now, of the item a partly filled hand holds
                for item in env.containers[container].slot_items_last_first() {
                    let index = ins.index_of(item);
                    if index < 0 || !(env.containers[container].current_quantity(item) > 0.0) || !drop_takes_at(ins, env, index as usize) {
                        continue;
                    }
                    if ins.held.is_none() || ins.held.unwrap().0 == item {
                        next = Some(item);
                        break;
                    }
                }
            } else {
                for &index in pick_order {
                    if env.containers[container].current_quantity(ins.items[index]) > 0.0 && drop_takes_at(ins, env, index) {
                        next = Some(ins.items[index]);
                        break;
                    }
                }
            }
            let Some(item) = next else { return };
            let held = ins.held;
            let size = ins.hand_size_of[held.map(|h| h.0).unwrap_or(item)];
            let quantity = js_min(size - held.map(|h| h.1).unwrap_or(0.0), env.containers[container].current_quantity(item));
            if quantity <= 0.0 {
                return;
            }
            take_into_hand(ins, env, item, quantity);
            env.containers[container].take(item, quantity);
        }
        &Pickup::Machine { machine, ref offered } => {
            ins.ticks_in_pickup += 1;
            if !machine_offers_anything(ins, &env.machines[machine], offered) {
                ins.status = IDLE;
                return;
            }
            ins.pickup_ticks += 1;
            let held = ins.held;
            let (item, output_quantity) = match held {
                Some((item, _)) => {
                    if !drop_takes(ins, env, item) {
                        return;
                    }
                    (item, env.machines[machine].inventory.get(item))
                }
                None => {
                    let mut first = None;
                    for index in 0..ins.items.len() {
                        if env.machines[machine].inventory.get(ins.items[index]) > 0.0 && drop_takes_at(ins, env, index) {
                            first = Some(index);
                            break;
                        }
                    }
                    let Some(index) = first else { return };
                    let item = ins.items[index];
                    (item, env.machines[machine].inventory.get(item))
                }
            };
            let quantity = js_min(ins.hand_size_of[item] - held.map(|h| h.1).unwrap_or(0.0), output_quantity);
            if quantity <= 0.0 {
                return;
            }
            take_into_hand(ins, env, item, quantity);
            env.machines[machine].take_output(item, quantity, env.sched);
            if ins.window_opened && ins.ticks_in_pickup == 1 {
                let order = ins.control.decider_build_order.unwrap_or(-1.0);
                let m = &mut env.machines[machine];
                m.window_opening_take_decider = Some(js_max(m.window_opening_take_decider.unwrap_or(-1.0), order));
            }
        }
    }
}

// ---- hand.ts: the Hand's rules and steps ----

fn opens_window_next_tick(ins: &mut Inserter, now: i64) -> bool {
    let c = &mut ins.control;
    c.is_game_clock && c.looks_ahead && c.enabled_kept(now, 1)
}

/// Hand.wokenThisTick (machine-wakes.ts actsInTheTickTheBlockIsLifted); the hand of a notification scheduling: never
fn woken_this_tick(ins: &Inserter, env: &Env, window_opens: bool) -> bool {
    if ins.notification_scheduling {
        return false;
    }
    let Drop::Machine { machine, .. } = &ins.drop else { return false };
    let m = &env.machines[*machine];
    let lifted = m.output_blocked_after_last_tick && !m.output_blocked();
    if window_opens {
        let updated_after_the_take = match (ins.control.decider_build_order, m.window_opening_take_decider) {
            (Some(own), Some(taker)) => taker > own,
            _ => false,
        };
        return lifted && !updated_after_the_take;
    }
    if ins.from_belt {
        return false;
    }
    ins.saw_sink_blocked && lifted && !(m.acts_when_block_lifts())
}

/// `Control.enabled()` at a hand's rule (a latch sets here)
fn asked(ins: &mut Inserter, env: &Env) -> bool {
    let picked = ins.items_picked_up;
    let held = ins.held.map(|(item, _)| item);
    let answer = ins.control.ask_holding(&*env.machines, &*env.containers, env.tick, picked, held);
    if let Some(read) = env.rule_read { read.set(if answer { 2 } else { 1 }); }
    answer
}

fn idle_rule(ins: &mut Inserter, env: &Env) -> i32 {
    if !asked(ins, env) {
        ins.waits_for_sink = false;
        ins.saw_sink_blocked = false;
        ins.window_opens = opens_window_next_tick(ins, env.tick);
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(0);
        return DISABLED as i32;
    }
    let window_opens = ins.window_opens;
    ins.window_opens = false;
    if !drop_accepts_hand(ins, env) {
        ins.waits_for_sink = true;
        ins.saw_sink_blocked = true;
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(1);
        return STAY;
    }
    let woken = woken_this_tick(ins, env, window_opens);
    ins.saw_sink_blocked = false;
    if woken {
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(2);
        return STAY;
    }
    if pickup_starts(ins, env) {
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(4);
        PICKUP as i32
    } else {
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(3);
        STAY
    }
}

fn pickup_rule(ins: &mut Inserter, env: &Env) -> i32 {
    if let Some((item, quantity)) = ins.held {
        if quantity == ins.hand_size_of[item] {
            return SWING as i32;
        }
        if ins.swings_part_hands {
            return SWING as i32;
        }
    }
    if !asked(ins, env) {
        return DISABLED as i32;
    }
    // a part hand from a belt waits while the machine takes no more of its item
    if let Some((item, _)) = ins.held {
        if ins.from_belt && !drop_takes(ins, env, item) {
            return WAITING_FOR_SINK as i32;
        }
    }
    STAY
}

fn swing_rule(ins: &mut Inserter, env: &Env) -> i32 {
    let entered = ins.swing_entered_tick.expect("A hand swings without having started a swing");
    if env.tick - entered < ins.swing_ticks {
        return STAY;
    }
    match ins.swing_from {
        Some(PICKUP) => DROP as i32,
        Some(DROP) | Some(TARGET_FULL) => {
            let to = idle_rule(ins, env);
            if to != STAY && to != DISABLED as i32 {
                return to;
            }
            IDLE as i32
        }
        other => panic!("A swing from {other:?} has nowhere to go"),
    }
}

fn drop_rule(ins: &mut Inserter, env: &Env) -> i32 {
    if ins.held.is_none() {
        return SWING as i32;
    }
    if drop_full_for(ins, env) {
        return TARGET_FULL as i32;
    }
    STAY
}

fn target_full_rule(ins: &mut Inserter) -> i32 {
    if ins.held.is_none() {
        SWING as i32
    } else {
        STAY
    }
}

fn wait_for_sink_rule(ins: &mut Inserter, env: &Env) -> i32 {
    if !asked(ins, env) {
        return DISABLED as i32;
    }
    match ins.held {
        None => PICKUP as i32,
        Some((item, _)) => {
            if drop_takes(ins, env, item) {
                PICKUP as i32
            } else {
                STAY
            }
        }
    }
}

fn disabled_rule(ins: &mut Inserter, env: &Env) -> i32 {
    if !ins.control.is_game_clock {
        return if asked(ins, env) { IDLE as i32 } else { STAY };
    }
    let to = idle_rule(ins, env);
    if to == STAY {
        return IDLE as i32;
    }
    if to == DISABLED as i32 {
        return STAY;
    }
    to
}

fn rule(ins: &mut Inserter, env: &Env) -> i32 {
    match ins.phase {
        IDLE => idle_rule(ins, env),
        PICKUP => pickup_rule(ins, env),
        SWING => swing_rule(ins, env),
        DROP => drop_rule(ins, env),
        TARGET_FULL => target_full_rule(ins),
        WAITING_FOR_SINK => wait_for_sink_rule(ins, env),
        DISABLED => disabled_rule(ins, env),
        other => panic!("no phase {other}"),
    }
}

fn exit_and_enter(ins: &mut Inserter, env: &Env, from: u8, to: u8) {
    if from == SWING {
        ins.swing_entered_tick = None;
        ins.swing_from = None;
    }
    match to {
        PICKUP => {
            pickup_enter(ins, env, from);
            ins.waits_for_sink = false;
        }
        DROP => drop_enter(ins),
        SWING => {
            ins.swing_entered_tick = Some(env.tick);
            ins.swing_from = Some(from);
        }
        _ => {}
    }
    ins.phase = to;
}

/// A change of phase as the observers are told it (after the status is written, before the exit and enter steps):
/// from, to, and `waits_for_sink` then
#[derive(Debug, Clone, Copy)]
pub struct Transition {
    pub from: u8,
    pub to: u8,
    pub waits_for_sink: bool,
    /// What the hand holds then
    pub held: Option<(Item, f64)>,
}

/// InserterArchetype.phaseRule: the status written, then the observers (the change is returned to the caller, which
/// counts it), then the exit and enter steps
pub fn phase_rule(ins: &mut Inserter, env: &mut Env) -> Option<Transition> {
    let from = ins.phase;
    let to = rule(ins, env);
    if to == STAY || to == from as i32 {
        return None;
    }
    let to = to as u8;
    ins.status = to;
    let told = Transition { from, to, waits_for_sink: ins.waits_for_sink, held: ins.held };
    exit_and_enter(ins, env, from, to);
    Some(told)
}

/// The reason the Hand's rules wrote for a change (`Hand.reasonId`, hand.ts 501-628; the pickup ports' `startsPickup`):
/// from the phases, what the hand held at the rule and what its source holds, none of which the exit and enter steps
/// change. A start of the pickup from idle (also after a swing back or from disabled on a clock of the game) names
/// what the source has: a belt nothing, a container its first carried item it has one of, a machine the held item's
/// or else its first carried item's quantity. None where the change has no reason the rules write (a change no arm names,
/// or a rule's premise that does not hold): the state transitions are then refused by name (`States::unexplained`).
pub fn hand_reason(ins: &Inserter, env: &Env, t: Transition) -> Option<Reason> {
    Some(match (t.from, t.to) {
        (WAITING_FOR_SINK, PICKUP) => match t.held {
            None => Reason::NothingToWaitWith,
            Some((item, _)) => Reason::SinkTakesAgain { item },
        },
        (_, PICKUP) => match &ins.pickup {
            Pickup::Belt { .. } => Reason::PickupFromBelt,
            Pickup::Container { container, .. } => {
                let c = &env.containers[*container];
                let item = *ins.items.iter().find(|&&item| c.current_quantity(item) >= 1.0)?;
                Reason::ChestHas { item, quantity: c.current_quantity(item) }
            }
            Pickup::Machine { machine, .. } => {
                let m = &env.machines[*machine];
                let item = match t.held {
                    Some((item, _)) => item,
                    None => *ins.items.iter().find(|&&item| m.inventory.get(item) >= 1.0)?,
                };
                Reason::MachineHas { item, quantity: m.inventory.get(item) }
            }
        },
        (PICKUP, SWING) => {
            let (item, quantity) = t.held?;
            if quantity == ins.hand_size_of[item] {
                Reason::FullHand { item }
            } else {
                Reason::PartHand { item, quantity }
            }
        }
        (PICKUP, DISABLED) => Reason::DisabledWhilePickingUp { item: t.held.map(|h| h.0), quantity: t.held.map_or(0.0, |h| h.1) },
        (PICKUP, WAITING_FOR_SINK) => {
            let (item, quantity) = t.held?;
            Reason::SinkTakesNoMore { item, quantity }
        }
        (SWING, DROP) => Reason::SwingToSink,
        (SWING, IDLE) => Reason::SwingToSource,
        (DROP, SWING) => Reason::AllDropped,
        (DROP, TARGET_FULL) => Reason::ChestFull,
        (TARGET_FULL, SWING) => Reason::AllDroppedToChest,
        (WAITING_FOR_SINK, DISABLED) => Reason::DisabledWhileWaiting,
        (IDLE, DISABLED) => Reason::InserterDisabled,
        (DISABLED, IDLE) => Reason::InserterEnabled,
        _ => return None,
    })
}

/// The state the game shows for an inserter (`factorioInserterState`, state/factorio-entity-state.ts 44-90), as a code
/// of `FACTORIO_STATE_NAMES`: with no listing as the state tracker asks it, with where the update list has it
/// (scheduling.rs `listing_of`) as the stock recorder asks it
pub fn shown_state(ins: &Inserter, machines: &[Machine], containers: &[Container], listing: Option<u8>) -> u8 {
    use crate::scheduling::{LISTED_ASLEEP_FOR_ITEMS, LISTED_UPDATE_LIST};
    use crate::states::{GAME_DISABLED, GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WORKING};
    if !ins.enabled {
        return GAME_DISABLED;
    }
    if listing == Some(LISTED_UPDATE_LIST) && ins.held.is_some() && (ins.status == IDLE || ins.status == DISABLED) {
        return GAME_WORKING;
    }
    let shown = shown_while_enabled(ins, machines, containers);
    if listing == Some(LISTED_ASLEEP_FOR_ITEMS) && shown == GAME_WORKING {
        return if ins.held.is_none() { GAME_WAITING_FOR_SOURCE_ITEMS } else { GAME_WAITING_FOR_MORE_ITEMS };
    }
    shown
}

fn shown_while_enabled(ins: &Inserter, machines: &[Machine], containers: &[Container]) -> u8 {
    use crate::states::{GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_SPACE, GAME_WORKING};
    // sinkTakesNothing: a machine that takes no item, a full chest
    let sink_takes_nothing = || match &ins.drop {
        Drop::Machine { machine, .. } => machines[*machine].takes_nothing(),
        Drop::Container { container } => containers[*container].is_full(),
        Drop::Belt { .. } => false,
    };
    let waits = ins.status == IDLE || ins.status == WAITING_FOR_SINK || ins.status == DISABLED;
    match ins.held {
        None if sink_takes_nothing() => GAME_WAITING_FOR_SPACE,
        None if waits => GAME_WAITING_FOR_SOURCE_ITEMS,
        None => GAME_WORKING,
        Some(_) if waits => {
            if sink_takes_nothing() {
                GAME_WAITING_FOR_SPACE
            } else {
                GAME_WAITING_FOR_MORE_ITEMS
            }
        }
        Some((item, quantity)) => {
            let dropped_part = ins.status == DROP && quantity < ins.hand_size_of[item];
            if dropped_part || ins.status == TARGET_FULL {
                GAME_WAITING_FOR_SPACE
            } else {
                GAME_WORKING
            }
        }
    }
}

/// The pickups counted from the take (`PickupStartAtTheTake`, plan/unclocked-run.ts 3193-3236): a counter the engine
/// fills. It changes nothing in a run.
#[derive(Debug, Clone)]
pub struct Leads {
    /// Per machine: None where no hand from a belt drops into it; else the tick its output block was last taken down
    /// (-1 for none yet)
    pub lifted: Vec<Option<i64>>,
    /// Per machine: `outputBlockedAfterLastTick` at its last end of tick (false at build)
    pub blocked: Vec<bool>,
    /// Per inserter: the machine it drops into, where it takes from a belt and that machine is watched
    pub sink: Vec<Option<usize>>,
    pub given: u64,
}

impl Leads {
    /// The counter of a World before its first tick
    pub fn of(world: &World) -> Leads {
        let sink: Vec<Option<usize>> = world
            .inserters
            .iter()
            .map(|a| match (&a.pickup, &a.drop) {
                (Pickup::Belt { .. }, Drop::Machine { machine, .. }) => Some(*machine),
                _ => None,
            })
            .collect();
        let mut lifted = vec![None; world.machines.len()];
        for m in sink.iter().flatten() {
            lifted[*m] = Some(-1);
        }
        Leads { lifted, blocked: world.machines.iter().map(|m| m.output_blocked_after_last_tick).collect(), sink, given: 0 }
    }

    /// `leadOf`: a hand from a belt entering its pickup after a wait at its machine, whose block was taken down in the tick
    /// before: the lead in ticks (1, else 0)
    fn told(&mut self, inserter: usize, t: Transition, tick: i64) -> i64 {
        let Some(machine) = self.sink[inserter] else { return 0 };
        if t.to != PICKUP {
            return 0;
        }
        let waited = t.from == WAITING_FOR_SINK || (t.from == IDLE && t.waits_for_sink);
        if waited && self.lifted[machine] == Some(tick - 1) {
            self.given += 1;
            return 1;
        }
        0
    }

    /// `observerOf`: at the end of the machine's tick, after its Wakes
    fn end_of_tick(&mut self, machine: usize, now_blocked: bool, tick: i64) {
        if self.lifted[machine].is_none() {
            return;
        }
        if self.blocked[machine] && !now_blocked {
            self.lifted[machine] = Some(tick);
        }
        self.blocked[machine] = now_blocked;
    }
}

/// The transfers the run's history records (`InserterTransferTracker`, simulation/observers/inserter-transfer-tracker.ts),
/// reduced to what checkOutput reads of them (unclocked-run.ts 1652-1656): the amounts by inserter. A counter the engine
/// fills from every change of phase; it changes nothing in a run.
#[derive(Debug, Clone)]
pub struct Transfers {
    /// Per inserter: whether its hand has entered PICKUP (`entered[PICKUP]` is set)
    pub entered_pickup: Vec<bool>,
    /// Per inserter: what the hand held as it last left PICKUP (None: no item, or never left)
    pub left_pickup_with: Vec<Option<f64>>,
    /// `InventoryTransferHistory.recording`
    pub recording: bool,
    /// Per inserter: the amounts recorded since the last clear, summed in the order recorded
    pub recorded: Vec<f64>,
    /// The inserters in the order of their first record since the last clear (the history's Map order)
    pub first_recorded: Vec<usize>,
    /// Per inserter: a transfer recorded from a pickup the hand left empty (`handSizeFor(inserter, "")`): not ported
    pub from_an_empty_pickup: Vec<bool>,
    /// Per inserter: the relative tick of its last entry into PICKUP as the tracker wrote it (less the pickup lead)
    entered_pickup_at: Vec<i64>,
    /// Per inserter: the item its hand last left PICKUP with
    left_pickup_item: Vec<Option<Item>>,
    /// Where the relative ticks count from (`relative_tick.start`): the tracker's tick is the World's less this
    pub origin: i64,
    /// `InventoryTransferHistory.ticks_before_run`
    pub ticks_before_run: i64,
    /// The transfers themselves, per entity in the order recorded, where the caller asked for them (`Members`): the
    /// inserters `0..n`, then drill `d` at `n + d`
    pub log: Option<Vec<Vec<TransferRecord>>>,
    /// Per drill: its `DrillTransferTracker`'s amount, the stop of its port input (`miningDrillMaxInsertion`); None for a
    /// drill into a chest (no tracker), `Some(None)` for a port input of null (`getOrThrow` throws at a close)
    drill_stop: Vec<Option<Option<f64>>>,
    /// Per drill: `last_enabled_tick`, the relative tick it was last enabled at, until its run is closed
    drill_enabled_at: Vec<Option<i64>>,
    /// A drill's run was closed with no input of its item in the machine: TypeScript threw there
    pub drill_threw: bool,
}

/// One transfer as the tracker records it (`InventoryTransfer`): from the start of the pickup to the end of the swing
/// back, the item and the amount the hand left the pickup with, and a pickup read before the run (its tick in the run's
/// ticks, below 0) where it counts from the run's first tick. A drill's (`DrillTransferTracker`): an enabled run of it.
#[derive(Debug, Clone, PartialEq)]
pub struct TransferRecord {
    pub item: Item,
    pub start: i64,
    pub end: i64,
    pub amount: f64,
    /// `pickup_tick_before_run`: None where the record has no such key (a drill's), `Some(None)` where it is undefined
    pub before_run: Option<Option<i64>>,
}

impl Transfers {
    pub fn of(world: &World) -> Transfers {
        let n = world.inserters.len();
        let drill_stop = world
            .drills
            .iter()
            .map(|d| match &d.target {
                Target::Machine { inputs, .. } => Some(inputs[0].map(|(_, stop)| stop)),
                Target::Container { .. } => None,
            })
            .collect();
        Transfers { entered_pickup: vec![false; n], left_pickup_with: vec![None; n], recording: false, recorded: vec![0.0; n],
            first_recorded: Vec::new(), from_an_empty_pickup: vec![false; n], entered_pickup_at: vec![0; n],
            left_pickup_item: vec![None; n], origin: 0, ticks_before_run: 0, log: None,
            drill_stop, drill_enabled_at: vec![None; world.drills.len()], drill_threw: false }
    }

    /// The entities the log holds: every inserter, then every drill
    pub fn entities(&self) -> usize {
        self.entered_pickup.len() + self.drill_stop.len()
    }

    /// `DrillTransferTracker.onStatusChange` of drill `d` at the World's tick `tick` (in its control rule)
    pub fn drill_told(&mut self, d: usize, item: Item, from: u8, to: u8, tick: i64) {
        if self.drill_stop[d].is_none() {
            return;
        }
        if from == DRILL_DISABLED_BY_CONTROL_BEHAVIOR {
            self.drill_enabled_at[d] = Some(tick - self.origin);
        }
        if to == DRILL_DISABLED_BY_CONTROL_BEHAVIOR {
            self.close_drill_run(d, item, tick);
        }
    }

    /// `DrillTransferTracker.endRun` of every drill into a machine, at the span's end: a run still open is recorded to
    /// this tick and opened again from it
    pub fn end_run(&mut self, drills: &[Drill], tick: i64) {
        for (d, drill) in drills.iter().enumerate() {
            if self.drill_stop[d].is_none() || self.drill_enabled_at[d].is_none() {
                continue;
            }
            self.close_drill_run(d, drill.item, tick);
            self.drill_enabled_at[d] = Some(tick - self.origin);
        }
    }

    /// `closeRun`: an open run recorded from its enable (0 where that is a larger tick: the warm-up's) to now, as much as
    /// the drill puts in at most; closed whether the history records or not
    fn close_drill_run(&mut self, d: usize, item: Item, tick: i64) {
        let Some(enabled) = self.drill_enabled_at[d].take() else { return };
        let Some(stop) = self.drill_stop[d].flatten() else {
            self.drill_threw = true;
            return;
        };
        if !self.recording {
            return;
        }
        let now = tick - self.origin;
        let k = self.entered_pickup.len() + d;
        if !self.first_recorded.contains(&k) {
            self.first_recorded.push(k);
        }
        if let Some(log) = &mut self.log {
            log[k].push(TransferRecord { item, start: if enabled > now { 0 } else { enabled }, end: now, amount: stop, before_run: None });
        }
    }

    /// `InventoryTransferHistory.clear`
    pub fn clear(&mut self) {
        self.recorded.iter_mut().for_each(|r| *r = 0.0);
        self.from_an_empty_pickup.iter_mut().for_each(|e| *e = false);
        self.first_recorded.clear();
        if let Some(log) = &mut self.log {
            log.iter_mut().for_each(Vec::clear);
        }
    }

    /// `onStatusChange` at the World's tick `tick`, with the pickup lead `lead` (`leadOf`, 0 or 1): the slots of the
    /// phases left and entered written, and a transfer recorded where a swing ends in anything but the drop
    fn told(&mut self, inserter: usize, t: Transition, tick: i64, lead: i64) {
        let entered_before = self.entered_pickup[inserter];
        let last_pickup_tick = self.entered_pickup_at[inserter];
        let now = tick - self.origin;
        if t.from == PICKUP {
            self.left_pickup_with[inserter] = t.held.map(|h| h.1);
            self.left_pickup_item[inserter] = t.held.map(|h| h.0);
        }
        if t.to == PICKUP {
            self.entered_pickup[inserter] = true;
            self.entered_pickup_at[inserter] = now - lead;
        }
        if t.from != SWING || t.to == DROP || !entered_before || !self.recording {
            return;
        }
        match (self.left_pickup_with[inserter], self.left_pickup_item[inserter]) {
            (Some(amount), Some(item)) => {
                if !self.first_recorded.contains(&inserter) {
                    self.first_recorded.push(inserter);
                }
                self.recorded[inserter] += amount;
                if let Some(log) = &mut self.log {
                    // a pickup in the warm-up, whose relative ticks are larger, counts from the run's first tick
                    let before = last_pickup_tick > now;
                    log[inserter].push(TransferRecord {
                        item,
                        start: if before { 0 } else { last_pickup_tick },
                        end: now,
                        amount,
                        before_run: Some(before.then(|| last_pickup_tick - self.ticks_before_run)),
                    });
                }
            }
            _ => self.from_an_empty_pickup[inserter] = true,
        }
    }

    /// The log in the history's Map order (the entities in the order of their first record: inserter `k` as `k`, drill
    /// `d` as `n + d`), where it was asked for
    pub fn history(&self) -> Option<Vec<(usize, Vec<TransferRecord>)>> {
        let log = self.log.as_ref()?;
        Some(self.first_recorded.iter().map(|&k| (k, log[k].clone())).collect())
    }
}

/// Hand.step
pub fn phase_step(ins: &mut Inserter, env: &mut Env) {
    ins.after_swap = false;
    match ins.phase {
        PICKUP => pickup_pickup(ins, env),
        DROP | TARGET_FULL => drop_drop(ins, env),
        _ => {}
    }
}

/// Hand.sleepReason
pub fn sleep_reason(ins: &mut Inserter, env: &Env) -> Option<SleepReason> {
    if ins.phase == SWING || ins.phase == DROP {
        return None;
    }
    if ins.phase == TARGET_FULL {
        return Some(SleepReason::DestinationFull);
    }
    if ins.phase == DISABLED || (ins.phase == IDLE && !asked(ins, env)) {
        return Some(SleepReason::ControlDisabled);
    }
    if let Some((item, quantity)) = ins.held {
        if quantity >= ins.hand_size_of[item] || ins.swings_part_hands {
            return None;
        }
    }
    if !drop_accepts_hand(ins, env) || ins.held.map(|(item, _)| !drop_takes(ins, env, item)).unwrap_or(false) {
        return Some(SleepReason::DestinationRefused);
    }
    if pickup_waits_for_items(ins, env) == Some(true) {
        Some(SleepReason::SourceEmpty)
    } else {
        None
    }
}

/// InserterWakes.endOfTick
pub fn inserter_end_of_tick(ins: &mut Inserter, now: i64) {
    ins.enabled = shown_enabled(ins, now);
}

/// InserterWakes.shownEnabled: from the control, the status and the tick alone; a clock answers from its kept stretches
fn shown_enabled(ins: &mut Inserter, now: i64) -> bool {
    let (looks_ahead, game_clock, disabled) = (ins.control.looks_ahead, ins.control.is_game_clock, ins.status == DISABLED);
    let c = &mut ins.control;
    shown_by(looks_ahead, game_clock, disabled, |ticks| c.enabled_kept(now, ticks))
}

/// `shown_enabled` worked out without the kept stretches (check mode's walk of every inserter)
#[cfg(feature = "wakecheck")]
fn shown_enabled_unkept(ins: &Inserter, now: i64) -> bool {
    let c = &ins.control;
    shown_by(c.looks_ahead, c.is_game_clock, ins.status == DISABLED, |ticks| c.enabled_in(now, ticks))
}

/// shownEnabled's rule, the control asked `ticks` after the tick by `ask`
#[inline(always)]
fn shown_by(looks_ahead: bool, game_clock: bool, disabled: bool, mut ask: impl FnMut(i64) -> bool) -> bool {
    if looks_ahead && game_clock {
        ask(1)
    } else if disabled {
        false
    } else if !looks_ahead {
        true
    } else {
        ask(0) && ask(1)
    }
}

/// DrillStatusCode (status-codes.ts 53-56)
pub const DRILL_WORKING: u8 = 0;
pub const DRILL_DISABLED_BY_CONTROL_BEHAVIOR: u8 = 1;

/// components/mining.ts: a bonus bar that makes an item and keeps less than this is emptied; one this close below a
/// whole mining time makes the item
const BONUS_REMAINDER_DROPPED: f64 = 0.001;
const BONUS_WRAP_TOLERANCE: f64 = 0.0001;
/// fuel-slot.ts ENERGY_BUFFER_TICKS: a burner's buffer holds 16/15 of a tick's work
const ENERGY_BUFFER_TICKS: f64 = 16.0 / 15.0;

/// An electric or burner mining drill (archetypes/mining-drill.ts, state/drill-state.ts, components/mining.ts) placing into a
/// container or a machine (components/placement.ts, `placeDrillInto`): what it holds, both bars, its status and Control
#[derive(Debug, Clone)]
pub struct Drill {
    pub item: Item,
    pub status: u8,
    /// HeldStorage: what it has mined and not yet dropped
    pub held: Inventory,
    pub progress: f64,
    pub bonus: f64,
    pub mining_time: f64,
    pub step: f64,
    pub bonus_step: f64,
    /// Placement.results_placed, a running total
    pub results_placed: f64,
    /// Where it places: a container's storage, or a machine through its placement port (one input: its item)
    pub target: Target,
    pub control: Control,
    /// A burner drill's energy (SuppliedBurnerEnergy); none for an electric drill (ElectricEnergy)
    pub energy: Option<SuppliedBurner>,
}

/// The energy of a burner drill (components/supplied-burner-energy.ts): its fuel supplied without limit, a buffer of 16/15
/// of a tick's work, drawn by each tick of mining and topped up after it; its first tick of mining fills the empty buffer
#[derive(Debug, Clone, Copy)]
pub struct SuppliedBurner {
    /// The energy a tick of work draws, in MJ
    pub per_tick: f64,
    /// The energy it holds to work with, in MJ
    pub buffer: f64,
}

/// `target.accepts(item, waiting, PLACER)` of a placer's target: a machine's port up to the input's stop (none for an item
/// it does not craft with), a container as far as it has room
fn placer_accepts(target: &Target, k: usize, item: Item, waiting: f64, machines: &[Machine], containers: &[Container]) -> f64 {
    match target {
        Target::Machine { machine, inputs } => match inputs[k] {
            None => 0.0,
            Some((kind, stop)) => js_min(waiting, js_max(0.0, stop - machines[*machine].inv(kind).get(item))),
        },
        // a slot storage by the room its slots have for the item
        Target::Container { container } => containers[*container].accepts_item(item, waiting),
    }
}

/// `target.insert(item, amount)` of a placer's target: into the machine's input inventory bare (no notification), into a
/// container's storage
fn placer_insert(target: &Target, k: usize, item: Item, amount: f64, machines: &mut [Machine], containers: &mut [Container]) {
    match target {
        Target::Machine { machine, inputs } => {
            let (kind, _) = inputs[k].expect("a placer input");
            machines[*machine].inv_mut(kind).add(item, amount);
        }
        Target::Container { container } => containers[*container].insert(item, amount),
    }
}

/// mining.ts moveBonusBar: one tick of the bonus bar; returns the items it made
fn move_bonus_bar(bar: &mut f64, step: f64, mining_time: f64) -> f64 {
    let mut next = *bar + step;
    let mut items = 0.0;
    if next >= 2.0 * mining_time {
        let units = next / mining_time;
        items = units.floor();
        next = units - items;
    } else if next >= mining_time {
        next -= mining_time;
        items = 1.0;
    }
    while next >= mining_time - BONUS_WRAP_TOLERANCE {
        next -= mining_time;
        items += 1.0;
    }
    if items > 0.0 && next < BONUS_REMAINDER_DROPPED {
        next = 0.0;
    }
    *bar = next;
    items
}

impl Drill {
    /// MiningDrillArchetype.controlRule (nobody observes), then miningStep: while working, drop what it holds
    /// (Placement.place into its container, as far as the container takes it from a placer), and only when nothing is
    /// left mine (Mining.mine with the share of the tick its energy pays: an electric drill's whole tick, a burner drill's
    /// buffer over a tick's energy; then the energy spent, which tops a burner drill's buffer up: Mining.keepsWorking)
    /// Returns the change of status of the control rule, where there was one (from, to)
    fn tick(&mut self, machines: &mut [Machine], containers: &mut [Container], now: i64) -> Option<(u8, u8)> {
        // asked once a tick (controlRule): a planner's tree (`forDrill`) reads the machines; a clock, always and never the tick
        let enabled = self.control.ask(machines, containers, now, 0.0);
        let from = self.status;
        if self.status == DRILL_WORKING {
            if !enabled {
                self.status = DRILL_DISABLED_BY_CONTROL_BEHAVIOR;
            }
        } else if enabled {
            self.status = DRILL_WORKING;
        }
        let changed = (from != self.status).then_some((from, self.status));
        if self.status != DRILL_WORKING {
            return changed;
        }
        let item = self.item;
        let waiting = self.held.get(item);
        if waiting > 0.0 {
            let amount = placer_accepts(&self.target, 0, item, waiting, machines, containers);
            if amount > 0.0 {
                self.held.remove(item, amount);
                placer_insert(&self.target, 0, item, amount, machines, containers);
                self.results_placed += amount;
            }
        }
        if self.held.get(item) > 0.0 {
            return changed;
        }
        // poweredShare: ElectricEnergy's 1, SuppliedBurnerEnergy's min(1, buffer / a tick's energy)
        let share = match &self.energy {
            None => 1.0,
            Some(e) => js_min(1.0, e.buffer / e.per_tick),
        };
        let mut mined = 0.0;
        self.progress += self.step * share;
        if self.progress >= self.mining_time {
            self.progress -= self.mining_time;
            mined += 1.0;
        }
        mined += move_bonus_bar(&mut self.bonus, self.bonus_step * share, self.mining_time);
        // spend(true, this): a tick of work draws a tick of energy; a drill keeps working, so the buffer is topped up
        if let Some(e) = self.energy.as_mut() {
            e.buffer -= js_min(e.buffer, e.per_tick);
            e.buffer = ENERGY_BUFFER_TICKS * e.per_tick;
        }
        if mined > 0.0 {
            self.held.add(item, mined);
        }
        changed
    }

    /// `useControl` (same-tick rule 12): the Control asks `next` from now on; WORKING with both bars at 0; what it holds kept
    pub fn use_control(&mut self, next: Control) {
        self.control = next;
        self.status = DRILL_WORKING;
        self.progress = 0.0;
        self.bonus = 0.0;
    }
}

/// The world of one run (world.ts World, with the context's lists)
#[derive(Debug, Clone)]
pub struct World {
    pub tick: i64,
    pub items: Vec<String>,
    pub containers: Vec<Container>,
    pub machines: Vec<Machine>,
    /// In the context's order (the state key's)
    pub inserters: Vec<Inserter>,
    /// World.inserters: takers first, the order of the tick observers and Wakes
    pub world_inserter_order: Vec<usize>,
    /// World.drills, in the state registry's order
    pub drills: Vec<Drill>,
    pub sched: Scheduling,
    pub belts: Belts,
    /// Entry closes and opens of shared lanes, (tick, lane, open), applied after the tick they name
    pub disturb: Vec<(i64, usize, bool)>,
    /// The pickups counted from the take, where a run counts them (run.rs)
    pub leads: Option<Leads>,
    /// The transfers the run's history records, where a run counts them (run.rs)
    pub transfers: Option<Transfers>,
    /// The state transitions the run's history records, where the run asks for them (states.rs)
    pub states: Option<crate::states::States>,
    /// What the lanes verdict reads of a run of the copies, where the run asks for it (copies_record.rs)
    pub copies_record: Option<Box<crate::copies_record::CopiesRecord>>,
    /// What the lane check's run of one copy alone reads, where the run asks for it (drops_record.rs)
    pub drops_record: Option<Box<crate::drops_record::DropsRecord>>,
    pub timetable: Option<Vec<crate::timetable::Record>>,
    /// The wake list's due ticks (a cache, not state)
    pub wakes: WakeTable,
}

impl World {
    /// Every control and status may have changed outside the tick (a swap, a reset of the clocks): every inserter is due
    /// at the next tick. Called wherever the run writes a control.
    pub fn controls_changed(&mut self) {
        self.wakes.due.clear();
        self.machines_changed();
    }

    /// A machine or a container may have changed outside the tick other than by an inventory's write (a gate of a
    /// container): every machine wakes. Called wherever the run writes one so.
    pub fn machines_changed(&mut self) {
        self.wakes.machines.clear();
        self.wakes.crafting.clear();
    }

    /// The write counts machine `m`'s visit reads (`MachineSeal`)
    fn seal_of(&self, m: usize) -> MachineSeal {
        let a = &self.machines[m];
        let target = match &a.target {
            Some(Target::Machine { machine, .. }) => [self.machines[*machine].inventory.writes, self.machines[*machine].self_inventory.writes],
            Some(Target::Container { container }) => [self.containers[*container].inventory.writes, 0],
            None => [0, 0],
        };
        MachineSeal { own: [a.inventory.writes, a.self_inventory.writes, a.fuel_inventory.writes], target }
    }

    /// The table sized to the inserters, every one due, where it is not
    fn wakes_ready(&mut self) {
        if self.wakes.due.len() != self.inserters.len() {
            self.wakes.due.clear();
            self.wakes.due.resize(self.inserters.len(), i64::MIN);
            self.wakes.min_due = i64::MIN;
        }
    }

    /// After the tick's last reader of the table: each inserter due now gets its next due tick
    fn reschedule_wakes(&mut self) {
        let now = self.tick;
        let mut min = i64::MAX;
        for (due, ins) in self.wakes.due.iter_mut().zip(self.inserters.iter_mut()) {
            if *due <= now {
                *due = next_due(&mut ins.control, now);
            }
            min = min.min(*due);
        }
        self.wakes.min_due = min;
    }

    /// `hand.drop.roomForStack?.()` of inserter `i` asked between ticks (the stock recorder's `drop_room`): none where it
    /// drops on no belt; on a belt it brings the lane's traffic up to the tick that stands
    pub fn drop_room_for_stack(&mut self, i: usize) -> Option<bool> {
        let World { inserters, machines, containers, sched, tick, belts, .. } = self;
        let mut env = Env { machines, containers, belts, sched, rule_read: None, tick: *tick };
        drop_room_for_stack(&inserters[i], &mut env)
    }

    /// SharedLane.closeEntry / openEntry for the schedule's entries of the tick that stands
    pub fn apply_disturbances(&mut self) {
        for &(tick, lane, open) in &self.disturb {
            if tick != self.tick {
                continue;
            }
            let lane = &mut self.belts.shared_lanes[lane];
            if open {
                lane.open_entry(tick);
            } else {
                lane.close_entry(tick);
            }
        }
    }

    /// InserterScheduling.completeUpdate (nobody observes). `linesStill` and `roomForStack` advance lanes, so they are
    /// asked only where the TypeScript's conditions reach them, in its order.
    fn complete_update(&mut self, i: usize) {
        let World { inserters, machines, containers, sched, tick, belts, .. } = self;
        let ins = &mut inserters[i];
        let member = sched.member_of[i];
        let picked = sched.updating == Some(member) && ins.items_picked_up > sched.updating_pickups_before;
        sched.updating = None;
        if !ins.control.looks_ahead {
            return;
        }
        let mut env = Env { machines, containers, belts, sched, rule_read: None, tick: *tick };
        let reason = sleep_reason(ins, &env);
        let Some(reason) = reason else {
            env.sched.members[member].leaving = false;
            return;
        };
        // both read the machines only, which nothing above changed: asked only where a reason is given
        let takes_nothing = drop_takes_nothing(ins, &env);
        let waits_for_items = pickup_waits_for_items(ins, &env);
        // refusedOnMovingLines: an empty hand from a belt its machine refuses stays while a line it takes from moves
        if reason == SleepReason::DestinationRefused
            && env.sched.members[member].machine_source.is_none()
            && ins.held.is_none()
            && takes_nothing == Some(false)
            && pickup_lines_still(ins, &mut env) == Some(false)
        {
            env.sched.members[member].leaving = false;
            return;
        }
        let polling_sink = env.sched.members[member].polling_sink;
        let source = env.sched.members[member].machine_source;
        let leaves_now = !(env.sched.leaves_next_update && !env.sched.members[member].leaving);
        // the partial take's test of the drop (its only lane-moving ask here), before the list is touched
        if leaves_now && reason == SleepReason::SourceEmpty && source.is_some() && picked && polling_sink
            && drop_room_for_stack(ins, &mut env) != Some(true)
        {
            env.sched.members[member].leaving = false;
            return;
        }
        let sched = &mut *env.sched;
        if sched.leaves_next_update && !sched.members[member].leaving {
            let m = &sched.members[member];
            let waits_with = match reason {
                SleepReason::SourceEmpty => m.machine_source.is_some(),
                SleepReason::DestinationRefused => m.machine_sink.is_some(),
                SleepReason::ControlDisabled => true,
                SleepReason::DestinationFull => false,
            };
            if waits_with {
                sched.members[member].leaving = true;
            }
            return;
        }
        sched.members[member].leaving = false;
        let sink = sched.members[member].machine_sink;
        if reason == SleepReason::SourceEmpty && source.is_some() {
            // a partial take into a polled sink sleeps only with room for a stack at its drop (asked above)
            let list = if picked { WaitList::Both } else { WaitList::Source };
            sched.register_entry_of(member, list);
            sched.deactivate_node(member);
        } else if reason == SleepReason::DestinationRefused && sink.is_some() {
            let mut list = WaitList::Sink;
            if source.is_some() && ins.held.is_none() && takes_nothing == Some(false) {
                list = if waits_for_items == Some(true) { WaitList::Source } else { WaitList::Both };
            }
            sched.register_entry_of(member, list);
            sched.deactivate_node(member);
        } else if reason == SleepReason::ControlDisabled {
            sched.clear_entry(member);
            sched.deactivate_node(member);
        }
    }

    /// InserterScheduling.finishControls (nobody observes), on the wake list: only the members whose control is due can
    /// have an opening edge; the others are passed over as the loop passes over a member with no edge.
    /// Then each member due now gets its next due tick.
    fn finish_controls(&mut self) {
        self.wakes_ready();
        #[cfg(feature = "wakecount")]
        crate::wakecount::finish(self, self.wakes.min_due <= self.tick);
        #[cfg(feature = "wakecheck")]
        let full = self.opening_of(false);
        if self.wakes.min_due > self.tick {
            #[cfg(feature = "wakecheck")]
            assert!(full.is_none(), "tick {}: an opening edge while no control is due: {full:?}", self.tick);
            return;
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_OPENING);
        let opening = {
            self.opening_of(true)
        };
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_OTHER);
        #[cfg(feature = "wakecheck")]
        assert_eq!(full, opening, "tick {}: the wake list's opening edges differ from the full walk's", self.tick);
        if let Some(opening) = opening {
            for member in opening {
                self.sched.alarm_by(member, crate::scheduling::CAUSE_CONTROL_EDGE);
            }
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_DUE);
        self.reschedule_wakes();
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_OTHER);
    }

    /// finishControls' members to alarm, in order (None for none): over the members whose control is due (`due_only`),
    /// a clock answering from its kept stretches; or over every member, worked out without them (check mode)
    fn opening_of(&mut self, due_only: bool) -> Option<Vec<usize>> {
        let now = self.tick;
        let mut opening: Vec<usize> = Vec::new();
        let mut ordered = true;
        #[cfg(feature = "wakecount")]
        let mut visits = 0u64;
        let World { sched, wakes, inserters, .. } = self;
        for member in 0..sched.members.len() {
            let m = &sched.members[member];
            if due_only && wakes.due[m.inserter] > now {
                continue;
            }
            #[cfg(feature = "wakecount")]
            {
                visits += 1;
            }
            let control = &mut inserters[m.inserter].control;
            // observed, every member is stirred (`this.observing`): its Alarm changes nothing but is told
            let stirred = sched.events.is_some() || !sched.nodes[member].active || m.waits_on_anything() || m.leaving;
            let unordered = control.decider_build_order.is_none();
            if !stirred && (!ordered || !unordered) {
                continue;
            }
            let opens = control.looks_ahead
                && if due_only {
                    control.enabled_kept(now, 1) && !control.enabled_kept(now, 0)
                } else {
                    control.enabled_in(now, 1) && !control.enabled_in(now, 0)
                };
            if !opens {
                continue;
            }
            if unordered {
                ordered = false;
            }
            if stirred {
                opening.push(member);
            }
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::finish_visits(self, visits);
        if opening.is_empty() {
            return None;
        }
        if ordered {
            // a stable sort, ascending by decider build order (a - b in the TypeScript)
            let order = |member: &usize| self.inserters[self.sched.members[*member].inserter].control.decider_build_order.unwrap();
            opening.sort_by(|a, b| {
                let d = order(a) - order(b);
                if d < 0.0 {
                    std::cmp::Ordering::Less
                } else if d > 0.0 {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Equal
                }
            });
        }
        Some(opening)
    }

    /// tick-phases.ts runTick: tick + 1, the update list (phase rule, phase step, completeUpdate), every inserter's
    /// Wakes in the World's order, the machines in config order, then finishControls (no after-inserters hooks). The
    /// drills first, in their order (runDrills): control rule, then mining, then their tick observers (the state history's
    /// trackers, where the run asks for transitions).
    pub fn run_tick(&mut self) {
        self.tick += 1;
        {
            for d in 0..self.drills.len() {
                self.run_drill(d);
            }
        }
        {
            self.sched.begin_updates();
        }
        loop {
            let next = {
                self.sched.next_update_node()
            };
            let Some(member) = next else { break };
            let i = self.sched.members[member].inserter;
            let status_before = self.inserters[i].status;
            #[cfg(feature = "wakecount")]
            let counted = (self.inserters[i].phase, self.inserters[i].items_picked_up, self.inserters[i].items_dropped);
            #[cfg(feature = "wakecount")]
            let snapshot = (self.inserters[i].clone(), self.sched.members[member].clone(), self.sched.nodes[member].clone());
            #[cfg(feature = "wakecount")]
            let mid_swing = self.inserters[i].phase == SWING
                && self.inserters[i].swing_entered_tick.is_some_and(|e| self.tick - e < self.inserters[i].swing_ticks);
            #[cfg(feature = "wakecount")]
            crate::wakecount::site(crate::wakecount::SITE_RULE);
            self.sched.updating = Some(member);
            self.sched.updating_pickups_before = self.inserters[i].items_picked_up;
            // a hand mid-swing before its end tick, with no swap to clear and not leaving, writes nothing in its update
            // but the two fields above: its rule stays (no status, no observer), its step has nothing to do in a swing,
            // and completeUpdate gives no reason to sleep in a swing; it ends with nothing updating
            let passes = {
                let a = &self.inserters[i];
                a.phase == SWING
                    && !a.after_swap
                    && !self.sched.members[member].leaving
                    && a.swing_entered_tick.is_some_and(|e| self.tick - e < a.swing_ticks)
            };
            #[cfg(not(feature = "wakecheck"))]
            if passes {
                #[cfg(feature = "wakecount")]
                crate::wakecount::passed_over();
                self.sched.updating = None;
                continue;
            }
            // check mode runs the whole update and asks that it wrote nothing
            #[cfg(feature = "wakecheck")]
            let passed = passes.then(|| (self.inserters[i].clone(), self.sched.members[member].clone(), self.sched.nodes[member].clone()));
            {
                let World { inserters, machines, containers, sched, tick, belts, leads, transfers, states, .. } = self;
                let mut env = Env { machines, containers, belts, sched, rule_read: None, tick: *tick };
                let read = std::cell::Cell::new(0);
                env.rule_read = self.timetable.as_ref().map(|_| &read);
                let told = phase_rule(&mut inserters[i], &mut env);
                env.rule_read = None;
                if let Some(records) = &mut self.timetable { records[i].read = read.get(); }
                if let Some(t) = told {
                    // the transfer tracker, which asks the pickup lead (inserter-transfer-tracker.ts 43-50)
                    let lead = leads.as_mut().map_or(0, |leads| leads.told(i, t, *tick));
                    if let Some(transfers) = transfers.as_mut() {
                        transfers.told(i, t, *tick, lead);
                    }
                    // the state transition tracker, added after it; the reason is made only while the history records
                    if let Some(states) = states.as_mut().filter(|s| s.recording) {
                        match hand_reason(&inserters[i], &env, t) {
                            Some(reason) => states.inserter_changed(i, *tick, t.from, t.to, reason),
                            None => states.unexplained(i, *tick, t.from, t.to),
                        }
                    }
                }
                #[cfg(feature = "wakecount")]
                crate::wakecount::site(crate::wakecount::SITE_STEP);
                phase_step(&mut inserters[i], &mut env);
            }
            {
                #[cfg(feature = "wakecount")]
                crate::wakecount::site(crate::wakecount::SITE_COMPLETE);
                self.complete_update(i);
            }
            #[cfg(feature = "wakecheck")]
            if let Some(before) = passed {
                assert!(
                    self.inserters[i] == before.0
                        && self.sched.members[member] == before.1
                        && self.sched.nodes[member] == before.2
                        && self.sched.updating.is_none(),
                    "tick {}: inserter {i}, passed over mid-swing, wrote in its update",
                    self.tick
                );
            }
            #[cfg(feature = "wakecount")]
            {
                crate::wakecount::site(crate::wakecount::SITE_OTHER);
                let a = &self.inserters[i];
                let idle = a.phase == counted.0 && a.items_picked_up == counted.1 && a.items_dropped == counted.2;
                crate::wakecount::update(self, idle, counted.0);
                let control = match &snapshot.0.control.kind {
                    ControlKind::Clock { .. } | ControlKind::FloatClock(_) if snapshot.0.control.is_game_clock && snapshot.0.control.looks_ahead => 0,
                    ControlKind::Clock { .. } | ControlKind::FloatClock(_) => 1,
                    ControlKind::Always => 2,
                    ControlKind::Never => 3,
                    ControlKind::Latch { .. } => 4,
                    ControlKind::Planned(_) => 5,
                };
                let same = *a == snapshot.0 && self.sched.members[member] == snapshot.1 && self.sched.nodes[member] == snapshot.2;
                let wrote = if a.phase != counted.0 {
                    1
                } else if !same {
                    2
                } else if mid_swing {
                    3
                } else {
                    0
                };
                crate::wakecount::update_class(counted.0, control, wrote);
            }
            // a change of status can change what its Wakes write only where it enters or leaves
            // DISABLED under a control that is no look-ahead clock of the game (`shown_enabled` reads the status only so;
            // the opening edge never): due now there, and the due tick it has stays good elsewhere
            if self.inserters[i].status != status_before && self.wakes.due.len() == self.inserters.len() {
                let (a, c) = (&self.inserters[i], &self.inserters[i].control);
                let shown = (a.status == DISABLED) != (status_before == DISABLED) && !(c.looks_ahead && c.is_game_clock);
                #[cfg(feature = "wakecount")]
                crate::wakecount::status_mark(self, self.wakes.due[i] > self.tick, shown);
                if shown {
                    self.wakes.due[i] = self.tick;
                    self.wakes.min_due = self.wakes.min_due.min(self.tick);
                }
            }
        }
        {
            self.sched.end_updates();
        }
        self.wakes_ready();
        let game_states = self.states.as_ref().is_some_and(|s| s.game_states);
        if game_states {
            for k in 0..self.world_inserter_order.len() {
                let i = self.world_inserter_order[k];
                // the tick observers (the game's state, `FactorioStateTracker`), then the Wakes
                let state = shown_state(&self.inserters[i], &self.machines, &self.containers, None);
                self.states.as_mut().expect("states").inserter_state(i, self.tick, state);
                inserter_end_of_tick(&mut self.inserters[i], self.tick);
            }
        } else {
            // the Wakes on the wake list: only an inserter whose control or status is due can show another answer
            #[cfg(feature = "wakecount")]
            crate::wakecount::wakes(self);
            #[cfg(feature = "wakecount")]
            crate::wakecount::site(crate::wakecount::SITE_WAKES);
            if self.wakes.min_due <= self.tick {
                for k in 0..self.world_inserter_order.len() {
                    let i = self.world_inserter_order[k];
                    if self.wakes.due[i] <= self.tick {
                        #[cfg(feature = "wakecount")]
                        crate::wakecount::wakes_visit(self);
                        inserter_end_of_tick(&mut self.inserters[i], self.tick);
                    }
                }
            }
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_OTHER);
        #[cfg(feature = "wakecheck")]
        for &i in &self.world_inserter_order {
            let full = shown_enabled_unkept(&self.inserters[i], self.tick);
            assert_eq!(self.inserters[i].enabled, full, "tick {}: inserter {i}'s Wakes would have changed while asleep", self.tick);
        }
        // the context's `after_inserters` (the lanes verdict's recorders), where the run asks for them
        if let Some(mut record) = self.copies_record.take() {
            record.tick(self);
            self.copies_record = Some(record);
        }
        if let Some(records) = &mut self.timetable {
            for (record, hand) in records.iter_mut().zip(&self.inserters) { record.tick(hand, self.tick); }
        }
        if let Some(mut record) = self.drops_record.take() {
            record.tick(self);
            self.drops_record = Some(record);
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::machines(self);
        if self.wakes.machines.len() != self.machines.len() || self.wakes.crafting.len() != self.machines.len() {
            self.wakes.machines.clear();
            self.wakes.machines.resize(self.machines.len(), None);
            self.wakes.crafting.clear();
            self.wakes.crafting.resize(self.machines.len(), None);
        }
        for m in 0..self.machines.len() {
            if self.machines[m].status == WORKING {
                // a working machine whose inventories and target's were not written since its last visit, which ended
                // working: a craft going on through the tick takes the lean step
                if self.wakes.crafting[m] == Some(self.seal_of(m)) && self.machines[m].window_opening_take_decider.is_none() {
                    #[cfg(not(feature = "wakecheck"))]
                    if self.machines[m].lean_step() {
                        #[cfg(feature = "wakecount")]
                        crate::wakecount::machine_lean(self, true);
                        self.machine_observed(m);
                        continue;
                    }
                    // check mode: the lean step on a copy, the whole visit for real; both must leave the machine alike
                    #[cfg(feature = "wakecheck")]
                    {
                        let mut lean = self.machines[m].clone();
                        if lean.lean_step() {
                            self.run_machine(m);
                            assert!(self.machines[m] == lean, "tick {}: machine {m}'s lean step differs from its visit", self.tick);
                            continue;
                        }
                    }
                }
                #[cfg(feature = "wakecount")]
                crate::wakecount::machine_lean(self, false);
                // a working machine does not sleep after this visit (it would have to stay not working): no sleep seal
                #[cfg(not(feature = "wakecount"))]
                {
                    self.run_machine(m);
                    self.wakes.crafting[m] = (self.machines[m].status == WORKING).then(|| self.seal_of(m));
                    continue;
                }
            }
            let seal = self.seal_of(m);
            if self.wakes.machines[m] == Some(seal) && self.machines[m].window_opening_take_decider.is_none() {
                // asleep: its visit would write nothing; what watches it each tick still does
                #[cfg(not(feature = "wakecheck"))]
                {
                    self.machine_observed(m);
                    continue;
                }
                #[cfg(feature = "wakecheck")]
                {
                    let before = self.machine_and_target(m);
                    self.run_machine(m);
                    assert!(self.machine_and_target(m) == before, "tick {}: machine {m}'s visit wrote while asleep", self.tick);
                    continue;
                }
            }
            let marks = self.visit_marks(m);
            #[cfg(feature = "wakecount")]
            let before = (self.machines[m].status, self.machines[m].results_placed, self.machines[m].craft_count);
            #[cfg(feature = "wakecount")]
            let still_before = self.machine_and_target(m);
            self.run_machine(m);
            #[cfg(feature = "wakecount")]
            {
                let a = &self.machines[m];
                let idle = a.status == before.0 && a.status != WORKING && a.results_placed == before.1 && a.craft_count == before.2;
                crate::wakecount::machine_visit(self, idle);
                if self.machine_and_target(m) == still_before {
                    crate::wakecount::machine_still(self);
                }
            }
            // it sleeps where this visit wrote nothing: not working, no inventory of its own or of its target written,
            // nothing else a visit of a machine not working can write changed
            let still = self.machines[m].status != WORKING && self.seal_of(m) == seal && self.visit_marks(m) == marks;
            self.wakes.machines[m] = still.then_some(seal);
            self.wakes.crafting[m] = (self.machines[m].status == WORKING).then(|| self.seal_of(m));
        }
        self.finish_controls();
    }

    /// What a visit of a machine not working can write other than an inventory (the status; held products, finished
    /// products, the bonus bar, crafted and placed totals; its Wakes), f64 by their bits
    fn visit_marks(&self, m: usize) -> ([u64; 5], i64, i64, i64, u8, [bool; 4]) {
        let a = &self.machines[m];
        (
            [a.pending_output.to_bits(), a.bonus_progress.to_bits(), a.total_crafted.to_bits(), a.results_placed.to_bits(), a.carry.first().map_or(0, |c| c.to_bits())],
            a.products_finished,
            a.crafts_seen,
            a.starts_seen,
            a.status,
            [a.finished_craft_in_last_tick, a.started_craft_in_last_tick, a.output_blocked_after_last_tick, a.window_opening_take_decider.is_some()],
        )
    }

    /// A copy of the machine and of its result target (measuring and checking builds: whether a visit wrote anything)
    #[cfg(any(feature = "wakecount", feature = "wakecheck"))]
    fn machine_and_target(&self, m: usize) -> (Machine, Option<Machine>, Option<Container>) {
        let machine = self.machines[m].clone();
        match &machine.target {
            Some(Target::Machine { machine: t, .. }) => (machine.clone(), Some(self.machines[*t].clone()), None),
            Some(Target::Container { container }) => (machine.clone(), None, Some(self.containers[*container].clone())),
            None => (machine, None, None),
        }
    }

    /// tick-phases.ts runMachines for one machine: place, held products to the output, status rule, status step, place
    /// again (so a tick's crafts reach the target in that tick), the Wakes
    pub(crate) fn run_machine(&mut self, m: usize) {
        self.place(m);
        let from = self.machines[m].status;
        let to = self.machines[m].status_change(&mut self.sched);
        if to != from {
            // the state transition tracker, told between the status rule and its step; the reason only while recording
            if let Some(states) = self.states.as_mut().filter(|s| s.recording) {
                let target = match &self.machines[m].target {
                    Some(Target::Machine { machine, .. }) => Some((true, *machine)),
                    Some(Target::Container { container }) => Some((false, *container)),
                    None => None,
                };
                states.machine_changed(m, self.tick, from, to, self.machines[m].reason_of(from, to, target));
            }
        }
        self.machines[m].status_step(&mut self.sched);
        self.place(m);
        self.machines[m].wakes_end_of_tick();
        self.machine_observed(m);
    }

    /// A machine's tick observers, after its Wakes: the pickups counted from the take, the game's state of it (where
    /// tracked). They run for a sleeping machine too.
    fn machine_observed(&mut self, m: usize) {
        if let Some(leads) = self.leads.as_mut() {
            leads.end_of_tick(m, self.machines[m].output_blocked_after_last_tick, self.tick);
        }
        if let Some(states) = self.states.as_mut().filter(|s| s.game_states) {
            states.machine_state(m, self.tick, crate::states::machine_game_state(self.machines[m].status));
        }
    }

    /// runDrills for one drill at the tick that stands: control rule, then mining, then its tick observers
    pub(crate) fn run_drill(&mut self, d: usize) {
        let changed = self.drills[d].tick(&mut self.machines, &mut self.containers, self.tick);
        if let Some((from, to)) = changed {
            self.drill_changed(d, from, to);
        }
        self.drill_observed(d);
    }

    /// A drill's change of status in its control rule, before it drops or mines (same-tick rule 17): what watches it is
    /// told here (the state transition tracker, while the history records)
    fn drill_changed(&mut self, d: usize, from: u8, to: u8) {
        // the transfer tracker of a drill into a machine first (added first), then the state transition tracker
        if let Some(transfers) = self.transfers.as_mut() {
            transfers.drill_told(d, self.drills[d].item, from, to, self.tick);
        }
        if let Some(states) = self.states.as_mut().filter(|s| s.recording) {
            states.drill_changed(d, self.tick, from, to);
        }
    }

    /// A drill's tick observers, after its mining: the game's state of it (`DrillStateTracker`), where tracked
    fn drill_observed(&mut self, d: usize) {
        let Some(states) = self.states.as_mut().filter(|s| s.game_states) else { return };
        let drill = &self.drills[d];
        // `Placement.blocked`: it holds an item its target takes less of than it holds
        let waiting = drill.held.get(drill.item);
        let blocked = waiting > 0.0 && placer_accepts(&drill.target, 0, drill.item, waiting, &self.machines, &self.containers) < waiting;
        let shown = if blocked { crate::states::GAME_WAITING_FOR_SPACE } else { crate::states::GAME_WORKING };
        states.drill_tick(d, self.tick, drill.status == DRILL_DISABLED_BY_CONTROL_BEHAVIOR, shown);
    }

    /// Placement.place: each result waiting in the machine's output into its target, as far as the target takes it from
    /// a placer (MachinePlacementPort: an ingredient up to its stop; a container: as far as it has room). The take goes
    /// through the output port (it tells the machine's input subscribers); the put into the target tells nobody.
    fn place(&mut self, m: usize) {
        // held out of the machine while it places (nothing it calls reads it), put back after
        let Some(target) = self.machines[m].target.take() else { return };
        for k in 0..self.machines[m].results.len() {
            let item = self.machines[m].results[k].0;
            let waiting = self.machines[m].inventory.get(item);
            if waiting <= 0.0 {
                continue;
            }
            let amount = placer_accepts(&target, k, item, waiting, &self.machines, &self.containers);
            if amount > 0.0 {
                self.machines[m].take_output(item, amount, &mut self.sched);
                placer_insert(&target, k, item, amount, &mut self.machines, &mut self.containers);
                self.machines[m].results_placed += amount;
            }
        }
        self.machines[m].target = Some(target);
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Cases after `src/simulation/controls/enable-control.test.ts`: whole-tick windows, both ends inclusive, merged,
    /// across the window cycle's end
    #[test]
    fn clock_windows_on_whole_ticks() {
        let (starts, ends) = (vec![0, 52, 100], vec![1, 89, 113]);
        let ask = |t| clock_ask(384, 1, &starts, &ends, t);
        assert!(ask(0) && ask(1) && !ask(2) && !ask(51) && ask(52) && ask(89) && !ask(90) && ask(113) && !ask(114));
        assert!(ask(384) && ask(385) && !ask(386) && ask(384 + 52));
    }

    fn game_clock(window_cycle_ticks: i64, starts: Vec<i64>, ends: Vec<i64>, offset: i64) -> Control {
        Control {
            is_game_clock: true,
            looks_ahead: true,
            decider_build_order: None,
            kind: ControlKind::Clock { window_cycle_ticks, scale: 1, starts, ends, offset, dark_until: 0, memo: ClockMemo::default() },
        }
    }

    fn fixture_world(config: serde_json::Value) -> World {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        let config = config_of_value(config).unwrap();
        let data = serde_json::from_str(include_str!("../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let radius = RadiusTable::parse(include_str!("../../../data/pickup-radius.json")).unwrap();
        world_of(&build_of(&config, &data).unwrap(), &data, &radius, false).unwrap().0
    }

    pub(crate) fn belt_machine(recipe: &str, stack_size: u8) -> World {
        fixture_world(serde_json::json!({
            "setpoint":{"item":recipe,"items_per_second":1,"copies":1},
            "machines":[{"id":1,"recipe":recipe,"crafting_speed":1,"productivity":0}],
            "belts":[{"id":1,"type":"turbo-transport-belt","flow_direction":4,
                      "lanes":[{"ingredient":"iron-plate","stack_size":4,"lane_end":{"kind":"dead_end"}}]},
                     {"id":2,"type":"turbo-transport-belt","flow_direction":4,
                      "lanes":[{"ingredient":recipe,"stack_size":4}]}],
            "inserters":[{"id":1,"source":{"type":"belt","id":1,"pickup_length":1},"sink":{"type":"machine","id":1},
                          "stack_size":stack_size,"filters":["iron-plate"]},
                         {"id":2,"source":{"type":"machine","id":1},"sink":{"type":"belt","id":2},
                          "stack_size":16,"filters":[recipe]}]
        }))
    }

    #[test]
    fn the_recorded_span_budget_resumes_after_skipped_ticks_and_sleep() {
        fn answers(warmup: i64, skipped: i64) -> Vec<bool> {
            let mut w = belt_machine("iron-gear-wheel", 16);
            w.inserters[0].control.kind = ControlKind::Planned(vec![Node::SpanBudget {
                items: 4.0, span_ticks: 10.0, slack: 0.0, span: None, allowed: 0.0, start: 0
            }]);
            let ask = |w: &mut World, tick: i64| {
                let hand = &mut w.inserters[0];
                let ControlKind::Planned(nodes) = &mut hand.control.kind else { unreachable!() };
                let on = node_ask(nodes, 0, &w.machines, &w.containers, tick, hand.items_picked_up, None);
                if on { hand.items_picked_up += 1.0; }
                on
            };
            for t in 0..warmup { ask(&mut w, t); }
            crate::planning::skip_repeated_ticks(&mut w, skipped).unwrap();
            (30..80).map(|t| ask(&mut w, t)).collect()
        }
        let full = answers(100, 0);
        assert_eq!(answers(40, 60), full);
        assert_ne!(answers(40, 0), full);
        assert_eq!(&full[..4], &[true; 4]);
    }

    #[test]
    fn the_controls_key_keeps_the_latch_then_the_count_and_advances_it_after_a_stop() {
        let mut w = belt_machine("iron-gear-wheel", 16);
        let tree = vec![Node::All(vec![1,4]), Node::Latched {latched: false, base:2, release:3},
            Node::Fixed(true), Node::Fixed(false),
            Node::SpanBudget {items: 1.0, span_ticks: 1.0, slack: 0.0, span: Some(4.0), allowed: 0.0, start: 0}];
        w.inserters[0].control.kind = ControlKind::Planned(tree);
        let key = |w: &World| {
            let mut words = Vec::new();
            let ControlKind::Planned(nodes) = &w.inserters[0].control.kind else { unreachable!() };
            crate::planning::key_words(nodes, 0, 0, 0.0, &f64::to_bits, &mut words);
            words
        };
        let set = |w: &mut World, on: bool| {
            let ControlKind::Planned(nodes) = &mut w.inserters[0].control.kind else { unreachable!() };
            nodes[2] = Node::Fixed(on);
            nodes[3] = Node::Fixed(!on);
            assert_eq!(node_ask(nodes, 1, &w.machines, &w.containers, 0, 0.0, None), on);
        };
        // The native key stores current span minus remembered span. At tick zero the old counts
        // 4 and 244 appear as -4 and -244. Latch, presence bit, relative span, allowance are ordered.
        let words = |latched, count: f64| vec![latched, 1, (-count).to_bits(), 0.0f64.to_bits()];
        assert_eq!(key(&w), words(0, 4.0));
        set(&mut w, true);
        assert_eq!(key(&w), words(1, 4.0));
        set(&mut w, false);
        assert_eq!(key(&w), words(0, 4.0));
        crate::planning::skip_repeated_ticks(&mut w, 240).unwrap();
        assert_eq!(key(&w), words(0, 244.0));
        crate::planning::skip_repeated_ticks(&mut w, 0).unwrap();
        assert_eq!(key(&w), words(0, 244.0));
    }

    #[test]
    fn swapping_control_mid_pickup_retains_the_hand_arm_and_lane_stock() {
        let raw = include_str!("../../../../clock-generator/tests/game/mechanics/belt-pickup/fixtures/different-items/config.json");
        let mut config: serde_json::Value = serde_json::from_str(raw).unwrap();
        config.as_object_mut().unwrap().remove("format"); // the file loader strips the envelope field
        let mut w = fixture_world(config);
        let k = w.inserters.iter().position(|ins| ins.from_belt).unwrap();
        while w.tick < 600 && (w.inserters[k].status != PICKUP || w.inserters[k].held.is_none()) { w.run_tick(); }
        let ins = &mut w.inserters[k];
        assert_eq!(ins.status, PICKUP);
        let held = ins.held.expect("a hand in pickup");
        let arm = ins.arm.as_ref().expect("the pickup arm");
        let position = (arm.extension, arm.radius, arm.last_move_tick);
        let Pickup::Belt {stocks, ..} = &ins.pickup else { unreachable!() };
        let lanes = stocks.clone();
        let before: Vec<_> = lanes.iter().map(|&s| w.belts.stocks[s].moving_snapshot(w.tick)).collect();
        ins.pickup_ticks = 3;
        ins.window_opened = true;
        ins.ticks_in_pickup = 4;
        ins.belt_grab_decided = false;
        ins.drop_ticks = 5;
        ins.saw_sink_blocked = true;
        ins.window_opens = true;
        ins.swing_entered_tick = Some(7);
        ins.swing_from = Some(PICKUP);
        crate::run::use_control(ins, Control::always(), false);
        assert_eq!((ins.phase, ins.status, ins.held), (IDLE, PICKUP, Some(held)));
        assert!(ins.after_swap && ins.belt_grab_decided);
        assert_eq!((ins.pickup_ticks, ins.ticks_in_pickup, ins.drop_ticks), (0,0,0));
        assert!(!ins.window_opened && !ins.saw_sink_blocked && !ins.window_opens);
        assert_eq!((ins.swing_entered_tick, ins.swing_from), (None,None));
        let arm = ins.arm.as_ref().unwrap();
        assert_eq!((arm.extension, arm.radius, arm.last_move_tick), position);
        let Pickup::Belt {stocks, ..} = &ins.pickup else { unreachable!() };
        assert_eq!(stocks, &lanes);
        assert_eq!(stocks.iter().map(|&s| w.belts.stocks[s].moving_snapshot(w.tick)).collect::<Vec<_>>(), before);
    }

    #[test]
    fn a_machine_takes_nothing_only_at_every_input_limit_or_at_its_output_block() {
        for recipe in ["iron-gear-wheel", "electronic-circuit"] {
            let mut w = belt_machine(recipe, 16);
            let machine = &mut w.machines[0];
            assert!(!machine.takes_nothing());
            let iron = machine.inputs.iter().find(|v| w.items[v.item] == "iron-plate").unwrap();
            machine.inventory.set(iron.item, iron.limit);
            if recipe == "electronic-circuit" {
                assert!(!machine.takes_nothing());
                let cable = machine.inputs.iter().find(|v| w.items[v.item] == "copper-cable").unwrap();
                machine.inventory.set(cable.item, cable.limit);
            }
            assert!(machine.takes_nothing());
            for input in &machine.inputs { machine.inventory.set(input.item, 0.0); }
            machine.inventory.set(machine.output_item, machine.ingredients_blocked_at);
            assert!(machine.takes_nothing());
        }
    }

    #[test]
    fn the_game_state_distinguishes_the_sink_limits_hand_and_swing() {
        use crate::states::{GAME_DISABLED, GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_SPACE, GAME_WORKING};
        let mut w = belt_machine("electronic-circuit", 16);
        let k = w.inserters.iter().position(|ins| ins.from_belt).unwrap();
        let iron = w.inserters[k].items[0];
        let input = |w: &mut World, item: &str, fill: bool| {
            let m = &mut w.machines[0];
            let v = m.inputs.iter().find(|v| w.items[v.item] == item).unwrap();
            m.inventory.set(v.item, if fill { v.limit } else { 0.0 });
        };
        let shown = |w: &World| shown_state(&w.inserters[k], &w.machines, &w.containers, None);
        w.inserters[k].enabled = false;
        w.inserters[k].status = SWING;
        w.inserters[k].held = Some((iron, 16.0));
        assert_eq!(shown(&w), GAME_DISABLED);
        w.inserters[k].enabled = true;
        w.inserters[k].held = None;
        w.inserters[k].status = IDLE;
        input(&mut w, "iron-plate", true);
        assert_eq!(shown(&w), GAME_WAITING_FOR_SOURCE_ITEMS);
        input(&mut w, "copper-cable", true);
        assert_eq!(shown(&w), GAME_WAITING_FOR_SPACE);
        for (held, phase, free, full) in [(None, SWING, GAME_WORKING, GAME_WAITING_FOR_SPACE),
            (Some((iron, 4.0)), IDLE, GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SPACE),
            (Some((iron, 16.0)), SWING, GAME_WORKING, GAME_WORKING)] {
            w.inserters[k].held = held;
            w.inserters[k].status = phase;
            input(&mut w, "iron-plate", false);
            input(&mut w, "copper-cable", false);
            assert_eq!(shown(&w), free);
            input(&mut w, "iron-plate", true);
            input(&mut w, "copper-cable", true);
            assert_eq!(shown(&w), full);
        }
        let mut w = belt_machine("iron-gear-wheel", 16);
        let hand = w.inserters.iter_mut().find(|ins| !ins.from_belt).unwrap();
        hand.status = DROP;
        for (amount, expected) in [(16.0, GAME_WORKING), (8.0, GAME_WAITING_FOR_SPACE), (0.0, GAME_WORKING)] {
            hand.held = (amount > 0.0).then_some((hand.items[0], amount));
            assert_eq!(shown_state(hand, &w.machines, &w.containers, None), expected);
        }
    }

    #[test]
    fn a_partly_loaded_hand_waits_at_the_output_block_and_keeps_its_previous_craft_wake() {
        let mut w = belt_machine("iron-gear-wheel", 16);
        let hand = w.inserters.iter_mut().find(|ins| ins.from_belt).unwrap();
        // The original direct hand port had no notification scheduler or pickup arm.
        hand.notification_scheduling = false;
        hand.arm = None;
        let mut env = Env { rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
            belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
        let limit = env.machines[0].ingredients_blocked_at;
        let output = env.machines[0].output_item;
        for (amount, resumed, finished, expected) in [(0.0,false,false,4.0), (limit,false,false,4.0),
            (limit,false,false,4.0), (limit-1.0,true,false,4.0), (limit-1.0,false,false,8.0),
            (limit,false,false,8.0), (limit-1.0,true,true,12.0)] {
            env.machines[0].inventory.set(output, amount);
            env.machines[0].output_blocked_after_last_tick = finished;
            env.machines[0].finished_craft_in_last_tick = finished;
            if resumed { pickup_enter(hand, &env, WAITING_FOR_SINK); }
            env.tick += 1;
            pickup_pickup(hand, &mut env);
            assert_eq!(hand.held.unwrap().1, expected, "belt hand at tick {}", env.tick);
        }
        let mut w = clearing_a_machine(false);
        let hand = &mut w.inserters[0];
        let mut env = Env { rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
            belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
        let source = env.machines[0].output_item;
        let output = env.machines[1].output_item;
        let limit = env.machines[1].ingredients_blocked_at;
        for (source_stock, sink_stock, expected) in [(5.0,0.0,5.0), (5.0,limit,5.0), (5.0,0.0,10.0)] {
            env.machines[0].inventory.set(source, source_stock);
            env.machines[1].inventory.set(output, sink_stock);
            pickup_pickup(hand, &mut env);
            assert_eq!(hand.held.unwrap().1, expected);
        }
        let mut w = belt_machine("iron-gear-wheel", 12);
        let hand = w.inserters.iter_mut().find(|ins| ins.from_belt).unwrap();
        hand.arm = None;
        let mut env = Env { rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
            belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
        for expected in [4.0, 8.0, 12.0, 12.0] {
            env.tick += 1;
            pickup_pickup(hand, &mut env);
            assert_eq!(hand.held.unwrap().1, expected);
        }
    }

    /// The 2.1.21 machine-unblock cases from hand.test.ts. Each call asks the idle rule again, keeping its
    /// scratch as in the original observation: the preceding machine tick and the earlier taker's update
    /// are supplied explicitly, so neither a subsequent phase nor an extra world tick moves the observation.
    fn clearing_a_machine(from_belt: bool) -> World {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        use serde_json::json;
        let config = config_of_value(json!({
            "setpoint": {"item":"transport-belt","items_per_second":1,"copies":1},
            "machines":[{"id":1,"recipe":"iron-gear-wheel","crafting_speed":1,"productivity":0},
                        {"id":2,"recipe":"transport-belt","crafting_speed":1,"productivity":0}],
            "belts":[{"id":1,"type":"turbo-transport-belt","flow_direction":4,
                "lanes":[{"ingredient":"iron-plate","stack_size":4,"lane_end":{"kind":"dead_end"}}]}],
            "inserters":[{"id":1,"source":{"type": if from_belt {"belt"} else {"machine"},"id":1},
                "sink":{"type":"machine","id":2},"stack_size":16,"filters":["iron-gear-wheel"]}]
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let radius = RadiusTable::parse(include_str!("../../../data/pickup-radius.json")).unwrap();
        let build = build_of(&config, &data).unwrap();
        let mut w = world_of(&build, &data, &radius, false).unwrap().0;
        let gear = w.machines[0].output_item;
        w.machines[0].inventory.set(gear, 50.0);
        w.inserters[0].notification_scheduling = false;
        w
    }

    #[test]
    fn an_idle_hand_uses_the_previous_craft_and_the_relative_decider_order_when_the_block_lifts() {
        const D: i32 = DISABLED as i32;
        const P: i32 = PICKUP as i32;
        // Each row gives the window's opening tick, own and taker deciders, whether a craft finished
        // the previous tick, and each successive idle rule answer. The products are taken before look 2.
        let check = |base: &World, opens: Option<i64>, own: Option<f64>, taker: Option<f64>, finished: bool, expected: &[i32]| {
            let mut w = base.clone();
            let hand = &mut w.inserters[0];
            if let Some(at) = opens {
                hand.control = game_clock(20, vec![at], vec![19], 0);
                hand.control.decider_build_order = own;
            }
            let mut env = Env { rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
                belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
            for (index, &answer) in expected.iter().enumerate() {
                let m = &mut env.machines[1];
                env.tick = index as i64 + 1;
                m.output_blocked_after_last_tick = index <= 1;
                m.finished_craft_in_last_tick = index == 1 && finished;
                m.window_opening_take_decider = if index == 1 { taker } else { None };
                m.inventory.set(m.output_item, if index == 0 { m.ingredients_blocked_at } else { 0.0 });
                assert_eq!(idle_rule(hand, &env), answer, "tick {} opening {opens:?}, deciders {own:?}/{taker:?}, finished {finished}", env.tick);
            }
        };
        let machine = clearing_a_machine(false);
        check(&machine, None, None, None, false, &[STAY, STAY, P]);
        check(&machine, None, None, None, true, &[STAY, P]);
        check(&machine, Some(2), None, None, false, &[D, STAY, P]);
        check(&machine, Some(2), None, None, true, &[D, STAY]);
        check(&machine, Some(2), Some(1.0), Some(2.0), false, &[D, P]);
        check(&machine, Some(2), Some(1.0), Some(0.0), false, &[D, STAY, P]);
        check(&machine, Some(2), None, Some(2.0), false, &[D, STAY]);
        check(&machine, Some(2), Some(1.0), Some(-1.0), false, &[D, STAY]);
        check(&machine, Some(3), None, None, false, &[D, D, P]);
        let belt = clearing_a_machine(true);
        check(&belt, None, None, None, false, &[STAY, P, P, P]);
        check(&belt, Some(2), None, None, false, &[D, STAY, P, P]);
        check(&belt, Some(2), Some(0.0), Some(1.0), false, &[D, P]);
        check(&belt, Some(2), Some(1.0), Some(0.0), false, &[D, STAY, P]);
        // A hand first looking at the lifted block was never waiting. A hand that already waited one
        // extra look is free on the next take, even if the machine reached the block again in between.
        for already_waiting in [false, true] {
            let mut w = machine.clone();
            let hand = &mut w.inserters[0];
            let mut env = Env { rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
                belts: &mut w.belts, sched: &mut w.sched, tick: 1 };
            env.machines[1].output_blocked_after_last_tick = true;
            if already_waiting {
                let m = &mut env.machines[1];
                m.inventory.set(m.output_item, m.ingredients_blocked_at);
                assert_eq!(idle_rule(hand, &env), STAY);
                let m = &mut env.machines[1];
                m.inventory.set(m.output_item, 0.0);
                env.tick += 1;
                assert_eq!(idle_rule(hand, &env), STAY);
                env.tick += 1;
            }
            assert_eq!(idle_rule(hand, &env), P);
        }
    }

    /// Mirrored from `src/simulation/controls/enable-control.test.ts`, "a clock of the game enables by its windows"
    #[test]
    fn ts_a_clock_of_the_game_enables_by_its_windows() {
        let clock = game_clock(10, vec![2], vec![4], 0);
        let enabled: Vec<bool> = (0..10).map(|t| clock.enabled(t)).collect();
        assert_eq!(enabled, vec![false, false, true, true, true, false, false, false, false, false]);
    }

    /// Mirrored from the same file, "keeps its count when a recording starts where it runs through the steps" and "starts
    /// its count again ... (configured order)": a reset at tick 100 sets the offset to -100; one at tick 1380 to -1380
    /// (`ClockedEnableControl.reset`, enable-control.ts 350-354; no reset runs inside the ticks this engine serves)
    #[test]
    fn ts_a_clock_counts_from_its_last_reset() {
        let from_100 = game_clock(192, vec![126], vec![133], -100);
        assert!(from_100.enabled(100 + 1280));
        assert!(!from_100.enabled(100 + 1280 + 6));
        let from_1380 = game_clock(192, vec![126], vec![133], -1380);
        assert!(!from_1380.enabled(100 + 1280));
    }

    #[test]
    fn wrapped_two_tick_window_is_dark_for_the_first_cycle_only() {
        let mut c = game_clock(40, vec![0], vec![1], 0);
        if let ControlKind::Clock { dark_until, .. } = &mut c.kind { *dark_until = 2; }
        assert_eq!([0, 1, 40, 41].map(|tick| c.enabled(tick)), [false, false, true, true]);
    }

    #[test]
    fn a_dark_start_hides_the_wrapped_window() {
        let control = Control {
            is_game_clock: true,
            looks_ahead: true,
            decider_build_order: Some(0.0),
            kind: ControlKind::Clock { window_cycle_ticks: 384, scale: 1, starts: vec![0, 52], ends: vec![1, 60], offset: 0, dark_until: 2, memo: ClockMemo::default() },
        };
        assert!(!control.enabled(0) && !control.enabled(1) && control.enabled(52) && control.enabled(384));
        assert!(control.enabled_in(51, 1) && !control.enabled_in(51, 0));
    }

    /// Mirrored from `enable-control.test.ts`'s subtick cases (the example of enable-control.ts 111-113): a 640/3-tick
    /// cycle; the one-tick window [212, 212] that the latency's wrap moved to [2/3, 2/3] is the whole 1/3 tick 2, which
    /// tick t meets where 3t mod 640 is 2: t = 214, 854, 1494, once every three window cycles, never drifting away
    #[test]
    fn subtick_windows_are_whole_thirds_of_a_tick() {
        let ask = |t| clock_ask(640, 3, &[2], &[2], t);
        let met: Vec<i64> = (0..2000).filter(|&t| ask(t)).collect();
        assert_eq!(met, vec![214, 854, 1494]);
        // 3 * 214 = 642 = 640 + 2; one window cycle of 640 thirds is 640/3 ticks, the clock repeats every 640 ticks
        assert!(ask(214 + 640 * 1000) && !ask(213) && !ask(215));
    }

    /// The wake list's write count: every add, set and remove counts one, whatever it writes; a
    /// constant inventory's writes count none
    #[test]
    fn every_write_of_an_inventory_is_counted() {
        let mut a = Inventory { records: vec![], constant: false, writes: 0 };
        a.add(0, 2.0);
        a.add(0, 0.0);
        a.set(1, 0.0);
        a.remove(0, 0.0);
        a.remove(0, 2.0);
        assert_eq!(a.writes, 5);
        let mut c = Inventory { records: vec![(0, 5.0)], constant: true, writes: 0 };
        c.add(0, 1.0);
        c.set(0, 1.0);
        c.remove(0, 1.0);
        assert_eq!((c.writes, c.get(0)), (0, 5.0));
    }

    /// A machine asleep: one short of its ingredients, after one visit that wrote nothing it sleeps (its seal is kept);
    /// a hand's write into its inventory wakes it, and its next visit starts the craft as the full walk does
    #[test]
    fn a_machine_sleeps_until_its_inventory_is_written() {
        let mut m = gear_machine(1.0, 0.0);
        m.inventory.set(0, 1.0);
        let mut world = world_of(vec![m], vec![]);
        world.run_tick();
        world.run_tick();
        assert!(world.wakes.machines[0].is_some(), "a machine short of its ingredients sleeps");
        assert_eq!(world.machines[0].status, ITEM_INGREDIENT_SHORTAGE);
        world.run_tick();
        assert_eq!(world.machines[0].status, ITEM_INGREDIENT_SHORTAGE);
        world.machines[0].inventory.add(0, 1.0);
        world.run_tick();
        assert_eq!(world.machines[0].status, WORKING);
        assert!(world.wakes.machines[0].is_none());
    }

    /// A run of the copies with no taker (the reference run of `judgedOnOutputBelt`, shared-lane-verdict.ts 1156):
    /// `copiesRunOf` reads its ticker's tick, the last tick run; `copyLaneTakes`' `last_tick`, the takers' latest, is 0
    #[test]
    fn a_copies_record_with_no_taker_keeps_the_runs_last_tick() {
        let mut world = world_of(vec![], vec![]);
        world.copies_record = Some(Box::new(crate::copies_record::CopiesRecord::ticker_only()));
        for _ in 0..7 {
            world.run_tick();
        }
        let value = world.copies_record.take().unwrap().value(&world.items);
        assert_eq!((value["last_tick"].as_i64(), value["run_last_tick"].as_i64()), (Some(0), Some(7)));
        assert_eq!(world.tick, 7);
    }

    /// The wake list's bound against a tick-by-tick scan: over random clocks (whole and part-tick
    /// cycles, wrapped and adjacent windows, a dark start, offsets) the clock answers at every tick of [x, e - 1] as at x,
    /// and e > x; and `next_due` never passes over a tick whose Wakes or opening edge differs from its last visit's
    #[test]
    fn the_next_change_of_a_clock_is_never_passed_over() {
        let mut seed = 0x2545_f491u64;
        let mut next = |n: i64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 33) % n as u64) as i64
        };
        let mut checked = 0;
        for _ in 0..3000 {
            let scale = if next(3) == 0 { 1 + next(5) } else { 1 };
            let w = 2 + next(300);
            // merged windows: sorted, disjoint, possibly adjacent, possibly touching both ends of the cycle
            let (mut starts, mut ends) = (vec![], vec![]);
            let mut at = next(3);
            while at < w && next(4) != 0 {
                let end = (at + next(w / 3 + 1)).min(w - 1);
                starts.push(at);
                ends.push(end);
                at = end + 1 + next(w / 4 + 1);
            }
            let reset = next(500);
            let dark_until = if next(2) == 0 { next(40) } else { 0 };
            let control = Control {
                is_game_clock: next(2) == 0,
                looks_ahead: true,
                decider_build_order: None,
                kind: ControlKind::Clock { window_cycle_ticks: w, scale, starts: starts.clone(), ends: ends.clone(), offset: -reset, dark_until, memo: ClockMemo::default() },
            };
            let mut kept = control.clone();
            let f = |t: i64| control.enabled_in(t, 0);
            for _ in 0..20 {
                let x = reset + next(3 * w + 60);
                let e = next_change_after(w, scale, &starts, &ends, -reset, dark_until, x);
                assert!(e > x, "no progress at {x}");
                let until = e.min(x + 4 * w + 100);
                for t in x..until {
                    assert_eq!(f(t), f(x), "w {w} scale {scale} windows {starts:?} {ends:?} dark {dark_until} reset {reset}: x {x} e {e} t {t}");
                }
                // the due tick: every tick between differs in neither the Wakes' pair nor an opening edge
                let due = next_due(&mut kept, x);
                assert!(due > x);
                for t in x + 1..due.min(x + 4 * w + 100) {
                    assert!(f(t) == f(t + 1) && f(t) == f(x + 1), "due {due} passes over {t} (x {x})");
                }
                checked += 1;
            }
        }
        assert_eq!(checked, 60_000);
    }

    /// `next_due` as it was before: two asks and the bound from `now + 1`
    fn next_due_carried(control: &Control, now: i64) -> i64 {
        if !control.looks_ahead {
            return i64::MAX;
        }
        let ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset, dark_until, .. } = &control.kind else { return i64::MAX };
        if control.enabled_in(now, 0) != control.enabled_in(now, 1) {
            return now + 1;
        }
        let e = next_change_after(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now + 1);
        if e == i64::MAX { i64::MAX } else { e - 1 }
    }

    /// The one-bound `next_due` against the carried one over random clocks at every tick of a stretch: never later; the
    /// same tick wherever the carried one is not `now + 1`'s neighbour of an early bound; earlier only at `now + 1`, where
    /// the clock's answer is the same at `now` and `now + 1` (a spurious due tick, as the wake list allows)
    #[test]
    fn the_due_tick_from_one_bound_is_the_carried_one_or_earlier_by_a_spurious_wake() {
        let mut seed = 0x6c07_8965u64;
        let mut next = |n: i64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 33) % n as u64) as i64
        };
        let (mut same, mut earlier) = (0u64, 0u64);
        for _ in 0..3000 {
            let scale = if next(3) == 0 { 1 + next(5) } else { 1 };
            let w = 2 + next(300);
            let (mut starts, mut ends) = (vec![], vec![]);
            let mut at = next(3);
            while at < w && next(4) != 0 {
                let end = (at + next(w / 3 + 1)).min(w - 1);
                starts.push(at);
                ends.push(end);
                at = end + 1 + next(w / 4 + 1);
            }
            let reset = next(500);
            let dark_until = if next(2) == 0 { next(40) } else { 0 };
            let mut control = Control {
                is_game_clock: next(2) == 0,
                looks_ahead: true,
                decider_build_order: None,
                kind: ControlKind::Clock { window_cycle_ticks: w, scale, starts, ends, offset: -reset, dark_until, memo: ClockMemo::default() },
            };
            for x in reset..reset + 2 * w + 50 {
                let ours = next_due(&mut control, x);
                let carried = next_due_carried(&control, x);
                if ours == carried {
                    same += 1;
                } else {
                    assert!(ours == x + 1 && carried > x + 1, "x {x}: {ours} against {carried}");
                    assert_eq!(control.enabled_in(x, 0), control.enabled_in(x, 1), "x {x}: an early due tick only where nothing changes");
                    earlier += 1;
                }
            }
        }
        assert!(same > 50 * earlier && earlier > 0, "same {same}, earlier {earlier}");
    }

    /// The kept answer of a clock (`ClockMemo`, `clock_span`) against working it out as `enabled_in` did, over random
    /// clocks (whole and part-tick cycles, wrapped and adjacent windows, a dark start, offsets), asked at ticks in a
    /// random walk forwards and back and ahead by one; and each stretch's end against `next_change_after` from that tick
    #[test]
    fn a_kept_clock_answer_is_the_answer_worked_out() {
        let mut seed = 0x51ed_270bu64;
        let mut next = |n: i64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 33) % n as u64) as i64
        };
        let mut asked = 0u64;
        for _ in 0..3000 {
            let scale = if next(3) == 0 { 1 + next(5) } else { 1 };
            let w = 2 + next(300);
            let (mut starts, mut ends) = (vec![], vec![]);
            let mut at = next(3);
            while at < w && next(4) != 0 {
                let end = (at + next(w / 3 + 1)).min(w - 1);
                starts.push(at);
                ends.push(end);
                at = end + 1 + next(w / 4 + 1);
            }
            let mut reset = next(500);
            let mut dark_until = if next(2) == 0 { next(40) } else { 0 };
            let mut control = Control {
                is_game_clock: next(2) == 0,
                looks_ahead: true,
                decider_build_order: None,
                kind: ControlKind::Clock { window_cycle_ticks: w, scale, starts: starts.clone(), ends: ends.clone(), offset: -reset, dark_until, memo: ClockMemo::default() },
            };
            let mut now = reset;
            for _ in 0..200 {
                // a reset in place now and then, as `reset_clocks` writes it
                if next(50) == 0 {
                    reset = now;
                    dark_until = if next(2) == 0 { next(40) } else { 0 };
                    if let ControlKind::Clock { offset, dark_until: d, .. } = &mut control.kind {
                        *offset = -reset;
                        *d = dark_until;
                    }
                }
                now = (now + next(7) - 2).max(reset);
                for ticks in [0, 1] {
                    let tick = now - reset + ticks;
                    let plain = !(tick < dark_until && tick >= 0) && clock_ask(w, scale, &starts, &ends, tick);
                    assert_eq!(control.enabled_kept(now, ticks), plain, "kept: w {w} scale {scale} {starts:?} {ends:?} dark {dark_until} reset {reset}: {now} + {ticks}");
                    assert_eq!(control.enabled_in(now, ticks), plain, "worked out: w {w} scale {scale} {starts:?} {ends:?} dark {dark_until} reset {reset}: {now} + {ticks}");
                    asked += 1;
                }
                let (on, until) = clock_span(w, scale, &starts, &ends, -reset, dark_until, now);
                assert_eq!(until, next_change_after(w, scale, &starts, &ends, -reset, dark_until, now));
                assert_eq!(on, control.enabled_kept(now, 0));
                assert_eq!(on, control.enabled_in(now, 0));
                // `next_due` as it was, from `next_change_after(now)`
                let e = next_change_after(w, scale, &starts, &ends, -reset, dark_until, now);
                let was = if e == i64::MAX { i64::MAX } else { e - 1 + i64::from(e == now + 1) };
                assert_eq!(next_due(&mut control, now), was);
            }
        }
        assert_eq!(asked, 1_200_000);
    }

    /// A world can be shared between threads: no cache in it needs a shared write
    #[test]
    fn a_world_can_be_shared_between_threads() {
        fn shared<T: Send + Sync>() {}
        shared::<World>();
    }

    #[test]
    fn waiting_hands_act_when_a_previous_craft_lifted_the_output_block() {
        let mut machine = electric_machine();
        // Item hands (5,777 waiting and 3,756 already woken) and belt hands (843 and 248),
        // as recorded on the Factorio 2.1.21 scaffolds.
        for (blocked, finished, acts, recorded) in [
            (true, false, false, 5777), (true, true, true, 3756),
            (true, false, false, 843), (true, true, true, 248), (false, true, false, 0),
        ] {
            machine.output_blocked_after_last_tick = blocked;
            machine.finished_craft_in_last_tick = finished;
            assert_eq!(machine.acts_when_block_lifts(), acts, "{recorded} recorded cases");
        }
    }

    fn electric_machine() -> Machine {
        Machine {
            inventory: Inventory { records: vec![(1, 0.0), (0, 0.0), (2, 0.0)], constant: false, writes: 0 },
            fuel_inventory: Inventory { records: vec![], constant: false, writes: 0 },
            self_inventory: Inventory { records: vec![], constant: false, writes: 0 },
            seconds: 0.0, craft_count: 0, crafts_started: 0, total_crafted: 0.0, status: ITEM_INGREDIENT_SHORTAGE,
            recipe_seconds: 10.0, crafting_speed: 90.372, powered_share: 1.0, burner: None,
            craft_needs: vec![CraftNeed { inventory: InvKind::Inventory, item: 1, required: 20.0 }, CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }],
            craft_takes: vec![CraftNeed { inventory: InvKind::Inventory, item: 1, required: 20.0 }, CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }],
            pending_output: 0.0, products_finished: 0, bonus_progress: 0.0, carry: vec![-1.0], output_item: 2, output_amount: 1.0,
            output_stack_size: 100.0, amount_per_bonus: 1.0, bonus_per_craft: 3.0, ingredients_blocked_at: 12.0,
            output_by_chance: None, places_results: false, discards_overflow: false, results: vec![(2, 100.0)], by_products: vec![],
            target: None, counts_own_output: false,
            inputs: vec![InputView { item: 1, limit: 240.0, self_kept: false }, InputView { item: 0, limit: 24.0, self_kept: false }],
            output_views: vec![(2, 12.0)], slots: vec![Slot::Ingredient(0), Slot::Ingredient(1)], slot_of: vec![(1, 0), (0, 1)], self_ingredients: vec![],
            output_blocked_after_last_tick: false, finished_craft_in_last_tick: false, started_craft_in_last_tick: false,
            window_opening_take_decider: None, crafts_seen: 0, starts_seen: 0, results_placed: 0.0,
            input_subscribers: vec![], output_subscribers: vec![],
        }
    }

    fn no_scheduling() -> Scheduling {
        Scheduling::new(vec![], 0, 0, &[], 0, false, false)
    }

    /// Raw bar, step, mining time, resulting bar and items recorded in the drill remainder probes.
    #[test]
    fn recorded_drill_bonus_bar_remainders() {
        for (mut bar, step, time, expected, items) in [
            // rem2-base: iron ore, mining time 1
            (0.9250010000000002, 0.075, 1.0, 0.0, 1.0),
            (0.9251000000000001, 0.075, 1.0, 0.0, 1.0),
            (0.9254999999999999, 0.075, 1.0, 0.0, 1.0),
            (0.9269999999999999, 0.075, 1.0, 0.0020000000000000018, 1.0),
            (0.9350000000000002, 0.075, 1.0, 0.010000000000000009, 1.0),
            (0.924999, 0.075, 1.0, 0.0, 1.0),
            (0.9245000000000001, 0.075, 1.0, 0.9995, 0.0),
            (0.923, 0.075, 1.0, 0.998, 0.0),
            (0.915, 0.075, 1.0, 0.99, 0.0),
            (0.025001000000000023, 0.975, 1.0, 0.0, 1.0),
            (0.025100000000000025, 0.975, 1.0, 0.0, 1.0),
            (0.025500000000000026, 0.975, 1.0, 0.0, 1.0),
            (0.027000000000000024, 0.975, 1.0, 0.0020000000000000018, 1.0),
            (0.035000000000000024, 0.975, 1.0, 0.010000000000000009, 1.0),
            (0.02499900000000002, 0.975, 1.0, 0.0, 1.0),
            (0.02450000000000002, 0.975, 1.0, 0.9995, 0.0),
            (0.02300000000000002, 0.975, 1.0, 0.998, 0.0),
            (0.015000000000000022, 0.975, 1.0, 0.99, 0.0),
            (0.025001000000000356, 9.975, 1.0, 0.0, 10.0),
            (0.025100000000000355, 9.975, 1.0, 0.0, 10.0),
            (0.025500000000000352, 9.975, 1.0, 0.0, 10.0),
            (0.027000000000000357, 9.975, 1.0, 0.002000000000000668, 10.0),
            (0.03500000000000036, 9.975, 1.0, 0.009999999999999787, 10.0),
            (0.024999000000000354, 9.975, 1.0, 0.0, 10.0),
            (0.02450000000000036, 9.975, 1.0, 0.9994999999999994, 9.0),
            (0.023000000000000353, 9.975, 1.0, 0.9979999999999993, 9.0),
            (0.015000000000000355, 9.975, 1.0, 0.9900000000000002, 9.0),
            (0.025000999999977264, 999.975, 1.0, 0.0, 1000.0),
            (0.025099999999977262, 999.975, 1.0, 0.0, 1000.0),
            (0.02549999999997726, 999.975, 1.0, 0.0, 1000.0),
            (0.026999999999977264, 999.975, 1.0, 0.0019999999999527063, 1000.0),
            (0.034999999999977265, 999.975, 1.0, 0.009999999999990905, 1000.0),
            (0.02499899999997726, 999.975, 1.0, 0.0, 1000.0),
            (0.024499999999977266, 999.975, 1.0, 0.9995000000000118, 999.0),
            (0.02299999999997726, 999.975, 1.0, 0.9980000000000473, 999.0),
            (0.014999999999977262, 999.975, 1.0, 0.9900000000000091, 999.0),
            (0.0, 0.0005, 1.0, 0.0005, 0.0),
            (0.0005, 0.0005, 1.0, 0.001, 0.0),
            (0.0009, 0.0005, 1.0, 0.0014000000000000002, 0.0),
            // rem2-scrap: scrap, mining time 0.5
            (0.42500099999999996, 0.075, 0.5, 0.0, 1.0),
            (0.4250999999999999, 0.075, 0.5, 0.0, 1.0),
            (0.4255, 0.075, 0.5, 0.0, 1.0),
            (0.42699999999999994, 0.075, 0.5, 0.0020000000000000018, 1.0),
            (0.43499999999999994, 0.075, 0.5, 0.010000000000000009, 1.0),
            (0.424999, 0.075, 0.5, 0.0, 1.0),
            (0.4245, 0.075, 0.5, 0.4995, 0.0),
            (0.42299999999999993, 0.075, 0.5, 0.49800000000000005, 0.0),
            (0.4149999999999999, 0.075, 0.5, 0.49000000000000005, 0.0),
            (0.025001000000000023, 0.975, 0.5, 0.0, 2.0),
            (0.025100000000000025, 0.975, 0.5, 0.0, 2.0),
            (0.025500000000000026, 0.975, 0.5, 0.0, 2.0),
            (0.027000000000000024, 0.975, 0.5, 0.0040000000000000036, 2.0),
            (0.035000000000000024, 0.975, 0.5, 0.020000000000000018, 2.0),
            (0.02499900000000002, 0.975, 0.5, 0.0, 2.0),
            (0.02450000000000002, 0.975, 0.5, 0.4995000000000001, 1.0),
            (0.02300000000000002, 0.975, 0.5, 0.49800000000000005, 1.0),
            (0.015000000000000022, 0.975, 0.5, 0.49000000000000005, 1.0),
            (0.025001000000000356, 9.975, 0.5, 0.0, 20.0),
            (0.025100000000000355, 9.975, 0.5, 0.0, 20.0),
            (0.025500000000000352, 9.975, 0.5, 0.0010000000000012221, 20.0),
            (0.027000000000000357, 9.975, 0.5, 0.004000000000001336, 20.0),
            (0.03500000000000036, 9.975, 0.5, 0.019999999999999574, 20.0),
            (0.024999000000000354, 9.975, 0.5, 0.0, 21.0),
            (0.02450000000000036, 9.975, 0.5, 0.4989999999999988, 20.0),
            (0.023000000000000353, 9.975, 0.5, 0.49599999999999866, 20.0),
            (0.015000000000000355, 9.975, 0.5, 0.4800000000000004, 20.0),
            (0.025000999999977264, 999.975, 0.5, 0.0, 2000.0),
            (0.025099999999977262, 999.975, 0.5, 0.0, 2000.0),
            (0.02549999999997726, 999.975, 0.5, 0.0, 2000.0),
            (0.026999999999977264, 999.975, 0.5, 0.0039999999999054126, 2000.0),
            (0.034999999999977265, 999.975, 0.5, 0.01999999999998181, 2000.0),
            (0.02499899999997726, 999.975, 0.5, 0.0, 2001.0),
            (0.024499999999977266, 999.975, 0.5, 0.49900000000002365, 2000.0),
            (0.02299999999997726, 999.975, 0.5, 0.4960000000000946, 2000.0),
            (0.014999999999977262, 999.975, 0.5, 0.4800000000000182, 2000.0),
            (0.0, 0.0005, 0.5, 0.0005, 0.0),
            (0.0005, 0.0005, 0.5, 0.001, 0.0),
            (0.0009, 0.0005, 0.5, 0.0014000000000000002, 0.0),
            // rem2-tungsten: tungsten ore, mining time 5
            (4.925001, 0.075, 5.0, 0.0, 1.0),
            (4.9251, 0.075, 5.0, 0.0, 1.0),
            (4.9254999999999995, 0.075, 5.0, 0.0, 1.0),
            (4.927, 0.075, 5.0, 0.0019999999999997797, 1.0),
            (4.935, 0.075, 5.0, 0.009999999999999787, 1.0),
            (4.924999, 0.075, 5.0, 0.0, 1.0),
            (4.9245, 0.075, 5.0, 4.9995, 0.0),
            (4.923, 0.075, 5.0, 4.998, 0.0),
            (4.915, 0.075, 5.0, 4.99, 0.0),
            (4.0250010000000005, 0.975, 5.0, 0.0, 1.0),
            (4.0251, 0.975, 5.0, 0.0, 1.0),
            (4.0255, 0.975, 5.0, 0.0, 1.0),
            (4.027, 0.975, 5.0, 0.0019999999999997797, 1.0),
            (4.035, 0.975, 5.0, 0.009999999999999787, 1.0),
            (4.024999, 0.975, 5.0, 0.0, 1.0),
            (4.024500000000001, 0.975, 5.0, 4.9995, 0.0),
            (4.023000000000001, 0.975, 5.0, 4.998, 0.0),
            (4.015000000000001, 0.975, 5.0, 4.99, 0.0),
            (0.025001000000000356, 9.975, 5.0, 0.0, 2.0),
            (0.025100000000000355, 9.975, 5.0, 0.0, 2.0),
            (0.025500000000000352, 9.975, 5.0, 0.0, 2.0),
            (0.027000000000000357, 9.975, 5.0, 0.0, 2.0),
            (0.03500000000000036, 9.975, 5.0, 0.0019999999999997797, 2.0),
            (0.024999000000000354, 9.975, 5.0, 0.0, 2.0),
            (0.02450000000000036, 9.975, 5.0, 4.999499999999999, 1.0),
            (0.023000000000000353, 9.975, 5.0, 4.997999999999999, 1.0),
            (0.015000000000000355, 9.975, 5.0, 4.99, 1.0),
            (0.025000999999977264, 999.975, 5.0, 0.0, 200.0),
            (0.025099999999977262, 999.975, 5.0, 0.0, 200.0),
            (0.02549999999997726, 999.975, 5.0, 0.0, 200.0),
            (0.026999999999977264, 999.975, 5.0, 0.0, 200.0),
            (0.034999999999977265, 999.975, 5.0, 0.0020000000000095497, 200.0),
            (0.02499899999997726, 999.975, 5.0, 0.9999998000000119, 199.0),
            (0.024499999999977266, 999.975, 5.0, 0.9998999999999967, 199.0),
            (0.02299999999997726, 999.975, 5.0, 0.9996000000000151, 199.0),
            (0.014999999999977262, 999.975, 5.0, 0.9979999999999905, 199.0),
            (0.0, 0.0005, 5.0, 0.0005, 0.0),
            (0.0005, 0.0005, 5.0, 0.001, 0.0),
            (0.0009, 0.0005, 5.0, 0.0014000000000000002, 0.0),
            // rem3-base: iron ore, mining time 1
            (0.0, 0.0005, 1.0, 0.0005, 0.0),
            (0.0005, 0.0005, 1.0, 0.001, 0.0),
            (0.0009, 0.0005, 1.0, 0.0014000000000000002, 0.0),
            // rem3-tungsten: tungsten ore, mining time 5
            (0.0, 0.0005, 5.0, 0.0005, 0.0),
            (0.0005, 0.0005, 5.0, 0.001, 0.0),
            (0.0009, 0.0005, 5.0, 0.0014000000000000002, 0.0),
        ] {
            assert_eq!(move_bonus_bar(&mut bar, step, time), items);
            assert!((bar - expected).abs() < 0.5e-12);
        }
    }

    /// Mirrored from `mining.test.ts` 150-168: the bonus bar near a whole item
    #[test]
    fn ts_bonus_bar_drops_a_small_remainder_and_makes_the_item_just_short_of_one() {
        let tick = |bar: f64, step: f64, mining_time: f64| {
            let mut b = bar;
            let items = move_bonus_bar(&mut b, step, mining_time);
            (b, items)
        };
        assert_eq!(tick(0.9284999999999982, 0.07175, 1.0), (0.0, 1.0));
        assert_eq!(tick(0.02499997521158548, 999.9749999993644, 1.0), (0.0, 1000.0));
        assert_eq!(tick(0.8250000000000002, 0.175, 1.0), (0.0, 1.0));
        assert!((tick(0.9733333333333314, 0.028333333333333332, 1.0).0 - 0.0016666666666647).abs() < 5e-16);
        assert_eq!(tick(0.97, 0.028333333333333332, 1.0), (0.9983333333333333, 0.0));
        let mut bar = 0.0;
        for t in 1..=4 {
            bar = tick(bar, 0.0005, 1.0).0;
            assert!((bar - 0.0005 * t as f64).abs() < 5e-16);
        }
    }

    #[test]
    fn machine_without_fuel_shows_no_fuel_in_recordings() {
        assert_eq!(crate::states::FACTORIO_STATE_NAMES[crate::states::machine_game_state(NO_FUEL) as usize], "no_fuel");
    }

    /// The rule of `state/slot-inventory.ts` 32-40, values of its own: an item fills the slots filtered to it, then tops
    /// up unfiltered slots holding it, then empty unfiltered ones; a take empties the last slots first; a mixed pickup
    /// sees the item of the last slot
    #[test]
    fn slot_storage_fills_filtered_then_held_then_empty_slots_and_gives_from_the_last() {
        let cell = |filter: SlotFilter| SlotCell { filter, item: None, count: 0.0 };
        let (free, only) = (SlotFilter::Free, SlotFilter::Only);
        let mut chest = Container {
            kind: ContainerKind::Slots {
                slots: vec![cell(free), cell(only(0)), cell(free), cell(only(1))],
                stack_sizes: vec![50.0, 100.0],
                put_in: vec![],
                gives: vec![],
            },
            inventory: Inventory { records: vec![], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        assert_eq!(chest.accepts_item(0, 500.0), 150.0);
        chest.insert(0, 60.0);
        chest.insert(1, 30.0);
        let ContainerKind::Slots { slots, .. } = &chest.kind else { unreachable!() };
        let held: Vec<(Option<Item>, f64)> = slots.iter().map(|s| (s.item, s.count)).collect();
        assert_eq!(held, vec![(Some(0), 10.0), (Some(0), 50.0), (None, 0.0), (Some(1), 30.0)]);
        assert_eq!(chest.slot_items_last_first(), vec![1, 0, 0]);
        // the filtered slot of 0 is full; the unfiltered slot holding 0 tops up first, then the empty one
        assert_eq!(chest.accepts_item(0, 500.0), 90.0);
        chest.take(0, 55.0);
        let ContainerKind::Slots { slots, .. } = &chest.kind else { unreachable!() };
        let held: Vec<(Option<Item>, f64)> = slots.iter().map(|s| (s.item, s.count)).collect();
        assert_eq!(held, vec![(Some(0), 5.0), (None, 0.0), (None, 0.0), (Some(1), 30.0)]);
        assert_eq!((chest.inventory.get(0), chest.inventory.get(1)), (5.0, 30.0));
    }

    /// slot-storage.ts 43-51, 66-85 and 105-107, values of its own: a blocked slot takes nothing; the room without an
    /// item is the most room of the items put in (else those it gives); full for an item by that item's room; a hand
    /// is accepted by its held item, an empty one by any carried item with room; empty by the totals
    #[test]
    fn a_slot_chest_answers_by_item_and_a_blocked_slot_takes_nothing() {
        let cell = |filter: SlotFilter| SlotCell { filter, item: None, count: 0.0 };
        let mut chest = Container {
            kind: ContainerKind::Slots {
                slots: vec![cell(SlotFilter::Only(0)), cell(SlotFilter::Blocked), cell(SlotFilter::Only(1))],
                stack_sizes: vec![50.0, 100.0, 10.0],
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
        chest.insert(0, 50.0);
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

    // ---- mirrored from src/simulation/components/energy.test.ts ("BurnerEnergy") ----
    // a tick of work takes 1/120 MJ; a nutrient (item 3) is 2 MJ. The crafting's answers: a craft underway keeps the
    // machine working; with none underway and no ingredients it does not
    const PER_TICK: f64 = 1.0 / 120.0;
    const BUFFER_TICKS: f64 = 16.0 / 15.0;

    fn burner_machine(nutrients: f64) -> Machine {
        let mut m = electric_machine();
        m.fuel_inventory.add(3, nutrients);
        m.burner = Some(Burner {
            energy_remaining_mj: 0.0, energy_buffer_mj: 0.0, fuel_taken: 0.0, fuel_put_in: 0.0, fuel_item: 3, fuel_value_mj: 2.0,
            energy_per_tick: PER_TICK, buffer_ticks: BUFFER_TICKS, fuel_limit: 2.0,
        });
        m
    }

    fn keeps_working(m: &mut Machine, keeps: bool) {
        m.seconds = if keeps { 1.0 } else { 0.0 };
    }

    #[test]
    fn chest_latches_read_stored_fuel_and_ingredient_stock_separately() {
        let ore = 0;
        let coal = 3;
        let mut machines = [burner_machine(0.0)];
        let mut chests = [slot_chest(vec![(Some(ore), 3.0), (Some(coal), 1.0)])];
        let latch = |input, item| [
            Node::Latched { latched: false, base: 1, release: 2 },
            Node::ChestFeeds { container: 0, machine: 0, input, item, below: 2.0 },
            Node::ChestStops { container: 0, machine: 0, input, item, limit: 5.0 },
        ];
        let mut fuel = latch(ChestInput::Fuel, coal);
        let mut ingredient = latch(ChestInput::Ingredient, ore);
        let ask = |nodes: &mut [Node], machines: &[Machine], chests: &[Container]| node_ask(nodes, 0, machines, chests, 0, 0.0, None);

        machines[0].inventory.set(coal, 5.0);
        machines[0].fuel_inventory.set(ore, 5.0);
        machines[0].fuel_inventory.set(coal, 2.0);
        assert!(!ask(&mut fuel, &machines, &chests), "the start threshold is strict");
        machines[0].fuel_inventory.set(coal, 1.0);
        assert!(ask(&mut fuel, &machines, &chests));
        assert!(ask(&mut ingredient, &machines, &chests));
        machines[0].fuel_inventory.set(coal, 3.0);
        machines[0].fuel_inventory.set(ore, 0.0);
        machines[0].inventory.set(ore, 5.0);
        chests[0].take(coal, 1.0);
        assert!(ask(&mut fuel, &machines, &chests), "the source still has ore");
        assert!(!ask(&mut ingredient, &machines, &chests));
        machines[0].inventory.set(coal, 0.0);
        machines[0].fuel_inventory.set(coal, 5.0);
        assert!(!ask(&mut fuel, &machines, &chests), "the fuel slot reached its limit");
        machines[0].fuel_inventory.set(coal, 0.0);
        assert!(!ask(&mut fuel, &machines, &chests), "ore alone cannot start the coal latch");
        chests[0] = slot_chest(vec![(Some(coal), 1.0)]);
        assert!(ask(&mut fuel, &machines, &chests));
        chests[0].take(coal, 1.0);
        assert!(!ask(&mut fuel, &machines, &chests), "the entire source is empty");
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-12
    }

    #[test]
    fn ts_burner_pays_for_the_part_of_a_tick_its_buffer_holds() {
        let mut m = burner_machine(1.0);
        assert_eq!(m.powered_share_now(), 0.0);
        m.burner.as_mut().unwrap().energy_buffer_mj = PER_TICK / 15.0;
        assert!(close(m.powered_share_now(), 1.0 / 15.0));
        m.burner.as_mut().unwrap().energy_buffer_mj = PER_TICK * BUFFER_TICKS;
        assert_eq!(m.powered_share_now(), 1.0);
    }

    #[test]
    fn ts_burner_has_fuel_while_it_holds_energy_burns_an_item_or_has_one() {
        let mut m = burner_machine(0.0);
        assert!(!m.has_fuel());
        m.fuel_inventory.add(3, 1.0);
        assert!(m.has_fuel());
        m.fuel_inventory.remove(3, 1.0);
        m.burner.as_mut().unwrap().energy_remaining_mj = 0.5;
        assert!(m.has_fuel());
        m.burner.as_mut().unwrap().energy_remaining_mj = 0.0;
        m.burner.as_mut().unwrap().energy_buffer_mj = PER_TICK / 15.0;
        assert!(m.has_fuel());
    }

    #[test]
    fn ts_burner_with_no_energy_lights_an_item_and_works_from_the_next_tick() {
        let mut m = burner_machine(2.0);
        let mut s = no_scheduling();
        keeps_working(&mut m, true);
        m.spend(false, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert_eq!(m.fuel_inventory.get(3), 1.0);
        assert!(close(b.energy_buffer_mj, PER_TICK * BUFFER_TICKS) && close(b.energy_remaining_mj, 2.0 - PER_TICK * BUFFER_TICKS));
        assert_eq!((b.fuel_taken, m.powered_share_now()), (1.0, 1.0));
    }

    #[test]
    fn ts_burner_keeps_a_fifteenth_of_a_tick_when_it_stops_and_burns_nothing_for_it() {
        let mut m = burner_machine(1.0);
        let mut s = no_scheduling();
        keeps_working(&mut m, true);
        m.spend(false, &mut s);
        let remaining = m.burner.as_ref().unwrap().energy_remaining_mj;
        keeps_working(&mut m, false);
        m.spend(true, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert!(close(b.energy_buffer_mj, PER_TICK / 15.0));
        assert_eq!(b.energy_remaining_mj, remaining);
        assert!(close(m.powered_share_now(), 1.0 / 15.0));
        keeps_working(&mut m, true);
        m.spend(true, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert!(close(b.energy_buffer_mj, PER_TICK * BUFFER_TICKS) && close(b.energy_remaining_mj, remaining - PER_TICK * BUFFER_TICKS));
    }

    #[test]
    fn ts_burner_lights_the_next_item_within_a_tick_and_burns_what_is_left() {
        let mut m = burner_machine(1.0);
        let mut s = no_scheduling();
        keeps_working(&mut m, true);
        m.burner.as_mut().unwrap().energy_remaining_mj = PER_TICK / 3.0;
        m.spend(false, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert_eq!(m.fuel_inventory.get(3), 0.0);
        assert!(close(b.energy_buffer_mj, PER_TICK * BUFFER_TICKS) && close(b.energy_remaining_mj, 2.0 + PER_TICK / 3.0 - PER_TICK * BUFFER_TICKS));
        let mut m = burner_machine(0.0);
        keeps_working(&mut m, true);
        m.burner.as_mut().unwrap().energy_remaining_mj = PER_TICK / 3.0;
        m.spend(false, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert!(close(b.energy_buffer_mj, PER_TICK / 3.0) && close(b.energy_remaining_mj, 0.0));
    }

    #[test]
    fn ts_burner_is_out_of_fuel_unless_a_craft_underway_can_spend_what_is_left() {
        let mut m = burner_machine(0.0);
        assert!(m.out_of_fuel());
        m.burner.as_mut().unwrap().energy_buffer_mj = PER_TICK / 15.0;
        assert!(m.out_of_fuel());
        m.seconds = 1.0;
        assert!(!m.out_of_fuel());
        m.seconds = 0.0;
        m.burner.as_mut().unwrap().energy_buffer_mj = PER_TICK;
        assert!(!m.out_of_fuel());
        m.burner.as_mut().unwrap().energy_buffer_mj = 0.0;
        m.fuel_inventory.add(3, 1.0);
        assert!(!m.out_of_fuel());
        assert_eq!(m.status_rule(), ITEM_INGREDIENT_SHORTAGE);
        m.fuel_inventory.remove(3, 1.0);
        assert_eq!(m.status_rule(), NO_FUEL);
    }

    /// The rule of `ingress.test.ts` 120-137, with values of its own: a whole hand of an item that is both fuel and
    /// ingredient goes to the fuel slot while it is below its limit, else to the ingredients; fuel is never blocked by a
    /// full output; each hand put in as fuel counts one (`Ingress.fuel_put_in`)
    #[test]
    fn ts_ingress_routes_an_item_that_is_both_to_the_fuel_slot_while_below_its_limit() {
        let mut m = burner_machine(0.0);
        let mut s = no_scheduling();
        m.inputs.push(InputView { item: 3, limit: 30.0, self_kept: false });
        m.slots.push(Slot::FuelAndIngredient(2));
        m.slot_of.push((3, 2));
        assert!(!m.blocked_at(2) && !m.takes_nothing());
        m.insert_at(2, 3, 1.0, &mut s);
        assert_eq!((m.fuel_inventory.get(3), m.burner.as_ref().unwrap().fuel_put_in), (1.0, 1.0));
        m.insert_at(2, 3, 5.0, &mut s);
        assert_eq!((m.fuel_inventory.get(3), m.inventory.get(3)), (6.0, 0.0));
        m.insert_at(2, 3, 5.0, &mut s);
        assert_eq!((m.fuel_inventory.get(3), m.inventory.get(3), m.burner.as_ref().unwrap().fuel_put_in), (6.0, 5.0, 2.0));
        // a fuel-only slot: blocked only by the fuel slot's limit, whatever the output holds
        m.slots[2] = Slot::Fuel;
        m.inventory.add(2, 12.0);
        assert!(m.output_blocked() && m.blocked_at(2));
        m.fuel_inventory.remove(3, 5.0);
        assert!(!m.blocked_at(2) && !m.takes_nothing() && m.blocked_at(0));
    }

    /// After `src/simulation/components/crafting.test.ts`: a craft finishes in the tick the summed step reaches the
    /// recipe time, the rest going on to the next craft; the productivity bar is fed the part of a craft each step makes
    /// and pays at the start of the next tick or after a finished craft (`yield.test.ts`)
    #[test]
    fn crafts_carry_the_rest_of_the_step_and_the_bar_pays_after_a_finish() {
        let mut m = electric_machine();
        let mut s = no_scheduling();
        m.inventory.add(1, 40.0);
        m.inventory.add(0, 4.0);
        m.status = m.status_rule();
        assert_eq!(m.status, WORKING);
        let step = 90.372 / 60.0;
        let mut seconds = 0.0;
        let mut ticks = 0;
        while m.craft_count == 0 {
            m.run_tick(&mut s);
            ticks += 1;
            seconds += step;
        }
        assert_eq!(ticks, 7); // 6 steps make 9.0372 s, the 7th passes 10
        assert!(seconds >= 10.0);
        assert_eq!(m.crafts_started, 2); // the rest of the 7th step started the second craft
        assert!(m.seconds > 0.0);
        // 0.45186 of a bar a tick: full bars paid at the top of ticks 4 and 6 (never on the tick they fill); the third
        // reaches 1 within the epsilon with the craft's last part and is paid by the finish, before the craft's product
        assert_eq!(m.products_finished, 4);
        assert_eq!(m.inventory.get(2), 4.0);
        assert_eq!(m.total_crafted, 4.0);
    }

    /// iron gear wheels: 2 plates a craft, 0.5 s (items 0 plate, 1 gear); the bar fed productivity / 100 a craft
    fn gear_machine(crafting_speed: f64, productivity: f64) -> Machine {
        let mut m = electric_machine();
        m.inventory = Inventory { records: vec![(0, 0.0), (1, 0.0)], constant: false, writes: 0 };
        m.recipe_seconds = 0.5;
        m.crafting_speed = crafting_speed;
        m.craft_needs = vec![CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }];
        m.craft_takes = m.craft_needs.clone();
        m.output_item = 1;
        m.bonus_per_craft = productivity / 100.0;
        m.inputs = vec![InputView { item: 0, limit: 4.0, self_kept: false }];
        m.output_views = vec![(1, 6.0)];
        m.slots = vec![Slot::Ingredient(0)];
        m.slot_of = vec![(0, 0)];
        m
    }

    // ---- mirrored from src/simulation/components/crafting.test.ts, "Crafting: a working tick" ----

    #[test]
    fn ts_starts_a_craft_only_with_every_ingredient_it_takes() {
        let mut m = gear_machine(1.0, 0.0);
        let mut s = no_scheduling();
        m.inventory.add(0, 1.0);
        m.crafting_tick(&mut s);
        assert_eq!((m.crafts_started, m.seconds / m.recipe_seconds), (0, 0.0));
        m.inventory.add(0, 1.0);
        m.crafting_tick(&mut s);
        assert_eq!(m.crafts_started, 1);
        assert_eq!(m.inventory.get(0), 0.0);
        assert!((m.seconds / m.recipe_seconds - 1.0 / 30.0).abs() < 5e-13);
    }

    #[test]
    fn ts_finishes_a_craft_into_the_output_and_counts_it() {
        let mut m = gear_machine(30.0, 0.0);
        let mut s = no_scheduling();
        m.inventory.add(0, 4.0);
        m.crafting_tick(&mut s);
        m.crafting_tick(&mut s);
        assert_eq!((m.crafts_started, m.craft_count, m.total_crafted), (2, 2, 2.0));
        assert_eq!(m.inventory.get(1), 2.0);
        assert_eq!(m.results_placed, 0.0);
    }

    #[test]
    fn ts_finishes_more_than_one_craft_a_tick_starting_the_next_with_the_rest() {
        let mut m = gear_machine(75.0, 20.0);
        let mut s = no_scheduling();
        m.inventory.add(0, 10.0);
        m.crafting_tick(&mut s);
        assert_eq!((m.crafts_started, m.craft_count), (3, 2));
        assert!((m.seconds / m.recipe_seconds - 0.5).abs() < 5e-13);
        assert_eq!(m.inventory.get(0), 4.0);
        assert_eq!(m.inventory.get(1), 2.0);
        assert!((m.bonus_progress - 2.5 * 0.2).abs() < 5e-13);
    }

    #[test]
    fn ts_stops_early_when_the_ingredients_run_out() {
        let mut m = gear_machine(75.0, 20.0);
        let mut s = no_scheduling();
        m.inventory.add(0, 4.0);
        m.crafting_tick(&mut s);
        assert_eq!((m.crafts_started, m.craft_count, m.seconds / m.recipe_seconds), (2, 2, 0.0));
        assert_eq!(m.inventory.get(1), 2.0);
        assert!((m.bonus_progress - 2.0 * 0.2).abs() < 5e-13);
    }

    // ---- mirrored from src/simulation/components/yield.test.ts, "Yield: the productivity bar" (iron gear wheels) ----

    #[test]
    fn ts_pays_a_full_bar_at_the_next_release_or_after_a_finished_craft() {
        let mut m = gear_machine(1.0, 50.0);
        let mut s = no_scheduling();
        m.advance_bonus(1.0);
        m.finish_craft(&mut s);
        assert_eq!(m.bonus_progress, 0.5);
        assert_eq!(m.inventory.get(1), 1.0);
        assert_eq!(m.products_finished, 1);
        m.advance_bonus(1.0);
        assert_eq!(m.bonus_progress, 1.0);
        assert_eq!(m.products_finished, 1);
        m.finish_craft(&mut s);
        assert_eq!(m.bonus_progress, 0.0);
        assert_eq!(m.inventory.get(1), 3.0);
        assert_eq!(m.products_finished, 3);
        assert_eq!(m.total_crafted, 3.0);
        m.advance_bonus(1.0);
        m.advance_bonus(1.0);
        assert_eq!(m.products_finished, 3);
        m.release(&mut s);
        assert_eq!(m.products_finished, 4);
        assert_eq!(m.inventory.get(1), 4.0);
    }

    #[test]
    fn ts_pays_several_full_bars_at_once() {
        let mut m = gear_machine(1.0, 450.0);
        m.output_views = vec![(1, 100.0)];
        let mut s = no_scheduling();
        m.advance_bonus(1.0);
        assert!((m.bonus_progress - 4.5).abs() < 5e-13);
        m.release(&mut s);
        assert_eq!(m.products_finished, 4);
        assert_eq!(m.inventory.get(1), 4.0);
        assert!((m.bonus_progress - 0.5).abs() < 5e-13);
    }

    #[test]
    fn ts_leaves_the_bar_alone_with_no_productivity() {
        let mut m = gear_machine(1.0, 0.0);
        m.advance_bonus(1.0);
        assert_eq!(m.bonus_progress, 0.0);
    }

    // ---- mirrored from yield.test.ts: held products, results by chance, by-products, a placer's waiting stack ----

    /// "holds a craft's products that do not fit, and puts them in once there is room" (plastic bars: 2 a craft, stack 100)
    #[test]
    fn ts_holds_a_crafts_products_that_do_not_fit() {
        let mut m = gear_machine(1.0, 0.0);
        m.output_amount = 2.0;
        m.output_views = vec![(1, 200.0)];
        let mut s = no_scheduling();
        m.inventory.add(1, 99.0);
        m.finish_craft(&mut s);
        assert_eq!(m.pending_output, 2.0);
        assert!(m.holds_products() && !m.room_for_next_craft());
        assert_eq!(m.products_finished, 1);
        m.inventory.remove(1, 10.0);
        m.release(&mut s);
        assert_eq!((m.pending_output, m.inventory.get(1), m.total_crafted), (0.0, 91.0, 2.0));
        assert_eq!(m.results_placed, 0.0); // counted only where it places its results itself
    }

    /// uranium processing: items 0 uranium ore, 1 uranium-238 (main, 0.993 by chance), 2 uranium-235 (0.007)
    fn uranium_machine() -> Machine {
        let mut m = gear_machine(1.0, 0.0);
        m.inventory = Inventory { records: vec![(0, 0.0), (1, 0.0), (2, 0.0)], constant: false, writes: 0 };
        m.output_by_chance = Some(0.993);
        m.results = vec![(1, 100.0), (2, 100.0)];
        m.by_products = vec![ByProduct { item: 2, max_stack_size: 100.0, amount_per_craft: 0.007, carry_slot: 1 }];
        m.carry = vec![-1.0, -1.0];
        m
    }

    /// "makes a result by chance at its expected amount, carrying the fraction to the next craft"
    #[test]
    fn ts_a_result_by_chance_carries_its_fraction() {
        let mut m = uranium_machine();
        let mut s = no_scheduling();
        m.finish_craft(&mut s);
        assert_eq!((m.pending_output, m.inventory.get(1), m.inventory.get(2)), (0.0, 0.0, 0.0));
        m.finish_craft(&mut s);
        assert_eq!(m.inventory.get(1), 1.0);
        let (mut main, mut by) = (0.0f64, 0.0f64);
        for _ in 0..2 {
            main += 0.993;
            main = js_max(0.0, main - (main + 1e-9).floor());
            by += 0.007;
        }
        assert_eq!(m.carry, vec![main, js_max(0.0, by - (by + 1e-9).floor())]);
    }

    /// "names a by-product that has filled its stack": the next craft has no room
    #[test]
    fn ts_a_full_by_product_stops_the_next_craft() {
        let mut m = uranium_machine();
        m.inventory.add(2, 100.0);
        assert!(!m.output_full_code_is_none() && !m.room_for_next_craft());
    }

    /// "names the result a stack of which waits in a placer's output": a recycler holds no products, a stack stops it
    #[test]
    fn ts_a_stack_waiting_in_a_placers_output_stops_it() {
        let mut m = gear_machine(1.0, 0.0);
        m.inventory = Inventory { records: vec![(0, 0.0), (1, 0.0), (2, 0.0)], constant: false, writes: 0 };
        m.places_results = true;
        m.results = vec![(1, 200.0), (2, 200.0)];
        m.by_products = vec![ByProduct { item: 2, max_stack_size: 200.0, amount_per_craft: 0.5, carry_slot: 1 }];
        m.carry = vec![-1.0, -1.0];
        assert!(m.output_full_code_is_none());
        m.inventory.add(2, 200.0);
        assert!(!m.holds_products() && !m.output_full_code_is_none() && !m.room_for_next_craft());
    }

    /// yield.test.ts, "keeps the eggs up to the stack of 100 and loses the rest, holding nothing"
    #[test]
    fn ts_a_recipe_of_no_ingredient_loses_what_does_not_fit() {
        let mut m = gear_machine(1.0, 0.0);
        m.discards_overflow = true;
        m.output_amount = 5.0;
        m.output_stack_size = 100.0;
        m.inventory.add(1, 98.0);
        let mut s = no_scheduling();
        m.finish_craft(&mut s);
        assert_eq!((m.inventory.get(1), m.pending_output, m.total_crafted), (100.0, 0.0, 5.0));
    }

    // ---- mirrored from container-storage.test.ts and placement.test.ts ----

    fn buffer_chest(capacity: f64) -> Container {
        Container { kind: ContainerKind::Single { item: 0, capacity }, inventory: Inventory { records: vec![(0, 0.0)], constant: false, writes: 0 }, withheld: vec![], refused: vec![] }
    }

    /// "accepts from a hand or a placer as much of what is held as it has room for, and nothing once full"
    #[test]
    fn ts_a_buffer_chest_accepts_what_it_has_room_for() {
        let mut chest = buffer_chest(100.0);
        assert_eq!(chest.accepts(12.0), 12.0);
        chest.insert(0, 95.0);
        assert_eq!(chest.accepts(12.0), 5.0);
        chest.insert(0, 5.0);
        assert_eq!(chest.accepts(12.0), 0.0);
        assert!(chest.is_full());
        chest.take(0, 100.0);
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
                *stack_sizes = vec![100.0, 100.0, 100.0, 50.0];
                for i in [0, 3] { slots[i].filter = SlotFilter::Only(COPPER); }
            }
            chest
        };
        let read = |chest: &Container| {
            let ContainerKind::Slots { slots, .. } = &chest.kind else { unreachable!() };
            slots.iter().map(|s| (s.item, s.count)).collect::<Vec<_>>()
        };
        let empty = (None, 0.0);
        let copper = |n| (Some(COPPER), n);
        let wood = (Some(WOOD), 100.0);
        let mut chest = trunk(vec![empty, empty, copper(50.0), copper(30.0), wood, empty]);
        chest.insert(COPPER, 100.0);
        assert_eq!(read(&chest), [copper(100.0), empty, copper(50.0), copper(30.0), wood, empty]);
        chest.insert(COPPER, 120.0);
        assert_eq!(read(&chest), [copper(100.0), empty, copper(100.0), copper(100.0), wood, empty]);
        chest.insert(COPPER, 150.0);
        assert_eq!(read(&chest), [copper(100.0), copper(100.0), copper(100.0), copper(100.0), wood, copper(50.0)]);
        assert_eq!(chest.current_quantity(COPPER), 450.0);

        let mut chest = trunk(vec![empty; 6]);
        assert_eq!(chest.space_for(IRON), 400.0);
        assert_eq!(chest.space_for(COPPER), 600.0);
        assert_eq!(chest.accepts_item(IRON, 401.0), 400.0);
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| chest.insert(IRON, 401.0))).is_err());
        chest.insert(IRON, 250.0);
        chest.insert(COAL, 50.0);
        assert_eq!(read(&chest), [empty, (Some(IRON), 100.0), (Some(IRON), 100.0), empty, (Some(IRON), 50.0), (Some(COAL), 50.0)]);
        assert_eq!((chest.space_for(COPPER), chest.space_for(IRON), chest.space_for(COAL)), (200.0, 50.0, 0.0));

        let gear = 2;
        let mut contents = vec![empty; 10];
        for (i, item, n) in [(0, IRON, 40.0), (1, COPPER, 100.0), (4, gear, 30.0), (8, IRON, 100.0)] {
            contents[i] = (Some(item), n);
        }
        let mut chest = slot_chest(contents);
        assert_eq!(chest.slot_items_last_first()[0], IRON);
        for _ in 0..6 { chest.take(IRON, 16.0); }
        assert_eq!(read(&chest)[8], (Some(IRON), 4.0));
        chest.take(IRON, 16.0);
        assert_eq!(read(&chest)[0], (Some(IRON), 28.0));
        assert_eq!(read(&chest)[8], empty);
        assert_eq!(chest.slot_items_last_first()[0], gear);
        assert!(chest.slot_items_last_first().contains(&IRON));
        assert!(!chest.slot_items_last_first().contains(&3));
    }

    fn slot_chest(slots: Vec<(Option<Item>, f64)>) -> Container {
        let mut chest = Container {
            kind: ContainerKind::Slots {
                slots: slots.iter().map(|&(item, count)| SlotCell { filter: SlotFilter::Free, item, count }).collect(),
                stack_sizes: vec![50.0, 50.0],
                put_in: vec![],
                gives: vec![],
            },
            inventory: Inventory { records: vec![], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        for (item, count) in slots {
            if let Some(item) = item {
                chest.inventory.add(item, count);
            }
        }
        chest
    }

    /// A machine places into a slot chest as far as its slots have room for the item (`SlotStorage.accepts`,
    /// slot-storage.ts 66-68): the room of the item, not of the chest
    #[test]
    fn places_into_a_slot_chest_by_the_room_of_its_slots() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(1, 70.0);
        source.results = vec![(1, 50.0)];
        source.target = Some(Target::Container { container: 0 });
        let mut world = world_of(vec![source], vec![slot_chest(vec![(Some(1), 30.0), (None, 0.0)])]);
        world.place(0);
        assert_eq!((world.machines[0].inventory.get(1), world.containers[0].inventory.get(1), world.machines[0].results_placed), (0.0, 100.0, 70.0));
        world.machines[0].inventory.add(1, 5.0);
        world.place(0);
        assert_eq!((world.machines[0].inventory.get(1), world.machines[0].results_placed), (5.0, 70.0));
    }

    #[test]
    fn repeat_key_relations_keep_numeric_order_and_control_projections() {
        use std::hash::{DefaultHasher, Hash, Hasher};

        let relation = |mut a: World, mut b: World, fill: bool, equal: bool| {
            let mut left = Default::default();
            let mut right = Default::default();
            crate::keys::key_into(&mut a, fill, &mut left).unwrap();
            crate::keys::key_into(&mut b, fill, &mut right).unwrap();
            assert_eq!(left == right, equal);
            if equal {
                let (mut x, mut y) = (DefaultHasher::new(), DefaultHasher::new());
                left.hash(&mut x);
                right.hash(&mut y);
                assert_eq!(x.finish(), y.finish());
            }
        };
        let sample = |pending, bar, inventory, self_inventory| {
            let mut m = gear_machine(1.0, 0.0);
            m.pending_output = pending;
            m.bonus_progress = bar;
            m.inventory.records = inventory;
            m.self_inventory.records = self_inventory;
            world_of(vec![m], vec![])
        };
        let plain = |x| sample(x, 0.0, vec![], vec![]);
        relation(plain(-0.0), plain(0.0), true, true);
        relation(plain(f64::NAN), plain(f64::from_bits(0x7ff8_0000_0000_0031)), false, true);
        relation(plain(f64::NAN), plain(f64::INFINITY), false, false);
        relation(plain(f64::NEG_INFINITY), plain(f64::INFINITY), false, false);
        let quantity = |x| sample(0.0, 0.0, vec![(0, x)], vec![]);
        relation(quantity(f64::NEG_INFINITY), quantity(f64::NAN), false, true);
        relation(quantity(f64::INFINITY), quantity(f64::NEG_INFINITY), true, true);
        let bar = |x| sample(0.0, x, vec![], vec![]);
        relation(bar(0.0), bar(0.49e-9), false, true);
        relation(bar(0.0), bar(0.51e-9), false, false);
        let items = vec![(0, 0.0), (1, 9.0)];
        let reversed = vec![(1, 9.0), (0, 0.0)];
        let inventory = |v| sample(0.0, 0.0, v, vec![]);
        relation(inventory(items.clone()), inventory(reversed.clone()), false, true);
        relation(inventory(items.clone()), inventory(vec![(1, 9.0)]), false, false);
        let self_inventory = |v| sample(0.0, 0.0, vec![], v);
        relation(self_inventory(items), self_inventory(reversed), false, false);
        let controlled = |latched, span| {
            let mut world = belt_machine("iron-gear-wheel", 16);
            world.inserters[0].control.kind = ControlKind::Planned(vec![
                Node::All(vec![1, 4]), Node::Latched { latched, base: 2, release: 3 },
                Node::Fixed(true), Node::Fixed(false),
                Node::SpanBudget { items: 1.0, span_ticks: 1.0, slack: 0.0, span: Some(span), allowed: 0.0, start: 0 },
            ]);
            world
        };
        relation(controlled(false, 4.0), controlled(true, 244.0), true, true);
        relation(controlled(false, 4.0), controlled(true, 4.0), false, false);
        relation(controlled(false, 4.0), controlled(false, 244.0), false, false);
    }

    /// The key splits states the totals do not: two slot layouts of the same 60 items (slotKey), two carries of a
    /// machine otherwise alike; the same layout and carry give the same key
    #[test]
    fn the_key_holds_the_slot_layout_and_the_carry() {
        let key = |world: &mut World| {
            let mut out = Default::default();
            crate::keys::key_into(world, false, &mut out).unwrap();
            out
        };
        let mut a = world_of(vec![], vec![slot_chest(vec![(Some(0), 50.0), (Some(0), 10.0), (None, 0.0)])]);
        let mut b = world_of(vec![], vec![slot_chest(vec![(Some(0), 10.0), (Some(0), 50.0), (None, 0.0)])]);
        let mut c = world_of(vec![], vec![slot_chest(vec![(Some(0), 50.0), (Some(0), 10.0), (None, 0.0)])]);
        assert_eq!(a.containers[0].inventory.get(0), b.containers[0].inventory.get(0));
        assert_ne!(key(&mut a), key(&mut b));
        assert_eq!(key(&mut a), key(&mut c));
        let carrying = |carry: f64| {
            let mut m = gear_machine(1.0, 0.0);
            m.carry = vec![carry];
            world_of(vec![m], vec![])
        };
        assert_ne!(key(&mut carrying(0.25)), key(&mut carrying(0.5)));
        assert_eq!(key(&mut carrying(0.25)), key(&mut carrying(0.25)));
    }

    /// A rocket silo's key, as the TypeScript gives it: no slot and one emptied slot key alike (`slotKey` "" both, the totals `[["lithium",0]]`
    /// both); two emptied slots key apart from one ("|")
    #[test]
    fn a_silo_keys_no_slot_as_one_empty_slot() {
        let key = |world: &mut World| {
            let mut out = Default::default();
            crate::keys::key_into(world, false, &mut out).unwrap();
            out
        };
        let silo = || Container {
            kind: ContainerKind::Weight(crate::silo::WeightSlots {
                slots: vec![],
                stack_sizes: vec![50.0, 100.0],
                weights: vec![Some(2500.0 * 65536.0), Some(1000.0 * 65536.0)],
                lift: 1_000_000.0 * 65536.0,
                used: 0.0,
                put_in: vec![0, 1],
                gives: vec![0, 1],
                slot_cap: 0,
            }),
            inventory: Inventory { records: vec![(0, 0.0), (1, 0.0)], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        let mut new = world_of(vec![], vec![silo()]);
        let mut one_empty = world_of(vec![], vec![silo()]);
        one_empty.containers[0].insert(0, 10.0);
        one_empty.containers[0].take(0, 10.0);
        let mut two_empty = world_of(vec![], vec![silo()]);
        two_empty.containers[0].insert(1, 10.0);
        two_empty.containers[0].insert(0, 10.0);
        two_empty.containers[0].take(0, 10.0);
        two_empty.containers[0].take(1, 10.0);
        let ContainerKind::Weight(w) = &two_empty.containers[0].kind else { unreachable!() };
        assert_eq!(w.slots.len(), 2);
        assert_eq!(key(&mut new), key(&mut one_empty));
        assert_ne!(key(&mut one_empty), key(&mut two_empty));
    }

    fn world_of(machines: Vec<Machine>, containers: Vec<Container>) -> World {
        World {
            tick: 0, items: vec![], containers, machines, inserters: vec![], world_inserter_order: vec![], drills: vec![],
            sched: no_scheduling(), belts: Belts::default(), disturb: vec![], leads: None, transfers: None, states: None, copies_record: None,
            drops_record: None,
        timetable: None,
            wakes: WakeTable::default(),
        }
    }

    /// "places what waits at its source as far as the target accepts it, and counts what it placed": into a machine up to
    /// the stop; at the stop nothing more goes in
    #[test]
    fn ts_places_into_a_machine_up_to_the_stop() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(1, 30.0);
        source.target = Some(Target::Machine { machine: 1, inputs: vec![Some((InvKind::Inventory, 64.0))] });
        source.results = vec![(1, 200.0)];
        let mut target = gear_machine(1.0, 0.0);
        target.inventory.add(1, 52.0);
        let mut world = world_of(vec![source, target], vec![]);
        world.place(0);
        assert_eq!((world.machines[0].inventory.get(1), world.machines[1].inventory.get(1), world.machines[0].results_placed), (18.0, 64.0, 12.0));
        world.place(0);
        assert_eq!((world.machines[0].inventory.get(1), world.machines[0].results_placed), (18.0, 12.0));
    }

    /// "places into a container through its drop port, each result in its order, as far as it has room"; "places nothing
    /// without a target"
    #[test]
    fn ts_places_into_a_container_as_far_as_it_has_room() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(0, 7.0);
        source.results = vec![(0, 200.0), (1, 200.0)];
        source.target = Some(Target::Container { container: 0 });
        let mut world = world_of(vec![source], vec![buffer_chest(5.0)]);
        world.place(0);
        assert_eq!((world.machines[0].inventory.get(0), world.containers[0].inventory.get(0), world.machines[0].results_placed), (2.0, 5.0, 5.0));
        world.machines[0].target = None;
        world.place(0);
        assert_eq!(world.machines[0].inventory.get(0), 2.0);
    }

    #[test]
    fn the_output_block_stops_the_inserters_not_the_craft() {
        let mut m = electric_machine();
        m.inventory.add(2, 12.0);
        assert!(m.output_blocked());
        assert!(m.blocked_at(0) && m.blocked_at(1) && m.takes_nothing());
        m.inventory.add(1, 40.0);
        m.inventory.add(0, 4.0);
        assert_eq!(m.status_rule(), WORKING);
    }
}
