use super::{Container, Item, Machine, World};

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
        let nearest = position.round();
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
    /// A control of the planner (inserter-enable-control-factory.ts, planning/controls.rs): a tree of nodes, the root first,
    /// children by index. It has no `isEnabledIn` (it does not look ahead) and is asked only where a hand's rule asks.
    Planned(Vec<Node>),
}

/// The inventory of a machine that a planner's control reads for an item put into it (`quantityPutInOf`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MachineInput {
    Ingredient,
    /// An ingredient that the machine also makes, which it keeps apart from its products
    SelfIngredient,
    Fuel,
}

impl MachineInput {
    fn quantity(self, machine: &Machine, item: Item) -> f64 {
        match self {
            Self::Ingredient => machine.inventory.get(item),
            Self::SelfIngredient => machine.self_inventory.get(item),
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
    SpanBudget { items: f64, span_ticks: f64, exact_span: Option<crate::fraction::Fraction>, slack: f64, span: Option<f64>, allowed: f64, start: i64 },
    /// `fromChestToMachineForItem`'s base: the chest gives the item and the machine holds less than `below` of it
    ChestFeeds { container: usize, machine: usize, input: MachineInput, item: Item, below: f64 },
    /// `fromChestToMachineForItem`'s release: the machine holds its limit of the item, or the chest is empty
    ChestStops { container: usize, machine: usize, input: MachineInput, item: Item, limit: f64 },
    /// `forDrill`'s base lambda: what the machine holds of the item (`quantityPutInOf`, `input`) less `minus` is
    /// below `below`
    PutInBelow { machine: usize, input: MachineInput, item: Item, minus: f64, below: f64 },
    /// `forDrill`'s release: the machine holds at least `at_least` of the item (`quantityPutInOf`, `input`)
    PutInAtLeast { machine: usize, input: MachineInput, item: Item, at_least: f64 },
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
    /// `trunk`: asked for one that takes from it, so the own slots of a car or a tank do not count
    ChestFullFor { container: usize, item: Item, trunk: bool },
    /// `fromBeltToMachine`'s count shared by an inserter's refills (`countDroppedHands`): the item it last saw in the hand
    /// and the hands of each item dropped so far, counted when the hand's item changes from it. In the tree, no node's child.
    HandsDropped { held: Option<Item>, counts: Vec<(Item, f64)> },
    /// `fromBeltToMachine`'s refill of one item (its lambda): on where what the machine holds of the item (`quantityPutInOf`,
    /// `input`) less `minus` falls below `below`, off at `limit` or once `planned` hands were dropped since it
    /// came on (`before` the count then). `counter` is the index of the inserter's `HandsDropped`.
    BeltRefill { counter: usize, machine: usize, input: MachineInput, item: Item, limit: f64, minus: f64, below: f64, planned: f64, refilling: bool, before: f64 },
    /// `latchedUntilLessThanMinimum`'s base: the machine holds at most `at_most` of the item (`quantityPutInOf`,
    /// `input`)
    PutInAtMost { machine: usize, input: MachineInput, item: Item, at_most: f64 },
}

fn budget_span_at(elapsed: i64, span_ticks: f64, exact_span: Option<crate::fraction::Fraction>) -> f64 {
    if let Some(span) = exact_span {
        let scaled = i128::from(elapsed) * span.denominator() as i128;
        scaled.div_euclid(span.numerator() as i128) as f64
    } else {
        (elapsed as f64 / span_ticks).floor()
    }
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
        Node::SpanBudget { items, span_ticks, exact_span, slack, span, allowed, start } => {
            let current = budget_span_at(now - *start, *span_ticks, *exact_span);
            if *span != Some(current) {
                // the ticks start over between the warm-up and the recorded run: one span more, as any other
                let passed = match *span {
                    Some(s) if current > s => current - s,
                    _ => 1.0,
                };
                *allowed = libm::fminimum(*allowed + passed * *items, picked + *items);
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
        &mut Node::PutInBelow { machine, input, item, minus, below } => input.quantity(&machines[machine], item) - minus < below,
        &mut Node::PutInAtLeast { machine, input, item, at_least } => input.quantity(&machines[machine], item) >= at_least,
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
        &mut Node::ChestFullFor { container, item, trunk: false } => containers[container].is_full_for(item),
        &mut Node::ChestFullFor { container, item, trunk: true } => containers[container].trunk_is_full_for(item),
        // no node's child: never asked (its refills count through it)
        Node::HandsDropped { .. } => true,
        &mut Node::BeltRefill { counter, machine, input, item, limit, minus, below, planned, refilling, before } => {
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
            let put_in = input.quantity(&machines[machine], item);
            let on = if refilling { !(put_in >= limit || dropped - before >= planned) } else { put_in - minus < below };
            if let Node::BeltRefill { refilling: r, before: b, .. } = &mut nodes[i] {
                if !refilling && on {
                    *b = dropped;
                }
                *r = on;
            }
            on
        }
        &mut Node::PutInAtMost { machine, input, item, at_most } => input.quantity(&machines[machine], item) <= at_most,
    }
}

/// What a preparation latch waits for
#[derive(Debug, Clone, PartialEq)]
pub enum Base {
    /// A machine's output is full (`Machine::output_is_full`)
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
                Base::OutputFull(m) => machines[*m].output_is_full(),
                Base::Full(c) => containers[*c].is_full(),
                Base::FullOf { container, items } if items.is_empty() => containers[*container].is_full(),
                Base::FullOf { container, items } => items.iter().all(|&item| containers[*container].trunk_is_full_for(item)),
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
                let (on, _) = clock_span(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now + ticks, &mut 0);
                #[cfg(feature = "wakecheck")]
                check_clock_answer(on, *window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now, ticks);
                on
            }
        }
    }

