use axum::{
    extract::State,
    http::{header, HeaderValue},
    response::IntoResponse,
};

use crate::signaling::handler::ServerState;

pub async fn metrics(State(state): State<ServerState>) -> impl IntoResponse {
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/plain; version=0.0.4; charset=utf-8"),
        )],
        state.metrics.render(state.rooms.room_count()),
    )
}
