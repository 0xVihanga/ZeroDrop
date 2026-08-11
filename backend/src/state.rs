use std::{
    fmt,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{SystemTime, UNIX_EPOCH},
};

use axum::extract::ws::Message;
use dashmap::DashMap;
use tokio::sync::mpsc;

pub type RoomId = String;
pub type PeerId = String;
pub type PeerSender = mpsc::Sender<Message>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ConnectionId(u64);

impl fmt::Display for ConnectionId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "connection-{}", self.0)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PeerRole {
    Sender,
    Receiver,
}

#[derive(Clone, Debug)]
pub struct Membership {
    pub room_id: RoomId,
    pub peer_id: PeerId,
    pub connection_id: ConnectionId,
    pub role: PeerRole,
}

#[derive(Debug)]
pub struct JoinResult {
    pub membership: Membership,
    pub other_peer_id: Option<PeerId>,
    pub replaced_sender: Option<PeerSender>,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum StateError {
    RoomFull,
    RoomExpired,
    RoomConsumed,
    RoomPolicyMismatch,
    NotJoined,
    PeerUnavailable,
    DeliveryFailed,
}

struct PeerConnection {
    peer_id: PeerId,
    connection_id: ConnectionId,
    sender: PeerSender,
}

#[derive(Default)]
struct Room {
    sender: Option<PeerConnection>,
    receiver: Option<PeerConnection>,
    policy: Option<RoomPolicy>,
    consumed: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RoomPolicy {
    pub expires_at: Option<u64>,
    pub one_time: bool,
}

impl Room {
    fn peer(&self, role: PeerRole) -> &Option<PeerConnection> {
        match role {
            PeerRole::Sender => &self.sender,
            PeerRole::Receiver => &self.receiver,
        }
    }

    fn peer_mut(&mut self, role: PeerRole) -> &mut Option<PeerConnection> {
        match role {
            PeerRole::Sender => &mut self.sender,
            PeerRole::Receiver => &mut self.receiver,
        }
    }

    fn other_role(role: PeerRole) -> PeerRole {
        match role {
            PeerRole::Sender => PeerRole::Receiver,
            PeerRole::Receiver => PeerRole::Sender,
        }
    }

    fn is_empty(&self) -> bool {
        self.sender.is_none() && self.receiver.is_none()
    }
}

#[derive(Clone, Default)]
pub struct AppState {
    rooms: Arc<DashMap<RoomId, Room>>,
    next_connection_id: Arc<AtomicU64>,
}

impl AppState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn room_count(&self) -> usize {
        self.rooms.len()
    }

    pub fn join(
        &self,
        room_id: RoomId,
        peer_id: PeerId,
        sender: PeerSender,
        policy: RoomPolicy,
    ) -> Result<JoinResult, StateError> {
        if policy
            .expires_at
            .is_some_and(|expires_at| expires_at <= now_millis())
        {
            return Err(StateError::RoomExpired);
        }
        let connection_id = ConnectionId(self.next_connection_id.fetch_add(1, Ordering::Relaxed));
        let mut room = self.rooms.entry(room_id.clone()).or_default();
        match room.policy {
            None => room.policy = Some(policy),
            // A pairing joiner knows only the short-lived room code. It may omit
            // policy values; the creator's server-enforced expiry/one-time policy
            // remains authoritative and cannot be weakened by the joiner.
            Some(_) if policy == RoomPolicy::default() => {}
            Some(existing) if existing != policy => return Err(StateError::RoomPolicyMismatch),
            Some(_) => {}
        }
        if room
            .policy
            .and_then(|value| value.expires_at)
            .is_some_and(|expires_at| expires_at <= now_millis())
        {
            return Err(StateError::RoomExpired);
        }
        if room.consumed {
            return Err(StateError::RoomConsumed);
        }
        let role = if room
            .sender
            .as_ref()
            .is_some_and(|peer| peer.peer_id == peer_id)
        {
            PeerRole::Sender
        } else if room
            .receiver
            .as_ref()
            .is_some_and(|peer| peer.peer_id == peer_id)
        {
            PeerRole::Receiver
        } else if room.sender.is_none() {
            PeerRole::Sender
        } else if room.receiver.is_none() {
            PeerRole::Receiver
        } else {
            return Err(StateError::RoomFull);
        };

        let replaced_sender = room.peer_mut(role).replace(PeerConnection {
            peer_id: peer_id.clone(),
            connection_id,
            sender,
        });
        let other_peer_id = room
            .peer(Room::other_role(role))
            .as_ref()
            .map(|peer| peer.peer_id.clone());
        Ok(JoinResult {
            membership: Membership {
                room_id,
                peer_id,
                connection_id,
                role,
            },
            other_peer_id,
            replaced_sender: replaced_sender.map(|peer| peer.sender),
        })
    }

