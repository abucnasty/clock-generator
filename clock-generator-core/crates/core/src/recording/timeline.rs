//! The timeline of a run (crafting/timeline-recording.ts `TimelineRecorder`), kept where the run asks for it: the option
//! `timeline_recording` and the member `timeline_recording` (`run::Members::timeline_recording`). Each entity's signals
//! as step changes from tick 0 (the span's start) and the events its counters count after each tick of the span. The
//! caller names what the engine does not hold (labels, groups, units, limits, notes) from its own entities; the core gives
//! the values, by entity id and signal id, in TypeScript's order.
#![forbid(unsafe_code)]

use crate::states::FACTORIO_STATE_NAMES;
use crate::world::{shown_state, InvKind, Item, World};
use serde::Deserialize;
use serde_json::Value;

/// `TimelineRecordingOptions` (timeline-recording.ts 56-67)
#[derive(Deserialize, Debug, Clone, Default)]
#[serde(deny_unknown_fields)]
pub struct Options {
    pub window_cycle_ticks: f64,
    pub max_ticks: Option<f64>,
    pub max_points: Option<f64>,
    pub settle_window_cycles: Option<f64>,
    pub settle_ticks: Option<f64>,
}

impl Options {
    /// The option as the codec gave it: a member that is the undefined marker is absent
    pub fn parse(input: &crate::input::OrderedJsonValue) -> Result<Options, String> {
        let mut v = input.clone();
        if let crate::input::OrderedJsonValue::Object(o) = &mut v { o.0.retain(|(_,v)| !v.is_undefined()); }
        v.decode().map_err(|e| format!("run option timeline_recording: {}", e.split(", expected").next().unwrap_or_default()))
    }

    /// Whether a settled window cycle is asked (unclocked-run.ts 925): the recording then starts after the whole warm-up
    pub fn settles(&self) -> bool {
        self.settle_window_cycles.is_some() || self.settle_ticks.is_some()
    }
}

/// What a signal reads (the `read` closures of `addEntity`, timeline-recording.ts 102-161)
#[derive(Debug, Clone, Copy)]
enum Read {
    /// `ingress.ingredientQuantity(item)`: where the machine keeps the ingredient
    Input(usize, InvKind, Item),
    Output(usize, Item),
    MachineState(usize),
    Craft(usize),
    Bonus(usize),
    /// `totalCrafted` less what was made before the recording
    Produced(usize, f64),
    Pending(usize),
    Fuel(usize, Item),
    Burning(usize),
    InserterState(usize),
    Enabled(usize),
    Hand(usize),
    HandItem(usize),
    DrillState(usize),
    DrillBuffer(usize, Item),
    Stock(usize, Item),
}

/// A value of a signal (`TimelineValue`): a number, a game state's name, a drill status's name or an item's (none: "")
#[derive(Debug, Clone, Copy, PartialEq)]
enum Val {
    Num(f64),
    State(u8),
    Drill(u8),
    Item(Option<Item>),
}

impl Val {
    /// `!==` of two values: of numbers as doubles (NaN differs from itself), of names by the name
    fn differs(self, other: Val) -> bool {
        match (self, other) {
            (Val::Num(a), Val::Num(b)) => a != b,
            (a, b) => a != b,
        }
    }
}

struct Signal {
    id: String,
    read: Read,
    ticks: Vec<f64>,
    values: Vec<Val>,
}

#[derive(Debug, Clone, Copy)]
enum Count {
    CraftsStarted(usize),
    CraftCount(usize),
    Payouts(usize),
    Produced(usize),
    PickedUp(usize),
    Dropped(usize),
}

impl Count {
    fn kind(self) -> &'static str {
        match self {
            Count::CraftsStarted(_) => "craft-start",
            Count::CraftCount(_) => "craft-complete",
            Count::Payouts(_) => "productivity-payout",
            Count::Produced(_) => "produce",
            Count::PickedUp(_) => "pickup",
            Count::Dropped(_) => "drop",
        }
    }
}

struct Counter {
    count: Count,
    entity: usize,
    before: f64,
}

/// An event (`TimelineEvent`): its entity (an index of `Timeline::entities`), kind, tick, amount and item (a pickup's
/// item may be none: the hand empty after the tick)
struct Event {
    entity: usize,
    kind: &'static str,
    tick: f64,
    amount: f64,
    item: Option<Option<Item>>,
}

