//! Models offered by the Anysola provider (from the gateway's `/config`) and their variants.

use serde_json::{Map, Value, json};

use crate::config::Config;

pub const PROVIDER: &str = "anysola";

#[derive(Debug, Clone, PartialEq)]
pub struct Variant {
    pub id: String,
    /// Thinking settings merged over the default (`{"type":"adaptive"}` …).
    pub thinking: Option<Value>,
    pub effort: Option<String>,
    pub headers: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub context: Option<u64>,
    pub output: Option<u64>,
    /// `limit.compact`: the prompt size the gateway asks the session to compact at, below the
    /// window's own ceiling (a model with a dearer long-prompt price tier). Older gateways omit it.
    pub compact_at: Option<u64>,
    /// `cache.ttl` is `"1h"`: every cache breakpoint of this model's requests asks for the
    /// 1-hour lifetime instead of the default 5 minutes.
    pub cache_one_hour: bool,
    pub supports_binding: Option<bool>,
    pub supports_effort_updates: Option<bool>,
    /// Input modalities (`capabilities.input`, default text and image).
    pub input: Vec<String>,
    /// The model picker's note: the gateway's `description`, trimmed, at most 160 characters.
    pub note: Option<String>,
    pub variants: Vec<Variant>,
}

/// A model reference `provider/model[#variant]` as the user and the session store it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRef {
    pub provider: String,
    pub id: String,
    pub variant: Option<String>,
}

impl ModelRef {
    pub fn parse(text: &str) -> Option<ModelRef> {
        let (base, variant) = match text.split_once('#') {
            Some((base, variant)) => (base, Some(variant.to_string()).filter(|v| !v.is_empty())),
            None => (text, None),
        };
        let (provider, id) = base.split_once('/')?;
        if provider.is_empty() || id.is_empty() {
            return None;
        }
        Some(ModelRef {
            provider: provider.into(),
            id: id.into(),
            variant,
        })
    }

    /// Stored form on sessions: `{"id","providerID","variant"?}`.
    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert("id".into(), Value::String(self.id.clone()));
        map.insert("providerID".into(), Value::String(self.provider.clone()));
        if let Some(variant) = &self.variant {
            map.insert("variant".into(), Value::String(variant.clone()));
        }
        Value::Object(map)
    }

    pub fn from_json(value: &Value) -> Option<ModelRef> {
        Some(ModelRef {
            provider: value.get("providerID")?.as_str()?.to_string(),
            id: value.get("id")?.as_str()?.to_string(),
            variant: value
                .get("variant")
                .and_then(Value::as_str)
                .filter(|v| *v != "default")
                .map(str::to_string),
        })
    }

    pub fn label(&self) -> String {
        format!("{}/{}", self.provider, self.id)
    }
}

/// `claude-<family>-<major>[-<minor>]` anywhere after a `/`, `.` or the start.
pub fn claude_version(id: &str) -> Option<(String, u32, u32)> {
    let lower = id.to_lowercase();
    let mut start = 0;
    while let Some(found) = lower[start..].find("claude-") {
        let at = start + found;
        start = at + 1;
        if at > 0 && !matches!(lower.as_bytes()[at - 1], b'.' | b'/') {
            continue;
        }
        let rest = &lower[at + 7..];
        let family: String = rest
            .chars()
            .take_while(|c| c.is_ascii_lowercase())
            .collect();
        if family.is_empty() || !rest[family.len()..].starts_with('-') {
            continue;
        }
        let after = &rest[family.len() + 1..];
        let major: String = after.chars().take_while(char::is_ascii_digit).collect();
        if major.is_empty() {
            continue;
        }
        let tail = &after[major.len()..];
        let (minor, end) = match tail.chars().next() {
            Some('.' | '-') => {
                let digits: String = tail[1..].chars().take_while(char::is_ascii_digit).collect();
                if (1..=2).contains(&digits.len()) {
                    (digits.parse().unwrap_or(0), &tail[1 + digits.len()..])
                } else {
                    (0, tail)
                }
            }
            _ => (0, tail),
        };
        if end.is_empty() || matches!(end.chars().next(), Some('-' | ':' | '@')) {
            return Some((family, major.parse().ok()?, minor));
        }
    }
    None
}

