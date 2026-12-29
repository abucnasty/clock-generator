use super::{Inventory, Item, Target};
use crate::execution::repeat_certificate::ThresholdSides;
use crate::fluid::timeline::EventKind;
use crate::scheduling::Scheduling;
use crate::states::Reason;

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MachineStatus {
    Working = 0,
    ItemIngredientShortage = 1,
    FullOutput = 2,
    NoFuel = 3,
}

pub const WORKING: u8 = MachineStatus::Working as u8;
pub const ITEM_INGREDIENT_SHORTAGE: u8 = MachineStatus::ItemIngredientShortage as u8;
pub const FULL_OUTPUT: u8 = MachineStatus::FullOutput as u8;
pub const NO_FUEL: u8 = MachineStatus::NoFuel as u8;

/// Lets fractions of an item carried from craft to craft add up to a whole one despite rounding
const CARRY_EPSILON: f64 = 1e-9;

/// A bonus pays from this many seconds of recipe time below a full bar. A craft itself has no such tolerance.
const BONUS_TOLERANCE_SECONDS: f64 = 1e-6;

/// A bar short of full by less than this, in crafts, is a full one after rounding: its payout leaves 0, so that rounding
/// does not add up from payout to payout and a repeated state can be bit-equal
const BONUS_ROUNDING: f64 = 1e-9;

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
    /// Where the inventory keeps the item's record (`Inventory::get_near`)
    pub near: usize,
}

/// A by-product (yield.ts ByProduct): its item, stack, the amount a payout asks room for, expected amount a craft, amount
/// a full bonus bar and carry slot
#[derive(Debug, Clone, Copy)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct ByProduct {
    pub item: Item,
    pub max_stack_size: f64,
    /// What the recipe gives of it at most, whatever its chance
    pub full_amount: f64,
    pub amount_per_craft: f64,
    /// What a full bonus bar gives of it; 0 where its bonus is in `amount_per_craft`
    pub amount_per_bonus: f64,
    pub carry_slot: usize,
    /// Where the inventory keeps the item's record (`Inventory::get_near`)
    pub near: usize,
}

/// A product that keeps ingredients out from `blocked_at` of it in the output
#[derive(Debug, Clone, Copy)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct OutputView {
    pub item: Item,
    pub blocked_at: f64,
    /// Where the inventory keeps the item's record (`Inventory::get_near`)
    pub near: usize,
}

#[derive(Debug, Clone, Copy)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct FluidByproduct {
    pub normal: f64,
    pub bonus: f64,
    pub produced: f64,
}

/// An item the machine takes from a hand (ingress.ts SlotKind with its ingredient view): only as an ingredient, as fuel
/// while the fuel slot is below its limit and as an ingredient after, or only as fuel
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Slot {
    Ingredient(usize),
    FuelAndIngredient(usize),
    Fuel,
}

/// A burner's energy (components/burner-energy.ts) and its fuel slot (the fuel branches of components/ingress.ts). The
/// energies are in joules, as the game holds them, so that its sums and differences round as the game's do, and are
/// compared without a tolerance: the few 1e-9 J that rounding leaves still finish a craft
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Burner {
    pub energy_remaining_j: f64,
    pub energy_buffer_j: f64,
    /// Fuel items taken from the slot, a running total
    pub fuel_taken: f64,
    /// Ingress.fuel_put_in: hands' drops into the fuel slot, a running total
    pub fuel_put_in: f64,
    pub fuel_item: Item,
    pub fuel_value_j: f64,
    pub energy_per_tick: f64,
    /// fuel-slot.ts ENERGY_BUFFER_TICKS, 16 / 15 as the TypeScript's double
    pub buffer_ticks: f64,
    /// The fuel slot's automated insertion limit
    pub fuel_limit: f64,
}