/// The recorder (`TimelineRecorder`)
pub struct Timeline {
    /// The id and signals of each entity in registry order: machines, chests, inserters, then drills within each copy.
    entities: Vec<(String, Vec<Signal>)>,
    counters: Vec<Counter>,
    events: Vec<Event>,
    /// Per inserter of the World, the item in its hand after the last tick recorded (`hands`)
    hands: Vec<Option<Item>>,
    points: f64,
    tick: f64,
    clipped: bool,
    max_ticks: f64,
    max_points: f64,
    reads: f64,
}

fn read(world: &World, r: Read) -> Val {
    match r {
        Read::Input(m, kind, item) => Val::Num(match kind {
            InvKind::Inventory => world.machines[m].inventory.get(item),
            InvKind::SelfIngredients => world.machines[m].self_inventory.get(item),
        }),
        Read::Output(m, item) => Val::Num(world.machines[m].inventory.get(item)),
        Read::MachineState(m) => Val::State(crate::states::machine_game_state(world.machines[m].status as u8)),
        Read::Craft(m) => {
            let machine = &world.machines[m];
            Val::Num(machine.seconds / machine.recipe_seconds * 100.0)
        }
        Read::Bonus(m) => Val::Num(world.machines[m].bonus_progress * 100.0),
        Read::Produced(m, before) => Val::Num(world.machines[m].total_crafted - before),
        Read::Pending(m) => Val::Num(world.machines[m].pending_output),
        Read::Fuel(m, item) => Val::Num(world.machines[m].fuel_inventory.get(item)),
        Read::Burning(m) => Val::Num(world.machines[m].burner.as_ref().map_or(0.0, |b| b.energy_remaining_mj)),
        Read::InserterState(k) => Val::State(shown_state(&world.inserters[k], &world.machines, &world.containers, None)),
        Read::Enabled(k) => Val::Num(if world.inserters[k].enabled { 1.0 } else { 0.0 }),
        Read::Hand(k) => Val::Num(world.inserters[k].held.map_or(0.0, |(_, q)| q)),
        Read::HandItem(k) => Val::Item(world.inserters[k].held.map(|(i, _)| i)),
        Read::DrillState(d) => Val::Drill(world.drills[d].status),
        Read::DrillBuffer(d, item) => Val::Num(world.drills[d].held.get(item)),
        Read::Stock(c, item) => Val::Num(world.containers[c].current_quantity(item)),
    }
}

fn counted(world: &World, c: Count) -> f64 {
    match c {
        Count::CraftsStarted(m) => world.machines[m].crafts_started as f64,
        Count::CraftCount(m) => world.machines[m].craft_count as f64,
        Count::Payouts(m) => (world.machines[m].products_finished - world.machines[m].craft_count) as f64,
        Count::Produced(m) => world.machines[m].total_crafted,
        Count::PickedUp(k) => world.inserters[k].items_picked_up,
        Count::Dropped(k) => world.inserters[k].items_dropped,
    }
}

impl Timeline {
    /// A single build's timeline. Its entity numbers are unrestricted by the copy stride.
    pub fn of(world: &World, labels: &crate::config::Labels, inserters_listed: &[usize], o: &Options) -> Timeline {
        Self::of_with_copies(world, labels, inserters_listed, o, false)
    }