impl Model {
    fn from_config(id: &str, info: &Value) -> Model {
        let text = |path: &[&str]| {
            path.iter()
                .try_fold(info, |v, k| v.get(*k))
                .and_then(Value::as_str)
        };
        let number = |path: &[&str]| {
            path.iter()
                .try_fold(info, |v, k| v.get(*k))
                .and_then(Value::as_u64)
        };
        let flag = |key: &str| {
            info.get("compatibility")
                .and_then(|c| c.get(key))
                .and_then(Value::as_bool)
        };
        let configured: Vec<Variant> = info
            .get("variants")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(variant_from_config).collect())
            .unwrap_or_default();
        let efforts = info
            .get("capabilities")
            .and_then(|c| c.get("reasoning"))
            .and_then(|r| r.get("effort"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        // Effort levels first, then the configured variants (0.5.1's order).
        let mut variants: Vec<Variant> = efforts
            .iter()
            .filter_map(Value::as_str)
            .filter(|effort| !configured.iter().any(|v| v.id == *effort))
            .map(|effort| Variant {
                id: effort.to_string(),
                thinking: Some(json!({"type": "adaptive", "display": "summarized"})),
                effort: Some(effort.to_string()),
                headers: Vec::new(),
            })
            .collect();
        variants.extend(configured);
        Model {
            id: id.to_string(),
            name: text(&["name"]).unwrap_or(id).to_string(),
            context: number(&["limit", "context"]),
            output: number(&["limit", "output"]),
            compact_at: number(&["limit", "compact"]).filter(|n| *n > 0),
            cache_one_hour: text(&["cache", "ttl"]) == Some("1h"),
            supports_binding: flag("supportsThinkingBlockBinding"),
            supports_effort_updates: flag("supportsEffortUpdates"),
            input: info
                .get("capabilities")
                .and_then(|c| c.get("input"))
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_else(|| vec!["text".into(), "image".into()]),
            note: text(&["description"])
                .map(str::trim)
                .filter(|d| !d.is_empty())
                .map(|d| {
                    let units: Vec<u16> = d.encode_utf16().take(160).collect();
                    String::from_utf16_lossy(&units)
                }),
            variants,
        }
    }

    /// The prompt size the context meter counts up to: the window, or where the gateway has the
    /// session compact when that comes first.
    pub fn meter_limit(&self) -> Option<u64> {
        let window = self.context.filter(|w| *w > 0);
        match (window, self.compact_at) {
            (Some(w), Some(c)) => Some(w.min(c)),
            (w, c) => w.or(c),
        }
    }

    pub fn variant(&self, id: &str) -> Option<&Variant> {
        self.variants.iter().find(|v| v.id == id)
    }

    /// Thinking block binding: Claude ≥ 5.1 ids, or the gateway's compatibility flag.
    pub fn thinking_binding(&self) -> bool {
        self.supports_binding.unwrap_or_else(|| {
            claude_version(&self.id)
                .is_some_and(|(_, major, minor)| major > 5 || (major == 5 && minor >= 1))
        })
    }

    /// Mid-conversation effort changes: Claude Opus ≥ 5 and every Claude ≥ 5.1, or the gateway's
    /// compatibility flag.
    pub fn effort_updates(&self) -> bool {
        self.supports_effort_updates.unwrap_or_else(|| {
            claude_version(&self.id).is_some_and(|(family, major, minor)| {
                (family == "opus" && major >= 5) || major > 5 || (major == 5 && minor >= 1)
            })
        })
    }

    /// Instruction updates go out as native system messages only for Claude ≥ 5 ids.
    pub fn native_system_updates(&self) -> bool {
        claude_version(&self.id).is_some_and(|(family, major, minor)| {
            if family == "opus" && major == 4 {
                minor >= 8
            } else {
                major >= 5
            }
        })
    }
}

fn variant_from_config(value: &Value) -> Option<Variant> {
    let id = value.get("id")?.as_str()?.to_string();
    let settings = value.get("settings");
    let headers = value
        .get("headers")
        .and_then(Value::as_object)
        .map(|h| {
            h.iter()
                .filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string())))
                .collect()
        })
        .unwrap_or_default();
    Some(Variant {
        id,
        thinking: settings.and_then(|s| s.get("thinking")).cloned(),
        effort: settings
            .and_then(|s| s.get("effort"))
            .and_then(Value::as_str)
            .map(str::to_string),
        headers,
    })
}