    pub fn complete_session(&self, membership: &Membership) -> Result<(), StateError> {
        let mut result = Err(StateError::NotJoined);
        self.rooms.remove_if_mut(&membership.room_id, |_, room| {
            let Some(source) = room.peer(membership.role).as_ref() else {
                return false;
            };
            if source.peer_id != membership.peer_id
                || source.connection_id != membership.connection_id
            {
                return false;
            }
            if room
                .policy
                .and_then(|value| value.expires_at)
                .is_some_and(|expires_at| expires_at <= now_millis())
            {
                result = Err(StateError::RoomExpired);
                return false;
            }
            if room.sender.is_none() || room.receiver.is_none() {
                result = Err(StateError::PeerUnavailable);
                return false;
            }

            result = Ok(());
            if room.policy.is_some_and(|policy| policy.one_time) {
                // Retain only the minimum tombstone required to reject reuse.
                // Peer identifiers and outbound WebSocket senders are dropped.
                room.sender = None;
                room.receiver = None;
                room.consumed = true;
                false
            } else {
                // Removing the map entry drops all active room references.
                true
            }
        });
        result
    }

    pub fn forward_to_counterpart(
        &self,
        membership: &Membership,
        message: Message,
    ) -> Result<(), StateError> {
        let target = {
            let room = self
                .rooms
                .get(&membership.room_id)
                .ok_or(StateError::NotJoined)?;
            let source = room
                .peer(membership.role)
                .as_ref()
                .ok_or(StateError::NotJoined)?;
            if source.peer_id != membership.peer_id
                || source.connection_id != membership.connection_id
            {
                return Err(StateError::NotJoined);
            }
            let target = room
                .peer(Room::other_role(membership.role))
                .as_ref()
                .ok_or(StateError::PeerUnavailable)?;
            (
                target.peer_id.clone(),
                target.connection_id,
                target.sender.clone(),
            )
        };

        if target.2.try_send(message).is_err() {
            self.remove_peer(&membership.room_id, &target.0, target.1);
            return Err(StateError::DeliveryFailed);
        }
        Ok(())
    }

    pub fn send_to_peer(
        &self,
        room_id: &str,
        peer_id: &str,
        message: Message,
    ) -> Result<(), StateError> {
        let target = {
            let room = self.rooms.get(room_id).ok_or(StateError::PeerUnavailable)?;
            let peer = room
                .sender
                .as_ref()
                .filter(|peer| peer.peer_id == peer_id)
                .or_else(|| {
                    room.receiver
                        .as_ref()
                        .filter(|peer| peer.peer_id == peer_id)
                })
                .ok_or(StateError::PeerUnavailable)?;
            (peer.connection_id, peer.sender.clone())
        };
        if target.1.try_send(message).is_err() {
            self.remove_peer(room_id, peer_id, target.0);
            return Err(StateError::DeliveryFailed);
        }
        Ok(())
    }

