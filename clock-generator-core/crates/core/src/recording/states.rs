//! The state transitions of a run (crafting/sequence/state-transition-history.ts, transition-columns.ts and the
//! observers state-transition-tracker.ts, factorio-state-tracker.ts), kept as data where the run asks for them
//! (`run::Members::transitions`): per inserter and machine the columns TypeScript records, and the reasons as codes with
//! their item and numbers (no text: the caller makes it from the codes). The World fills it at the
//! points TypeScript tells its observers (world/update.rs `run_tick`, `run_machine`); a World without it does nothing more.
#![forbid(unsafe_code)]

use crate::config::Labels;
use crate::world::Item;

/// History status codes (state/status-codes.ts `STATUS_NAMES`: inserter, machine, drill statuses, each name once)
pub const STATUS_NAMES: [&str; 11] =
    ["IDLE", "PICKUP", "DROP", "SWING", "DISABLED", "TARGET_FULL", "WAITING_FOR_SINK", "INGREDIENT_SHORTAGE", "WORKING", "OUTPUT_FULL", "NO_FUEL"];

/// Game state codes (`FACTORIO_STATE_NAMES`: inserter, machine, drill states, each name once)
pub const FACTORIO_STATE_NAMES: [&str; 8] = [
    "working",
    "waiting_for_source_items",
    "waiting_for_more_items",
    "waiting_for_space_in_destination",
    "disabled_by_control_behavior",
    "item_ingredient_shortage",
    "full_output",
    "no_fuel",
];

pub const GAME_WORKING: u8 = 0;
pub const GAME_WAITING_FOR_SOURCE_ITEMS: u8 = 1;
pub const GAME_WAITING_FOR_MORE_ITEMS: u8 = 2;
pub const GAME_WAITING_FOR_SPACE: u8 = 3;
pub const GAME_DISABLED: u8 = 4;

/// The history code of an inserter phase (`inserterStatusOf`, then `statusCode`): the engine's phases are
/// IDLE 0, PICKUP 1, SWING 2, DROP 3, TARGET_FULL 4, WAITING_FOR_SINK 5, DISABLED 6
pub fn inserter_status_code(phase: u8) -> u8 {
    [0, 1, 3, 2, 5, 6, 4][phase as usize]
}

/// The history code of a crafting status (`machineStatusOf`): WORKING 0, ITEM_INGREDIENT_SHORTAGE 1, FULL_OUTPUT 2,
/// NO_FUEL 3
pub fn machine_status_code(status: u8) -> u8 {
    [8, 7, 9, 10][status as usize]
}

/// The game state of a machine (`FACTORIO_MACHINE_STATE`) by its crafting status
pub fn machine_game_state(status: u8) -> u8 {
    [0, 5, 6, 7][status as usize]
}

/// Why an entity changed its status (hand.ts `HandReason`, crafting.ts and yield.ts `outputFullText`): the template and
/// what it names. Numbers are doubles as TypeScript held them; the item is the World's; `nothing` is the empty hand's
/// item of `Inserter disabled while picking up nothing (0)`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reason {
    // the Hand's (inserter)
    InserterDisabled,
    PickupFromBelt,
    MachineHas { item: Item, quantity: f64 },
    ChestHas { item: Item, quantity: f64 },
    FullHand { item: Item },
    PartHand { item: Item, quantity: f64 },
    /// item None: "nothing", quantity 0
    DisabledWhilePickingUp { item: Option<Item>, quantity: f64 },
    SinkTakesNoMore { item: Item, quantity: f64 },
    SwingToSink,
    SwingToSource,
    AllDropped,
    ChestFull,
    AllDroppedToChest,
    DisabledWhileWaiting,
    NothingToWaitWith,
    SinkTakesAgain { item: Item },
    InserterEnabled,
    // the machine's
    NoFuelToBurn,
    HasInputs,
    HasInputsAndRoom,
    FuelArrivedWithInputs,
    NotEnoughInputs,
    FuelArrivedWithoutInputs,
    /// `output "<item>" <quantity> < <blocked_at> and not enough inputs for craft`
    OutputUnderBlock { item: Item, quantity: f64, blocked_at: f64 },
    /// `another craft of <item> might not fit in its output[, waiting for room in <target>]`; the target as (is a machine, World index)
    ResultStackWaits { item: Item, target: Option<(bool, usize)> },
    /// `machine holds <item> of a finished craft that does not fit under max stack size of <stack>`
    HoldsProducts { item: Item, stack: f64 },
    /// `machine cannot fit another craft of <amount> <item> under max stack size of <stack>`
    NoRoomForCraft { amount: f64, item: Item, stack: f64 },
    ByProductFull,
    /// `output item "<item>" = <quantity> is at its output block of <blocked_at>`
    AtOutputBlock { item: Item, quantity: f64, blocked_at: f64 },
    // a drill's (archetypes/mining-drill.ts 13-15)
    DrillEnabled,
    DrillDisabled,
}

