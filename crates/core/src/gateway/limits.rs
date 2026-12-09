//! Usage limits as the gateway reports them (`UsageLimitsWire`): a 5-hour and a weekly window per
//! account, shared with Anysola Chat, shown as percentages and reset times, and the banked resets
//! a person can spend when a window is full.

use serde_json::Value;

/// One window: how much of it is used (0 to 100, rounded down) and when it ends (epoch ms; `None`
/// while it hasn't started).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Window {
    pub percent: u32,
    pub resets_at: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowId {
    FiveHour,
    Weekly,
}

impl WindowId {
    pub fn parse(text: &str) -> Option<WindowId> {
        match text {
            "five_hour" => Some(WindowId::FiveHour),
            "weekly" => Some(WindowId::Weekly),
            _ => None,
        }
    }

    /// `5-hour` or `Weekly`, as the gateway's limit message names them.
    pub fn label(self) -> &'static str {
        match self {
            WindowId::FiveHour => "5-hour",
            WindowId::Weekly => "Weekly",
        }
    }
}

/// A banked reset: spent on demand, gone at `expires_at`; `both` clears the weekly window too.
#[derive(Debug, Clone, PartialEq)]
pub struct Banked {
    pub id: String,
    pub expires_at: Option<u64>,
    pub both: bool,
    /// The server's reason this one waits: spending it now would change nothing.
    pub kept_because: Option<String>,
}

/// What a pack counts in. The numbers stay in `tokens` / `used_tokens` either way.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PackUnit {
    /// Raw tokens: an older pack, or a wire with no (or an unknown) `unit`.
    #[default]
    Tokens,
    Credits,
}

impl PackUnit {
    /// Lenient: only `"credits"` is credits; missing, `"tokens"` or anything else is tokens.
    fn from_wire(value: Option<&Value>) -> PackUnit {
        match value.and_then(Value::as_str) {
            Some("credits") => PackUnit::Credits,
            _ => PackUnit::Tokens,
        }
    }

    /// The `unit` the shells get: `Some("credits")` for credits, `None` (the field is left out)
    /// for tokens, as an older gateway sends it.
    pub fn wire(self) -> Option<&'static str> {
        match self {
            PackUnit::Tokens => None,
            PackUnit::Credits => Some("credits"),
        }
    }
}

/// A Code pack: a fixed number of tokens (or credits, see `unit`) on named models until
/// `expires_at`, outside the windows.
#[derive(Debug, Clone, PartialEq)]
pub struct Pack {
    pub id: String,
    pub models: Vec<String>,
    pub tokens: u64,
    pub used_tokens: u64,
    pub unit: PackUnit,
    pub expires_at: Option<u64>,
}

impl Banked {
    /// A wire list (`bank` or `held`), soonest to expire first; `None` when it isn't a list.
    fn list_from_wire(value: Option<&Value>) -> Option<Vec<Banked>> {
        let mut list: Vec<Banked> = value?
            .as_array()?
            .iter()
            .filter_map(|item| {
                Some(Banked {
                    id: item.get("id")?.as_str()?.to_string(),
                    expires_at: item
                        .get("expiresAt")
                        .and_then(Value::as_str)
                        .and_then(parse_time),
                    both: item.get("scope").and_then(Value::as_str) == Some("both"),
                    kept_because: item
                        .get("keptBecause")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                })
            })
            .collect();
        list.sort_by_key(|b| b.expires_at.unwrap_or(u64::MAX));
        Some(list)
    }
}

impl Pack {
    /// Tokens not used yet (a request may overshoot the last ones: then 0).
    pub fn left(&self) -> u64 {
        self.tokens.saturating_sub(self.used_tokens)
    }
}

/// What a pack-paid request took: the pack and its totals after the request.
#[derive(Debug, Clone, PartialEq)]
pub struct PackUse {
    pub id: String,
    pub tokens: u64,
    pub used_tokens: u64,
    pub unit: PackUnit,
}

