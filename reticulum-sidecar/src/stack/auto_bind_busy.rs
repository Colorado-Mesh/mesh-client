//! Detect AutoInterface exclusive data-port bind conflicts (Windows WSAEADDRINUSE 10048).

use std::time::Duration;

/// Pause after soft-detach so the OS can release Auto UDP listeners before re-attach.
pub(crate) const SOFT_RESTART_SETTLE: Duration = Duration::from_millis(400);

fn is_address_in_use_indication(lower: &str) -> bool {
    lower.contains("10048")
        || lower.contains("address already in use")
        || lower.contains("os error 48")
        || lower.contains("eaddrinuse")
}

/// True when an interface startup failure is Auto data-port AddrInUse (not permission/other bind errors).
pub(crate) fn is_auto_interface_bind_busy_failure(
    iface_type: Option<&str>,
    interface_name: &str,
    error: &str,
) -> bool {
    if !is_address_in_use_indication(&error.to_ascii_lowercase()) {
        return false;
    }
    iface_type == Some("auto") || interface_name == "Default Interface"
}

/// True when an RNS init / soft-restart error looks like Auto data socket AddrInUse.
pub(crate) fn is_auto_data_bind_busy_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    if !is_address_in_use_indication(&lower) {
        return false;
    }
    lower.contains("auto") || lower.contains("interface error")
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

    #[test]
    fn rejects_auto_bind_permission_denied() {
        let msg = "Auto: I/O error: data socket bind (fe80::1%Ethernet:42671): Permission denied (os error 13)";
        assert!(!is_auto_data_bind_busy_error(msg));
        assert!(!is_auto_interface_bind_busy_failure(
            Some("auto"),
            "Auto",
            msg
        ));
    }

    #[test]
    fn matches_auto_interface_failure_by_type() {
        let err = "I/O error: data socket bind (…): address already in use (os error 48)";
        assert!(is_auto_interface_bind_busy_failure(
            Some("auto"),
            "Default Interface",
            err
        ));
    }

    #[test]
    fn rejects_addr_in_use_for_non_auto_interface_type() {
        let err = "address already in use (os error 10048)";
        assert!(!is_auto_interface_bind_busy_failure(
            Some("tcp"),
            "Auto hub",
            err
        ));
    }

    #[test]
    fn rejects_addr_in_use_without_auto_context_in_message() {
        assert!(!is_auto_data_bind_busy_error(
            "RNS init failed: shared instance bind failed: address already in use (os error 10048)"
        ));
    }
}