impl Reason {
    /// The same reason: equal codes, items and numbers by their bits
    fn same(&self, other: &Reason) -> bool {
        use Reason::*;
        let b = |x: f64, y: f64| x.to_bits() == y.to_bits();
        match (*self, *other) {
            (MachineHas { item: a, quantity: x }, MachineHas { item: c, quantity: y })
            | (ChestHas { item: a, quantity: x }, ChestHas { item: c, quantity: y })
            | (PartHand { item: a, quantity: x }, PartHand { item: c, quantity: y })
            | (SinkTakesNoMore { item: a, quantity: x }, SinkTakesNoMore { item: c, quantity: y })
            | (HoldsProducts { item: a, stack: x }, HoldsProducts { item: c, stack: y }) => a == c && b(x, y),
            (DisabledWhilePickingUp { item: a, quantity: x }, DisabledWhilePickingUp { item: c, quantity: y }) => a == c && b(x, y),
            (OutputUnderBlock { item: a, quantity: x, blocked_at: p }, OutputUnderBlock { item: c, quantity: y, blocked_at: q })
            | (AtOutputBlock { item: a, quantity: x, blocked_at: p }, AtOutputBlock { item: c, quantity: y, blocked_at: q }) => a == c && b(x, y) && b(p, q),
            (NoRoomForCraft { amount: x, item: a, stack: p }, NoRoomForCraft { amount: y, item: c, stack: q }) => a == c && b(x, y) && b(p, q),
            (l, r) => l == r,
        }
    }
}

