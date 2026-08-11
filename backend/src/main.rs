use std::sync::Arc;

use axum::{middleware::from_fn, routing::get, Router};
#[cfg(not(feature = "shuttle"))]
use tokio::net::TcpListener;
use tower_http::trace::TraceLayer;
use tracing::info;

mod config;
mod metrics;
mod middleware;
mod routes;
mod signaling;
mod state;

use config::Config;
use middleware::security_headers::security_headers;
use routes::{health::health, metrics::metrics as metrics_route};
use signaling::handler::{ws_handler, ServerState};
use state::AppState;

fn init_tracing() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "backend=info,tower_http=info".into()),
        )
        .init();
}

fn build_app(config: Arc<Config>) -> Router {
    let server_state = ServerState {
        rooms: AppState::new(),
        config: config.clone(),
        metrics: metrics::Metrics::default(),
    };
    Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics_route))
        .route("/ws", get(ws_handler))
        .with_state(server_state)
        .layer(from_fn(security_headers))
        .layer(config.cors_layer())
        .layer(TraceLayer::new_for_http())
}

#[cfg(not(feature = "shuttle"))]
#[tokio::main]
async fn main() {
    init_tracing();
    let config = Arc::new(
        Config::from_env()
            .unwrap_or_else(|error| panic!("invalid ZeroDrop configuration: {error}")),
    );
    let app = build_app(config.clone());

    let listener = TcpListener::bind(("0.0.0.0", config.port))
        .await
        .expect("failed to bind signaling server socket");
    info!(port = config.port, "ZeroDrop signaling server listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("signaling server stopped unexpectedly");
}

#[cfg(feature = "shuttle")]
#[shuttle_runtime::main]
async fn main(
    #[shuttle_runtime::Secrets] secrets: shuttle_runtime::SecretStore,
) -> shuttle_axum::ShuttleAxum {
    init_tracing();
    let allowed_origins = secrets.get("ALLOWED_ORIGINS");
    let config = Arc::new(
        Config::from_env_with_allowed_origins(allowed_origins.as_deref())
            .unwrap_or_else(|error| panic!("invalid ZeroDrop configuration: {error}")),
    );
    let app = build_app(config);

    info!("ZeroDrop signaling server ready");
    Ok(app.into())
}

#[cfg(not(feature = "shuttle"))]
async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut terminate = signal(SignalKind::terminate()).expect("install SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = terminate.recv() => {},
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c()
        .await
        .expect("install Ctrl+C handler");
    info!("shutdown signal received");
}
