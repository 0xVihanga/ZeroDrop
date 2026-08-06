use std::{env, time::Duration};

use axum::http::{header, HeaderName, HeaderValue, Method};
use tower_http::cors::{AllowOrigin, CorsLayer};

pub const DEFAULT_PORT: u16 = 8080;
pub const DEFAULT_ALLOWED_ORIGINS: &str = "http://localhost:3000,http://127.0.0.1:3000";
pub const DEFAULT_IDLE_TIMEOUT_SECONDS: u64 = 45;
pub const DEFAULT_MAX_MESSAGE_BYTES: usize = 64 * 1024;
pub const DEFAULT_MAX_MESSAGES_PER_SECOND: u32 = 120;

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub allowed_origins: Vec<HeaderValue>,
    pub idle_timeout: Duration,
    pub max_message_bytes: usize,
    pub max_messages_per_second: u32,
}

impl Config {
    pub fn from_env() -> Self {
        let port = parse_env("PORT", DEFAULT_PORT, |value| value != 0);
        let idle_timeout_seconds = parse_env(
            "WS_IDLE_TIMEOUT_SECONDS",
            DEFAULT_IDLE_TIMEOUT_SECONDS,
            |value| value >= 10,
        );
        let max_message_bytes =
            parse_env("WS_MAX_MESSAGE_BYTES", DEFAULT_MAX_MESSAGE_BYTES, |value| {
                (1024..=1024 * 1024).contains(&value)
            });
        let max_messages_per_second = parse_env(
            "WS_MAX_MESSAGES_PER_SECOND",
            DEFAULT_MAX_MESSAGES_PER_SECOND,
            |value| (1..=10_000).contains(&value),
        );
        let origins =
            env::var("ALLOWED_ORIGINS").unwrap_or_else(|_| DEFAULT_ALLOWED_ORIGINS.to_owned());
        let allowed_origins = origins
            .split(',')
            .filter_map(|origin| origin.trim().parse::<HeaderValue>().ok())
            .collect::<Vec<_>>();
        let allowed_origins = if allowed_origins.is_empty() {
            DEFAULT_ALLOWED_ORIGINS
                .split(',')
                .map(|origin| HeaderValue::from_str(origin).expect("default origin is valid"))
                .collect()
        } else {
            allowed_origins
        };

        Self {
            port,
            allowed_origins,
            idle_timeout: Duration::from_secs(idle_timeout_seconds),
            max_message_bytes,
            max_messages_per_second,
        }
    }

    pub fn cors_layer(&self) -> CorsLayer {
        CorsLayer::new()
            .allow_origin(AllowOrigin::list(self.allowed_origins.clone()))
            .allow_methods([Method::GET, Method::OPTIONS])
            .allow_headers([HeaderName::from_static("content-type")])
            .expose_headers([header::CONTENT_TYPE])
    }

    pub fn origin_allowed(&self, origin: Option<&HeaderValue>) -> bool {
        origin.is_some_and(|origin| self.allowed_origins.iter().any(|allowed| allowed == origin))
    }
}

fn parse_env<T>(name: &str, fallback: T, valid: impl Fn(T) -> bool) -> T
where
    T: Copy + std::str::FromStr,
{
    env::var(name)
        .ok()
        .and_then(|value| value.parse::<T>().ok())
        .filter(|value| valid(*value))
        .unwrap_or(fallback)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_origins_are_specific() {
        let config = Config {
            port: DEFAULT_PORT,
            allowed_origins: DEFAULT_ALLOWED_ORIGINS
                .split(',')
                .map(|origin| HeaderValue::from_str(origin).unwrap())
                .collect(),
            idle_timeout: Duration::from_secs(DEFAULT_IDLE_TIMEOUT_SECONDS),
            max_message_bytes: DEFAULT_MAX_MESSAGE_BYTES,
            max_messages_per_second: DEFAULT_MAX_MESSAGES_PER_SECOND,
        };
        assert!(config.origin_allowed(Some(&HeaderValue::from_static("http://localhost:3000"))));
        assert!(!config.origin_allowed(Some(&HeaderValue::from_static("https://example.com"))));
        assert!(!config.origin_allowed(None));
    }
}