/// A value a reason's template names: an item or an entity id, or a number (a double, never printed by the core)
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(untagged)]
pub enum Arg {
    Text(String),
    Item(crate::ItemRef),
    Number(#[serde(serialize_with = "crate::serialization::json_numbers::serialize_number")] f64),
}

/// A reason as the caller makes its text: its code, its template (each `{}` one argument, in order) and the arguments
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
pub struct Named {
    pub code: &'static str,
    pub template: &'static str,
    pub args: Vec<Arg>,
}

/// The template and arguments of a reason (hand.ts 256-290, crafting.ts 14-19 and 154, yield.ts 320-337)
pub fn named(r: &Reason, items: &[crate::ItemRef], labels: &Labels) -> Named {
    use Reason::*;
    let t = |i: Item| Arg::Item(items[i].clone());
    let n = Arg::Number;
    let (code, template, args) = match *r {
        InserterDisabled => ("INSERTER_DISABLED", "inserter disabled", vec![]),
        PickupFromBelt => ("PICKUP_FROM_BELT", "pickup from belt", vec![]),
        MachineHas { item, quantity } => ("MACHINE_HAS", "machine has {} of {} to pickup", vec![n(quantity), t(item)]),
        ChestHas { item, quantity } => ("CHEST_HAS", "chest has {} of {} to pickup", vec![n(quantity), t(item)]),
        FullHand { item } => ("FULL_HAND", "Picked up full stack of {}", vec![t(item)]),
        PartHand { item, quantity } => ("PART_HAND", "Picked up {} {}, which it swings without waiting for a full hand", vec![n(quantity), t(item)]),
        DisabledWhilePickingUp { item, quantity } => (
            "DISABLED_WHILE_PICKING_UP",
            "Inserter disabled while picking up {} ({})",
            vec![item.map_or(Arg::Text("nothing".into()), t), n(quantity)],
        ),
        SinkTakesNoMore { item, quantity } => ("SINK_TAKES_NO_MORE", "machine takes no more {} for now, {} in hand", vec![t(item), n(quantity)]),
        SwingToSink => ("SWING_TO_SINK", "swing to sink duration elapsed", vec![]),
        SwingToSource => ("SWING_TO_SOURCE", "swing to source duration elapsed", vec![]),
        AllDropped => ("ALL_DROPPED", "all items dropped", vec![]),
        ChestFull => ("CHEST_FULL", "chest is full, waiting for space", vec![]),
        AllDroppedToChest => ("ALL_DROPPED_TO_CHEST", "all items dropped to chest", vec![]),
        DisabledWhileWaiting => ("DISABLED_WHILE_WAITING", "inserter disabled while waiting for the machine to take its hand", vec![]),
        NothingToWaitWith => ("NOTHING_TO_WAIT_WITH", "nothing in hand to wait with", vec![]),
        SinkTakesAgain { item } => ("SINK_TAKES_AGAIN", "machine takes {} again", vec![t(item)]),
        InserterEnabled => ("INSERTER_ENABLED", "inserter enabled", vec![]),
        NoFuelToBurn => ("NO_FUEL_TO_BURN", "machine has no fuel to burn", vec![]),
        HasInputs => ("HAS_INPUTS", "machine has enough inputs for craft", vec![]),
        HasInputsAndRoom => ("HAS_INPUTS_AND_ROOM", "machine has enough inputs and room for a craft", vec![]),
        FuelArrivedWithInputs => ("FUEL_ARRIVED_WITH_INPUTS", "fuel arrived and the machine has enough inputs for craft", vec![]),
        NotEnoughInputs => ("NOT_ENOUGH_INPUTS", "not enough inputs for craft", vec![]),
        FuelArrivedWithoutInputs => ("FUEL_ARRIVED_WITHOUT_INPUTS", "fuel arrived but not enough inputs for craft", vec![]),
        OutputUnderBlock { item, quantity, blocked_at } => {
            ("OUTPUT_UNDER_BLOCK", "output \"{}\" {} < {} and not enough inputs for craft", vec![t(item), n(quantity), n(blocked_at)])
        }
        ResultStackWaits { item, target: None } => ("RESULT_STACK_WAITS", "another craft of {} might not fit in its output", vec![t(item)]),
        ResultStackWaits { item, target: Some((machine, k)) } => {
            let id = if machine { labels.machines[k].clone() } else { labels.containers[k].0.clone() };
            ("RESULT_STACK_WAITS", "another craft of {} might not fit in its output, waiting for room in {}", vec![t(item), Arg::Text(id)])
        }
        HoldsProducts { item, stack } => {
            ("HOLDS_PRODUCTS", "machine holds {} of a finished craft that does not fit under max stack size of {}", vec![t(item), n(stack)])
        }
        NoRoomForCraft { amount, item, stack } => {
            ("NO_ROOM_FOR_CRAFT", "machine cannot fit another craft of {} {} under max stack size of {}", vec![n(amount), t(item), n(stack)])
        }
        ByProductFull => ("BY_PRODUCT_FULL", "a by-product has filled its stack", vec![]),
        AtOutputBlock { item, quantity, blocked_at } => {
            ("AT_OUTPUT_BLOCK", "output item \"{}\" = {} is at its output block of {}", vec![t(item), n(quantity), n(blocked_at)])
        }
        DrillEnabled => ("DRILL_ENABLED", "drill enabled", vec![]),
        DrillDisabled => ("DRILL_DISABLED", "drill disabled", vec![]),
    };
    Named { code, template, args }
}

/// One entity's columns (`EntityTransitionColumns`)
#[derive(serde::Serialize, Debug, Clone, Default)]
pub struct Columns {
    pub tick: Vec<i32>,
    pub from: Vec<u8>,
    pub to: Vec<u8>,
    /// Index into the run's reason table (`States.reasons`; renumbered at the seal)
    pub reason: Vec<u32>,
    pub state_tick: Vec<i32>,
    pub state: Vec<u8>,
    /// Recorded something since the last clear
    #[serde(skip)]
    listed: bool,
}

impl Columns {
    fn clear(&mut self) {
        self.tick.clear();
        self.from.clear();
        self.to.clear();
        self.reason.clear();
        self.state_tick.clear();
        self.state.clear();
        self.listed = false;
    }
}

/// What the run's state transition history holds (`StateTransitionHistory` with its trackers)
#[derive(Debug, Clone)]
pub struct States {
    /// `StateTransitionHistory.recording`
    pub recording: bool,
    /// The game's states tracked (`factorio_states`, true where the run leaves it out)
    pub game_states: bool,
    /// Where the relative ticks count from (`relative_tick.start`), as the transfer counter's
    pub origin: i64,
    inserters: Vec<Columns>,
    machines: Vec<Columns>,
    drills: Vec<Columns>,
    /// The game state each tracker last saw (`FactorioStateTracker.last_state`), kept on every tick, recording or not
    last_inserter: Vec<Option<u8>>,
    last_machine: Vec<Option<u8>>,
    last_drill: Vec<Option<u8>>,
    /// `DrillStateTracker`'s memory of the tick before: its relative tick as read then, and the state it shows unless
    /// the drill is disabled in this one; kept through a clear and a control swap
    drill_before: Vec<Option<(i32, u8)>>,
    reasons: Vec<Reason>,
    /// The first change of an inserter's phase told with no reason the Hand's rules write (inserter, tick, from, to, the
    /// engine's phases): the history is refused at the seal
    unexplained: Option<(usize, i64, u8, u8)>,
}

/// A sealed history (`CompactStateTransitionHistory` in its portable form): the entities that recorded something,
/// machines then inserters each by id, with their columns, and the reasons each entity's `reason` column counts into
#[derive(Debug, Clone)]
pub struct Sealed {
    pub total_duration_ticks: f64,
    pub reasons: Vec<Named>,
    /// (entity id, entity type, columns with reasons renumbered)
    pub entities: Vec<(String, &'static str, Columns)>,
}

impl States {
    pub fn of(inserters: usize, machines: usize, drills: usize, game_states: bool) -> States {
        States {
            recording: false,
            game_states,
            origin: 0,
            inserters: vec![Columns::default(); inserters],
            machines: vec![Columns::default(); machines],
            drills: vec![Columns::default(); drills],
            last_inserter: vec![None; inserters],
            last_machine: vec![None; machines],
            last_drill: vec![None; drills],
            drill_before: vec![None; drills],
            reasons: Vec::new(),
            unexplained: None,
        }
    }