/// A whole, non-negative token count; anything else reads as 0.
fn count(value: Option<&Value>) -> u64 {
    value
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n >= 0.0)
        .map_or(0, |n| n as u64)
}

impl Pack {
    /// Lenient: items without an id are dropped; a missing list is no packs. Soonest to expire
    /// first.
    pub fn list_from_wire(value: Option<&Value>) -> Vec<Pack> {
        let mut packs: Vec<Pack> = value
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        Some(Pack {
                            id: item.get("id")?.as_str()?.to_string(),
                            models: item
                                .get("models")
                                .and_then(Value::as_array)
                                .map(|models| {
                                    models
                                        .iter()
                                        .filter_map(|m| m.as_str().map(str::to_string))
                                        .collect()
                                })
                                .unwrap_or_default(),
                            tokens: count(item.get("tokens")),
                            used_tokens: count(item.get("usedTokens")),
                            unit: PackUnit::from_wire(item.get("unit")),
                            expires_at: item
                                .get("expiresAt")
                                .and_then(Value::as_str)
                                .and_then(parse_time),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        packs.sort_by_key(|p| p.expires_at.unwrap_or(u64::MAX));
        packs
    }
}

impl PackUse {
    fn from_wire(value: Option<&Value>) -> Option<PackUse> {
        let value = value?;
        Some(PackUse {
            id: value.get("id")?.as_str()?.to_string(),
            tokens: count(value.get("tokens")),
            used_tokens: count(value.get("usedTokens")),
            unit: PackUnit::from_wire(value.get("unit")),
        })
    }
}

/// `GET /limits`, `POST /limits/redeem` and `/me`'s `limits`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Limits {
    pub plan: Option<String>,
    pub allowed: bool,
    pub blocked_by: Option<WindowId>,
    pub five_hour: Window,
    pub weekly: Window,
    /// Offered now, soonest to expire first; an unnamed redeem spends the first.
    pub bank: Vec<Banked>,
    /// Every banked reset held, soonest to expire first, each one that waits marked
    /// (`kept_because`); `None` from a server older than it.
    pub held: Option<Vec<Banked>>,
    /// Active Code packs, soonest to expire first (none from a server that has no packs).
    pub packs: Vec<Pack>,
}

/// The closing `anysola_usage` event of a model call: what it took of the 5-hour window (percent,
/// a float so small turns add up) and both windows after it. A request a Code pack paid names the
/// pack (and takes 0 of the window).
#[derive(Debug, Clone, PartialEq)]
pub struct UsageEvent {
    pub five_hour_percent_used: f64,
    pub five_hour: Window,
    pub weekly: Window,
    pub pack: Option<PackUse>,
}

/// RFC 3339 to epoch milliseconds.
pub fn parse_time(text: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(text)
        .ok()
        .and_then(|at| u64::try_from(at.timestamp_millis()).ok())
}

impl Window {
    pub fn from_wire(value: Option<&Value>) -> Window {
        let Some(value) = value else {
            return Window::default();
        };
        Window {
            percent: value
                .get("percent")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite())
                .map_or(0, |n| n.clamp(0.0, 1000.0) as u32),
            resets_at: value
                .get("resetsAt")
                .and_then(Value::as_str)
                .and_then(parse_time),
        }
    }

    /// The window as it stands at `now`: one that already ended counts as empty.
    pub fn at(self, now: u64) -> Window {
        match self.resets_at {
            Some(at) if at <= now => Window::default(),
            _ => self,
        }
    }
}

impl Limits {
    /// Lenient: `None` only when `value` is not an object with both windows.
    pub fn from_wire(value: &Value) -> Option<Limits> {
        if !value.get("fiveHour").is_some_and(Value::is_object)
            || !value.get("weekly").is_some_and(Value::is_object)
        {
            return None;
        }
        let bank = Banked::list_from_wire(value.get("bank")).unwrap_or_default();
        let held = Banked::list_from_wire(value.get("held"));
        let blocked_by = value
            .get("blockedBy")
            .and_then(Value::as_str)
            .and_then(WindowId::parse);
        Some(Limits {
            plan: value
                .get("plan")
                .and_then(Value::as_str)
                .map(str::to_string),
            allowed: value
                .get("allowed")
                .and_then(Value::as_bool)
                .unwrap_or(blocked_by.is_none()),
            blocked_by,
            five_hour: Window::from_wire(value.get("fiveHour")),
            weekly: Window::from_wire(value.get("weekly")),
            bank,
            held,
            packs: Pack::list_from_wire(value.get("packs")),
        })
    }

