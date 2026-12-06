//! Planner control compilation and operations on the clock trees installed in a world.
#![forbid(unsafe_code)]

pub(crate) mod controls;
pub(crate) mod plan;

pub use controls::{controls_of, PlannerControls};
pub(crate) use controls::{output_mode_is_normal, reduce_ranges, unplanned_clock};
use crate::world::{Control, ControlKind, Node, World};

type Res<T> = Result<T, String>;

/// The nodes of every planner's tree a run installed: the inserters', then the drills' (`useControls`' order)
fn trees_mut(world: &mut World) -> impl Iterator<Item = &mut Vec<Node>> {
    let controls = world.inserters.iter_mut().map(|a| &mut a.control).chain(world.drills.iter_mut().map(|d| &mut d.control));
    controls.filter_map(|c| match &mut c.kind {
        ControlKind::Planned(nodes) => Some(nodes),
        _ => None,
    })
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
                if let Node::SpanBudget { span: Some(span), span_ticks, .. } = node {
                    let spans = ticks as f64 / *span_ticks;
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
        Node::SpanBudget { span_ticks, .. } => periods.push(*span_ticks),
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
        Node::SpanBudget { span_ticks, span, allowed, start, .. } => {
            match span {
                None => out.push(0),
                Some(s) => out.extend([1, word(((now - start) as f64 / span_ticks).floor() - s)]),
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