    pub(crate) fn warmup_clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::slice_bytes;
        let col_bytes = |cols: &[Columns]| {
            slice_bytes(cols)
                + cols.iter().map(|c| {
                    slice_bytes(&c.tick)
                        + slice_bytes(&c.from)
                        + slice_bytes(&c.to)
                        + slice_bytes(&c.reason)
                        + slice_bytes(&c.state_tick)
                        + slice_bytes(&c.state)
                }).sum::<usize>()
        };
        col_bytes(&self.inserters)
            + col_bytes(&self.machines)
            + col_bytes(&self.drills)
            + slice_bytes(&self.last_inserter)
            + slice_bytes(&self.last_machine)
            + slice_bytes(&self.last_drill)
            + slice_bytes(&self.drill_before)
            + slice_bytes(&self.reasons)
    }

    /// A change of an inserter's phase with no reason (`world::hand_reason` gave none), told while recording: nothing is
    /// recorded for it, and the seal refuses the history by name
    pub fn unexplained(&mut self, k: usize, tick: i64, from_phase: u8, to_phase: u8) {
        self.unexplained.get_or_insert((k, tick, from_phase, to_phase));
    }

    /// `StateTransitionHistory.clear`: what was recorded forgotten; the trackers' memory of the game's state kept
    pub fn clear(&mut self) {
        self.inserters.iter_mut().chain(self.machines.iter_mut()).chain(self.drills.iter_mut()).for_each(Columns::clear);
        self.reasons.clear();
    }

    /// A drill's change of status in its control rule, told while recording (`StateTransitionTracker` with
    /// `drillStatusOf`: WORKING, DISABLED; the reason `MiningDrillArchetype.reasonId` by the status it changes to)
    pub fn drill_changed(&mut self, k: usize, tick: i64, from: u8, to: u8) {
        // the history codes of WORKING and DISABLED (`STATUS_NAMES`)
        let code = |s: u8| if s == crate::world::DRILL_WORKING { 8 } else { 4 };
        let reason = if to == crate::world::DRILL_WORKING { Reason::DrillEnabled } else { Reason::DrillDisabled };
        let r = self.reason_index(reason);
        let c = &mut self.drills[k];
        c.listed = true;
        c.tick.push((tick - self.origin) as i32);
        c.from.push(code(from));
        c.to.push(code(to));
        c.reason.push(r);
    }

