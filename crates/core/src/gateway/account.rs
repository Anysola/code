//! Account calls (`/me`, `/usage`, `/tokens`, revokes) and the device login flow
//! (`/device/code`, `/device/token`), with 0.5.1's header set A and error texts.

use std::time::{Duration, Instant};

pub use reqwest::Method;
use serde_json::{Value, json};

use super::Gateway;
use crate::version::VERSION;

/// A reply of an account route: status and the body parsed leniently (non-JSON → `{}`).
#[derive(Debug, Clone)]
pub struct Reply {
    pub status: u16,
    pub body: Value,
    /// `retry-after` in seconds, when the server sent one.
    pub retry_after: Option<u64>,
}

impl Reply {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    /// `{error, error_description}` of the device routes or the gateway's error envelope:
    /// the error code and a message.
    pub fn error(&self) -> (Option<String>, String) {
        let text = |v: Option<&Value>| {
            v.and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        };
        let error = self.body.get("error");
        let code = match error {
            Some(Value::String(code)) => Some(code.clone()),
            other => text(other.and_then(|e| e.get("type"))),
        };
        let message = text(self.body.get("error_description"))
            .or_else(|| text(error.and_then(|e| e.get("message"))))
            .or_else(|| text(self.body.get("message")))
            .or_else(|| code.clone())
            .unwrap_or_else(|| format!("HTTP {}", self.status));
        (code, message)
    }
}

/// A signed-in pack code: the credential to store, and whether this call claimed the code.
#[derive(Debug, Clone)]
pub struct PackLogin {
    pub credential: Value,
    pub fresh: bool,
}

/// This computer's name, as the server lists the device.
pub fn device_name() -> String {
    gethostname::gethostname().to_string_lossy().into_owned()
}

/// A pack code as the server expects it: trimmed, lower case.
pub fn normalize_code(code: &str) -> String {
    code.trim().to_lowercase()
}

/// The window's text for a failed `/pack/login` or `/pack/add`: the server's own message where
/// it sent one (the codes never appear in it), else a plain default for its error code.
fn pack_error(reply: &Reply) -> String {
    let message = reply
        .body
        .get("message")
        .and_then(Value::as_str)
        .filter(|m| !m.is_empty());
    let (code, _) = reply.error();
    let code = code.as_deref().unwrap_or(match reply.status {
        404 => "not_found",
        409 => "paused",
        410 => "expired",
        429 => "rate_limited",
        _ => "",
    });
    let say = |default: &str| message.unwrap_or(default).to_string();
    match code {
        "not_found" => say("That code doesn’t open Anysola Code. Check it and try again."),
        "paused" => say("This code is paused right now. Try again later."),
        "expired" => say("This code has expired."),
        "used" => say("That code is already in use."),
        "terms_required" => say("Agree to the Terms and Privacy Policy to continue."),
        "account" => say("Redeem this code at https://code.anysola.com/."),
        "rate_limited" => match reply.retry_after {
            Some(seconds) => format!("Too many attempts. Try again in {}.", wait(seconds)),
            None => say("Too many attempts. Try again later."),
        },
        _ if reply.status >= 500 || code == "unavailable" => {
            "Couldn’t check the code right now. Try again in a moment.".into()
        }
        _ => message.map_or_else(|| format!("HTTP {}", reply.status), str::to_string),
    }
}

/// A wait as people say it: "about a minute", "12 minutes", "2 hours".
fn wait(seconds: u64) -> String {
    let minutes = seconds.div_ceil(60);
    match minutes {
        0..=1 => "a minute".into(),
        2..=89 => format!("{minutes} minutes"),
        _ => format!("{} hours", minutes.div_ceil(60)),
    }
}

/// A started device login: what to show and how to poll.
#[derive(Debug, Clone)]
pub struct DeviceLogin {
    pub user_code: String,
    pub url: String,
    device_code: String,
    interval: f64,
    deadline: Instant,
}

