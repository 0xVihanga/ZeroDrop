use std::sync::Arc;

use axum::{middleware::from_fn, routing::get, Router};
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

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "backend=info,tower_http=info".into()),
        )
        .init();

    let config = Arc::new(
        Config::from_env()
            .unwrap_or_else(|error| panic!("invalid ZeroDrop configuration: {error}")),
    );
    let server_state = ServerState {
        rooms: AppState::new(),
        config: config.clone(),
        metrics: metrics::Metrics::default(),
    };
    let app = Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics_route))
        .route("/ws", get(ws_handler))
        .with_state(server_state)
        .layer(from_fn(security_headers))
        .layer(config.cors_layer())
        .layer(TraceLayer::new_for_http());

    let listener = TcpListener::bind(("0.0.0.0", config.port))
        .await
        .expect("failed to bind signaling server socket");
    info!(port = config.port, "ZeroDrop signaling server listening");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("signaling server stopped unexpectedly");
}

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