    /// `DrillStateTracker.onTick`, after the drill's mining: the tick before is recorded now, disabled where the drill is
    /// disabled in this tick, else what it showed then (`factorioDrillStateWhileEnabled`); `shown` is what it shows
    /// while enabled at the end of this tick (working or waiting for space)
    pub fn drill_tick(&mut self, k: usize, tick: i64, disabled: bool, shown: u8) {
        if let Some((before, enabled_state)) = self.drill_before[k] {
            let state = if disabled { GAME_DISABLED } else { enabled_state };
            if self.last_drill[k] != Some(state) {
                self.last_drill[k] = Some(state);
                if self.recording {
                    let c = &mut self.drills[k];
                    c.listed = true;
                    c.state_tick.push(before);
                    c.state.push(state);
                }
            }
        }
        self.drill_before[k] = Some(((tick - self.origin) as i32, shown));
    }

    fn reason_index(&mut self, reason: Reason) -> u32 {
        match self.reasons.iter().position(|r| r.same(&reason)) {
            Some(k) => k as u32,
            None => {
                self.reasons.push(reason);
                (self.reasons.len() - 1) as u32
            }
        }
    }

    fn push(&mut self, machine: bool, k: usize, tick: i64, from: u8, to: u8, reason: Reason) {
        let r = self.reason_index(reason);
        let relative = (tick - self.origin) as i32;
        let c = if machine { &mut self.machines[k] } else { &mut self.inserters[k] };
        c.listed = true;
        c.tick.push(relative);
        c.from.push(from);
        c.to.push(to);
        c.reason.push(r);
    }

    /// A change of an inserter's phase, told while recording (`StateTransitionTracker.onStatusChange`)
    pub fn inserter_changed(&mut self, k: usize, tick: i64, from_phase: u8, to_phase: u8, reason: Reason) {
        self.push(false, k, tick, inserter_status_code(from_phase), inserter_status_code(to_phase), reason);
    }

    /// A change of a machine's crafting status, told while recording
    pub fn machine_changed(&mut self, k: usize, tick: i64, from: u8, to: u8, reason: Reason) {
        self.push(true, k, tick, machine_status_code(from), machine_status_code(to), reason);
    }

    fn state_seen(&mut self, machine: bool, k: usize, tick: i64, state: u8) {
        let last = if machine { &mut self.last_machine[k] } else { &mut self.last_inserter[k] };
        if *last == Some(state) {
            return;
        }
        *last = Some(state);
        if !self.recording {
            return;
        }
        let relative = (tick - self.origin) as i32;
        let c = if machine { &mut self.machines[k] } else { &mut self.inserters[k] };
        c.listed = true;
        c.state_tick.push(relative);
        c.state.push(state);
    }

    /// The game state of an inserter at its tick observers (`FactorioStateTracker.onTick`)
    pub fn inserter_state(&mut self, k: usize, tick: i64, state: u8) {
        self.state_seen(false, k, tick, state);
    }

    /// The game state of a machine at its end of tick
    pub fn machine_state(&mut self, k: usize, tick: i64, state: u8) {
        self.state_seen(true, k, tick, state);
    }