/// The models of the merged config, in config order.
pub fn catalog(config: &Config) -> Vec<Model> {
    config
        .models()
        .map(|models| {
            models
                .iter()
                .map(|(id, info)| Model::from_config(id, info))
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ModelError {
    #[error("Invalid model reference: {0}")]
    Invalid(String),
    #[error("Model unavailable: {0}")]
    Unavailable(String),
    #[error("Variant unavailable for {0}: {1}")]
    Variant(String, String),
}

/// The listed model an id stands for: itself, else the newest later release of the same family and major version. A
/// session, setting or subagent pinned to a model that a newer one replaced goes on with that one.
pub fn find<'a>(models: &'a [Model], id: &str) -> Option<&'a Model> {
    if let Some(model) = models.iter().find(|m| m.id == id) {
        return Some(model);
    }
    let (family, major, minor) = claude_version(id)?;
    models
        .iter()
        .filter_map(|m| claude_version(&m.id).map(|version| (version, m)))
        .filter(|((f, ma, mi), _)| *f == family && *ma == major && *mi > minor)
        .max_by_key(|((_, _, mi), _)| *mi)
        .map(|(_, m)| m)
}

/// Resolves a reference against the catalog.
pub fn resolve(models: &[Model], reference: &ModelRef) -> Result<Model, ModelError> {
    let model = Some(reference)
        .filter(|r| r.provider == PROVIDER)
        .and_then(|r| find(models, &r.id))
        .ok_or_else(|| ModelError::Unavailable(reference.label()))?;
    if let Some(variant) = &reference.variant
        && model.variant(variant).is_none()
    {
        return Err(ModelError::Variant(reference.label(), variant.clone()));
    }
    Ok(model.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_reads_the_compact_limit_and_the_cache_ttl() {
        let m = Model::from_config(
            "claude-haiku-5-5",
            &json!({"limit": {"context": 1_000_000, "output": 32_000, "compact": 90_000},
                "cache": {"ttl": "1h"}}),
        );
        assert_eq!(m.compact_at, Some(90_000));
        assert!(m.cache_one_hour);
        assert_eq!(m.meter_limit(), Some(90_000));
        // An older gateway names neither; a zero or another lifetime counts as none.
        let old = Model::from_config(
            "claude-sonnet-5-5",
            &json!({"limit": {"context": 1_000_000, "compact": 0}, "cache": {"ttl": "5m"}}),
        );
        assert_eq!(old.compact_at, None);
        assert!(!old.cache_one_hour);
        assert_eq!(old.meter_limit(), Some(1_000_000));
    }

    #[test]
    fn claude_versions() {
        assert_eq!(
            claude_version("claude-sonnet-5-5"),
            Some(("sonnet".into(), 5, 5))
        );
        assert_eq!(
            claude_version("anthropic/claude-opus-4-8"),
            Some(("opus".into(), 4, 8))
        );
        assert_eq!(
            claude_version("claude-haiku-4-5-20251001"),
            Some(("haiku".into(), 4, 5))
        );
        assert_eq!(claude_version("auto"), None);
    }

    #[test]
    fn a_replaced_model_resolves_to_its_successor() {
        let listed = |ids: &[&str]| -> Vec<Model> {
            ids.iter()
                .map(|id| Model::from_config(id, &json!({})))
                .collect()
        };
        let id = |models: &[Model], reference: &str| {
            resolve(models, &ModelRef::parse(reference).unwrap())
                .ok()
                .map(|m| m.id)
        };
        let now = listed(&["auto", "claude-haiku-5-5", "claude-sonnet-5-6"]);
        assert_eq!(
            id(&now, "anysola/claude-sonnet-5-5").as_deref(),
            Some("claude-sonnet-5-6")
        );
        // Still listed: the pinned one stays.
        let both = listed(&["claude-sonnet-5-5", "claude-sonnet-5-6"]);
        assert_eq!(
            id(&both, "anysola/claude-sonnet-5-5").as_deref(),
            Some("claude-sonnet-5-5")
        );
        // Never another family, another major version, an older release or another provider.
        assert_eq!(id(&now, "anysola/claude-opus-5-5"), None);
        assert_eq!(id(&now, "anysola/claude-sonnet-4-6"), None);
        assert_eq!(id(&now, "anysola/claude-sonnet-5-7"), None);
        assert_eq!(id(&now, "other/claude-sonnet-5-5"), None);
        assert_eq!(id(&now, "anysola/gone"), None);
    }

    #[test]
    fn picker_note() {
        let info = json!({"description": format!("  {}  ", "d".repeat(200))});
        let model = Model::from_config("m", &info);
        assert_eq!(model.note.as_deref().map(str::len), Some(160));
        let none = Model::from_config("m", &json!({"description": " "}));
        assert_eq!(none.note, None);
    }

    #[test]
    fn refs() {
        let r = ModelRef::parse("anysola/auto#economy").unwrap();
        assert_eq!(
            (r.provider.as_str(), r.id.as_str(), r.variant.as_deref()),
            ("anysola", "auto", Some("economy"))
        );
        assert!(ModelRef::parse("nope").is_none());
        assert_eq!(
            r.to_json(),
            json!({"id": "auto", "providerID": "anysola", "variant": "economy"})
        );
    }
}