    pub fn window(&self, id: WindowId) -> Window {
        match id {
            WindowId::FiveHour => self.five_hour,
            WindowId::Weekly => self.weekly,
        }
    }

    /// Takes a usage event's windows and the totals of the pack it names; the bank and plan stay.
    pub fn apply(&mut self, event: &UsageEvent) {
        self.five_hour = event.five_hour;
        self.weekly = event.weekly;
        if let Some(used) = &event.pack
            && let Some(pack) = self.packs.iter_mut().find(|p| p.id == used.id)
        {
            // Never backwards: an older event can arrive after a newer read.
            pack.used_tokens = pack.used_tokens.max(used.used_tokens);
            // An event that names credits makes the pack credits; one that names nothing never
            // turns a credit pack back into tokens.
            if used.unit == PackUnit::Credits {
                pack.unit = PackUnit::Credits;
            }
        }
    }

    /// The packs still valid at `now`.
    pub fn packs_at(&self, now: u64) -> Vec<&Pack> {
        self.packs
            .iter()
            .filter(|p| p.expires_at.is_none_or(|at| at > now))
            .collect()
    }

    /// The bank entries still valid at `now`.
    pub fn bank_at(&self, now: u64) -> Vec<&Banked> {
        self.bank
            .iter()
            .filter(|b| b.expires_at.is_none_or(|at| at > now))
            .collect()
    }

    /// Every banked reset held and still valid at `now` (`bank` from an older server).
    pub fn held_at(&self, now: u64) -> Vec<&Banked> {
        self.held
            .as_ref()
            .unwrap_or(&self.bank)
            .iter()
            .filter(|b| b.expires_at.is_none_or(|at| at > now))
            .collect()
    }
}

impl UsageEvent {
    pub fn from_wire(value: &Value) -> Option<UsageEvent> {
        let used = value
            .get("fiveHourPercentUsed")
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite() && *n >= 0.0)?;
        Some(UsageEvent {
            five_hour_percent_used: used,
            five_hour: Window::from_wire(value.get("fiveHour")),
            weekly: Window::from_wire(value.get("weekly")),
            pack: PackUse::from_wire(value.get("pack")),
        })
    }
}

/// The gateway's `humanDuration`: `12 min`, `2 h`, `2 h 5 min`, `3 d`, `3 d 4 h`.
pub fn human_duration(ms: u64) -> String {
    let minutes = ms.div_ceil(60_000).max(1);
    if minutes < 60 {
        return format!("{minutes} min");
    }
    let (hours, rest) = (minutes / 60, minutes % 60);
    if hours < 24 {
        return if rest > 0 {
            format!("{hours} h {rest} min")
        } else {
            format!("{hours} h")
        };
    }
    let (days, h) = (hours / 24, hours % 24);
    if h > 0 {
        format!("{days} d {h} h")
    } else {
        format!("{days} d")
    }
}

