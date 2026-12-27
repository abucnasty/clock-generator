//! The inserters of a ring of containers and belts that pass an item around: which of them only bring back what the ring
//! gave (balance-rings.ts). The balance gives these no share.
use super::{Edge, From, ItemRef, Via, View};

impl View<'_> {
    pub(super) fn source_of(&self, entity: &str) -> &From {
        &self.edges.iter().find(|e| e.entity == entity).expect("an edge").from
    }

    pub(super) fn splitter_feeds_of(&self, entity: &str) -> &[(String, ItemRef)] {
        self.build.inserters.iter().find(|a| a.key == entity).map_or(&[], |a| a.splitter_feeds.as_slice())
    }

    /// splitterFeedersOf: the inserters that bring an item to a belt pickup through a splitter
    fn splitter_feeders_of<'s>(&'s self, entity: &str) -> impl Iterator<Item = (&'s str, &'s ItemRef)> {
        self.splitter_feeds_of(entity).iter().filter(|(filler, item)| self.carries(filler, item)).map(|(filler, item)| (filler.as_str(), item))
    }

    /// stepOf: what an inserter takes from, as a step of a path: its container or belt. A pickup that inserters feed through
    /// a splitter is a step of its own, as it gets items that the other pickups of its belt do not
    pub(super) fn step_of<'s>(&'s self, entity: &'s str) -> &'s str {
        if self.splitter_feeders_of(entity).next().is_some() {
            return entity;
        }
        match self.source_of(entity) {
            From::Machine(place) | From::Container(place) | From::Lane(place) => place,
        }
    }

    /// The container or belt of a step of a path
    fn place_of<'s>(&'s self, step: &'s str) -> &'s str {
        match self.edges_of(step).next().map(|e| &e.from) {
            Some(From::Machine(place) | From::Container(place) | From::Lane(place)) => place,
            None => step,
        }
    }

    /// isInRing: whether an item that an inserter drops can come back to the place it takes from, by way of other inserters
    pub(super) fn is_in_ring(&self, inserter: &str) -> bool {
        self.edges_of(inserter).any(|Edge { item, .. }| {
            let mut before = vec![inserter];
            let mut at = 0;
            while at < before.len() {
                let entity = before[at];
                at += 1;
                let (From::Container(place) | From::Lane(place)) = self.source_of(entity) else { continue };
                let fillers = self.into(place).filter(|e| e.via == Via::Inserter && e.item == *item).map(|e| e.entity.as_str());
                for filler in fillers.chain(self.splitter_feeders_of(entity).filter(|(_, carried)| *carried == item).map(|(filler, _)| filler)) {
                    if filler == inserter {
                        return true;
                    }
                    if !before.contains(&filler) {
                        before.push(filler);
                    }
                }
            }
            false
        })
    }

    /// onlyBringsBack: whether all that an inserter can bring of the item comes from the places in `path`: none from a
    /// machine, a drill, an infinity chest that gives it, or a container or belt that nothing in the build fills with it
    pub(super) fn only_brings_back(&self, entity: &str, item: &ItemRef, path: &[&str]) -> bool {
        let mut passed = path.to_vec();
        let mut inserters = vec![entity];
        let mut comes_back = false;
        while let Some(inserter) = inserters.pop() {
            let (From::Container(place) | From::Lane(place)) = self.source_of(inserter) else { return false };
            let step = self.step_of(inserter);
            comes_back |= path.iter().any(|passed| self.place_of(passed) == place);
            if passed.contains(&step) {
                continue;
            }
            passed.push(step);
            if self.build.is_constant_supply_of(place, item) {
                return false;
            }
            let before = inserters.len();
            for edge in self.into(place).filter(|e| e.item == *item) {
                if edge.via == Via::Placement {
                    return false;
                }
                inserters.push(&edge.entity);
            }
            inserters.extend(self.splitter_feeders_of(inserter).filter(|(_, carried)| *carried == item).map(|(filler, _)| filler));
            if inserters.len() == before {
                return false;
            }
        }
        comes_back
    }

    /// ringClosersOf: of the inserters that fill the last place of `path` with the item, those that have no share, because
    /// they only bring back what the places of `path` gave. A belt that nothing else fills has the item from outside the
    /// build. A container that nothing else fills, and that is no infinity chest that gives it, still gets it from the
    /// inserters that take from a place not in `path`.
    pub(super) fn ring_closers<'s>(&self, fillers: impl Iterator<Item = &'s String>, item: &ItemRef, path: &[&str]) -> Vec<&'s String> {
        let (mut closers, others): (Vec<_>, Vec<_>) = fillers.partition(|filler| self.only_brings_back(filler, item, path));
        let place = path[path.len() - 1];
        let is_filled = !others.is_empty() || !place.starts_with("chest:") || self.build.is_constant_supply_of(place, item) || self.into(place).any(|e| e.via == Via::Placement && e.item == *item);
        if !is_filled {
            closers.retain(|filler| path.contains(&self.step_of(filler)));
        }
        closers
    }
}
