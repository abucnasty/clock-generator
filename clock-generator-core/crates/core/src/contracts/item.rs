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