/// `in 2 h`, or `soon` when the time is unknown or past.
pub fn resets_in(resets_at: Option<u64>, now: u64) -> String {
    match resets_at {
        Some(at) if at > now => format!("in {}", human_duration(at - now)),
        _ => "soon".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_the_wire_shape() {
        let limits = Limits::from_wire(&json!({
            "plan": "pro", "allowed": false, "blockedBy": "five_hour",
            "fiveHour": {"percent": 100, "resetsAt": "2026-11-06T12:00:00.000Z"},
            "weekly": {"percent": 41, "resetsAt": null},
            "bank": [
                {"id": "b2", "expiresAt": "2026-12-01T00:00:00Z", "scope": "both"},
                {"id": "b1", "expiresAt": "2026-11-20T00:00:00Z", "scope": "five_hour"}
            ]
        }))
        .unwrap();
        assert_eq!(limits.plan.as_deref(), Some("pro"));
        assert!(!limits.allowed);
        assert_eq!(limits.blocked_by, Some(WindowId::FiveHour));
        assert_eq!(limits.five_hour.percent, 100);
        assert_eq!(
            limits.five_hour.resets_at,
            parse_time("2026-11-06T12:00:00Z")
        );
        assert_eq!(limits.weekly.resets_at, None);
        assert_eq!(limits.bank[0].id, "b1", "soonest expiry first");
        assert!(limits.bank[1].both);
        assert_eq!(Limits::from_wire(&json!({"credits": 3})), None);
    }

    #[test]
    fn usage_event() {
        let event = UsageEvent::from_wire(&json!({"type": "anysola_usage", "fiveHourPercentUsed": 1.25,
            "fiveHour": {"percent": 43, "resetsAt": "2026-11-06T12:00:00Z"}, "weekly": {"percent": 9, "resetsAt": null}}))
        .unwrap();
        assert_eq!(event.five_hour_percent_used, 1.25);
        assert_eq!(event.five_hour.percent, 43);
        assert_eq!(event.weekly.percent, 9);
        assert_eq!(
            UsageEvent::from_wire(&json!({"type": "anysola_usage"})),
            None
        );
    }

    #[test]
    fn packs_ride_along_and_are_optional() {
        let limits = Limits::from_wire(&json!({
            "plan": "free", "allowed": true, "blockedBy": null,
            "fiveHour": {"percent": 0, "resetsAt": null},
            "weekly": {"percent": 0, "resetsAt": null},
            "packs": [
                {"id": "p2", "models": ["claude-sonnet-5-5"], "tokens": 500_000_000u64,
                 "usedTokens": 88_000_000u64, "expiresAt": "2026-12-20T00:00:00Z"},
                {"id": "p1", "models": ["claude-haiku-5-5", 7], "tokens": 100_000_000u64,
                 "usedTokens": 100_000_000u64, "expiresAt": "2026-12-06T00:00:00Z"},
                {"models": [], "tokens": 5},
                {"id": "p3", "tokens": -4, "usedTokens": "many"}
            ]
        }))
        .unwrap();
        let ids: Vec<&str> = limits.packs.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(
            ids,
            ["p1", "p2", "p3"],
            "soonest expiry first, no id dropped, no expiry last"
        );
        assert_eq!(limits.packs[0].models, ["claude-haiku-5-5"]);
        assert_eq!(limits.packs[0].left(), 0);
        assert_eq!(limits.packs[1].left(), 412_000_000);
        assert_eq!(
            (limits.packs[2].tokens, limits.packs[2].used_tokens),
            (0, 0)
        );
        let now = parse_time("2026-12-10T00:00:00Z").unwrap();
        let live: Vec<&str> = limits.packs_at(now).iter().map(|p| p.id.as_str()).collect();
        assert_eq!(live, ["p2", "p3"], "an expired pack is left out");
        // An old server sends none.
        let old = Limits::from_wire(&json!({
            "fiveHour": {"percent": 1}, "weekly": {"percent": 1}
        }))
        .unwrap();
        assert!(old.packs.is_empty());
    }

    #[test]
    fn a_pack_unit_is_lenient_and_credits_stick() {
        let limits = Limits::from_wire(&json!({
            "fiveHour": {"percent": 0}, "weekly": {"percent": 0},
            "packs": [
                {"id": "c", "tokens": 100, "usedTokens": 10, "unit": "credits"},
                {"id": "t", "tokens": 100, "usedTokens": 10, "unit": "tokens"},
                {"id": "o", "tokens": 100, "usedTokens": 10},
                {"id": "x", "tokens": 100, "usedTokens": 10, "unit": 7},
                {"id": "u", "tokens": 100, "usedTokens": 10, "unit": "gems"}
            ]
        }))
        .unwrap();
        let units: Vec<(&str, PackUnit)> = limits
            .packs
            .iter()
            .map(|p| (p.id.as_str(), p.unit))
            .collect();
        assert_eq!(
            units,
            [
                ("c", PackUnit::Credits),
                ("t", PackUnit::Tokens),
                ("o", PackUnit::Tokens),
                ("x", PackUnit::Tokens),
                ("u", PackUnit::Tokens)
            ]
        );
        assert_eq!(PackUnit::Credits.wire(), Some("credits"));
        assert_eq!(PackUnit::Tokens.wire(), None);

        // A usage event names the unit; one that doesn't never downgrades a credit pack.
        let event = |pack: serde_json::Value| {
            UsageEvent::from_wire(&json!({"fiveHourPercentUsed": 0, "pack": pack})).unwrap()
        };
        let credits = event(json!({"id": "c", "tokens": 100, "usedTokens": 20, "unit": "credits"}));
        assert_eq!(credits.pack.as_ref().unwrap().unit, PackUnit::Credits);
        let bare = event(json!({"id": "c", "tokens": 100, "usedTokens": 30}));
        assert_eq!(bare.pack.as_ref().unwrap().unit, PackUnit::Tokens);
        let mut limits = limits;
        limits.apply(&bare);
        assert_eq!(limits.packs[0].unit, PackUnit::Credits, "no downgrade");
        assert_eq!(limits.packs[0].used_tokens, 30);
        // An event can tell a token-typed pack it is credits (the list read was older).
        limits.apply(&event(
            json!({"id": "t", "tokens": 100, "usedTokens": 11, "unit": "credits"}),
        ));
        assert_eq!(limits.packs[1].unit, PackUnit::Credits);
    }

    #[test]
    fn a_pack_usage_event_moves_the_pack_forward_only() {
        let mut limits = Limits {
            packs: vec![Pack {
                id: "p1".into(),
                models: vec![],
                tokens: 100,
                used_tokens: 40,
                unit: PackUnit::Tokens,
                expires_at: None,
            }],
            ..Limits::default()
        };
        let event = UsageEvent::from_wire(&json!({"type": "anysola_usage", "fiveHourPercentUsed": 0,
            "fiveHour": {"percent": 0, "resetsAt": null}, "weekly": {"percent": 0, "resetsAt": null},
            "pack": {"id": "p1", "tokens": 100, "usedTokens": 55}}))
        .unwrap();
        assert_eq!(
            event.pack,
            Some(PackUse {
                id: "p1".into(),
                tokens: 100,
                used_tokens: 55,
                unit: PackUnit::Tokens
            })
        );
        limits.apply(&event);
        assert_eq!(limits.packs[0].used_tokens, 55);
        let mut older = event.clone();
        older.pack.as_mut().unwrap().used_tokens = 50;
        limits.apply(&older);
        assert_eq!(limits.packs[0].used_tokens, 55, "never backwards");
        let plain = UsageEvent::from_wire(&json!({"fiveHourPercentUsed": 1,
            "pack": {"tokens": 5}}))
        .unwrap();
        assert_eq!(plain.pack, None, "a pack without an id is no pack");
    }

    #[test]
    fn durations_match_the_gateway() {
        assert_eq!(human_duration(1), "1 min");
        assert_eq!(human_duration(59 * 60_000), "59 min");
        assert_eq!(human_duration(2 * 3_600_000), "2 h");
        assert_eq!(human_duration(2 * 3_600_000 + 5 * 60_000), "2 h 5 min");
        assert_eq!(human_duration(3 * 86_400_000), "3 d");
        assert_eq!(human_duration(3 * 86_400_000 + 4 * 3_600_000), "3 d 4 h");
        assert_eq!(resets_in(None, 5), "soon");
        assert_eq!(resets_in(Some(10), 5), "in 1 min");
    }
}
