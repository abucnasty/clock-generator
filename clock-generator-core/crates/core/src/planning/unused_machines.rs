//! The machines of the target that the plan gives no work, with what only feeds them, and the inserters that serve
//! nothing else: the clock keeps those off, but for the ones the config sets.
use super::{MachineItems, PlanBuild, PlanInserter, PlanMachine, Transfer};
use crate::ItemRef;

/// A machine the clock does not use, with the inserters that serve only machines like it
#[derive(Clone, Debug, PartialEq)]
pub struct UnusedMachine {
    pub machine: String,
    /// Off for the whole clock
    pub off: Vec<String>,
    /// On the control that the config sets
    pub kept: Vec<String>,
}

/// Where an item goes from a place in the build
#[derive(Default)]
pub(super) struct Reach {
    pub machines: Vec<String>,
    /// It also stays somewhere that nothing takes it from, or a belt takes it out of the build
    pub leaves: bool,
}

/// Follows `item` from `node`, where inserter `from` drops it if one does: into a machine, or out of a container or off a
/// belt by every inserter that carries it, over any number of steps
pub(super) fn reach(b: &PlanBuild, node: &str, from: Option<&PlanInserter>, item: &ItemRef) -> Reach {
    let mut reach = Reach::default();
    let mut places = vec![(node, from)];
    let mut at = 0;
    while let Some(&(node, dropped_by)) = places.get(at) {
        at += 1;
        if b.is_machine(node) {
            if !reach.machines.iter().any(|m| m == node) {
                reach.machines.push(node.to_string());
            }
            continue;
        }
        let exported = |(belt, lanes): &(String, Vec<(Option<ItemRef>, Option<f64>)>)|
            belt == node && lanes.iter().any(|(i, rate)| i.as_ref() == Some(item) && rate.is_some_and(|r| r > 0.0));
        let mut taken = false;
        for next in b.inserters.iter().filter(|n| n.carries(item)) {
            let through_splitter = dropped_by.is_some_and(|a| next.splitter_feeds.iter().any(|(feeder, i)| *feeder == a.key && i == item));
            if next.source == node || through_splitter {
                taken = true;
                if !places.iter().any(|(_, by)| by.is_some_and(|by| by.key == next.key)) {
                    places.push((&next.sink, Some(next)));
                }
            }
        }
        reach.leaves |= !taken || b.belt_lane_exports.iter().any(exported);
    }
    reach
}

