//! JSON values preserve object entry order for iteration and diagnostics. Arrays and scalars retain their JSON values.
//! A repeated name replaces its value at the original position, as in the host's JSON objects.

pub(crate) mod json_numbers;
pub(crate) mod written;

use serde::de::value::{MapAccessDeserializer, MapDeserializer, SeqDeserializer};
use serde::de::{self, DeserializeOwned, IntoDeserializer, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};
use std::fmt;

#[derive(Clone, Debug, Serialize)]
#[serde(untagged)]
pub enum OrderedJsonValue {
    Object(Object),
    Array(Vec<OrderedJsonValue>),
    Scalar(Value),
}

// Dispatch on the JSON token once. Trying each variant of an untagged enum buffers
// nested values and constructs two type errors for every scalar.
impl<'de> Deserialize<'de> for OrderedJsonValue {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Json;
        impl<'de> Visitor<'de> for Json {
            type Value = OrderedJsonValue;

            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a JSON value")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                Object::deserialize(MapAccessDeserializer::new(map)).map(OrderedJsonValue::Object)
            }

            fn visit_seq<S: SeqAccess<'de>>(self, seq: S) -> Result<Self::Value, S::Error> {
                Vec::deserialize(de::value::SeqAccessDeserializer::new(seq)).map(OrderedJsonValue::Array)
            }

            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(OrderedJsonValue::Scalar(Value::Null))
            }

            fn visit_bool<E>(self, v: bool) -> Result<Self::Value, E> {
                Ok(OrderedJsonValue::Scalar(v.into()))
            }

            fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
                Ok(OrderedJsonValue::Scalar(v.into()))
            }

            fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
                Ok(OrderedJsonValue::Scalar(v.into()))
            }

            fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E> {
                Ok(OrderedJsonValue::Scalar(v.into()))
            }

            fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
                Ok(OrderedJsonValue::Scalar(v.into()))
            }

            fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
                Ok(OrderedJsonValue::Scalar(v.into()))
            }
        }
        deserializer.deserialize_any(Json)
    }
}

#[derive(Clone, Debug, Default)]
pub struct Object(pub Vec<(String, OrderedJsonValue)>);

impl<'de> Deserialize<'de> for Object {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Entries;
        impl<'de> Visitor<'de> for Entries {
            type Value = Object;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Object, M::Error> {
                let mut entries: Vec<(String, OrderedJsonValue)> = Vec::new();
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

impl fmt::Display for OrderedJsonValue {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&serde_json::to_string(self).expect("an input value serializes"))
    }
}

impl OrderedJsonValue {
    pub(crate) fn value(self) -> Value {
        match self {
            Self::Object(o) => Value::Object(o.0.into_iter().map(|(k, v)| (k, v.value())).collect()),
            Self::Array(items) => Value::Array(items.into_iter().map(Self::value).collect()),
            Self::Scalar(v) => v,
        }
    }
    pub(crate) fn get(&self, name: &str) -> Option<&OrderedJsonValue> {
        match self {
            Self::Object(o) => o.0.iter().find(|(k, _)| k == name).map(|(_, v)| v),
            _ => None,
        }
    }
    pub(crate) fn field(&self, key: &str) -> &OrderedJsonValue {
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
        T::deserialize(self).map_err(|e| e.to_string())
    }
}

// An ordered value deserializer keeps JSON's length errors for positional structs and tuples.
impl<'de> IntoDeserializer<'de, serde_json::Error> for &'de OrderedJsonValue {
    type Deserializer = Self;
    fn into_deserializer(self) -> Self {
        self
    }
}

impl<'de> Deserializer<'de> for &'de OrderedJsonValue {
    type Error = serde_json::Error;

    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        match self {
            OrderedJsonValue::Scalar(value) => value.deserialize_any(visitor),
            OrderedJsonValue::Array(items) => {
                let mut seq = SeqDeserializer::new(items.iter());
                let value = visitor.visit_seq(&mut seq)?;
                if seq.size_hint() != Some(0) {
                    return Err(de::Error::invalid_length(items.len(), &"fewer elements in array"));
                }
                Ok(value)
            }
            OrderedJsonValue::Object(object) => {
                let mut map = MapDeserializer::new(object.0.iter().map(|(key, value)| (key.as_str(), value)));
                let value = visitor.visit_map(&mut map)?;
                if MapAccess::size_hint(&map) != Some(0) {
                    return Err(de::Error::invalid_length(object.0.len(), &"fewer elements in map"));
                }
                Ok(value)
            }
        }
    }

    fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        if self.is_null() {
            visitor.visit_none()
        } else {
            visitor.visit_some(self)
        }
    }

    fn deserialize_newtype_struct<V: Visitor<'de>>(self, _: &'static str, visitor: V) -> Result<V::Value, Self::Error> {
        visitor.visit_newtype_struct(self)
    }

    fn deserialize_enum<V: Visitor<'de>>(
        self,
        name: &'static str,
        variants: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, Self::Error> {
        match self {
            OrderedJsonValue::Object(object) if object.0.len() == 1 => {
                let map = MapDeserializer::new(object.0.iter().map(|(key, value)| (key.as_str(), value)));
                MapAccessDeserializer::new(map).deserialize_enum(name, variants, visitor)
            }
            // serde_json supplies the exact error for invalid enum shapes and parses ordinary string variants.
            other => other.clone().value().deserialize_enum(name, variants, visitor),
        }
    }

    fn deserialize_ignored_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, Self::Error> {
        visitor.visit_unit()
    }

    serde::forward_to_deserialize_any! {
        bool i8 i16 i32 i64 i128 u8 u16 u32 u64 u128 f32 f64 char str string bytes byte_buf unit unit_struct
        seq tuple tuple_struct map struct identifier
    }
}

impl Object {
    pub(crate) fn get(&self, name: &str) -> Option<&OrderedJsonValue> {
        self.0.iter().find(|(k, _)| k == name).map(|(_, v)| v)
    }
    pub(crate) fn remove(&mut self, name: &str) -> Option<OrderedJsonValue> {
        self.0.iter().position(|(k, _)| k == name).map(|i| self.0.swap_remove(i).1)
    }
    pub(crate) fn insert(&mut self, name: &str, value: OrderedJsonValue) {
        if let Some((_, v)) = self.0.iter_mut().find(|(k, _)| k == name) {
            *v = value;
        } else {
            self.0.push((name.to_owned(), value));
        }
    }
}
impl OrderedJsonValue {
    pub(crate) fn array(&self) -> Option<&Vec<OrderedJsonValue>> {
        match self {
            Self::Array(items) => Some(items),
            _ => None,
        }
    }
    pub(crate) fn member(&self, key: &str) -> &Value {
        self.get(key).map_or(&Value::Null, OrderedJsonValue::scalar)
    }
    pub(crate) fn object(&self) -> Option<&Object> {
        match self {
            Self::Object(o) => Some(o),
            _ => None,
        }
    }
    pub(crate) fn strip_undefined(&mut self) -> Result<(), String> {
        match self {
            Self::Array(list) => list.iter_mut().try_for_each(OrderedJsonValue::strip_undefined),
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

/// The codec's undefined
pub fn undefined() -> Value {
    json!({"~": "u"})
}
