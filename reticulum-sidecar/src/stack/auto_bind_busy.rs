//! Detect AutoInterface exclusive data-port bind conflicts (Windows WSAEADDRINUSE 10048).

use std::time::Duration;

/// Pause after soft-detach so the OS can release Auto UDP listeners before re-attach.
pub(crate) const SOFT_RESTART_SETTLE: Duration = Duration::from_millis(400);

/// True when an RNS init / soft-restart error looks like Auto data socket AddrInUse.
pub(crate) fn is_auto_data_bind_busy_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    let busy = lower.contains("data socket bind")
        || lower.contains("10048")
        || lower.contains("address already in use")
        || lower.contains("os error 48");
    if !busy {
        return false;
    }
    lower.contains("auto") || lower.contains("interface error") || lower.contains("rns init")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_windows_auto_data_bind_message() {
        let msg = "RNS init failed: interface error: Auto: I/O error: data socket bind \
            (fe80::f3c3:67a6:295b:4805%Ethernet:42671): Only one usage of each socket address \
            (protocol/network address/port) is normally permitted. (os error 10048)";
        assert!(is_auto_data_bind_busy_error(msg));
    }

    #[test]
    fn rejects_unrelated_errors() {
        assert!(!is_auto_data_bind_busy_error(
            "identity not configured for live stack"
        ));
        assert!(!is_auto_data_bind_busy_error("TCP connect timed out"));
    }
}