/// The unused machines of a target that counts an item made, in the build's order
pub(super) fn unused_machines(b: &PlanBuild, targets: &[&PlanMachine], made: &MachineItems, transfers: &[Transfer]) -> Vec<UnusedMachine> {
    let idle = |m: &PlanMachine| made.iter().any(|(key, items)| *key == m.key && items.numerator() <= 0.0);
    let is_target = |m: &PlanMachine| targets.iter().any(|t| t.key == m.key);
    if !targets.iter().any(|m| idle(m)) {
        return vec![];
    }
    let mut unused: Vec<&PlanMachine> = b.machines.iter().filter(|m| idle(m)).collect();
    // what feeds only unused machines: every result goes to them alone, and only a by-product may stay elsewhere
    loop {
        let feeds_only = |m: &PlanMachine| {
            let only = |machines: &[String]| machines.iter().all(|key| unused.iter().any(|u| u.key == *key));
            let outlets = b.inserters.iter().filter(|a| a.source == m.key).flat_map(|a| a.items.iter().map(move |i| (a.sink.as_str(), Some(a), i)))
                .chain(m.target.iter().flat_map(|t| m.outputs.iter().map(move |o| (t.as_str(), None, &o.item))));
            let mut main_goes = false;
            outlets.map(|(node, by, item)| (item, reach(b, node, by, item))).all(|(item, to)| {
                main_goes |= item == m.main();
                only(&to.machines) && (item != m.main() || !to.leaves)
            }) && main_goes
        };
        let left: Vec<&PlanMachine> = unused.iter().copied().filter(|m| is_target(m) || feeds_only(m)).collect();
        let settled = left.len() == unused.len();
        unused = left;
        if settled {
            break;
        }
    }
    // of those, the ones that lead to an unused machine of the target
    let mut machines: Vec<&PlanMachine> = unused.iter().copied().filter(|m| is_target(m)).collect();
    while let Some(next) = unused.iter().copied().find(|m| !machines.iter().any(|k| k.key == m.key) && {
        let node_of = b.inserters.iter().filter(|a| a.source == m.key && a.carries(m.main())).map(|a| (a.sink.as_str(), Some(a)))
            .chain(m.target.iter().map(|t| (t.as_str(), None)));
        node_of.flat_map(|(node, by)| reach(b, node, by, m.main()).machines).any(|key| machines.iter().any(|k| k.key == key))
    }) {
        machines.push(next);
    }
    let is_unused = |key: &str| machines.iter().any(|m| m.key == key);
    let mut serving: Vec<(&PlanInserter, Vec<String>)> = Vec::new();
    let idle_arm = |a: &PlanInserter| !a.items.is_empty() && !transfers.iter().any(|t| t.entity == a.key && t.total.numerator() > 0.0);
    for a in b.inserters.iter().filter(|a| idle_arm(a)) {
        let to: Vec<Reach> = a.items.iter().map(|i| reach(b, &a.sink, Some(a), i)).collect();
        let mut served: Vec<String> = to.iter().flat_map(|r| r.machines.clone()).collect();
        let from_unused = is_unused(&a.source);
        if served.iter().all(|m| is_unused(m)) && (from_unused || !served.is_empty() && !to.iter().any(|r| r.leaves)) {
            served.extend(from_unused.then(|| a.source.clone()));
            serving.push((a, served));
        }
    }
    // what is in use puts the item there, and nothing else takes it: without this inserter it would fill up
    let drains = |a: &PlanInserter, serving: &[(&PlanInserter, Vec<String>)]| {
        let serves = |key: &str| serving.iter().any(|(s, _)| s.key == key);
        a.items.iter().any(|item| {
            let supplied = if b.is_machine(&a.source) { !is_unused(&a.source) } else {
                (a.source.starts_with("belt:") || b.finite_chests.contains(&a.source)) && (
                    b.machines.iter().any(|m| m.target.as_ref() == Some(&a.source) && !is_unused(&m.key) && m.outputs.iter().any(|o| o.item == *item))
                    || b.inserters.iter().any(|f| f.sink == a.source && f.carries(item) && !serves(&f.key))
                    // a drill fills a container that its other takers may empty, but nothing in use depends on one that fills only what serves unused machines
                    || (b.drills.iter().any(|d| d.target == a.source && d.item == *item) && b.inserters.iter().any(|t| t.source == a.source && !serves(&t.key))))
            };
            supplied && !b.inserters.iter().any(|t| t.source == a.source && t.carries(item) && !serves(&t.key))
        })
    };
    while let Some(at) = serving.iter().position(|(a, _)| drains(a, &serving)) {
        serving.remove(at);
    }
    // what takes on from a container or a belt that only unused machines fill
    loop {
        let next = b.inserters.iter().filter(|a| idle_arm(a) && !b.is_machine(&a.source) && !serving.iter().any(|(s, _)| s.key == a.key)).find_map(|a| {
            let placers: Vec<&String> = b.machines.iter().filter(|m| m.target.as_ref() == Some(&a.source)).map(|m| &m.key).collect();
            let fillers: Vec<&PlanInserter> = b.inserters.iter().filter(|f| f.sink == a.source).collect();
            let served: Vec<Option<&Vec<String>>> = fillers.iter().map(|f| serving.iter().find(|(s, _)| s.key == f.key).map(|(_, m)| m)).collect();
            let mut from: Vec<String> = served.iter().copied().flatten().flatten().cloned().collect();
            from.extend(placers.iter().map(|key| key.to_string()));
            let only = !from.is_empty() && served.iter().all(|s| s.is_some()) && from.iter().all(|key| is_unused(key))
                && !b.drills.iter().any(|d| d.target == a.source) && (a.source.starts_with("belt:") || b.finite_chests.contains(&a.source));
            let elsewhere = a.items.iter().any(|i| reach(b, &a.sink, Some(a), i).machines.iter().any(|m| !is_unused(m)));
            (only && !elsewhere).then_some((a, from))
        });
        let Some(found) = next else { break };
        serving.push(found);
    }
    b.machines.iter().filter(|m| is_unused(&m.key)).map(|m| {
        let of = |set: bool| b.inserters.iter().filter(|a| a.set_by_config == set && serving.iter().any(|(s, served)| s.key == a.key && served.contains(&m.key)))
            .map(|a| a.key.clone()).collect();
        UnusedMachine { machine: m.key.clone(), off: of(false), kept: of(true) }
    }).collect()
}
