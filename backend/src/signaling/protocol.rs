use serde::{Deserialize, Serialize};

/// The complete WebSocket signaling wire protocol.
///
/// Every message is an object with a `type` discriminator and a `payload`
/// field holding the associated data. Field names inside payloads are
/// serialized in `camelCase`, producing a strictly predictable JSON contract
/// that the TypeScript frontend mirrors exactly.
///
/// # Wire schema
///
/// ```json
/// // Client -> Server
/// { "type": "createRoom", "payload": { "roomId": null } }
/// { "type": "join",       "payload": { "roomId": "abc", "peerId": "xyz" } }
/// { "type": "offer",      "payload": { "sdp": "v=0\r\n..." } }
/// { "type": "answer",     "payload": { "sdp": "v=0\r\n..." } }
/// { "type": "candidate",  "payload": { "candidate": "candidate:402...", "sdpMid": "0", "sdpMLineIndex": 0 } }
///
/// // Server -> Client
/// { "type": "roomCreated",     "payload": { "roomId": "abc" } }
/// { "type": "peerConnected",   "payload": { "peerId": "xyz" } }
/// { "type": "peerDisconnected","payload": { "peerId": "xyz" } }
/// { "type": "error",           "payload": { "message": "room already has two peers" } }
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "camelCase")]
pub enum SignalMessage {
    /// Client asks the server to allocate a room (`createRoom`).
    CreateRoom(CreateRoomPayload),
    /// Server confirms a room was allocated (`roomCreated`).
    RoomCreated(RoomCreatedPayload),
    /// Client joins an existing room (`join`).
    Join(JoinPayload),
    /// SDP offer forwarded from the sender to the receiver (`offer`).
    Offer(SessionDescriptionPayload),
    /// SDP answer forwarded from the receiver to the sender (`answer`).
    Answer(SessionDescriptionPayload),
    /// ICE candidate forwarded between peers (`candidate`).
    Candidate(IceCandidatePayload),
    /// Server notifies a peer that its counterpart connected (`peerConnected`).
    PeerConnected(PeerPayload),
    /// Server notifies a peer that its counterpart disconnected (`peerDisconnected`).
    PeerDisconnected(PeerPayload),
    /// A signaling error occurred (`error`).
    Error(ErrorPayload),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct CreateRoomPayload {
    /// Optional client-supplied hint for the room id.
    pub room_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct RoomCreatedPayload {
    pub room_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct JoinPayload {
    pub room_id: String,
    pub peer_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct SessionDescriptionPayload {
    /// The raw SDP text.
    pub sdp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct IceCandidatePayload {
    /// The candidate string from the browser (e.g. `candidate:402...`).
    pub candidate: String,
    /// Optional sdpMid from the browser candidate.
    pub sdp_mid: Option<String>,
    /// Optional sdpMLineIndex from the browser candidate.
    pub sdp_m_line_index: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct PeerPayload {
    pub peer_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct ErrorPayload {
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_uses_camel_case_wire_format() {
        let message = SignalMessage::Join(JoinPayload {
            room_id: "room".into(),
            peer_id: "peer".into(),
        });
        assert_eq!(
            serde_json::to_string(&message).unwrap(),
            r#"{"type":"join","payload":{"roomId":"room","peerId":"peer"}}"#
        );
    }

    #[test]
    fn candidate_round_trips() {
        let json = r#"{"type":"candidate","payload":{"candidate":"candidate:1","sdpMid":"0","sdpMLineIndex":0}}"#;
        let decoded: SignalMessage = serde_json::from_str(json).unwrap();
        assert!(matches!(decoded, SignalMessage::Candidate(_)));
        assert_eq!(serde_json::to_string(&decoded).unwrap(), json);
    }

    #[test]
    fn malformed_and_unknown_payload_fields_are_rejected() {
        let malformed = r#"{"type":"join","payload":{"roomId":"room"}}"#;
        let unknown = r#"{"type":"offer","payload":{"sdp":"v=0","secret":"no"}}"#;
        assert!(serde_json::from_str::<SignalMessage>(malformed).is_err());
        assert!(serde_json::from_str::<SignalMessage>(unknown).is_err());
    }
}