    /// `seal` and `toPortable`: the listed entities, machines first then inserters, each by id (as bytes: ids of one kind
    /// differ in digits, where `localeCompare` and bytes agree), the reasons renumbered in the order the columns meet them
    pub fn seal(&self, labels: &Labels, items: &[crate::ItemRef], total_duration_ticks: f64) -> Result<Sealed, String> {
        if let Some((k, tick, from, to)) = self.unexplained {
            let name = |phase: u8| STATUS_NAMES[inserter_status_code(phase) as usize];
            return Err(format!(
                "a change of phase with no reason (Hand.reasonId): {} from {} to {} at tick {tick}",
                labels.inserters[k].0,
                name(from),
                name(to)
            ));
        }
        let mut entities: Vec<(String, &'static str, Columns)> = Vec::new();
        let mut machines: Vec<(String, &Columns)> =
            self.machines.iter().enumerate().filter(|(_, c)| c.listed).map(|(k, c)| (labels.machines[k].clone(), c)).collect();
        let mut inserters: Vec<(String, &Columns)> =
            self.inserters.iter().enumerate().filter(|(_, c)| c.listed).map(|(k, c)| (labels.inserters[k].0.clone(), c)).collect();
        let mut drills: Vec<(String, &Columns)> =
            self.drills.iter().enumerate().filter(|(_, c)| c.listed).map(|(k, c)| (labels.drills[k].clone(), c)).collect();
        machines.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        inserters.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        drills.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        let mut local: Vec<Option<u32>> = vec![None; self.reasons.len()];
        let mut reasons = Vec::new();
        // TYPE_ORDER: machines, inserters, drills
        for (kind, list) in [("machine", machines), ("inserter", inserters), ("drill", drills)] {
            for (id, c) in list {
                let mut c = c.clone();
                for r in c.reason.iter_mut() {
                    let k = *r as usize;
                    *r = *local[k].get_or_insert_with(|| {
                        reasons.push(named(&self.reasons[k], items, labels));
                        (reasons.len() - 1) as u32
                    });
                }
                c.listed = true;
                entities.push((id, kind, c));
            }
        }
        Ok(Sealed { total_duration_ticks, reasons, entities })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_codes_keep_their_history_and_game_projections() {
        use crate::world::{InserterPhase, MachineStatus};
        use crate::world::{IDLE, PICKUP, SWING, DROP, TARGET_FULL, WAITING_FOR_SINK, DISABLED};
        use crate::world::{WORKING, ITEM_INGREDIENT_SHORTAGE, FULL_OUTPUT, NO_FUEL};

        assert_eq!(std::mem::size_of::<InserterPhase>(), 1);
        for (code, (phase, byte, history)) in [
            (InserterPhase::Idle, IDLE, 0),
            (InserterPhase::Pickup, PICKUP, 1),
            (InserterPhase::Swing, SWING, 3),
            (InserterPhase::Drop, DROP, 2),
            (InserterPhase::TargetFull, TARGET_FULL, 5),
            (InserterPhase::WaitingForSink, WAITING_FOR_SINK, 6),
            (InserterPhase::Disabled, DISABLED, 4),
        ].into_iter().enumerate() {
            assert_eq!(InserterPhase::from_code(code as i64), Some(phase));
            assert_eq!(phase as u8, code as u8);
            assert_eq!(byte, phase as u8);
            assert_eq!(inserter_status_code(byte), history);
        }
        assert_eq!(std::mem::size_of::<MachineStatus>(), 1);
        for (code, (status, byte, history, game)) in [
            (MachineStatus::Working, WORKING, 8, 0),
            (MachineStatus::ItemIngredientShortage, ITEM_INGREDIENT_SHORTAGE, 7, 5),
            (MachineStatus::FullOutput, FULL_OUTPUT, 9, 6),
            (MachineStatus::NoFuel, NO_FUEL, 10, 7),
        ].into_iter().enumerate() {
            assert_eq!(status as u8, code as u8);
            assert_eq!(byte, status as u8);
            assert_eq!((machine_status_code(byte), machine_game_state(byte)), (history, game));
        }
        for invalid in [-1, 7, 255, 256] {
            assert_eq!(InserterPhase::from_code(invalid), None);
        }
    }

    #[test]
    fn a_change_with_no_reason_refuses_the_history_by_name() {
        let labels = Labels { inserters: vec![("inserter:7".into(), 7)], ..Labels::default() };
        let mut states = States::of(1, 0, 0, false);
        states.recording = true;
        // DROP (3) to IDLE (0): no rule of the Hand writes this change
        states.unexplained(0, 12, 3, 0);
        states.unexplained(0, 20, 1, 3);
        let sealed = states.seal(&labels, &[], 100.0);
        assert_eq!(sealed.err().as_deref(), Some("a change of phase with no reason (Hand.reasonId): inserter:7 from DROP to IDLE at tick 12"));
        let fine = States::of(1, 0, 0, false).seal(&labels, &[], 100.0);
        assert!(fine.is_ok_and(|s| s.entities.is_empty()));
    }
}
