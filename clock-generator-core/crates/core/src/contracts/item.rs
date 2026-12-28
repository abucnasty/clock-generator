//! Item identity on the simulator boundary. The world interns these pairs as indices.
use serde::{Deserialize, Deserializer, Serialize, de};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    #[default]
    Normal,
    Uncommon,
    Rare,
    Epic,
    Legendary,
}

impl Quality {
    /// Every quality, lowest first
    pub(crate) const ALL: [Self; 5] = [Self::Normal, Self::Uncommon, Self::Rare, Self::Epic, Self::Legendary];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Uncommon => "uncommon",
            Self::Rare => "rare",
            Self::Epic => "epic",
            Self::Legendary => "legendary",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
pub struct ItemRef {
    pub name: String,
    pub quality: Quality,
}

impl ItemRef {
    pub(crate) fn normal(name: impl Into<String>) -> Self {
        Self { name: name.into(), quality: Quality::Normal }
    }
}

impl<'de> Deserialize<'de> for ItemRef {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct WireItem {
            name: String,
            #[serde(default)]
            quality: Quality,
        }

        let WireItem { name, quality } = WireItem::deserialize(deserializer)?;
        if name.is_empty() {
            return Err(de::Error::custom("Item name must not be empty."));
        }
        if name.contains('/') {
            return Err(de::Error::custom("Item name must not contain '/'."));
        }
        Ok(Self { name, quality })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
pub struct RecipeRef {
    pub name: String,
    pub quality: Quality,
}

impl<'de> Deserialize<'de> for RecipeRef {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct WireRecipe {
            name: String,
            #[serde(default)]
            quality: Quality,
        }

        let WireRecipe { name, quality } = WireRecipe::deserialize(deserializer)?;
        if name.is_empty() {
            return Err(de::Error::custom("Recipe name must not be empty."));
        }
        if name.contains('/') {
            return Err(de::Error::custom("Recipe name must not contain '/'."));
        }
        Ok(Self { name, quality })
    }
}

#[cfg(test)]
mod recipe_ref_tests {
    use crate::contracts::config::MachineConfig;
    use serde_json::json;

    #[test]
    fn machine_recipe_defaults_to_normal_and_serializes_quality() {
        let raw = json!({"id": 1, "recipe": {"name": "iron-gear-wheel"}, "crafting_speed": 1, "productivity": 0});
        let machine: MachineConfig = serde_json::from_value(raw).unwrap();
        assert_eq!(serde_json::to_value(machine.recipe).unwrap(), json!({"name": "iron-gear-wheel", "quality": "normal"}));
    }

    #[test]
    fn rejects_legacy_and_invalid_machine_recipes() {
        let raw = json!({"id": 1, "recipe": {"name": "iron-gear-wheel"}, "crafting_speed": 1, "productivity": 0});
        for recipe in [json!("iron-gear-wheel"), json!({"name": ""}), json!({"name": "a/b"}),
            json!({"name": "a", "quality": "mythic"}), json!({"name": "a", "extra": 1})] {
            let mut machine = raw.clone();
            machine["recipe"] = recipe;
            assert!(serde_json::from_value::<MachineConfig>(machine.clone()).is_err(), "{machine}");
        }
        for (field, value) in [("recipe_quality", json!("normal")), ("use_recipe_quality", json!(true))] {
            let mut machine = raw.clone();
            machine[field] = value;
            assert!(serde_json::from_value::<MachineConfig>(machine.clone()).is_err(), "{machine}");
        }
    }
}