    pub fn remove_peer(
        &self,
        room_id: &str,
        peer_id: &str,
        connection_id: ConnectionId,
    ) -> Option<PeerId> {
        let (remaining_peer, room_empty, room_consumed, removed) = {
            let mut room = self.rooms.get_mut(room_id)?;
            let mut removed = false;
            for role in [PeerRole::Sender, PeerRole::Receiver] {
                let should_remove = room.peer(role).as_ref().is_some_and(|peer| {
                    peer.peer_id == peer_id && peer.connection_id == connection_id
                });
                if should_remove {
                    *room.peer_mut(role) = None;
                    removed = true;
                    break;
                }
            }
            let remaining = room
                .sender
                .as_ref()
                .or(room.receiver.as_ref())
                .map(|peer| peer.peer_id.clone());
            (remaining, room.is_empty(), room.consumed, removed)
        };
        if !removed {
            return None;
        }
        if room_empty && !room_consumed {
            self.rooms.remove(room_id);
        }
        remaining_peer
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sender() -> (PeerSender, mpsc::Receiver<Message>) {
        mpsc::channel(8)
    }

    #[test]
    fn first_and_second_peers_join_and_third_is_rejected() {
        let state = AppState::new();
        let first = state
            .join(
                "room".into(),
                "first".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        assert_eq!(first.membership.role, PeerRole::Sender);
        assert_eq!(first.other_peer_id, None);
        let second = state
            .join(
                "room".into(),
                "second".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        assert_eq!(second.membership.role, PeerRole::Receiver);
        assert_eq!(second.other_peer_id.as_deref(), Some("first"));
        assert!(matches!(
            state.join(
                "room".into(),
                "third".into(),
                sender().0,
                RoomPolicy::default()
            ),
            Err(StateError::RoomFull)
        ));
    }

    #[test]
    fn duplicate_peer_replaces_only_old_session_and_stale_cleanup_is_ignored() {
        let state = AppState::new();
        let old = state
            .join(
                "room".into(),
                "same".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        let replacement = state
            .join(
                "room".into(),
                "same".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        assert!(replacement.replaced_sender.is_some());
        assert_eq!(old.membership.role, replacement.membership.role);
        assert_eq!(
            state.remove_peer(
                &old.membership.room_id,
                &old.membership.peer_id,
                old.membership.connection_id,
            ),
            None
        );
        let second = state
            .join(
                "room".into(),
                "other".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        assert_eq!(second.other_peer_id.as_deref(), Some("same"));
    }

    #[tokio::test]
    async fn offer_answer_and_candidate_payloads_forward_to_counterpart() {
        let state = AppState::new();
        let first = state
            .join(
                "room".into(),
                "first".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        let (second_sender, mut second_rx) = sender();
        state
            .join(
                "room".into(),
                "second".into(),
                second_sender,
                RoomPolicy::default(),
            )
            .unwrap();
        for payload in ["offer", "answer", "candidate"] {
            state
                .forward_to_counterpart(&first.membership, Message::Text(payload.into()))
                .unwrap();
            assert_eq!(second_rx.recv().await, Some(Message::Text(payload.into())));
        }
    }

    #[test]
    fn expired_and_consumed_rooms_reject_joins() {
        let state = AppState::new();
        assert!(matches!(
            state.join(
                "expired".into(),
                "first".into(),
                sender().0,
                RoomPolicy {
                    expires_at: Some(1),
                    one_time: false
                },
            ),
            Err(StateError::RoomExpired)
        ));

        let policy = RoomPolicy {
            expires_at: None,
            one_time: true,
        };
        let first = state
            .join("once".into(), "first".into(), sender().0, policy)
            .unwrap();
        state
            .join("once".into(), "second".into(), sender().0, policy)
            .unwrap();
        state.complete_session(&first.membership).unwrap();
        assert!(matches!(
            state.join("once".into(), "second".into(), sender().0, policy),
            Err(StateError::RoomConsumed)
        ));
    }

    #[test]
    fn joiner_may_adopt_creator_policy_without_weakening_it() {
        let state = AppState::new();
        let policy = RoomPolicy {
            expires_at: Some(now_millis() + 60_000),
            one_time: true,
        };
        state
            .join("pairing".into(), "creator".into(), sender().0, policy)
            .unwrap();
        state
            .join(
                "pairing".into(),
                "joiner".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        let room = state.rooms.get("pairing").unwrap();
        assert_eq!(room.policy, Some(policy));
    }

    #[test]
    fn completion_requires_both_peers_and_destroys_reusable_room_state() {
        let state = AppState::new();
        let first = state
            .join(
                "room".into(),
                "first".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        assert_eq!(
            state.complete_session(&first.membership),
            Err(StateError::PeerUnavailable)
        );
        let second = state
            .join(
                "room".into(),
                "second".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        state.complete_session(&first.membership).unwrap();
        assert_eq!(
            state.forward_to_counterpart(&second.membership, Message::Text("stale".into())),
            Err(StateError::NotJoined)
        );

        let replacement = state
            .join(
                "room".into(),
                "replacement".into(),
                sender().0,
                RoomPolicy::default(),
            )
            .unwrap();
        assert_eq!(replacement.membership.role, PeerRole::Sender);
        assert_eq!(replacement.other_peer_id, None);
    }
}
