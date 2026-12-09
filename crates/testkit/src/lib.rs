//! Test support: an in-process fake Anysola gateway with scripted SSE answers, and isolated homes
//! for running the real `anysola` binary against it.

mod gateway;
mod home;
mod legacy;
pub mod sse;

pub use gateway::{
    DEVICE_TOKEN, DevicePoll, FakeGateway, PACK_TOKEN, Recorded, Reply, Script, default_config,
    default_me, default_tokens, default_usage, five_hour_reset, limit_reply, limits, weekly_reset,
};
pub use home::{Output, TestHome};
pub use legacy::Legacy;