    /// Samples tick 0 before the span's first tick. `inserters_listed` gives the World indices in config order.
    pub fn of_with_copies(
        world: &World,
        labels: &crate::config::Labels,
        inserters_listed: &[usize],
        o: &Options,
        has_copies: bool,
    ) -> Timeline {
        let mut entities: Vec<(String, Vec<Signal>)> = Vec::new();
        let mut counters = Vec::new();
        let signal = |id: String, read: Read| Signal { id, read, ticks: Vec::new(), values: Vec::new() };
        let name = |item: Item| world.items[item].clone();
        let copy_of = |id: &str| {
            if !has_copies {
                return 0;
            }
            let (_, number) = id.split_once(':').expect("an entity id has a kind and a number");
            number.parse::<u64>().expect("a copy's entity has a numeric id") / crate::copies::COPY_NUMBER_STRIDE
        };
        let mut machines = world.machines.iter().enumerate()
            .map(|(m, machine)| (copy_of(&labels.machines[m]), m, machine)).peekable();
        let mut containers = labels.containers.iter().enumerate()
            .map(|(c, chest)| (copy_of(&chest.0), c, chest)).peekable();
        let mut inserters = inserters_listed.iter()
            .map(|&k| (copy_of(&labels.inserters[k].0), k)).peekable();
        let mut drills = world.drills.iter().enumerate()
            .map(|(d, drill)| (copy_of(&labels.drills[d]), d, drill)).peekable();

        // Each list is already in copy order. Register the next copy's entities in kind order,
        // including its counters, which determine the order of simultaneous events.
        while let Some(copy) = [
            machines.peek().map(|entity| entity.0),
            containers.peek().map(|entity| entity.0),
            inserters.peek().map(|entity| entity.0),
            drills.peek().map(|entity| entity.0),
        ].into_iter().flatten().min() {
            while let Some((_, m, machine)) = machines.next_if(|entity| entity.0 == copy) {
                let e = entities.len();
                let mut signals = Vec::new();
                for input in &machine.inputs {
                    let kind = if input.self_kept { InvKind::SelfIngredients } else { InvKind::Inventory };
                    signals.push(signal(format!("input:{}", name(input.item)), Read::Input(m, kind, input.item)));
                }
                for &(item, _) in &machine.results {
                    signals.push(signal(format!("output:{}", name(item)), Read::Output(m, item)));
                }
                signals.push(signal("state".into(), Read::MachineState(m)));
                signals.push(signal("craft".into(), Read::Craft(m)));
                signals.push(signal("bonus".into(), Read::Bonus(m)));
                signals.push(signal("produced".into(), Read::Produced(m, machine.total_crafted)));
                signals.push(signal("pending".into(), Read::Pending(m)));
                if let Some(b) = &machine.burner {
                    signals.push(signal("fuel".into(), Read::Fuel(m, b.fuel_item)));
                    signals.push(signal("burning".into(), Read::Burning(m)));
                }
                for count in [Count::CraftsStarted(m), Count::CraftCount(m), Count::Payouts(m), Count::Produced(m)] {
                    counters.push(Counter { count, entity: e, before: counted(world, count) });
                }
                entities.push((labels.machines[m].clone(), signals));
            }
            while let Some((_, c, (id, items))) = containers.next_if(|entity| entity.0 == copy) {
                let signals = items.iter().map(|&item| signal(format!("stock:{}", name(item)), Read::Stock(c, item))).collect();
                entities.push((id.clone(), signals));
            }
            while let Some((_, k)) = inserters.next_if(|entity| entity.0 == copy) {
                let e = entities.len();
                let signals = vec![
                    signal("state".into(), Read::InserterState(k)),
                    signal("enabled".into(), Read::Enabled(k)),
                    signal("hand".into(), Read::Hand(k)),
                    signal("hand-item".into(), Read::HandItem(k)),
                ];
                for count in [Count::PickedUp(k), Count::Dropped(k)] {
                    counters.push(Counter { count, entity: e, before: counted(world, count) });
                }
                entities.push((labels.inserters[k].0.clone(), signals));
            }
            while let Some((_, d, drill)) = drills.next_if(|entity| entity.0 == copy) {
                let signals = vec![signal("state".into(), Read::DrillState(d)), signal("buffer".into(), Read::DrillBuffer(d, drill.item))];
                entities.push((labels.drills[d].clone(), signals));
            }
        }
        let reads = entities.iter().map(|(_, s)| s.len()).sum::<usize>() as f64;
        let mut timeline = Timeline {
            entities,
            counters,
            events: Vec::new(),
            hands: world.inserters.iter().map(|a| a.held.map(|(i, _)| i)).collect(),
            points: 0.0,
            tick: 0.0,
            clipped: false,
            max_ticks: o.max_ticks.unwrap_or(24_000.0),
            max_points: o.max_points.unwrap_or(400_000.0),
            reads,
        };
        timeline.sample(world, 0.0);
        timeline
    }

    fn sample(&mut self, world: &World, tick: f64) {
        for (_, signals) in &mut self.entities {
            for s in signals {
                let value = read(world, s.read);
                if s.values.last().is_none_or(|&last| last.differs(value)) {
                    s.ticks.push(tick);
                    s.values.push(value);
                    self.points += 1.0;
                }
            }
        }
    }

