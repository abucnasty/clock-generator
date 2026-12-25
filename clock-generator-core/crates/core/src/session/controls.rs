//! A run of requests often varies only the inserters' enable controls.
//! Keep one parsed config and the literal JSON between those members.
//! A mismatch falls back to the full reader, including all its diagnostics.

use super::Build;
use crate::contracts::config::EnableControl;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::sync::{Arc, Weak};

pub(super) struct Pattern {
    // The ordinary build cache alone owns the config, including its eviction.
    base: Weak<Build>,
    prefixes: Vec<(usize, Box<str>)>,
    tail: Box<str>,
}

#[derive(Deserialize)]
struct Layout<'a> {
    #[serde(borrow)]
    inserters: Vec<Arm<'a>>,
}

#[derive(Deserialize)]
struct Arm<'a> {
    #[serde(borrow)]
    overrides: Option<Overrides<'a>>,
}

#[derive(Deserialize)]
struct Overrides<'a> {
    #[serde(borrow)]
    enable_control: Option<&'a RawValue>,
}

impl Pattern {
    pub(super) fn of(text: &str, base: &Arc<Build>) -> Option<Self> {
        // Find only actual inserter control values in the validated config.
        // A similarly named key in a drill or in metadata stays literal.
        let layout: Layout = serde_json::from_str(text).ok()?;
        let mut prefixes = Vec::new();
        let mut from = 0;
        for (i, arm) in layout.inserters.into_iter().enumerate() {
            let Some(value) = arm.overrides.and_then(|o| o.enable_control) else { continue };
            let raw = value.get();
            let start = raw.as_ptr().addr().checked_sub(text.as_ptr().addr())?;
            let prefix = text.get(from..start)?;
            if !prefix.ends_with(r#""enable_control":"#) { return None; }
            prefixes.push((i, prefix.into()));
            from = start + raw.len();
        }
        if prefixes.is_empty() { return None; }
        Some(Self { base: Arc::downgrade(base), prefixes, tail: text[from..].into() })
    }

    pub(super) fn read(&mut self, mut text: &str) -> Option<Arc<Build>> {
        if !text.ends_with(self.tail.as_ref()) { return None; }
        let mut controls = Vec::with_capacity(self.prefixes.len());
        for (i, prefix) in &self.prefixes {
            text = text.strip_prefix(prefix.as_ref())?;
            if !text.starts_with('{') { return None; }
            let mut input = serde_json::Deserializer::from_str(text).into_iter::<EnableControl>();
            let control = input.next()?.ok()?;
            // Leave unsupported conditions, markers, duplicate fields and
            // malformed controls to the ordered config reader.
            if control.mode == "CONDITIONAL" { return None; }
            controls.push((*i, control));
            text = &text[input.byte_offset()..];
        }
        if text != self.tail.as_ref() { return None; }
        let base = self.base.upgrade()?;
        let mut config = base.config.clone();
        for (i, control) in controls {
            config.inserters.get_mut(i)?.overrides.as_mut()?.enable_control = Some(control);
        }
        let build = Arc::new(Build { config, world_key: base.world_key.clone() });
        self.base = Arc::downgrade(&build);
        Some(build)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Builds;
    use serde_json::json;

    fn input() -> String {
        let arm = |id: u64| json!({
            "id": id, "source": {"id": 1, "type": "belt"}, "sink": {"id": 1, "type": "machine"},
            "overrides": {"enable_control": {"mode": "ALWAYS"}}
        });
        json!({
            "machines": [], "belts": [], "inserters": [arm(1), arm(2)],
            "setpoint": {"item": {"name": "iron-plate", "quality": "normal"}},
            "overrides": {"enable_control": {"mode": "metadata"}}
        }).to_string()
    }

    #[test]
    fn only_control_bodies_can_change_and_the_previous_read_is_unchanged() {
        let mut builds = Builds::default();
        let text = input();
        let first = builds.read(&text).unwrap();
        let changed = text.replacen(r#"{"mode":"ALWAYS"}"#, r#"{"mode":"CLOCKED","ranges":[{"start":3,"end":5}],"window_cycle_ticks":10}"#, 1)
            .replace("ALWAYS", "NEVER");
        let next = builds.read(&changed).unwrap();
        assert!(Arc::ptr_eq(&first.world_key, &next.world_key));
        assert_eq!(next.world_key, Builds::default().read(&changed).unwrap().world_key);
        let mode = |build: &Build, i: usize| build.config.inserters[i].overrides.as_ref().unwrap().enable_control.as_ref().unwrap().mode.clone();
        assert_eq!(mode(&first, 0), "ALWAYS");
        assert_eq!(mode(&next, 0), "CLOCKED");
        assert_eq!(mode(&next, 1), "NEVER");
        let pattern = builds.controls.as_mut().unwrap();
        assert!(pattern.read(&text.replace("metadata", "ALWAYS")).is_none());
        assert!(pattern.read(&text.replace("iron-plate", "stone")).is_none());
        assert!(pattern.read(&text.replace("machine", "chest")).is_none());
        assert!(pattern.read(&format!("{text}x")).is_none());
    }

    /// Every value below `value`, by its JSON pointer
    fn pointers(value: &serde_json::Value, at: String, into: &mut Vec<String>) {
        match value {
            serde_json::Value::Object(o) => o.iter().for_each(|(k, v)| pointers(v, format!("{at}/{k}"), into)),
            serde_json::Value::Array(a) => a.iter().enumerate().for_each(|(i, v)| pointers(v, format!("{at}/{i}"), into)),
            _ => {}
        }
        into.push(at);
    }

    #[test]
    fn a_config_changed_anywhere_but_in_an_inserters_control_is_parsed_again() {
        let mut base: serde_json::Value = serde_json::from_str(&input()).unwrap();
        base["inserters"][1]["overrides"]["enable_control"] = json!({"mode": "CLOCKED", "window_cycle_ticks": 10, "ranges": [{"start": 3, "end": 5}]});
        base["belts"] = json!([{"id": 1, "type": "turbo-transport-belt", "lanes": [{"ingredient": {"name": "iron-plate"}, "stack_size": 4}, {"stack_size": 4}]}]);
        let mut all = vec![];
        pointers(&base, String::new(), &mut all);
        let (mut reused, mut parsed) = (0, 0);
        for at in &all {
            for change in [json!(null), json!(7), json!("changed"), json!({"mode": "NEVER"}), json!({"~": "u"})] {
                let mut changed = base.clone();
                *changed.pointer_mut(at).unwrap() = change;
                if changed == base { continue; }
                let mut builds = Builds::default();
                builds.read(&base.to_string()).unwrap();
                let text = changed.to_string();
                let taken = builds.controls.as_mut().unwrap().read(&text);
                let steps: Vec<&str> = at.split('/').collect();
                let in_a_control = matches!(steps.as_slice(), ["", "inserters", _, "overrides", "enable_control", ..]);
                assert!(in_a_control || taken.is_none(), "{at}");
                if taken.is_some() { reused += 1 } else { parsed += 1 }
                // either way the answer is that of a session that never saw the other config
                let read = |builds: &mut Builds| builds.read(&text).map(|build| build.world_key.clone());
                assert_eq!(read(&mut builds), read(&mut Builds::default()), "{at}");
            }
        }
        assert!(reused > 0 && parsed > reused, "{reused} reused, {parsed} parsed");
    }

    #[test]
    fn a_pattern_does_not_keep_evicted_builds_alive() {
        let mut builds = Builds::default();
        let text = input();
        let first = Arc::downgrade(&builds.read(&text).unwrap());
        for i in 0..super::super::BUILDS_KEPT {
            builds.read(&text.replace("ALWAYS", &format!("arm{i}"))).unwrap();
        }
        assert!(first.upgrade().is_none());
        let pattern = builds.controls.as_mut().unwrap();
        assert!(pattern.read(&text).is_some());
    }

    #[test]
    fn the_full_reader_still_handles_markers_duplicates_and_refusals() {
        let text = input();
        let mut builds = Builds::default();
        builds.read(&text).unwrap();
        for body in [r#"{"mode":"CONDITIONAL"}"#, r#"{"mode":"ALWAYS","mode":"NEVER"}"#, r#"{"~":"u"}"#,
            r#"{"mode":"ALWAYS","ranges":{"~":"u"}}"#, r#"{"mode":"CLOCKED","extra":3}"#, r#"{"mode":0}"#]
        {
            let changed = text.replacen(r#"{"mode":"ALWAYS"}"#, body, 1);
            assert!(builds.controls.as_mut().unwrap().read(&changed).is_none());
            assert_eq!(builds.read(&changed).err(), Builds::default().read(&changed).err());
        }
    }
}
