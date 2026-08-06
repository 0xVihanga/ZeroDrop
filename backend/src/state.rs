use std::{
    fmt,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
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

    pub fn join(
        &self,
        room_id: RoomId,
        peer_id: PeerId,
        sender: PeerSender,
    ) -> Result<JoinResult, StateError> {
        let connection_id = ConnectionId(self.next_connection_id.fetch_add(1, Ordering::Relaxed));
        let mut room = self.rooms.entry(room_id.clone()).or_default();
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
        let (remaining_peer, room_empty, removed) = {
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
            (remaining, room.is_empty(), removed)
        };
        if !removed {
            return None;
        }
        if room_empty {
            self.rooms.remove(room_id);
        }
        remaining_peer
    }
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
            .join("room".into(), "first".into(), sender().0)
            .unwrap();
        assert_eq!(first.membership.role, PeerRole::Sender);
        assert_eq!(first.other_peer_id, None);
        let second = state
            .join("room".into(), "second".into(), sender().0)
            .unwrap();
        assert_eq!(second.membership.role, PeerRole::Receiver);
        assert_eq!(second.other_peer_id.as_deref(), Some("first"));
        assert!(matches!(
            state.join("room".into(), "third".into(), sender().0),
            Err(StateError::RoomFull)
        ));
    }

    #[test]
    fn duplicate_peer_replaces_only_old_session_and_stale_cleanup_is_ignored() {
        let state = AppState::new();
        let old = state
            .join("room".into(), "same".into(), sender().0)
            .unwrap();
        let replacement = state
            .join("room".into(), "same".into(), sender().0)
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
            .join("room".into(), "other".into(), sender().0)
            .unwrap();
        assert_eq!(second.other_peer_id.as_deref(), Some("same"));
    }

    #[tokio::test]
    async fn offer_answer_and_candidate_payloads_forward_to_counterpart() {
        let state = AppState::new();
        let first = state
            .join("room".into(), "first".into(), sender().0)
            .unwrap();
        let (second_sender, mut second_rx) = sender();
        state
            .join("room".into(), "second".into(), second_sender)
            .unwrap();
        for payload in ["offer", "answer", "candidate"] {
            state
                .forward_to_counterpart(&first.membership, Message::Text(payload.into()))
                .unwrap();
            assert_eq!(second_rx.recv().await, Some(Message::Text(payload.into())));
        }
    }
}