impl DeviceLogin {
    pub fn instructions(&self) -> String {
        format!("Open {} and enter {}", self.url, self.user_code)
    }
}

impl Gateway {
    /// `method route` with header set A; `Err` is the transport failure text.
    pub async fn account_call(
        &self,
        method: reqwest::Method,
        route: &str,
        body: Option<&Value>,
    ) -> Result<Reply, String> {
        let request = self.account(self.http.request(method, self.url(route)));
        let request = match body {
            Some(body) => request
                .header("content-type", "application/json")
                .body(crate::json::compact(body)),
            None => request,
        };
        let unreachable = || format!("Cannot reach {}", self.base);
        let response = request.send().await.map_err(|_| unreachable())?;
        let status = response.status().as_u16();
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<u64>().ok());
        let text = response.text().await.map_err(|_| unreachable())?;
        let body = serde_json::from_str::<Value>(&text)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}));
        Ok(Reply {
            status,
            body,
            retry_after,
        })
    }

    /// `POST /pack/login` (no token): signs in with a Code pack's code alone. Returns the
    /// credential value to store; the code is trimmed and lowercased, never logged or kept.
    pub async fn pack_login(&self, code: &str, device_name: &str) -> Result<PackLogin, String> {
        let body = json!({
            "code": normalize_code(code),
            "client": format!("anysola-code/{VERSION}"),
            "deviceName": device_name,
            "acceptTerms": true,
        });
        let reply = self
            .account_call(reqwest::Method::POST, "/pack/login", Some(&body))
            .await?;
        if !reply.ok() {
            return Err(pack_error(&reply));
        }
        Ok(PackLogin {
            credential: credential(&reply.body, &self.base, "pack")?,
            fresh: reply.body.get("fresh").and_then(Value::as_bool) == Some(true),
        })
    }

    /// `POST /pack/add` (holder token): adds another code to the signed-in holder. Answers
    /// `{ok, pack, already}`.
    pub async fn pack_add(&self, code: &str) -> Result<Value, String> {
        let body = json!({"code": normalize_code(code)});
        let reply = self
            .account_call(reqwest::Method::POST, "/pack/add", Some(&body))
            .await?;
        if reply.status == 401 {
            return Err("Your sign-in has expired. Sign in again.".into());
        }
        if !reply.ok() {
            return Err(pack_error(&reply));
        }
        Ok(reply.body)
    }

    /// Stores `credential` as the one Anysola login: the earlier one is revoked (best effort) and
    /// removed first, so a dead one left beside it is never what the next sign-out uncovers.
    pub async fn replace_login(
        &self,
        db: &crate::storage::Db,
        credential: &Value,
    ) -> Result<(), String> {
        if let Some((_, old)) = db.anysola_credential().map_err(|e| e.to_string())? {
            let _ = Gateway::with_base(self.base.clone(), Some(super::Token::Login(old)))
                .revoke_self()
                .await;
        }
        db.remove_integration_credentials("anysola")
            .map_err(|e| e.to_string())?;
        db.insert_anysola_login(credential)
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// `POST /tokens/self/revoke`; a 401 means the token is already dead, which counts as done.
    pub async fn revoke_self(&self) -> Result<(), String> {
        let reply = self
            .account_call(reqwest::Method::POST, "/tokens/self/revoke", None)
            .await?;
        if reply.ok() || reply.status == 401 {
            Ok(())
        } else {
            Err(format!("HTTP {}", reply.status))
        }
    }

    /// `POST /device/code` (no token).
    pub async fn start_device_login(&self) -> Result<DeviceLogin, String> {
        let body =
            json!({"client": format!("anysola-code/{VERSION}"), "deviceName": device_name()});
        let reply = self
            .account_call(reqwest::Method::POST, "/device/code", Some(&body))
            .await?;
        if reply.status == 429 {
            return Err("Too many sign-in attempts. Try again later.".into());
        }
        if !reply.ok() {
            return Err(format!("Could not start login: {}", reply.error().1));
        }
        let text = |key: &str| {
            reply
                .body
                .get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        };
        let number = |key: &str| reply.body.get(key).and_then(Value::as_f64);
        let (Some(device_code), Some(user_code), Some(url)) = (
            text("device_code"),
            text("user_code"),
            text("verification_uri"),
        ) else {
            return Err("Could not start login: unexpected response from the server.".into());
        };
        let interval = number("interval").unwrap_or(5.0).max(1.0);
        let lifetime = number("expires_in").unwrap_or(600.0).clamp(0.0, 900.0);
        Ok(DeviceLogin {
            user_code,
            url,
            device_code,
            interval,
            deadline: Instant::now() + Duration::from_secs_f64(lifetime),
        })
    }

    /// Polls `POST /device/token` until approval; returns the credential value to store.
    pub async fn finish_device_login(&self, login: &DeviceLogin) -> Result<Value, String> {
        let mut wait = login.interval;
        let mut failures = 0;
        loop {
            tokio::time::sleep(Duration::from_secs_f64(wait)).await;
            if Instant::now() >= login.deadline {
                return Err(expired("The code expired."));
            }
            let body = json!({"device_code": login.device_code});
            let reply = self
                .account_call(reqwest::Method::POST, "/device/token", Some(&body))
                .await
                .ok();
            match reply {
                Some(reply) if reply.ok() => return credential(&reply.body, &self.base, "device"),
                Some(reply) if reply.status < 500 => {
                    failures = 0;
                    let (code, message) = reply.error();
                    match code.as_deref() {
                        Some("authorization_pending") => {}
                        Some("slow_down") => wait += 5.0,
                        Some("expired_token") => {
                            return Err(expired("The code expired before it was approved."));
                        }
                        Some("access_denied") => return Err("Sign-in was denied.".into()),
                        _ => return Err(format!("Couldn’t sign in: {message}")),
                    }
                }
                reply => {
                    // Network errors and 5xx: keep polling unless they repeat.
                    failures += 1;
                    if failures >= 3 {
                        return Err(match reply {
                            Some(reply) => format!("Couldn’t sign in: {}", reply.error().1),
                            None => "Login failed: network error".into(),
                        });
                    }
                }
            }
        }
    }
}