    /// `enabled_in`, answered from the clock's kept stretches where one holds `now + ticks`, else worked out and kept
    #[inline(always)]
    pub fn enabled_kept(&mut self, now: i64, ticks: i64) -> bool {
        match &mut self.kind {
            ControlKind::FloatClock(clock) => clock.enabled(now + ticks),
            ControlKind::Always => true,
            ControlKind::Never => false,
            ControlKind::Latch { .. } | ControlKind::Planned(_) => panic!("a latch or a planner's tree answers no tick ahead (no isEnabledIn)"),
            ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset, dark_until, memo } => {
                let (on, _) = memo.span_at(now + ticks, *offset, *dark_until, |near| clock_span(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now + ticks, near));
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
    /// Each slot: from, until, the answer, the last worked out first; an empty slot has `until <= from`
    spans: [(i64, i64, bool); 2],
    /// The window the last search found: only where the next one looks first (`window_at`), so any value gives the same answer
    near: u32,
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
    #[inline(always)]
    fn span_at(&mut self, t: i64, offset: i64, dark_until: i64, make: impl FnOnce(&mut u32) -> (bool, i64)) -> (bool, i64) {
        let kept = &mut self.0;
        if kept.offset != offset || kept.dark_until != dark_until {
            *kept = Kept { offset, dark_until, ..Kept::default() };
        }
        for &(from, until, on) in &kept.spans {
            if from <= t && t < until {
                return (on, until);
            }
        }
        let (on, until) = make(&mut kept.near);
        kept.spans = [(t, until, on), kept.spans[0]];
        (on, until)
    }
}

/// The clock's answer at World tick `t` (`enabled_in`'s: dark in the dark start, else `clock_ask`) and the end of the
/// stretch from `t` over which it holds, `next_change_after(t)`: one remainder and one search; at scale 1 no multiply or
/// divide. The windows are sorted, merged and disjoint (`clock_windows`), so the first window that ends at or after the
/// position holds it exactly where any window does. `near` is where the search looks first (`window_at`).
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn clock_span(window_cycle_ticks: i64, scale: i64, starts: &[i64], ends: &[i64], offset: i64, dark_until: i64, t: i64, near: &mut u32) -> (bool, i64) {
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
    let k = window_at(ends, position, *near as usize);
    *near = k as u32;
    if k < ends.len() && starts[k] <= position {
        let end = ends[k].min(window_cycle_ticks - 1);
        let until = if scale == 1 { t + (end - position) + 1 } else { t + (end - position) / scale + 1 };
        return (true, until);
    }
    let next = if k < starts.len() { starts[k] } else { window_cycle_ticks };
    let until = if scale == 1 { t + (next - position) } else { t + (next - position + scale - 1) / scale };
    (false, until)
}

/// The first window that ends at or after the position, `ends.len()` for none. A clock mostly runs on to the same window or
/// the next one, so `near` and the one after it are tried before the search; each is taken only if it is that window.
fn window_at(ends: &[i64], position: i64, near: usize) -> usize {
    let is_it = |k: usize| k <= ends.len() && (k == 0 || ends[k - 1] < position) && (k == ends.len() || position <= ends[k]);
    if is_it(near) {
        near
    } else if is_it(near + 1) {
        near + 1
    } else {
        ends.partition_point(|&end| end < position)
    }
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
    let (_, e) = memo.span_at(now, *offset, *dark_until, |near| clock_span(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now, near));
    #[cfg(feature = "wakecheck")]
    assert_eq!(e, next_change_after(*window_cycle_ticks, *scale, starts, ends, *offset, *dark_until, now), "a kept stretch's end at tick {now}");
    if e == i64::MAX {
        i64::MAX
    } else {
        e - 1 + i64::from(e == now + 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::World;
    use super::super::tests::{belt_machine, burner_machine, game_clock, slot_chest};

    /// Cases after `src/simulation/controls/enable-control.test.ts`: whole-tick windows, both ends inclusive, merged,
    /// across the window cycle's end
    #[test]
    fn clock_windows_on_whole_ticks() {
        let (starts, ends) = (vec![0, 52, 100], vec![1, 89, 113]);
        let ask = |t| clock_ask(384, 1, &starts, &ends, t);
        assert!(ask(0) && ask(1) && !ask(2) && !ask(51) && ask(52) && ask(89) && !ask(90) && ask(113) && !ask(114));
        assert!(ask(384) && ask(385) && !ask(386) && ask(384 + 52));
    }

    #[test]
    fn the_recorded_span_budget_resumes_after_skipped_ticks_and_sleep() {
        fn answers(warmup: i64, skipped: i64) -> Vec<bool> {
            let mut w = belt_machine("iron-gear-wheel", 16);
            w.inserters[0].control.kind = ControlKind::Planned(vec![Node::SpanBudget {
                items: 4.0, span_ticks: 10.0, exact_span: None, slack: 0.0, span: None, allowed: 0.0, start: 0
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
            Node::SpanBudget {items: 1.0, span_ticks: 1.0, exact_span: None, slack: 0.0, span: Some(4.0), allowed: 0.0, start: 0}];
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

    /// Wherever the search looks first, a window far off or past the last one too, it finds the window a plain search finds
    #[test]
    fn a_wrong_place_to_look_first_finds_the_same_window() {
        for ends in [vec![], vec![0], vec![4], vec![1, 2, 3], vec![0, 9, 10, 40, 41, 77]] {
            for position in 0..80 {
                let plain = ends.iter().position(|&end| position <= end).unwrap_or(ends.len());
                for near in 0..ends.len() + 3 {
                    assert_eq!(window_at(&ends, position, near), plain, "{ends:?} at {position} from {near}");
                }
            }
        }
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
                // mostly a step, now and then a jump of up to four cycles forwards or back
                let step = if next(20) == 0 { next(8 * w) - 4 * w } else { next(7) - 2 };
                now = (now + step).max(reset);
                // a copy goes its own way with what it kept, and the original must not notice
                if next(20) == 0 {
                    let mut copy = control.clone();
                    let at = reset + next(4 * w);
                    assert_eq!(copy.enabled_kept(at, 0), control.enabled_in(at, 0), "a copy at {at}: w {w} scale {scale} {starts:?} {ends:?} dark {dark_until} reset {reset}");
                    if next(2) == 0 { control = copy; }
                }
                for ticks in [0, 1] {
                    let tick = now - reset + ticks;
                    let plain = !(tick < dark_until && tick >= 0) && clock_ask(w, scale, &starts, &ends, tick);
                    assert_eq!(control.enabled_kept(now, ticks), plain, "kept: w {w} scale {scale} {starts:?} {ends:?} dark {dark_until} reset {reset}: {now} + {ticks}");
                    assert_eq!(control.enabled_in(now, ticks), plain, "worked out: w {w} scale {scale} {starts:?} {ends:?} dark {dark_until} reset {reset}: {now} + {ticks}");
                    asked += 1;
                }
                let (on, until) = clock_span(w, scale, &starts, &ends, -reset, dark_until, now, &mut 0);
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
        let mut fuel = latch(MachineInput::Fuel, coal);
        let mut ingredient = latch(MachineInput::Ingredient, ore);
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
        chests[0].take(coal, 1.0).unwrap();
        assert!(ask(&mut fuel, &machines, &chests), "the source still has ore");
        assert!(!ask(&mut ingredient, &machines, &chests));
        machines[0].inventory.set(coal, 0.0);
        machines[0].fuel_inventory.set(coal, 5.0);
        assert!(!ask(&mut fuel, &machines, &chests), "the fuel slot reached its limit");
        machines[0].fuel_inventory.set(coal, 0.0);
        assert!(!ask(&mut fuel, &machines, &chests), "ore alone cannot start the coal latch");
        chests[0] = slot_chest(vec![(Some(coal), 1.0)]);
        assert!(ask(&mut fuel, &machines, &chests));
        chests[0].take(coal, 1.0).unwrap();
        assert!(!ask(&mut fuel, &machines, &chests), "the entire source is empty");
    }
}

type Res<T> = Result<T, String>;

/// Construct the clock of this duration. The decimal search applies only when the duration has no exact pair.
pub(crate) fn clock_kind(w: f64, ranges: &[(f64, f64)], exact: Option<crate::fraction::Fraction>, dark_until: i64) -> Res<ControlKind> {
    let (window_cycle_ticks, scale, starts, ends) = if w.fract() == 0.0 {
        clock_windows(w, ranges)?
    } else {
        let pair = match exact {
            Some(period) => exact_subtick_clock(period),
            None => subtick_clock_for_window_cycle(w),
        };
        let Some((p, q)) = pair else {
            return Ok(ControlKind::FloatClock(crate::world::FloatClock { period: w, ranges: merged_clock_windows(ranges), offset: 0, dark_until }));
        };
        if p == 0 {
            return Err(format!("a part-tick clock of {w} ticks, whose p/q has p = 0"));
        }
        scaled_clock_windows(p, q, ranges)
    };
    Ok(ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset: 0, dark_until, memo: Default::default() })
}

/// A clock's windows as `ClockWindows` keeps them (enable-control.ts 171-186): sorted by start (stable), merged where a
/// start is not past the last end, an end past the window cycle kept (a configured clock's ranges come clamped by its
/// factory, a planner's do not; no position reaches past the cycle, so both answer alike); then (window cycle, scale,
/// starts, ends) as `clock_ask` reads them: on a whole-tick window cycle (scale 1) each window as the whole ticks inside it
/// (`wholeBounds`, as the exported deciders are open for and the run cache answers), one with none dropped; else the whole
/// 1/q ticks of each window on p/q ticks (`SubtickPositions`).
pub fn clock_windows(w: f64, ranges: &[(f64, f64)]) -> Res<(i64, i64, Vec<i64>, Vec<i64>)> {
    if !(w.is_finite() && w > 0.0) {
        return Err(format!("a clock on a window cycle of {w} ticks"));
    }
    let (w, scale) = if w.fract() == 0.0 && w < 2f64.powi(53) {
        (w as i64, 1)
    } else {
        // a p/q-tick window cycle (`SubtickPositions`): each merged window as the whole 1/q ticks inside it
        let (p, q) = subtick_clock_for_window_cycle(w).ok_or("a part-tick clock with no small p/q (the float path)")?;
        if p == 0 {
            // a window cycle under 1e-6 ticks: TypeScript's positions are then NaN (a modulus of 0); the core's would divide by 0
            return Err(format!("a part-tick clock of {w} ticks, whose p/q has p = 0"));
        }
        (p, q)
    };
    Ok(scaled_clock_windows(w, scale, ranges))
}

pub(crate) fn merged_clock_windows(ranges: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut sorted = ranges.to_vec();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for (start, end) in sorted {
        match merged.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    merged
}

fn scaled_clock_windows(period: i64, scale: i64, ranges: &[(f64, f64)]) -> (i64, i64, Vec<i64>, Vec<i64>) {
    let (starts, ends) = merged_clock_windows(ranges).into_iter()
        .filter_map(|(s, e)| whole_bounds(s * scale as f64, e * scale as f64)).unzip();
    (period, scale, starts, ends)
}

/// The exact pair takes precedence over the decimal search, even when it cannot fit a subtick clock.
pub(crate) fn exact_subtick_clock(period: crate::fraction::Fraction) -> Option<(i64, i64)> {
    let (p, q) = (period.numerator(), period.denominator());
    ((2.0..=1000.0).contains(&q) && p * q < 2147483648.0).then_some((p as i64, q as i64))
}

/// `subtickClockForWindowCycle` (common/subtick-window-cycle.ts 19-36) from the float alone (no run gives the exact
/// ratio): a window cycle that is not whole as p/q ticks, the first q of 2 to 1000 with p = `Math.round(w q)` within 1e-6
/// of it and p q under 2^31; none for a whole one or where no q fits
pub fn subtick_clock_for_window_cycle(w: f64) -> Option<(i64, i64)> {
    if w.fract() == 0.0 {
        return None;
    }
    (2..=1000i64).find_map(|q| {
        let p = (w * q as f64).round();
        ((p / q as f64 - w).abs() < 1e-6 && p * (q as f64) < 2f64.powi(31)).then_some((p as i64, q))
    })
}

/// `wholeBounds` (subtick-window-cycle.ts 42-46): the whole values inside a window with these bounds, rounded inward
fn whole_bounds(start: f64, end: f64) -> Option<(i64, i64)> {
    let (s, e) = ((start - 1e-9).ceil(), (end + 1e-9).floor());
    (s <= e).then_some((s as i64, e as i64))
}

/// The nodes of every planner's tree a run installed: the inserters', then the drills' (`useControls`' order)
fn trees_mut(world: &mut World) -> impl Iterator<Item = &mut Vec<Node>> {
    let controls = world.inserters.iter_mut().map(|a| &mut a.control).chain(world.drills.iter_mut().map(|d| &mut d.control));
    controls.filter_map(|c| match &mut c.kind {
        ControlKind::Planned(nodes) => Some(nodes),
        _ => None,
    })
}

/// Check runs the plan from empty. A fractional feed budget repeats after the
/// numerator of its exact span ticks, when a whole number of spans has passed.
pub(crate) fn exact_check_budgets(world: &mut World, plan: &crate::plan::Plan) -> Res<()> {
    let spans = plan.transfers.iter().map(|transfer| {
        plan.ticks_of_cycles(transfer.total.denominator())
    }).collect::<Res<Vec<_>>>()?;
    for node in trees_mut(world).flatten() {
        if let Node::SpanBudget { span_ticks, exact_span, .. } = node {
            *exact_span = spans.iter().copied().find(|span|
                span.denominator() > 1.0 && span.to_decimal() == *span_ticks);
        }
    }
    Ok(())
}

/// `resetAll` over the planner clocks inside the trees: each counts from this tick
pub fn reset_planner_clocks(world: &mut World) {
    let tick = world.tick;
    for nodes in trees_mut(world) {
        for node in nodes {
            match node {
                Node::Clock { offset, .. } => *offset = -tick,
                Node::FloatClock(clock) => clock.reset(tick, 0),
                _ => {}
            }
        }
    }
}

/// `relative_tick.start` moved: every span budget counts the run's ticks from this tick
pub fn set_relative_start(world: &mut World, start: i64) {
    for nodes in trees_mut(world) {
        for node in nodes {
            if let Node::SpanBudget { start: s, .. } = node {
                *s = start;
            }
        }
    }
}

/// `skipRepeatedTicks`: each span budget's span moved on by the ticks a warm-up's stop left out (whole spans, asserted)
pub fn skip_repeated_ticks(world: &mut World, ticks: i64) -> Res<()> {
    if ticks <= 0 {
        return Ok(());
    }
    for nodes in trees_mut(world) {
        {
            for node in nodes {
                if let Node::SpanBudget { span: Some(span), span_ticks, exact_span, .. } = node {
                    let spans = match exact_span {
                        Some(exact) if ticks % exact.numerator() as i64 == 0 =>
                            budget_span_at(ticks, *span_ticks, *exact_span),
                        _ => ticks as f64 / *span_ticks,
                    };
                    if spans.fract() != 0.0 {
                        return Err(format!("A warm-up's stop left out {ticks} ticks, no whole number of spans of {span_ticks}"));
                    }
                    *span += spans;
                }
            }
        }
    }
    Ok(())
}

/// Whether the control holds a planner clock (one never runs through the steps of a run)
pub fn has_planner_clock(control: &Control) -> bool {
    match &control.kind {
        ControlKind::Planned(nodes) => nodes.iter().any(|n| matches!(n, Node::Clock { .. } | Node::FloatClock(_))),
        ControlKind::FloatClock(_) | ControlKind::Clock { .. } => !control.is_game_clock,
        _ => false,
    }
}

/// `controlRepeatOf` over a tree: the whole-tick repeats of its clocks (a p/q clock's p, `wholeTicksOf`) and the spans of
/// its budgets, in walk order
pub fn repeats_of(nodes: &[Node], i: usize, clocks: &mut Vec<Option<i64>>, periods: &mut Vec<f64>) {
    match &nodes[i] {
        Node::Clock { window_cycle_ticks, .. } => clocks.push(Some(*window_cycle_ticks)),
        Node::FloatClock(_) => clocks.push(None),
        Node::SpanBudget { span_ticks, exact_span, .. } => periods.push(exact_span.map_or(*span_ticks, |span| span.numerator())),
        Node::Latched { base, release, .. } => {
            repeats_of(nodes, *base, clocks, periods);
            repeats_of(nodes, *release, clocks, periods);
        }
        Node::All(c) | Node::Any(c) => c.iter().for_each(|&k| repeats_of(nodes, k, clocks, periods)),
        _ => {}
    }
}

/// `controlsKeyOf`'s part of one tree, walked as `controlRepeatOf` walks it: a latch's bit, then its base and release; a
/// budget's spans since (a tag for none yet) and what it allows over what was picked up
pub fn key_words(nodes: &[Node], i: usize, now: i64, picked: f64, word: &dyn Fn(f64) -> u64, out: &mut Vec<u64>) {
    match &nodes[i] {
        Node::Latched { latched, base, release } => {
            out.push(*latched as u64);
            key_words(nodes, *base, now, picked, word, out);
            key_words(nodes, *release, now, picked, word, out);
        }
        Node::All(c) | Node::Any(c) => c.iter().for_each(|&k| key_words(nodes, k, now, picked, word, out)),
        Node::SpanBudget { span_ticks, exact_span, span, allowed, start, .. } => {
            match span {
                None => out.push(0),
                Some(s) => out.extend([1, word(budget_span_at(now - start, *span_ticks, *exact_span) - s)]),
            }
            out.push(word(allowed - picked));
        }
        // a refill's key (`${held_item_name};${refilling ? since : "-"}`): the item its count last saw in the hand (0 for
        // none), then 0 where it does not refill, else 1 and the hands of its item dropped since it came on
        Node::BeltRefill { counter, item, refilling, before, .. } => {
            let (held, dropped) = match &nodes[*counter] {
                Node::HandsDropped { held, counts } => (held.map_or(0, |h| h as u64 + 1), counts.iter().find(|(i, _)| i == item).map_or(0.0, |(_, n)| *n)),
                _ => (0, 0.0),
            };
            out.push(held);
            if *refilling {
                out.extend([1, word(dropped - before)]);
            } else {
                out.push(0);
            }
        }
        _ => {}
    }
}
