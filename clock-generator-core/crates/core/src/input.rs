//! Ordered JSON for input fields whose iteration or diagnostic text is observable.
//! A repeated name replaces its value at the original position, as in the host's JSON objects.
use serde::de::{DeserializeOwned, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use std::fmt;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Input {
    Object(Object),
    Array(Vec<Input>),
    Scalar(Value),
}

#[derive(Clone, Debug, Default)]
pub struct Object(pub Vec<(String, Input)>);

impl<'de> Deserialize<'de> for Object {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Entries;
        impl<'de> Visitor<'de> for Entries {
            type Value = Object;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Object, M::Error> {
                let mut entries: Vec<(String, Input)> = Vec::new();
                while let Some((name, value)) = map.next_entry()? {
                    if let Some((_, old)) = entries.iter_mut().find(|(k, _)| k == &name) {
                        *old = value;
                    } else {
                        entries.push((name, value));
                    }
                }
                Ok(Object(entries))
            }
        }
        deserializer.deserialize_map(Entries)
    }
}

impl Serialize for Object {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_map(self.0.iter().map(|(k, v)| (k, v)))
    }
}

impl fmt::Display for Input {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&serde_json::to_string(self).expect("an input value serializes"))
    }
}

impl Input {
    pub(crate) fn value(self) -> Value {
        match self {
            Self::Object(o) => Value::Object(o.0.into_iter().map(|(k, v)| (k, v.value())).collect()),
            Self::Array(items) => Value::Array(items.into_iter().map(Self::value).collect()),
            Self::Scalar(v) => v,
        }
    }
    pub(crate) fn get(&self, name: &str) -> Option<&Input> {
        match self {
            Self::Object(o) => o.0.iter().find(|(k, _)| k == name).map(|(_, v)| v),
            _ => None,
        }
    }
    pub(crate) fn field(&self, key: &str) -> &Input {
        self.get(key).unwrap_or(&Self::Scalar(Value::Null))
    }
    pub(crate) fn is_null(&self) -> bool {
        matches!(self, Self::Scalar(Value::Null))
    }
    pub(crate) fn scalar(&self) -> &Value {
        match self {
            Self::Scalar(v) => v,
            _ => &Value::Null,
        }
    }
    pub(crate) fn is_undefined(&self) -> bool {
        matches!(self, Self::Object(o) if o.0.len() == 1 && self.get("~").is_some_and(|v| v.scalar() == "u"))
    }
    pub(crate) fn decode<T: DeserializeOwned>(&self) -> Result<T, String> {
        // The former Value deserializer reported semantic errors without source coordinates.
        serde_json::from_str(&self.to_string()).map_err(|e| {
            let suffix = format!(" at line {} column {}", e.line(), e.column());
            let text = e.to_string();
            text.strip_suffix(&suffix).unwrap_or(&text).to_owned()
        })
    }
}

impl Object {
    pub(crate) fn get(&self, name: &str) -> Option<&Input> {
        self.0.iter().find(|(k, _)| k == name).map(|(_, v)| v)
    }
    pub(crate) fn remove(&mut self, name: &str) -> Option<Input> {
        self.0.iter().position(|(k, _)| k == name).map(|i| self.0.swap_remove(i).1)
    }
    pub(crate) fn insert(&mut self, name: &str, value: Input) {
        if let Some((_, v)) = self.0.iter_mut().find(|(k, _)| k == name) {
            *v = value;
        } else {
            self.0.push((name.to_owned(), value));
        }
    }
}
impl Input {
    pub(crate) fn array(&self) -> Option<&Vec<Input>> {
        match self {
            Self::Array(items) => Some(items),
            _ => None,
        }
    }
    pub(crate) fn member(&self, key: &str) -> &Value {
        self.get(key).map_or(&Value::Null, Input::scalar)
    }
    pub(crate) fn object(&self) -> Option<&Object> {
        match self {
            Self::Object(o) => Some(o),
            _ => None,
        }
    }
    pub(crate) fn strip_undefined(&mut self) -> Result<(), String> {
        match self {
            Self::Array(list) => list.iter_mut().try_for_each(Input::strip_undefined),
            Self::Object(o) => {
                if let [(key, value)] = o.0.as_slice() {
                    if key.starts_with('~') {
                        return Err(format!("codec marker {key} {value}"));
                    }
                }
                o.0.retain(|(_, v)| !v.is_undefined());
                o.0.iter_mut().try_for_each(|(_, v)| v.strip_undefined())
            }
            _ => Ok(()),
        }
    }
    pub(crate) fn options(text: &str) -> Result<Self, String> {
        let mut input: Self = serde_json::from_str(text).map_err(|e| format!("options text: {e}"))?;
        if let Self::Object(o) = &mut input {
            o.0.retain(|(_, v)| !v.is_undefined());
        }
        Ok(input)
    }
}
