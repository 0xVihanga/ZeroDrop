use std::{env, time::Duration};

use axum::http::{header, HeaderName, HeaderValue, Method, Uri};
use tower_http::cors::{AllowOrigin, CorsLayer};

#[cfg(not(feature = "shuttle"))]
pub const DEFAULT_PORT: u16 = 8080;
pub const DEFAULT_ALLOWED_ORIGINS: &str = "http://localhost:3000,http://127.0.0.1:3000";
pub const DEFAULT_IDLE_TIMEOUT_SECONDS: u64 = 45;
pub const DEFAULT_MAX_MESSAGE_BYTES: usize = 64 * 1024;
pub const DEFAULT_MAX_MESSAGES_PER_SECOND: u32 = 120;

#[derive(Clone, Debug)]
pub struct Config {
    #[cfg(not(feature = "shuttle"))]
    pub port: u16,
    pub allowed_origins: Vec<HeaderValue>,
    pub idle_timeout: Duration,
    pub max_message_bytes: usize,
    pub max_messages_per_second: u32,
}

impl Config {
    #[cfg(not(feature = "shuttle"))]
    pub fn from_env() -> Result<Self, String> {
        Self::from_env_with_allowed_origins(None)
    }

    pub fn from_env_with_allowed_origins(allowed_origins: Option<&str>) -> Result<Self, String> {
        #[cfg(not(feature = "shuttle"))]
        let port = parse_env("PORT", DEFAULT_PORT, |value| value != 0)?;
        let idle_timeout_seconds = parse_env(
            "WS_IDLE_TIMEOUT_SECONDS",
            DEFAULT_IDLE_TIMEOUT_SECONDS,
            |value| value >= 10,
        )?;
        let max_message_bytes =
            parse_env("WS_MAX_MESSAGE_BYTES", DEFAULT_MAX_MESSAGE_BYTES, |value| {
                (1024..=1024 * 1024).contains(&value)
            })?;
        let max_messages_per_second = parse_env(
            "WS_MAX_MESSAGES_PER_SECOND",
            DEFAULT_MAX_MESSAGES_PER_SECOND,
            |value| (1..=10_000).contains(&value),
        )?;
        let origins = allowed_origins.map(str::to_owned).unwrap_or_else(|| {
            env::var("ALLOWED_ORIGINS").unwrap_or_else(|_| DEFAULT_ALLOWED_ORIGINS.to_owned())
        });
        let allowed_origins = origins
            .split(',')
            .map(str::trim)
            .filter(|origin| !origin.is_empty())
            .map(parse_origin)
            .collect::<Result<Vec<_>, _>>()?;
        if allowed_origins.is_empty() {
            return Err("ALLOWED_ORIGINS must contain at least one explicit origin".into());
        }

        Ok(Self {
            #[cfg(not(feature = "shuttle"))]
            port,
            allowed_origins,
            idle_timeout: Duration::from_secs(idle_timeout_seconds),
            max_message_bytes,
            max_messages_per_second,
        })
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

fn parse_env<T>(name: &str, fallback: T, valid: impl Fn(T) -> bool) -> Result<T, String>
where
    T: Copy + std::str::FromStr,
{
    match env::var(name) {
        Ok(raw) => raw
            .parse::<T>()
            .ok()
            .filter(|value| valid(*value))
            .ok_or_else(|| format!("{name} has an invalid value")),
        Err(env::VarError::NotPresent) => Ok(fallback),
        Err(env::VarError::NotUnicode(_)) => Err(format!("{name} must be valid Unicode")),
    }
}

fn parse_origin(origin: &str) -> Result<HeaderValue, String> {
    if origin == "*" {
        return Err("ALLOWED_ORIGINS must not contain a wildcard".into());
    }
    let uri = origin
        .parse::<Uri>()
        .map_err(|_| format!("ALLOWED_ORIGINS contains an invalid origin: {origin}"))?;
    if !matches!(uri.scheme_str(), Some("http" | "https"))
        || uri.authority().is_none()
        || !matches!(uri.path(), "" | "/")
        || uri.query().is_some()
    {
        return Err(format!(
            "ALLOWED_ORIGINS must contain HTTP(S) origins without paths: {origin}"
        ));
    }
    HeaderValue::from_str(origin)
        .map_err(|_| format!("ALLOWED_ORIGINS contains an invalid header value: {origin}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_origins_are_specific() {
        let config = Config {
            #[cfg(not(feature = "shuttle"))]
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

    #[test]
    fn origin_parser_rejects_wildcards_and_paths() {
        assert!(parse_origin("*").is_err());
        assert!(parse_origin("https://example.com/path").is_err());
        assert!(parse_origin("https://example.com").is_ok());
    }
}
