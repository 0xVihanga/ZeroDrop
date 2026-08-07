use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};

#[derive(Default)]
struct MetricValues {
    connections_total: AtomicU64,
    active_connections: AtomicU64,
    messages_total: AtomicU64,
    rate_limited_total: AtomicU64,
}

#[derive(Clone, Default)]
pub struct Metrics {
    values: Arc<MetricValues>,
}

impl Metrics {
    pub fn connection_opened(&self) {
        self.values
            .connections_total
            .fetch_add(1, Ordering::Relaxed);
        self.values
            .active_connections
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn connection_closed(&self) {
        self.values
            .active_connections
            .fetch_sub(1, Ordering::Relaxed);
    }

    pub fn message_received(&self) {
        self.values.messages_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn rate_limited(&self) {
        self.values
            .rate_limited_total
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn render(&self, active_rooms: usize) -> String {
        format!(
            concat!(
                "# HELP zerodrop_signaling_connections_total Accepted signaling WebSocket connections.\n",
                "# TYPE zerodrop_signaling_connections_total counter\n",
                "zerodrop_signaling_connections_total {}\n",
                "# HELP zerodrop_signaling_active_connections Current signaling WebSocket connections.\n",
                "# TYPE zerodrop_signaling_active_connections gauge\n",
                "zerodrop_signaling_active_connections {}\n",
                "# HELP zerodrop_signaling_messages_total Received signaling WebSocket messages.\n",
                "# TYPE zerodrop_signaling_messages_total counter\n",
                "zerodrop_signaling_messages_total {}\n",
                "# HELP zerodrop_signaling_rate_limited_total Connections closed by the message rate limit.\n",
                "# TYPE zerodrop_signaling_rate_limited_total counter\n",
                "zerodrop_signaling_rate_limited_total {}\n",
                "# HELP zerodrop_signaling_active_rooms Current in-memory rooms including one-time tombstones.\n",
                "# TYPE zerodrop_signaling_active_rooms gauge\n",
                "zerodrop_signaling_active_rooms {}\n",
                "# HELP zerodrop_build_info Static service build information.\n",
                "# TYPE zerodrop_build_info gauge\n",
                "zerodrop_build_info{{service=\"signaling\"}} 1\n",
            ),
            self.values.connections_total.load(Ordering::Relaxed),
            self.values.active_connections.load(Ordering::Relaxed),
            self.values.messages_total.load(Ordering::Relaxed),
            self.values.rate_limited_total.load(Ordering::Relaxed),
            active_rooms,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_prometheus_counters_without_session_metadata() {
        let metrics = Metrics::default();
        metrics.connection_opened();
        metrics.message_received();
        metrics.rate_limited();
        let rendered = metrics.render(2);
        assert!(rendered.contains("zerodrop_signaling_connections_total 1"));
        assert!(rendered.contains("zerodrop_signaling_active_connections 1"));
        assert!(rendered.contains("zerodrop_signaling_messages_total 1"));
        assert!(rendered.contains("zerodrop_signaling_rate_limited_total 1"));
        assert!(rendered.contains("zerodrop_signaling_active_rooms 2"));
        assert!(!rendered.contains("room_id"));
        metrics.connection_closed();
        assert!(metrics
            .render(0)
            .contains("zerodrop_signaling_active_connections 0"));
    }
}
