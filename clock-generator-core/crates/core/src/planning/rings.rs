//! The inserters of a ring of containers and belts that pass an item around: which of them only bring back what the ring
//! gave (balance-rings.ts). The balance gives these no share.
use super::{From, ItemRef, Via, View};

impl View<'_> {
    pub(super) fn source_of(&self, entity: &str) -> &From {
        &self.edges.iter().find(|e| e.entity == entity).expect("an edge").from
    }

    pub(super) fn splitter_feeds_of(&self, entity: &str) -> &[(String, ItemRef)] {
        self.build.inserters.iter().find(|a| a.key == entity).map_or(&[], |a| a.splitter_feeds.as_slice())
    }

    /// onlyBringsBack: whether all that an inserter can bring of the item comes from the places in `path`: none from a
    /// machine, a drill, or a container or belt that nothing in the build fills with it
    pub(super) fn only_brings_back(&self, entity: &str, item: &ItemRef, path: &[&str]) -> bool {
        let mut passed = path.to_vec();
        let mut inserters = vec![entity];
        let mut comes_back = false;
        while let Some(inserter) = inserters.pop() {
            let (From::Container(place) | From::Lane(place)) = self.source_of(inserter) else { return false };
            comes_back |= path.contains(&place.as_str());
            if passed.contains(&place.as_str()) {
                continue;
            }
            passed.push(place);
            let before = inserters.len();
            for edge in self.into(place).filter(|e| e.item == *item) {
                if edge.via == Via::Placement {
                    return false;
                }
                inserters.push(&edge.entity);
            }
            inserters.extend(self.splitter_feeds_of(inserter).iter().filter(|(filler, carried)| carried == item && self.carries(filler, item)).map(|(filler, _)| filler.as_str()));
            if inserters.len() == before {
                return false;
            }
        }
        comes_back
    }

    /// ringClosersOf: of the inserters that fill the last place of `path` with the item, those that have no share, because
    /// they only bring back what the places of `path` gave. A belt that nothing else fills has the item from outside the
    /// build. A container that nothing else fills still gets it from the inserters that take from a place not in `path`.
    pub(super) fn ring_closers<'s>(&self, fillers: impl Iterator<Item = &'s String>, item: &ItemRef, path: &[&str]) -> Vec<&'s String> {
        let (mut closers, others): (Vec<_>, Vec<_>) = fillers.partition(|filler| self.only_brings_back(filler, item, path));
        let place = path[path.len() - 1];
        let is_filled = !others.is_empty() || !place.starts_with("chest:") || self.into(place).any(|e| e.via == Via::Placement && e.item == *item);
        if !is_filled {
            closers.retain(|filler| matches!(self.source_of(filler), From::Container(place) | From::Lane(place) if path.contains(&place.as_str())));
        }
        closers
    }
}
