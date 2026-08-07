use std::{sync::Arc, time::Duration};

use axum::{
    extract::{
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::{header::ORIGIN, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures::{SinkExt, StreamExt};
use tokio::{sync::mpsc, time::Instant};
use tracing::{debug, info, warn};

use crate::{
    config::Config,
    metrics::Metrics,
    signaling::protocol::{CreateRoomPayload, ErrorPayload, PeerPayload, SignalMessage},
    state::{AppState, Membership, RoomPolicy, StateError},
};

const MAX_IDENTIFIER_LENGTH: usize = 128;
const OUTBOUND_QUEUE_CAPACITY: usize = 128;

#[derive(Clone)]
pub struct ServerState {
    pub rooms: AppState,
    pub config: Arc<Config>,
    pub metrics: Metrics,
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    if !state.config.origin_allowed(headers.get(ORIGIN)) {
        warn!(origin = ?headers.get(ORIGIN), "websocket origin rejected");
        return StatusCode::FORBIDDEN.into_response();
    }
    let max_message_bytes = state.config.max_message_bytes;
    ws.max_message_size(max_message_bytes)
        .max_frame_size(max_message_bytes)
        .on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(socket: WebSocket, state: ServerState) {
    state.metrics.connection_opened();
    let (mut socket_sender, mut socket_receiver) = socket.split();
    let (outbound_sender, mut outbound_receiver) =
        mpsc::channel::<Message>(OUTBOUND_QUEUE_CAPACITY);
    let mut membership: Option<Membership> = None;
    let mut last_activity = Instant::now();
    let heartbeat_period = std::cmp::max(state.config.idle_timeout / 2, Duration::from_secs(5));
    let mut heartbeat = tokio::time::interval(heartbeat_period);
    let mut rate_window = Instant::now();
    let mut messages_in_window = 0_u32;
    info!("signaling websocket connected");

    loop {
        tokio::select! {
            incoming = socket_receiver.next() => {
                let Some(incoming) = incoming else { break };
                match incoming {
                    Ok(message) => {
                        state.metrics.message_received();
                        last_activity = Instant::now();
                        if rate_window.elapsed() >= Duration::from_secs(1) {
                            rate_window = Instant::now();
                            messages_in_window = 0;
                        }
                        messages_in_window = messages_in_window.saturating_add(1);
                        if messages_in_window > state.config.max_messages_per_second {
                            state.metrics.rate_limited();
                            send_error(&outbound_sender, "signaling rate limit exceeded");
                            break;
                        }
                        match message {
                            Message::Text(text) => {
                                if text.len() > state.config.max_message_bytes {
                                    send_error(&outbound_sender, "signaling message is too large");
                                    break;
                                }
                                handle_text(&state.rooms, &outbound_sender, &mut membership, &text);
                            }
                            Message::Ping(payload) => {
                                if socket_sender.send(Message::Pong(payload)).await.is_err() {
                                    break;
                                }
                            }
                            Message::Pong(_) => {}
                            Message::Close(_) => break,
                            Message::Binary(_) => {
                                send_error(&outbound_sender, "only text signaling messages are supported");
                            }
                        }
                    }
                    Err(error) => {
                        debug!(%error, "websocket receive error");
                        break;
                    }
                }
            }
            outgoing = outbound_receiver.recv() => {
                match outgoing {
                    Some(message) => {
                        if socket_sender.send(message).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            _ = heartbeat.tick() => {
                if last_activity.elapsed() >= state.config.idle_timeout {
                    let _ = socket_sender.send(Message::Close(Some(CloseFrame {
                        code: 1001,
                        reason: "signaling idle timeout".into(),
                    }))).await;
                    break;
                }
                if socket_sender.send(Message::Ping(Vec::new())).await.is_err() {
                    break;
                }
            }
        }
    }
    cleanup_membership(&state.rooms, membership);
    state.metrics.connection_closed();
}

fn cleanup_membership(state: &AppState, membership: Option<Membership>) {
    let Some(membership) = membership else {
        info!("signaling websocket disconnected before joining");
        return;
    };
    info!(
        room_id = %membership.room_id,
        peer_id = %membership.peer_id,
        connection_id = %membership.connection_id,
        "signaling websocket disconnected"
    );
    if let Some(other_peer_id) = state.remove_peer(
        &membership.room_id,
        &membership.peer_id,
        membership.connection_id,
    ) {
        send_signal(
            state,
            &membership.room_id,
            &other_peer_id,
            SignalMessage::PeerDisconnected(PeerPayload {
                peer_id: membership.peer_id,
            }),
        );
    }
}

fn handle_text(
    state: &AppState,
    outbound_sender: &mpsc::Sender<Message>,
    membership: &mut Option<Membership>,
    text: &str,
) {
    let signal = match serde_json::from_str::<SignalMessage>(text) {
        Ok(signal) => signal,
        Err(error) => {
            warn!(%error, "invalid signaling payload");
            send_error(outbound_sender, "invalid signaling payload");
            return;
        }
    };
    match signal {
        SignalMessage::Join(join) => {
            join_room(
                state,
                outbound_sender,
                membership,
                join.room_id,
                join.peer_id,
                RoomPolicy {
                    expires_at: join.expires_at,
                    one_time: join.one_time,
                },
            );
        }
        SignalMessage::CompleteSession => {
            complete_session(state, outbound_sender, membership.as_ref())
        }
        SignalMessage::CreateRoom(CreateRoomPayload { room_id }) => {
            create_room(outbound_sender, room_id);
        }
        signal => route_signal(state, membership.as_ref(), signal, outbound_sender),
    }
}

fn create_room(outbound_sender: &mpsc::Sender<Message>, room_id: Option<String>) {
    let room_id = room_id
        .and_then(|id| normalize_identifier(&id).ok())
        .unwrap_or_else(|| format!("room-{:032x}", rand::random::<u128>()));
    send_signal_outbound(
        outbound_sender,
        SignalMessage::RoomCreated(crate::signaling::protocol::RoomCreatedPayload { room_id }),
    );
}

fn join_room(
    state: &AppState,
    outbound_sender: &mpsc::Sender<Message>,
    membership: &mut Option<Membership>,
    room_id: String,
    peer_id: String,
    policy: RoomPolicy,
) {
    let room_id = match normalize_identifier(&room_id) {
        Ok(value) => value,
        Err(message) => {
            send_error(outbound_sender, message);
            return;
        }
    };
    let peer_id = match normalize_identifier(&peer_id) {
        Ok(value) => value,
        Err(message) => {
            send_error(outbound_sender, message);
            return;
        }
    };
    if membership
        .as_ref()
        .is_some_and(|current| current.room_id == room_id && current.peer_id == peer_id)
    {
        return;
    }
    let previous_membership = membership.clone();
    match state.join(room_id, peer_id, outbound_sender.clone(), policy) {
        Ok(join) => {
            info!(
                room_id = %join.membership.room_id,
                peer_id = %join.membership.peer_id,
                connection_id = %join.membership.connection_id,
                "signaling peer joined room"
            );
            if let Some(previous) = previous_membership {
                cleanup_membership(state, Some(previous));
            }
            if let Some(old_sender) = join.replaced_sender {
                let _ = old_sender.try_send(Message::Close(None));
            }
            if let Some(other_peer_id) = join.other_peer_id.as_deref() {
                send_signal(
                    state,
                    &join.membership.room_id,
                    other_peer_id,
                    SignalMessage::PeerConnected(PeerPayload {
                        peer_id: join.membership.peer_id.clone(),
                    }),
                );
                send_signal(
                    state,
                    &join.membership.room_id,
                    &join.membership.peer_id,
                    SignalMessage::PeerConnected(PeerPayload {
                        peer_id: other_peer_id.to_owned(),
                    }),
                );
            }
            *membership = Some(join.membership);
        }
        Err(StateError::RoomFull) => send_error(outbound_sender, "room already has two peers"),
        Err(StateError::RoomExpired) => send_error(outbound_sender, "room has expired"),
        Err(StateError::RoomConsumed) => {
            send_error(outbound_sender, "one-time room has already been used")
        }
        Err(StateError::RoomPolicyMismatch) => {
            send_error(outbound_sender, "room session policy does not match")
        }
        Err(_) => send_error(outbound_sender, "unable to join room"),
    }
}

fn complete_session(
    state: &AppState,
    outbound_sender: &mpsc::Sender<Message>,
    membership: Option<&Membership>,
) {
    let Some(membership) = membership else {
        send_error(outbound_sender, "join a room before completing a session");
        return;
    };
    if let Err(error) = state.complete_session(membership) {
        let message = match error {
            StateError::RoomExpired => "room has expired",
            StateError::RoomConsumed => "one-time room has already been used",
            _ => "unable to complete room session",
        };
        send_error(outbound_sender, message);
    }
}

fn route_signal(
    state: &AppState,
    membership: Option<&Membership>,
    signal: SignalMessage,
    outbound_sender: &mpsc::Sender<Message>,
) {
    let Some(membership) = membership else {
        send_error(
            outbound_sender,
            "join a room before sending signaling messages",
        );
        return;
    };
    let signal_type = match &signal {
        SignalMessage::Offer(_) => "offer",
        SignalMessage::Answer(_) => "answer",
        SignalMessage::Candidate(_) => "candidate",
        _ => {
            send_error(outbound_sender, "signal is not valid for clients");
            return;
        }
    };
    let message = match serde_json::to_string(&signal) {
        Ok(payload) => Message::Text(payload),
        Err(error) => {
            warn!(%error, "failed to serialize signaling message");
            send_error(outbound_sender, "unable to serialize signaling message");
            return;
        }
    };
    debug!(
        room_id = %membership.room_id,
        peer_id = %membership.peer_id,
        connection_id = %membership.connection_id,
        signal_type,
        "forwarding signaling message"
    );
    if let Err(error) = state.forward_to_counterpart(membership, message) {
        let reason = match error {
            StateError::PeerUnavailable => "waiting for the other peer to join",
            StateError::NotJoined => "your room membership is no longer active",
            StateError::DeliveryFailed => "the other peer disconnected",
            StateError::RoomFull => "unable to route message",
            StateError::RoomExpired => "room has expired",
            StateError::RoomConsumed => "one-time room has already been used",
            StateError::RoomPolicyMismatch => "room session policy does not match",
        };
        send_error(outbound_sender, reason);
    }
}

fn normalize_identifier(value: &str) -> Result<String, &'static str> {
    let value = value.trim();
    if value.is_empty() {
        return Err("room and peer identifiers must not be empty");
    }
    if value.len() > MAX_IDENTIFIER_LENGTH {
        return Err("room or peer identifier is too long");
    }
    if !value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("room or peer identifier contains unsupported characters");
    }
    Ok(value.to_owned())
}

fn send_signal(state: &AppState, room_id: &str, peer_id: &str, signal: SignalMessage) {
    match serde_json::to_string(&signal) {
        Ok(payload) => {
            let _ = state.send_to_peer(room_id, peer_id, Message::Text(payload));
        }
        Err(error) => warn!(%error, "failed to serialize server signaling message"),
    }
}

fn send_signal_outbound(sender: &mpsc::Sender<Message>, signal: SignalMessage) {
    match serde_json::to_string(&signal) {
        Ok(payload) => {
            let _ = sender.try_send(Message::Text(payload));
        }
        Err(error) => warn!(%error, "failed to serialize outbound signaling message"),
    }
}

fn send_error(sender: &mpsc::Sender<Message>, message: &str) {
    send_signal_outbound(
        sender,
        SignalMessage::Error(ErrorPayload {
            message: message.to_owned(),
        }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn channel() -> (mpsc::Sender<Message>, mpsc::Receiver<Message>) {
        mpsc::channel(16)
    }

    #[tokio::test]
    async fn second_join_notifies_both_peers() {
        let state = AppState::new();
        let (first_tx, mut first_rx) = channel();
        let (second_tx, mut second_rx) = channel();
        let mut first_membership = None;
        let mut second_membership = None;
        handle_text(
            &state,
            &first_tx,
            &mut first_membership,
            r#"{"type":"join","payload":{"roomId":"room","peerId":"first"}}"#,
        );
        handle_text(
            &state,
            &second_tx,
            &mut second_membership,
            r#"{"type":"join","payload":{"roomId":"room","peerId":"second"}}"#,
        );
        assert!(
            matches!(first_rx.recv().await, Some(Message::Text(text)) if text.contains("peerConnected"))
        );
        assert!(
            matches!(second_rx.recv().await, Some(Message::Text(text)) if text.contains("peerConnected"))
        );
    }

    #[tokio::test]
    async fn room_creation_returns_a_valid_identifier() {
        let state = AppState::new();
        let (tx, mut rx) = channel();
        let mut membership = None;
        handle_text(
            &state,
            &tx,
            &mut membership,
            r#"{"type":"createRoom","payload":{"roomId":null}}"#,
        );
        let Some(Message::Text(text)) = rx.recv().await else {
            panic!("expected a roomCreated response");
        };
        let message: SignalMessage = serde_json::from_str(&text).unwrap();
        let SignalMessage::RoomCreated(created) = message else {
            panic!("expected roomCreated");
        };
        assert!(normalize_identifier(&created.room_id).is_ok());
    }

    #[tokio::test]
    async fn malformed_and_empty_join_messages_return_errors() {
        let state = AppState::new();
        let (tx, mut rx) = channel();
        let mut membership = None;
        handle_text(&state, &tx, &mut membership, "not-json");
        assert!(
            matches!(rx.recv().await, Some(Message::Text(text)) if text.contains("invalid signaling payload"))
        );
        handle_text(
            &state,
            &tx,
            &mut membership,
            r#"{"type":"join","payload":{"roomId":" ","peerId":"peer"}}"#,
        );
        assert!(
            matches!(rx.recv().await, Some(Message::Text(text)) if text.contains("must not be empty"))
        );
    }

    #[tokio::test]
    async fn disconnect_notifies_remaining_peer() {
        let state = AppState::new();
        let (first_tx, mut first_rx) = channel();
        let (second_tx, _second_rx) = channel();
        let first = state
            .join(
                "room".into(),
                "first".into(),
                first_tx,
                RoomPolicy::default(),
            )
            .unwrap();
        let second = state
            .join(
                "room".into(),
                "second".into(),
                second_tx,
                RoomPolicy::default(),
            )
            .unwrap();
        cleanup_membership(&state, Some(second.membership));
        assert!(
            matches!(first_rx.recv().await, Some(Message::Text(text)) if text.contains("peerDisconnected"))
        );
        cleanup_membership(&state, Some(first.membership));
    }

    #[tokio::test]
    async fn offer_answer_and_candidate_are_forwarded_on_the_wire() {
        let state = AppState::new();
        let (first_tx, mut first_rx) = channel();
        let (second_tx, mut second_rx) = channel();
        let mut first_membership = None;
        let mut second_membership = None;
        handle_text(
            &state,
            &first_tx,
            &mut first_membership,
            r#"{"type":"join","payload":{"roomId":"room","peerId":"first"}}"#,
        );
        handle_text(
            &state,
            &second_tx,
            &mut second_membership,
            r#"{"type":"join","payload":{"roomId":"room","peerId":"second"}}"#,
        );
        let _ = first_rx.recv().await;
        let _ = second_rx.recv().await;

        handle_text(
            &state,
            &first_tx,
            &mut first_membership,
            r#"{"type":"offer","payload":{"sdp":"offer-sdp"}}"#,
        );
        assert!(
            matches!(second_rx.recv().await, Some(Message::Text(text)) if text.contains("\"type\":\"offer\""))
        );

        handle_text(
            &state,
            &second_tx,
            &mut second_membership,
            r#"{"type":"answer","payload":{"sdp":"answer-sdp"}}"#,
        );
        assert!(
            matches!(first_rx.recv().await, Some(Message::Text(text)) if text.contains("\"type\":\"answer\""))
        );

        handle_text(
            &state,
            &first_tx,
            &mut first_membership,
            r#"{"type":"candidate","payload":{"candidate":"candidate:1","sdpMid":"0","sdpMLineIndex":0}}"#,
        );
        assert!(
            matches!(second_rx.recv().await, Some(Message::Text(text)) if text.contains("\"type\":\"candidate\""))
        );
    }
}