    /// After a tick of the span (`record`, timeline-recording.ts 174-193)
    pub fn record(&mut self, world: &World) {
        if self.clipped {
            return;
        }
        // a whole tick is reserved, so clipping never leaves signals with different end times
        if self.tick >= self.max_ticks || self.points + self.reads + self.counters.len() as f64 > self.max_points {
            self.clipped = true;
            return;
        }
        self.tick += 1.0;
        let tick = self.tick;
        self.sample(world, tick);
        for c in &mut self.counters {
            let now = counted(world, c.count);
            let amount = now - c.before;
            if amount > 0.0 {
                let item = match c.count {
                    Count::Produced(m) => world.machines[m].output_item.map(Some),
                    Count::PickedUp(k) => Some(world.inserters[k].held.map(|(i, _)| i)),
                    Count::Dropped(k) => Some(self.hands[k]),
                    _ => None,
                };
                self.events.push(Event { entity: c.entity, kind: c.count.kind(), tick, amount, item });
                self.points += 1.0;
            }
            c.before = now;
        }
        for (k, a) in world.inserters.iter().enumerate() {
            self.hands[k] = a.held.map(|(i, _)| i);
        }
    }

    /// The recording's values (`recording`, timeline-recording.ts 195-198) as the answer gives them: `entities` by id with
    /// their signals by id, each `[ticks, values]`; `events` as `[entity id, kind, tick, amount, item]` (item absent:
    /// null and the kind's own; a pickup's empty hand: the undefined marker); the end tick, whether it was clipped, and
    /// the run's ticks before the recording and recorded ticks
    pub fn value(&self, world: &World, requested_ticks: f64, ticks_before_recording: f64) -> Value {
        use crate::codec::codec_number as n;
        let name = |item: Option<Item>| Value::String(item.map_or_else(String::new, |i| world.items[i].clone()));
        let val = |v: Val| match v {
            Val::Num(x) => n(x),
            Val::State(code) => Value::String(FACTORIO_STATE_NAMES[code as usize].into()),
            Val::Drill(code) => Value::String(if code == crate::world::DRILL_WORKING { "WORKING" } else { "DISABLED" }.into()),
            Val::Item(item) => name(item),
        };
        let entities: Vec<Value> = self
            .entities
            .iter()
            .map(|(id, signals)| {
                let signals: Vec<Value> = signals
                    .iter()
                    .map(|s| Value::Array(vec![Value::String(s.id.clone()), Value::Array(s.ticks.iter().map(|&t| n(t)).collect()), Value::Array(s.values.iter().map(|&v| val(v)).collect())]))
                    .collect();
                Value::Array(vec![Value::String(id.clone()), Value::Array(signals)])
            })
            .collect();
        let undefined = serde_json::json!({"~": "u"});
        let events: Vec<Value> = self
            .events
            .iter()
            .map(|e| {
                let item = match e.item {
                    None => Value::Null,
                    Some(None) if e.kind == "pickup" => undefined.clone(),
                    Some(item) => name(item),
                };
                Value::Array(vec![Value::String(self.entities[e.entity].0.clone()), Value::String(e.kind.into()), n(e.tick), n(e.amount), item])
            })
            .collect();
        serde_json::json!({
            "end_tick": n(self.tick),
            "truncated": self.clipped,
            "requested_ticks": n(requested_ticks),
            "ticks_before_recording": n(ticks_before_recording),
            "entities": entities,
            "events": events,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_differs_as_strict_inequality() {
        assert!(Val::Num(f64::NAN).differs(Val::Num(f64::NAN)));
        assert!(!Val::Num(-0.0).differs(Val::Num(0.0)));
        assert!(Val::Num(1.0).differs(Val::Num(2.0)));
        assert!(!Val::State(3).differs(Val::State(3)));
        assert!(Val::Item(None).differs(Val::Item(Some(0))));
    }

    #[test]
    fn options_read_with_undefined_members_absent() {
        let o = Options::parse(&serde_json::from_value(serde_json::json!({"window_cycle_ticks": 24, "settle_ticks": {"~": "u"}, "settle_window_cycles": 3})).unwrap()).expect("options");
        assert_eq!((o.window_cycle_ticks, o.settle_ticks, o.settle_window_cycles), (24.0, None, Some(3.0)));
        assert!(o.settles());
        assert!(!Options::parse(&serde_json::from_value(serde_json::json!({"window_cycle_ticks": 24})).unwrap()).expect("options").settles());
        assert!(Options::parse(&serde_json::from_value(serde_json::json!({"window_cycle_ticks": 24, "other": 1})).unwrap()).is_err());
    }
}