/// An electric crafting machine: its state (state/machine-state.ts) with Crafting, Yield, Ingress, Wakes and
/// Placement (components/crafting.ts, yield.ts, ingress.ts, machine-wakes.ts, placement.ts)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Machine {
    /// How near the bonus bar came to paying in this bin; None where no repeat proof watches (`ThresholdMargins::start`)
    pub(crate) bonus_margin: Option<ThresholdSides>,
    pub inventory: Inventory,
    pub fuel_inventory: Inventory,
    pub self_inventory: Inventory,
    // Crafting
    pub seconds: f64,
    pub craft_count: i64,
    /// Those of `craft_count` whose products a preparation emptied out (`empty_all_but`)
    pub crafts_emptied: i64,
    pub crafts_started: i64,
    pub total_crafted: f64,
    pub status: MachineStatus,
    pub recipe_seconds: f64,
    pub crafting_speed: f64,
    /// ElectricEnergy.poweredShare (a burner's is worked out from its buffer)
    pub powered_share: f64,
    /// The burner's energy and fuel slot; None for an electric machine
    pub burner: Option<Burner>,
    pub craft_needs: Vec<CraftNeed>,
    pub craft_takes: Vec<CraftNeed>,
    // Yield
    /// A finished craft whose products have not come out: until every product has room its bar stays full and it is not
    /// counted. What it gives is worked out when it comes out
    pub craft_held: bool,
    /// The held craft's full amount of the main product, else 0. The records, the repeat key and the marks of a visit read
    /// it. The rules ask `craft_held`, since this is 0 too for a held craft of a recipe that gives none. There the full bar
    /// tells the key of the craft, and the count tells the marks when it comes out
    pub pending_output: f64,
    pub products_finished: i64,
    pub bonus_progress: f64,
    pub carry: Vec<f64>,
    /// A fluid product pays into the production counter directly.
    pub output_item: Option<Item>,
    /// Where `inventory` keeps the main product's record (`Inventory::get_near`)
    pub output_near: usize,
    pub output_amount: f64,
    pub output_stack_size: f64,
    pub amount_per_bonus: f64,
    pub bonus_per_craft: f64,
    pub ingredients_blocked_at: f64,
    /// What a craft yields of the main product on average where it comes by chance (its fraction carried in slot 0)
    pub output_by_chance: Option<f64>,
    /// A machine that places its results itself (a recycler)
    pub places_results: bool,
    /// A recipe of no ingredient: what does not fit under the stack size is lost
    pub discards_overflow: bool,
    /// Every result, the main product first: its item and its stack
    pub results: Vec<(Item, f64)>,
    pub by_products: Vec<ByProduct>,
    pub fluid_byproduct: Option<FluidByproduct>,
    /// Fluid required per start and the stock available on this machine's visit.
    pub(crate) casting_input: Option<(f64, f64)>,
    // Ingress
    pub inputs: Vec<InputView>,
    pub output_views: Vec<OutputView>,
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
    pub fn fluid_produced(&self) -> Option<f64> {
        self.fluid_byproduct.map(|fluid| fluid.produced)
            .or_else(|| self.output_item.is_none().then_some(self.total_crafted))
    }

    pub(super) fn acts_when_block_lifts(&self) -> bool {
        self.output_blocked_after_last_tick && self.finished_craft_in_last_tick
    }

    pub(crate) fn inv(&self, kind: InvKind) -> &Inventory {
        match kind {
            InvKind::Inventory => &self.inventory,
            InvKind::SelfIngredients => &self.self_inventory,
        }
    }

    pub(super) fn inv_mut(&mut self, kind: InvKind) -> &mut Inventory {
        match kind {
            InvKind::Inventory => &mut self.inventory,
            InvKind::SelfIngredients => &mut self.self_inventory,
        }
    }

    // ---- MachineNotifications ----
    fn notify_inputs(&self, sched: &mut Scheduling) {
        for &channel in &self.input_subscribers {
            sched.notify_input(channel);
        }
    }

    pub(crate) fn notify_outputs(&self, sched: &mut Scheduling) {
        for &channel in &self.output_subscribers {
            sched.notify_output(channel);
        }
    }

    // ---- Ingress ----
    pub fn slot_of(&self, item: Item) -> isize {
        self.slot_of.iter().find(|(i, _)| *i == item).map(|(_, s)| *s as isize).unwrap_or(-1)
    }

    #[inline]
    fn input_quantity(&self, input: usize) -> f64 {
        let view = &self.inputs[input];
        if view.self_kept {
            self.self_inventory.get_near(view.item, view.near)
        } else {
            self.inventory.get_near(view.item, view.near)
        }
    }

    /// Ingress.fuelIsBelowLimit: false for a machine that burns nothing
    fn fuel_is_below_limit(&self) -> bool {
        self.burner.as_ref().is_some_and(|b| self.fuel_inventory.get(b.fuel_item) < b.fuel_limit)
    }

    /// Ingress.blockedAt (the memo by mutation generations left out: it gives what asking again gives)
    #[inline]
    pub fn blocked_at(&self, slot: isize) -> bool {
        if slot < 0 {
            return true;
        }
        let input = match self.slots[slot as usize] {
            Slot::Fuel => return !self.fuel_is_below_limit(),
            Slot::FuelAndIngredient(_) if self.fuel_is_below_limit() => return false,
            Slot::FuelAndIngredient(input) | Slot::Ingredient(input) => input,
        };
        self.input_quantity(input) >= self.inputs[input].limit || self.output_blocked()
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

    #[inline]
    pub fn output_blocked(&self) -> bool {
        self.output_views.iter().any(|view| self.inventory.get_near(view.item, view.near) >= view.blocked_at)
    }

    /// Whether the preparation takes the output for full: by the status, but for a machine that loses what does not fit,
    /// which never stops for its output, by a whole stack of its product
    pub fn output_is_full(&self) -> bool {
        if self.discards_overflow {
            return self.output_item.is_some_and(|item| self.inventory.get(item) >= self.output_stack_size);
        }
        self.status == MachineStatus::FullOutput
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
        self.inventory.remove_near(item, amount, self.output_near);
        if amount > 0.0 {
            self.notify_inputs(sched); // outputRemoved tells the input subscribers
        }
    }

    // ---- Yield ----
    #[inline]
    fn has_output_space_for(&self, amount: f64) -> bool {
        // a machine that discards never waits for room
        if self.discards_overflow {
            return true;
        }
        // an amount above the stack asks for an empty output: a rocket silo recycles into 250 steel
        self.output_item.is_none_or(|item| {
            self.inventory.get_near(item, self.output_near) + amount.min(self.output_stack_size) <= self.output_stack_size
        })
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

    /// Room for the by-product's full amount, also where a craft gives none of it. An amount above the stack asks for an
    /// empty output, or the craft would wait for ever
    fn by_product_has_space(&self, b: &ByProduct) -> bool {
        let next = (self.carried(b.carry_slot) + b.amount_per_craft + CARRY_EPSILON).floor();
        let asked = b.full_amount.max(next).min(b.max_stack_size);
        self.inventory.get_near(b.item, b.near) + asked <= b.max_stack_size
    }

    /// Room for a payout, a craft's or the bonus bar's: every product at its full amount
    #[inline]
    fn has_space_for_payout(&self) -> bool {
        self.has_output_space_for(self.output_amount)
            && (self.by_products.is_empty() || self.by_products_have_space())
    }

    /// Out of line: few machines have by-products, and every craft of the others passes the callers
    #[inline(never)]
    fn by_products_have_space(&self) -> bool {
        self.by_products.iter().all(|b| self.by_product_has_space(b))
    }

    /// Whole items of the main product where it comes by chance, the fraction carried on
    fn whole_of_main_product(&mut self, expected: f64) -> f64 {
        let total = self.carried(0) + expected;
        let whole = (total + CARRY_EPSILON).floor();
        self.carry[0] = libm::fmaximum(0.0, total - whole);
        whole
    }

    /// Crafting.countPlacedInOutput -> Placement.countPlacedInOwnOutput
    fn count_placed_in_output(&mut self, amount: f64) {
        if self.counts_own_output {
            self.results_placed += amount;
        }
    }

    /// Yield.addByProducts: each at its expected amount, the fractions carried until they add up to a whole item
    fn add_by_products(&mut self, amount_of: fn(&ByProduct) -> f64, sched: &mut Scheduling) {
        for k in 0..self.by_products.len() {
            let ByProduct { item, carry_slot, .. } = self.by_products[k];
            let amount = amount_of(&self.by_products[k]);
            if amount == 0.0 {
                continue;
            }
            let total = self.carried(carry_slot) + amount;
            let whole = (total + CARRY_EPSILON).floor();
            if whole > 0.0 {
                self.inventory.add(item, whole);
                self.notify_outputs(sched);
                self.count_placed_in_output(whole);
            }
            self.carry[carry_slot] = libm::fmaximum(0.0, total - whole);
        }
    }

    #[inline]
    pub fn holds_products(&self) -> bool {
        self.craft_held && !self.has_space_for_payout()
    }

    /// The crafts done, a held one too: what a plan reads after the machines filled up
    pub fn crafts_done(&self) -> i64 {
        self.craft_count - self.crafts_emptied + i64::from(self.craft_held)
    }

    /// Takes every product but `kept` out of the machine, as no inserter does: a plan may not count on these crafts
    pub(crate) fn empty_all_but(&mut self, kept: Item, sched: &mut Scheduling) {
        for (item, _) in self.results.clone().into_iter().filter(|&(item, _)| item != kept) {
            self.take_output(item, self.inventory.get(item), sched);
        }
        self.crafts_emptied = self.craft_count;
    }

    /// Without the held craft and its full bar, for a start that names what the machine holds
    pub fn drop_held_craft(&mut self) {
        if self.craft_held {
            self.craft_held = false;
            self.pending_output = 0.0;
            self.seconds = 0.0;
        }
    }

    #[inline]
    pub fn bar_waits(&self) -> bool {
        self.bonus_ready() && !self.has_space_for_payout()
    }

    /// How far the bonus bar is past the point it pays from, in seconds of recipe time
    #[inline]
    fn bonus_past_payout(&self) -> f64 {
        self.bonus_progress * self.recipe_seconds + BONUS_TOLERANCE_SECONDS - self.recipe_seconds
    }

    fn bonus_ready(&self) -> bool {
        self.bonus_past_payout() >= 0.0
    }

    /// `bonus_ready`, its distance to the threshold noted. `release` and `lean_step` ask here: between them they ask at
    /// every value the bar has in a visit, so every other ask would note a distance already noted
    fn bonus_ready_noted(&mut self) -> bool {
        let past = self.bonus_past_payout();
        let ready = past >= 0.0;
        if let Some(margin) = &mut self.bonus_margin {
            margin.note(past / self.recipe_seconds, ready);
        }
        ready
    }

    /// A craft starts whatever the output holds: one without room waits when it is finished
    fn room_for_next_craft(&self) -> bool {
        !self.holds_products()
    }

    /// Yield.outputFullCode() === NONE, its asks in its order
    fn output_full_code_is_none(&self) -> bool {
        if self.holds_products() {
            return false;
        }
        self.has_space_for_payout() && !self.output_blocked()
    }

    fn add_output(&mut self, amount: f64, sched: &mut Scheduling) {
        self.total_crafted += amount; // Crafting.countCrafted
        let Some(item) = self.output_item else { return };
        let kept = if self.discards_overflow {
            libm::fminimum(amount, libm::fmaximum(0.0, self.output_stack_size - self.inventory.get(item)))
        } else {
            amount
        };
        if kept > 0.0 {
            self.inventory.add_near(item, kept, self.output_near);
            self.notify_outputs(sched);
        }
        self.count_placed_in_output(amount);
    }

    /// Every product of the held craft into the output once all have room, by-products last. Only then the craft counts and
    /// its bar goes back to 0 (recorded in the game for a craft that waits)
    fn pay_held_craft(&mut self, sched: &mut Scheduling) {
        if !(self.craft_held && self.has_space_for_payout()) {
            return;
        }
        self.craft_held = false;
        self.pending_output = 0.0;
        self.seconds = 0.0;
        self.craft_count += 1;
        self.products_finished += 1;
        if let Some(fluid) = &mut self.fluid_byproduct {
            fluid.produced += fluid.normal;
        }
        if let Some(timeline) = sched.fluid_timeline.as_mut() {
            timeline.craft(EventKind::OrdinaryPayout);
        }
        let amount = match self.output_by_chance {
            None => self.output_amount,
            Some(expected) => self.whole_of_main_product(expected),
        };
        self.add_output(amount, sched);
        self.add_by_products(|b| b.amount_per_craft, sched);
    }

    #[inline]
    pub fn release(&mut self, sched: &mut Scheduling) {
        // No payout: avoid entering the product loop when there is nothing held.
        // The margin still has to see every bar test.
        if !self.bonus_ready_noted() {
            if self.craft_held {
                self.pay_held_craft(sched);
            }
            return;
        }
        self.release_ready_bar(sched);
    }

    fn release_ready_bar(&mut self, sched: &mut Scheduling) {
        while self.has_space_for_payout() {
            if let Some(fluid) = &mut self.fluid_byproduct {
                fluid.produced += fluid.bonus;
            }
            let bonus = match self.output_by_chance {
                None => self.amount_per_bonus,
                Some(_) => self.whole_of_main_product(self.amount_per_bonus),
            };
            // the bar pays before a held craft
            self.add_output(bonus, sched);
            self.add_by_products(|b| b.amount_per_bonus, sched);
            self.products_finished += 1;
            if let Some(timeline) = sched.fluid_timeline.as_mut() {
                timeline.craft(EventKind::BonusPayout);
            }
            let rest = self.bonus_progress - 1.0;
            // below 0 where the bar paid early: what it lacked is owed
            self.bonus_progress = if rest < 0.0 && rest > -BONUS_ROUNDING { 0.0 } else { rest };
            self.pay_held_craft(sched);
            if !self.bonus_ready_noted() {
                return;
            }
        }
        self.pay_held_craft(sched);
    }

    /// Whether `release` would write nothing: no full bar has room for its product and nothing held back fits. Once true,
    /// more output or less room keeps it so; only a take, or progress of the bar, ends it
    fn nothing_to_release(&self) -> bool {
        (!self.bonus_ready() || self.bar_waits()) && (!self.craft_held || self.holds_products())
    }

    fn finish_craft(&mut self, sched: &mut Scheduling) {
        self.release(sched);
        debug_assert!(!self.craft_held);
        self.craft_held = true;
        self.pending_output = self.output_amount;
        // the bars were released above and this craft only takes room, so no bar can pay here
        self.pay_held_craft(sched);
        debug_assert!(self.nothing_to_release());
    }

    fn advance_bonus(&mut self, craft_progress: f64) {
        if self.bonus_per_craft <= 0.0 {
            return;
        }
        self.bonus_progress += craft_progress * self.bonus_per_craft;
        if let Some(margin) = &mut self.bonus_margin {
            margin.note_add(self.bonus_progress);
        }
    }

    // ---- Crafting ----
    fn lacks_casting_fluid(&self) -> bool {
        self.casting_input.is_some_and(|(amount, stock)| stock + 1e-9 < amount)
    }

    fn can_start_craft(&self) -> bool {
        !self.lacks_casting_fluid() && self.can_start_with_fluid()
    }

    fn can_start_with_fluid(&self) -> bool {
        for (k, need) in self.craft_needs.iter().enumerate() {
            let near = self.inputs.get(k).map_or(0, |view| view.near);
            if self.inv(need.inventory).get_near(need.item, near) < need.required {
                return false;
            }
        }
        self.room_for_next_craft()
    }

    #[inline]
    fn keeps_working(&self) -> bool {
        !self.holds_products() && (self.seconds > 0.0 || self.can_start_craft())
    }

    fn consume(&mut self, sched: &mut Scheduling) {
        self.crafts_started += 1;
        if let Some((amount, stock)) = &mut self.casting_input {
            *stock = (*stock - *amount).max(0.0);
        }
        if let Some(timeline) = sched.fluid_timeline.as_mut() {
            timeline.craft(EventKind::Start);
        }
        for k in 0..self.craft_takes.len() {
            let CraftNeed { inventory, item, required } = self.craft_takes[k];
            let near = self.inputs.get(k).map_or(0, |view| view.near);
            self.inv_mut(inventory).remove_near(item, required, near);
        }
        self.notify_inputs(sched); // ingredientsConsumed
    }

    // ---- Energy: ElectricEnergy (burner None) or BurnerEnergy ----

    /// Energy in the burning item plus the items waiting in the fuel slot, in joules
    fn fuel_energy(&self, b: &Burner) -> f64 {
        b.energy_remaining_j + self.fuel_inventory.get(b.fuel_item) * b.fuel_value_j
    }

    fn powered_share_now(&self) -> f64 {
        match &self.burner {
            None => self.powered_share,
            Some(b) => libm::fminimum(1.0, b.energy_buffer_j / b.energy_per_tick),
        }
    }

    fn has_fuel(&self) -> bool {
        match &self.burner {
            None => true,
            Some(b) => b.energy_buffer_j + self.fuel_energy(b) > 0.0,
        }
    }

    fn out_of_fuel(&self) -> bool {
        let Some(b) = &self.burner else { return false };
        if self.fuel_energy(b) > 0.0 {
            return false;
        }
        let buffer = b.energy_buffer_j;
        // a held craft has its bar full but no work under way; no recording has one without fuel
        if self.seconds > 0.0 && !self.craft_held && buffer > 0.0 {
            return false;
        }
        // between two crafts, a buffer one rounding short of a whole tick is out of fuel: this follows the game, which
        // compares without a tolerance, but no recording has that case
        buffer < b.energy_per_tick
    }

    /// BurnerEnergy.spend: a tick of work drawn from the buffer, topped up from the fuel while the machine keeps working
    fn spend(&mut self, worked: bool, sched: &mut Scheduling) {
        let Some(b) = &self.burner else { return };
        let energy_per_tick = b.energy_per_tick;
        let mut buffer = b.energy_buffer_j;
        if worked {
            buffer -= libm::fminimum(buffer, energy_per_tick);
        }
        if self.keeps_working() {
            let wanted = self.burner.as_ref().unwrap().buffer_ticks * energy_per_tick - buffer;
            buffer += self.burn_fuel(wanted, sched);
        }
        self.burner.as_mut().unwrap().energy_buffer_j = buffer;
    }

    /// Up to `energy` joules from the burning item, the next one lit as soon as it runs out: also where it runs out with
    /// the last of `energy`
    fn burn_fuel(&mut self, energy: f64, sched: &mut Scheduling) -> f64 {
        if !(energy > 0.0) {
            return 0.0;
        }
        let mut required = energy;
        let mut burned = 0.0;
        self.light_next_item_if_spent(sched);
        while required > 0.0 {
            let b = self.burner.as_mut().unwrap();
            if !(b.energy_remaining_j > 0.0) {
                break; // the fuel slot is empty
            }
            let spent = libm::fminimum(required, b.energy_remaining_j);
            b.energy_remaining_j -= spent;
            required -= spent;
            burned += spent;
            self.light_next_item_if_spent(sched);
        }
        burned
    }

    fn light_next_item_if_spent(&mut self, sched: &mut Scheduling) {
        let b = self.burner.as_mut().unwrap();
        if b.energy_remaining_j > 0.0 || !(self.fuel_inventory.get(b.fuel_item) > 0.0) {
            return;
        }
        b.energy_remaining_j = b.fuel_value_j;
        b.fuel_taken += 1.0;
        self.fuel_inventory.remove(b.fuel_item, 1.0);
        self.notify_inputs(sched); // on_fuel_taken -> MachineNotifications.fuelTaken
    }

    /// Crafting.statusRule: out of fuel first, then working while a craft can go on
    #[inline]
    pub fn status_rule(&self) -> MachineStatus {
        if self.out_of_fuel() {
            return MachineStatus::NoFuel;
        }
        if self.keeps_working() && !self.bar_waits() && self.has_fuel() {
            return MachineStatus::Working;
        }
        if !self.output_full_code_is_none() {
            MachineStatus::FullOutput
        } else {
            MachineStatus::ItemIngredientShortage
        }
    }

    /// Crafting.tick, called with nothing left to release: `status_change` releases before the status rule
    fn crafting_tick(&mut self, sched: &mut Scheduling, mut ready: bool) {
        debug_assert!(self.nothing_to_release());
        let recipe_seconds = self.recipe_seconds;
        let mut step = (self.crafting_speed * self.powered_share_now()) / 60.0;
        let mut worked = false;
        // A fresh Working decision just checked the bar, held products and
        // fuel, and the ingredients when starting a craft. A second craft
        // in the same tick must ask again after the preceding payout.
        while step > 0.0 {
            if !ready && (self.holds_products() || self.bar_waits()) {
                break;
            }
            let mut seconds = self.seconds;
            if seconds <= 0.0 {
                if !ready && (!self.can_start_craft() || !self.has_fuel()) {
                    self.record_casting_shortage(sched);
                    break;
                }
                self.consume(sched);
                seconds = 0.0;
            }
            ready = false;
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
            if self.craft_held {
                break; // held: its bar stays full
            }
            step -= rest;
        }
        self.spend(worked, sched); // ElectricEnergy.spend does nothing
    }

    /// A working machine's visit where a craft goes on through the tick, written without the asks that cannot change it;
    /// false, with nothing written, where any test fails (the whole visit runs then). The caller holds that both places
    /// place nothing. Then, with a craft under way, nothing held back, the bar under its product, a burner with its
    /// burning item above empty and its buffer not below 0, a step above 0 that does not end the craft, and a burner's
    /// top-up of `wanted` less than its burning item has left (or none): the status rule keeps WORKING (not out of
    /// fuel, has fuel, keeps working, the bar does not wait) whatever the inventories hold, `crafting_tick` adds the step
    /// to the craft and the bar and `spend` draws a tick and tops the buffer up from the burning item without lighting
    /// another, and the Wakes run as in any visit. The same expressions in the same order as those calls, so the same bits.
    pub fn lean_step(&mut self) -> bool {
        if !(self.seconds > 0.0) || self.craft_held || self.bonus_ready_noted() {
            return false;
        }
        if let Some(b) = &self.burner {
            if !(b.energy_remaining_j > 0.0) || !(b.energy_buffer_j >= 0.0) {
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
        // `spend(true)`: where the burning item holds more than `wanted`, one pass of the loop of `burn_fuel(wanted)` burns
        // it all from that item and lights no other; an item that holds just `wanted` runs out, and the whole visit lights
        // the next
        let energy = match &self.burner {
            None => None,
            Some(b) => {
                let energy_per_tick = b.energy_per_tick;
                let mut buffer = b.energy_buffer_j;
                buffer -= libm::fminimum(buffer, energy_per_tick);
                let wanted = b.buffer_ticks * energy_per_tick - buffer;
                let mut remaining = b.energy_remaining_j;
                let mut burned = 0.0;
                if wanted > 0.0 {
                    if !(wanted < remaining) {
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
            b.energy_buffer_j = buffer;
            b.energy_remaining_j = remaining;
        }
        self.wakes_end_of_tick();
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
        self.step_after_rule(sched);
    }

    /// Held products to the output, then the status rule, the status written: the status it gives
    pub fn status_change(&mut self, sched: &mut Scheduling) -> MachineStatus {
        self.release(sched); // putHeldProductsInOutput -> Yield.putHeldInOutput -> release
        let to = self.status_rule();
        if to != self.status {
            self.status = to;
        }
        to
    }

    /// Immediately after status_change, with no intervening machine writes.
    pub(super) fn step_after_rule(&mut self, sched: &mut Scheduling) {
        if self.status == MachineStatus::Working {
            debug_assert_eq!(self.status_rule(), MachineStatus::Working);
            self.crafting_tick(sched, true);
        } else {
            self.status_step(sched);
        }
    }

    /// The status's step, including its own checks when called on its own.
    pub fn status_step(&mut self, sched: &mut Scheduling) {
        if self.status == MachineStatus::Working {
            self.crafting_tick(sched, false);
        } else if self.status == MachineStatus::ItemIngredientShortage && self.seconds <= 0.0 {
            self.record_casting_shortage(sched);
        }
    }

    /// Detect a whole tick spent waiting for fluid between crafts.
    pub(super) fn casting_waits_this_tick(&self) -> bool {
        self.seconds <= 0.0 && self.would_start_with_casting_fluid()
    }

    fn would_start_with_casting_fluid(&self) -> bool {
        self.lacks_casting_fluid() && !self.holds_products() && !self.bar_waits()
            && self.has_fuel() && self.powered_share_now() > 0.0 && self.can_start_with_fluid()
    }

    fn record_casting_shortage(&self, sched: &mut Scheduling) {
        if self.would_start_with_casting_fluid() {
            if let Some(timeline) = sched.fluid_timeline.as_mut() {
                timeline.caster_waited_for_fluid();
            }
        }
    }

    /// `Crafting.reasonOf` (crafting.ts 142-158) of a change from `from` to `to`, read off the machine as the status
    /// rule left it; `target` its result target (is a machine, World index)
    pub fn reason_of(&self, from: MachineStatus, to: MachineStatus, target: Option<(bool, usize)>) -> Reason {
        match to {
            MachineStatus::NoFuel => Reason::NoFuelToBurn,
            MachineStatus::Working if from == MachineStatus::FullOutput => Reason::HasInputsAndRoom,
            MachineStatus::Working if from == MachineStatus::NoFuel => Reason::FuelArrivedWithInputs,
            MachineStatus::Working => Reason::HasInputs,
            // Yield.outputFullText(outputFullCode()): its asks in its order
            MachineStatus::FullOutput => {
                if self.places_results {
                    let full = self.output_views.iter().find(|v| self.inventory.get_near(v.item, v.near) >= v.blocked_at);
                    return Reason::ResultStackWaits { item: full.expect("a result without room").item, target };
                }
                let full_by_product = self.by_products.iter().find(|b| !self.by_product_has_space(b));
                let main = self.output_item.expect("a blocked item output");
                if self.holds_products() {
                    return match full_by_product {
                        Some(b) if self.has_output_space_for(self.output_amount) => Reason::HoldsProducts { item: b.item, stack: b.max_stack_size },
                        _ => Reason::HoldsProducts { item: main, stack: self.output_stack_size },
                    };
                }
                if !self.has_output_space_for(self.output_amount) {
                    return Reason::NoRoomForCraft { amount: self.output_amount, item: main, stack: self.output_stack_size };
                }
                if full_by_product.is_some() {
                    return Reason::ByProductFull;
                }
                let view = self.output_views.iter().find(|v| self.inventory.get_near(v.item, v.near) >= v.blocked_at).expect("a product at its output block");
                Reason::AtOutputBlock { item: view.item, quantity: self.inventory.get(view.item), blocked_at: view.blocked_at }
            }
            MachineStatus::ItemIngredientShortage if from == MachineStatus::FullOutput => {
                let item = self.output_item.expect("a previously blocked item output");
                Reason::OutputUnderBlock { item, quantity: self.inventory.get(item), blocked_at: self.ingredients_blocked_at }
            }
            MachineStatus::ItemIngredientShortage if from == MachineStatus::NoFuel => Reason::FuelArrivedWithoutInputs,
            MachineStatus::ItemIngredientShortage => Reason::NotEnoughInputs,
        }
    }

    /// A machine's tick without a result target (placing does nothing then)
    pub fn run_tick(&mut self, sched: &mut Scheduling) {
        assert!(self.target.is_none(), "a machine with a result target ticks in its world");
        self.work(sched);
        self.wakes_end_of_tick();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::tests::{
        belt_machine, burner_machine, electric_machine, gear_machine, keeps_working, no_scheduling,
        BUFFER_TICKS, PER_TICK,
    };

    #[test]
    fn a_machine_takes_nothing_only_at_every_input_limit_or_at_its_output_block() {
        for recipe in ["iron-gear-wheel", "electronic-circuit"] {
            let mut w = belt_machine(recipe, 16);
            let machine = &mut w.machines[0];
            assert!(!machine.takes_nothing());
            let iron = machine.inputs.iter().find(|v| w.items[v.item].name == "iron-plate").unwrap();
            machine.inventory.set(iron.item, iron.limit);
            if recipe == "electronic-circuit" {
                assert!(!machine.takes_nothing());
                let cable = machine.inputs.iter().find(|v| w.items[v.item].name == "copper-cable").unwrap();
                machine.inventory.set(cable.item, cable.limit);
            }
            assert!(machine.takes_nothing());
            for input in &machine.inputs { machine.inventory.set(input.item, 0.0); }
            machine.inventory.set(machine.output_item.unwrap(), machine.ingredients_blocked_at);
            assert!(machine.takes_nothing());
        }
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

    #[test]
    fn machine_without_fuel_shows_no_fuel_in_recordings() {
        assert_eq!(crate::states::FACTORIO_STATE_NAMES[crate::states::machine_game_state(MachineStatus::NoFuel as u8) as usize], "no_fuel");
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-12 * b.abs().max(1.0)
    }

    #[test]
    fn ts_burner_pays_for_the_part_of_a_tick_its_buffer_holds() {
        let mut m = burner_machine(1.0);
        assert_eq!(m.powered_share_now(), 0.0);
        m.burner.as_mut().unwrap().energy_buffer_j = PER_TICK / 15.0;
        assert!(close(m.powered_share_now(), 1.0 / 15.0));
        m.burner.as_mut().unwrap().energy_buffer_j = PER_TICK * BUFFER_TICKS;
        assert_eq!(m.powered_share_now(), 1.0);
    }

    #[test]
    fn ts_burner_has_fuel_while_it_holds_energy_burns_an_item_or_has_one() {
        let mut m = burner_machine(0.0);
        assert!(!m.has_fuel());
        m.fuel_inventory.add(3, 1.0);
        assert!(m.has_fuel());
        m.fuel_inventory.remove(3, 1.0);
        m.burner.as_mut().unwrap().energy_remaining_j = 5e5;
        assert!(m.has_fuel());
        m.burner.as_mut().unwrap().energy_remaining_j = 0.0;
        m.burner.as_mut().unwrap().energy_buffer_j = PER_TICK / 15.0;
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
        assert!(close(b.energy_buffer_j, PER_TICK * BUFFER_TICKS) && close(b.energy_remaining_j, 2e6 - PER_TICK * BUFFER_TICKS));
        assert_eq!((b.fuel_taken, m.powered_share_now()), (1.0, 1.0));
    }

    #[test]
    fn ts_burner_keeps_a_fifteenth_of_a_tick_when_it_stops_and_burns_nothing_for_it() {
        let mut m = burner_machine(1.0);
        let mut s = no_scheduling();
        keeps_working(&mut m, true);
        m.spend(false, &mut s);
        let remaining = m.burner.as_ref().unwrap().energy_remaining_j;
        keeps_working(&mut m, false);
        m.spend(true, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert!(close(b.energy_buffer_j, PER_TICK / 15.0));
        assert_eq!(b.energy_remaining_j, remaining);
        assert!(close(m.powered_share_now(), 1.0 / 15.0));
        keeps_working(&mut m, true);
        m.spend(true, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert!(close(b.energy_buffer_j, PER_TICK * BUFFER_TICKS) && close(b.energy_remaining_j, remaining - PER_TICK * BUFFER_TICKS));
    }

    #[test]
    fn ts_burner_lights_the_next_item_within_a_tick_and_burns_what_is_left() {
        let mut m = burner_machine(1.0);
        let mut s = no_scheduling();
        keeps_working(&mut m, true);
        m.burner.as_mut().unwrap().energy_remaining_j = PER_TICK / 3.0;
        m.spend(false, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert_eq!(m.fuel_inventory.get(3), 0.0);
        assert!(close(b.energy_buffer_j, PER_TICK * BUFFER_TICKS) && close(b.energy_remaining_j, 2e6 + PER_TICK / 3.0 - PER_TICK * BUFFER_TICKS));
        let mut m = burner_machine(0.0);
        keeps_working(&mut m, true);
        m.burner.as_mut().unwrap().energy_remaining_j = PER_TICK / 3.0;
        m.spend(false, &mut s);
        let b = m.burner.as_ref().unwrap();
        assert!(close(b.energy_buffer_j, PER_TICK / 3.0) && close(b.energy_remaining_j, 0.0));
    }

    /// An item that holds just what the buffer lacks runs out as the buffer gets full
    #[test]
    fn a_burner_lights_the_next_item_as_the_last_one_fills_its_buffer() {
        for (slot, taken, remaining) in [(2.0, 1.0, 2e6), (0.0, 0.0, 0.0)] {
            let mut m = burner_machine(slot);
            let mut s = no_scheduling();
            m.status = MachineStatus::Working;
            m.seconds = 1.0;
            m.crafting_speed = 1.0;
            let b = m.burner.as_mut().unwrap();
            b.energy_buffer_j = PER_TICK;
            b.energy_remaining_j = PER_TICK * BUFFER_TICKS;
            let mut short = m.clone();
            if !short.lean_step() {
                short.run_tick(&mut s);
            }
            m.run_tick(&mut s);
            assert_eq!(format!("{short:?}"), format!("{m:?}"));
            let b = m.burner.as_ref().unwrap();
            assert_eq!((b.energy_buffer_j, b.energy_remaining_j), (PER_TICK * BUFFER_TICKS, remaining));
            assert_eq!((b.fuel_taken, m.fuel_inventory.get(3)), (taken, slot - taken));
        }
    }

    #[test]
    fn ts_burner_is_out_of_fuel_unless_a_craft_underway_can_spend_what_is_left() {
        let mut m = burner_machine(0.0);
        assert!(m.out_of_fuel());
        m.burner.as_mut().unwrap().energy_buffer_j = PER_TICK / 15.0;
        assert!(m.out_of_fuel());
        m.seconds = 1.0;
        assert!(!m.out_of_fuel());
        m.seconds = 0.0;
        m.burner.as_mut().unwrap().energy_buffer_j = PER_TICK;
        assert!(!m.out_of_fuel());
        m.burner.as_mut().unwrap().energy_buffer_j = 0.0;
        m.fuel_inventory.add(3, 1.0);
        assert!(!m.out_of_fuel());
        assert_eq!(m.status_rule(), MachineStatus::ItemIngredientShortage);
        m.fuel_inventory.remove(3, 1.0);
        assert_eq!(m.status_rule(), MachineStatus::NoFuel);
    }

    /// The rule of `ingress.test.ts` 120-137, with values of its own: a whole hand of an item that is both fuel and
    /// ingredient goes to the fuel slot while it is below its limit, else to the ingredients; fuel is never blocked by a
    /// full output; each hand put in as fuel counts one (`Ingress.fuel_put_in`)
    #[test]
    fn ts_ingress_routes_an_item_that_is_both_to_the_fuel_slot_while_below_its_limit() {
        let mut m = burner_machine(0.0);
        let mut s = no_scheduling();
        m.inputs.push(InputView { item: 3, limit: 30.0, self_kept: false, near: 0 });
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
        assert_eq!(m.status, MachineStatus::Working);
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

    /// A gear machine that burns fuel, with nothing left to burn but the `buffer` it holds, in joules
    fn gear_machine_on_its_last_energy(speed: f64, buffer: f64) -> Machine {
        let mut m = gear_machine(speed, 20.0);
        let fuelled = burner_machine(0.0);
        (m.burner, m.fuel_inventory) = (fuelled.burner, fuelled.fuel_inventory);
        m.burner.as_mut().unwrap().energy_buffer_j = buffer;
        m
    }

    /// What 240 ticks of a biochamber's work leave of a nutrient by rounding, as recorded, in joules
    const REST: f64 = 6.692062015645206e-9;

    #[test]
    fn a_working_decision_is_good_for_the_first_craft_only() {
        for (speed, energy) in [1.0, 30.0, 75.0].into_iter().flat_map(|speed| {
            [None, Some(0.0), Some(REST), Some(PER_TICK.next_down()), Some(PER_TICK), Some(PER_TICK + REST)].map(|energy| (speed, energy))
        }) {
            // from a craft's start, and from a rounding before its end
            for (plates, seconds) in [0.0, 2.0, 4.0, 10.0].into_iter().flat_map(|plates| [(plates, 0.0), (plates, 0.5_f64.next_down())]) {
                let mut fast = energy.map_or_else(|| gear_machine(speed, 20.0), |buffer| gear_machine_on_its_last_energy(speed, buffer));
                fast.inventory.add(0, plates);
                fast.seconds = seconds;
                let mut checked = fast.clone();
                for _ in 0..65 {
                    fast.work(&mut no_scheduling());
                    checked.status_change(&mut no_scheduling());
                    checked.status_step(&mut no_scheduling());
                    let state = |m: &Machine| (
                        m.status, m.crafts_started, m.craft_count, m.products_finished, m.total_crafted.to_bits(),
                        m.inventory.get(0).to_bits(), m.inventory.get(1).to_bits(), m.seconds.to_bits(), m.bonus_progress.to_bits(),
                        m.burner.as_ref().map(|b| b.energy_buffer_j.to_bits()),
                    );
                    assert_eq!(state(&fast), state(&checked));
                }
            }
        }
    }

    /// The game finishes a craft with the few 1e-9 J that rounding leaves, and starts the next one with the rest of them.
    /// A machine that holds exactly nothing waits for fuel, as the recorded furnaces do
    #[test]
    fn what_rounding_leaves_of_the_fuel_finishes_a_craft_and_nothing_does_not() {
        for (buffer, status, finished, started) in [(REST, MachineStatus::Working, 1, 1), (0.0, MachineStatus::NoFuel, 0, 0)] {
            let mut m = gear_machine_on_its_last_energy(30.0, buffer);
            m.inventory.add(0, 10.0);
            m.seconds = m.recipe_seconds.next_down();
            m.run_tick(&mut no_scheduling());
            assert_eq!((m.status, m.craft_count, m.crafts_started), (status, finished, started), "{buffer} J");
            m.run_tick(&mut no_scheduling());
            assert_eq!((m.status, m.craft_count, m.crafts_started), (MachineStatus::NoFuel, finished, started), "{buffer} J");
        }
    }

    // ---- mirrored from src/simulation/components/crafting.test.ts, "Crafting: a working tick" ----

    #[test]
    fn ts_starts_a_craft_only_with_every_ingredient_it_takes() {
        let mut m = gear_machine(1.0, 0.0);
        let mut s = no_scheduling();
        m.inventory.add(0, 1.0);
        m.crafting_tick(&mut s, false);
        assert_eq!((m.crafts_started, m.seconds / m.recipe_seconds), (0, 0.0));
        m.inventory.add(0, 1.0);
        m.crafting_tick(&mut s, false);
        assert_eq!(m.crafts_started, 1);
        assert_eq!(m.inventory.get(0), 0.0);
        assert!((m.seconds / m.recipe_seconds - 1.0 / 30.0).abs() < 5e-13);
    }

    #[test]
    fn ts_finishes_a_craft_into_the_output_and_counts_it() {
        let mut m = gear_machine(30.0, 0.0);
        let mut s = no_scheduling();
        m.inventory.add(0, 4.0);
        m.crafting_tick(&mut s, false);
        m.crafting_tick(&mut s, false);
        assert_eq!((m.crafts_started, m.craft_count, m.total_crafted), (2, 2, 2.0));
        assert_eq!(m.inventory.get(1), 2.0);
        assert_eq!(m.results_placed, 0.0);
    }

    #[test]
    fn ts_finishes_more_than_one_craft_a_tick_starting_the_next_with_the_rest() {
        let mut m = gear_machine(75.0, 20.0);
        let mut s = no_scheduling();
        m.inventory.add(0, 10.0);
        m.crafting_tick(&mut s, false);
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
        m.crafting_tick(&mut s, false);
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
        m.output_views = vec![OutputView { item: 1, blocked_at: 100.0, near: 0 }];
        let mut s = no_scheduling();
        m.advance_bonus(1.0);
        assert!((m.bonus_progress - 4.5).abs() < 5e-13);
        m.release(&mut s);
        assert_eq!(m.products_finished, 4);
        assert_eq!(m.inventory.get(1), 4.0);
        assert!((m.bonus_progress - 0.5).abs() < 5e-13);
    }

    /// The bar pays from 1e-6 s of recipe time below a full one, so the share of a craft it may lack depends on the recipe
    #[test]
    fn a_bar_pays_within_a_microsecond_of_recipe_time() {
        for recipe_seconds in [0.0125, 0.5, 90.0] {
            for (short_by, pays) in [(0.0, 1), (0.9e-6, 1), (1.1e-6, 0), (1e-3, 0)] {
                let mut m = gear_machine(1.0, 50.0);
                m.recipe_seconds = recipe_seconds;
                m.bonus_progress = 1.0 - short_by / recipe_seconds;
                assert!(!m.bar_waits());
                m.release(&mut no_scheduling());
                assert_eq!(m.products_finished, pays, "{recipe_seconds} s recipe, {short_by} s short");
            }
        }
    }

    /// A payout takes a whole craft off the bar, so what it lacked is owed: the bar never gains from paying early
    #[test]
    fn a_bar_that_pays_early_owes_what_it_lacked() {
        let mut m = gear_machine(1.0, 50.0);
        m.bonus_progress = 1.0 - 2f64.powi(-20);
        m.release(&mut no_scheduling());
        assert_eq!((m.products_finished, m.bonus_progress), (1, -2f64.powi(-20)));
        m.advance_bonus(2.0);
        m.release(&mut no_scheduling());
        assert_eq!((m.products_finished, m.bonus_progress), (2, -2f64.powi(-20)));
        m.bonus_progress = 1.0 - f64::EPSILON;
        m.release(&mut no_scheduling());
        assert_eq!((m.products_finished, m.bonus_progress), (3, 0.0));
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
        m.output_views = vec![OutputView { item: 1, blocked_at: 200.0, near: 0 }];
        let mut s = no_scheduling();
        m.inventory.add(1, 99.0);
        m.finish_craft(&mut s);
        assert_eq!(m.pending_output, 2.0);
        assert!(m.holds_products() && !m.room_for_next_craft());
        assert_eq!((m.craft_count, m.products_finished, m.crafts_done()), (0, 0, 1));
        m.inventory.remove(1, 10.0);
        m.release(&mut s);
        assert_eq!((m.pending_output, m.inventory.get(1), m.total_crafted), (0.0, 91.0, 2.0));
        assert_eq!((m.craft_count, m.products_finished, m.crafts_done()), (1, 1, 1));
        assert_eq!(m.results_placed, 0.0); // counted only where it places its results itself
    }

    /// A held craft keeps its bar full and is not counted until its product has room (recorded in the game,
    /// `tests/game/mechanics/output-block/`). A full bonus bar pays first: with room for one, the craft goes on waiting
    #[test]
    fn a_held_craft_counts_when_it_comes_out_and_after_a_full_bonus_bar() {
        let mut s = no_scheduling();
        let mut m = gear_machine(1.0, 0.5);
        m.output_stack_size = 100.0;
        m.output_views[0].blocked_at = 200.0;
        m.inventory.add(1, 100.0);
        (m.seconds, m.bonus_progress) = (m.recipe_seconds.next_down(), 1.0);
        m.status = MachineStatus::Working;
        m.status_step(&mut s);
        // the full bar stops the machine before the craft ends
        assert_eq!((m.pending_output, m.craft_count), (0.0, 0));
        m.bonus_progress = 0.5;
        m.status_step(&mut s);
        assert_eq!((m.seconds, m.craft_count, m.products_finished, m.crafts_done()), (m.recipe_seconds, 0, 0, 1));
        assert!(!m.lean_step());
        for _ in 0..3 {
            m.run_tick(&mut s);
            assert_eq!((m.status, m.seconds, m.craft_count), (MachineStatus::FullOutput, m.recipe_seconds, 0));
            assert!(!m.finished_craft_in_last_tick);
        }
        m.bonus_progress = 1.0;
        m.take_output(1, 1.0, &mut s);
        m.release(&mut s);
        assert_eq!((m.products_finished, m.craft_count, m.seconds, m.inventory.get(1)), (1, 0, m.recipe_seconds, 100.0));
        m.take_output(1, 1.0, &mut s);
        m.run_tick(&mut s);
        assert_eq!((m.products_finished, m.craft_count, m.crafts_done(), m.inventory.get(1)), (2, 1, 1, 100.0));
        assert!(m.finished_craft_in_last_tick && m.seconds < m.recipe_seconds);
        // a start that names what the machine holds leaves nothing of a held craft
        (m.craft_held, m.pending_output, m.seconds) = (true, 1.0, m.recipe_seconds);
        m.drop_held_craft();
        assert_eq!((m.pending_output, m.seconds, m.craft_count), (0.0, 0.0, 1));
    }

    /// A recipe that gives nothing of its main product (none in the game's data) still ends and counts its crafts
    #[test]
    fn a_craft_that_gives_nothing_counts() {
        let mut s = no_scheduling();
        let mut m = gear_machine(1.0, 0.0);
        m.output_amount = 0.0;
        (m.seconds, m.status) = (m.recipe_seconds.next_down(), MachineStatus::Working);
        m.status_step(&mut s);
        assert_eq!((m.craft_count, m.products_finished, m.craft_held), (1, 1, false));
        assert!(m.seconds < m.recipe_seconds);
    }

    /// uranium processing: items 0 uranium ore, 1 uranium-238 (main, 0.993 by chance), 2 uranium-235 (0.007)
    fn uranium_machine() -> Machine {
        let mut m = gear_machine(1.0, 0.0);
        m.inventory = Inventory { records: vec![(0, 0.0), (1, 0.0), (2, 0.0)], constant: false, writes: 0 };
        m.output_by_chance = Some(0.993);
        m.results = vec![(1, 100.0), (2, 100.0)];
        m.by_products = vec![ByProduct { item: 2, max_stack_size: 100.0, full_amount: 1.0, amount_per_craft: 0.007, amount_per_bonus: 0.0, carry_slot: 1, near: 2 }];
        m.output_views = vec![OutputView { item: 1, blocked_at: 2.0, near: 1 }, OutputView { item: 2, blocked_at: 2.0, near: 2 }];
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
            main = libm::fmaximum(0.0, main - (main + 1e-9).floor());
            by += 0.007;
        }
        assert_eq!(m.carry, vec![main, libm::fmaximum(0.0, by - (by + 1e-9).floor())]);
    }

    /// A craft without room for a by-product starts, and waits whole when it is finished (recorded in the game,
    /// `tests/game/mechanics/output-block/`): the room is asked for the full amount, also where the craft gives none
    #[test]
    fn a_craft_without_room_for_a_by_product_starts_and_waits_whole() {
        let mut m = uranium_machine();
        let mut s = no_scheduling();
        m.inventory.add(2, 100.0);
        assert!(m.room_for_next_craft() && !m.output_full_code_is_none());
        m.finish_craft(&mut s);
        assert!(m.holds_products() && !m.room_for_next_craft() && m.nothing_to_release());
        assert_eq!((m.products_finished, m.inventory.get(1), m.inventory.get(2), m.total_crafted), (0, 0.0, 100.0, 0.0));
        assert_eq!(m.carry, vec![-1.0, -1.0], "a held craft gives nothing yet");
        // a held craft takes no lean step and stays held through a visit
        m.seconds = 0.1;
        assert!(!m.lean_step());
        m.seconds = 0.0;
        m.release(&mut s);
        assert_eq!(m.products_finished, 0);
        m.take_output(2, 1.0, &mut s);
        m.release(&mut s);
        assert_eq!((m.pending_output, m.products_finished, m.inventory.get(2)), (0.0, 1, 99.0));
        assert_eq!(m.carry, vec![0.993, 0.007]);
    }

    /// Either product keeps ingredients out at its own block
    #[test]
    fn a_by_product_keeps_ingredients_out_at_its_own_block() {
        for item in [1, 2] {
            let mut m = uranium_machine();
            m.inventory.add(item, 1.0);
            assert!(!m.output_blocked());
            m.inventory.add(item, 1.0);
            assert!(m.output_blocked() && !m.output_full_code_is_none() && m.room_for_next_craft());
        }
    }

    /// An amount above the stack comes out of an empty output, or it would wait for ever
    #[test]
    fn a_by_product_of_more_than_a_stack_waits_for_an_empty_output() {
        let mut m = uranium_machine();
        m.by_products[0] = ByProduct { max_stack_size: 1.0, full_amount: 1.0, amount_per_craft: 2.5, ..m.by_products[0] };
        let mut s = no_scheduling();
        m.finish_craft(&mut s);
        assert_eq!((m.products_finished, m.inventory.get(2)), (1, 2.0));
        m.finish_craft(&mut s);
        assert!(m.holds_products());
        m.take_output(2, 2.0, &mut s);
        m.release(&mut s);
        assert_eq!((m.products_finished, m.inventory.get(2)), (2, 3.0));
    }

    /// A recycler starts a craft whose result might not fit and holds it finished, also where the craft gives none of it
    #[test]
    fn a_recycler_holds_a_craft_until_every_result_has_room() {
        let mut m = gear_machine(1.0, 0.0);
        m.inventory = Inventory { records: vec![(0, 0.0), (1, 0.0), (2, 0.0)], constant: false, writes: 0 };
        m.places_results = true;
        m.results = vec![(1, 200.0), (2, 200.0)];
        m.by_products = vec![ByProduct { item: 2, max_stack_size: 200.0, full_amount: 1.0, amount_per_craft: 0.5, amount_per_bonus: 0.0, carry_slot: 1, near: 2 }];
        m.output_views = vec![OutputView { item: 1, blocked_at: 200.0, near: 1 }, OutputView { item: 2, blocked_at: 200.0, near: 2 }];
        m.output_stack_size = 200.0;
        m.carry = vec![-1.0, -1.0];
        assert!(m.output_full_code_is_none());
        m.inventory.add(2, 200.0);
        assert!(!m.output_full_code_is_none() && m.room_for_next_craft());
        let mut s = no_scheduling();
        m.finish_craft(&mut s);
        assert!(m.holds_products() && !m.room_for_next_craft());
        assert_eq!((m.products_finished, m.inventory.get(1)), (0, 0.0));
        assert!(matches!(m.reason_of(MachineStatus::Working, MachineStatus::FullOutput, None), Reason::ResultStackWaits { item: 2, target: None }));
        m.take_output(2, 1.0, &mut s);
        m.release(&mut s);
        assert_eq!((m.products_finished, m.inventory.get(1), m.inventory.get(2)), (1, 1.0, 199.0));
    }

    /// Of 250 steel in a stack of 100 (a recycled rocket silo) a craft comes out of an empty output only
    #[test]
    fn a_result_of_more_than_a_stack_waits_for_an_empty_output() {
        let mut m = gear_machine(1.0, 0.0);
        m.places_results = true;
        (m.output_amount, m.output_stack_size) = (250.0, 100.0);
        let mut s = no_scheduling();
        m.finish_craft(&mut s);
        assert_eq!((m.products_finished, m.inventory.get(1)), (1, 250.0));
        m.finish_craft(&mut s);
        m.take_output(1, 249.0, &mut s);
        m.release(&mut s);
        assert!(m.holds_products());
        m.take_output(1, 1.0, &mut s);
        m.release(&mut s);
        assert_eq!((m.products_finished, m.inventory.get(1)), (2, 250.0));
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

    /// The preparation's question: a spawner's status never says its output is full, so a whole stack does
    #[test]
    fn a_machine_that_loses_its_extra_products_is_full_with_a_whole_stack_whatever_its_status() {
        for status in [MachineStatus::Working, MachineStatus::ItemIngredientShortage, MachineStatus::FullOutput, MachineStatus::NoFuel] {
            let mut m = gear_machine(1.0, 0.0);
            m.status = status;
            m.output_stack_size = 100.0;
            for (held, whole_stack) in [(99.0, false), (100.0, true)] {
                m.inventory.set(1, held);
                m.discards_overflow = true;
                assert_eq!(m.output_is_full(), whole_stack, "{status:?}, {held} held");
                m.discards_overflow = false;
                assert_eq!(m.output_is_full(), status == MachineStatus::FullOutput, "{status:?}, {held} held");
            }
        }
    }
}