/// The stored credential of an approved device or pack login.
fn credential(body: &Value, api_url: &str, method: &str) -> Result<Value, String> {
    let token = body
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|t| usable(t))
        .ok_or("Couldn’t sign in: the server returned no usable token.")?;
    let expires = body
        .get("expires_at")
        .and_then(Value::as_str)
        .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
        .map(|at| at.timestamp_millis())
        .unwrap_or_else(|| crate::time::now_ms() as i64 + 365 * 24 * 60 * 60 * 1000);
    let device = device_name();
    Ok(json!({
        "type": "oauth", "methodID": method, "refresh": "", "access": token, "expires": expires,
        "metadata": {"apiURL": api_url, "device": device}
    }))
}

/// `^asc_[0-9A-Za-z]+$`
fn usable(token: &str) -> bool {
    token
        .strip_prefix("asc_")
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// A sign-in code that ran out: start again.
fn expired(what: &str) -> String {
    format!("{what} Sign in again.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_shape() {
        assert!(usable("asc_abc123"));
        assert!(!usable("asc_"));
        assert!(!usable("asc_a-b"));
        assert!(!usable("nope"));
    }

    #[test]
    fn error_texts() {
        let reply = |status, body| Reply {
            status,
            body,
            retry_after: None,
        };
        assert_eq!(
            reply(400, json!({"error": "slow_down", "interval": 10})).error(),
            (Some("slow_down".into()), "slow_down".into())
        );
        assert_eq!(
            reply(
                403,
                json!({"type": "error", "error": {"type": "permission_error", "message": "No."}})
            )
            .error(),
            (Some("permission_error".into()), "No.".into())
        );
        assert_eq!(reply(502, json!({})).error(), (None, "HTTP 502".into()));
    }
}
