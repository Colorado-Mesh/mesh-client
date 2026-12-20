//! Explicit rsReticulum instance ownership for the live stack.
//!
//! mesh-client never runs as a `SharedInstanceClient` of another Reticulum app:
//! transport-layer Ratspeak features (path-medium slots, RF rebroadcast
//! exclusion, RMAP egress, BLE RNode / BLE Peer, TX-queue stats) only exist when
//! this process owns transport. With Share on we bind the shared endpoints
//! (`SharedOwner`); if another app already holds them we run `Standalone` and
//! surface `shared_instance_conflict` instead of silently attaching.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use rns_runtime::lifecycle::ShutdownSignal;
use rns_runtime::reticulum::{
    self, InitOptions, InstanceMode, ReticulumConfig, ReticulumHandle, SharedInstanceType,
};
use rns_runtime::shared_instance::{InstancePolicy, InstanceStartupError, SharedInstanceError};
use rns_transport::messages::TransportMessage;
use rns_transport::stamps::StampPolicy;

pub struct OwnedInstanceStartup {
    pub handle: ReticulumHandle,
    pub shutdown: ShutdownSignal,
    /// Shared endpoint held by another Reticulum app when Share was requested.
    pub shared_instance_conflict: Option<String>,
}

pub fn policy_for_share_instance(share_instance: bool) -> InstancePolicy {
    if share_instance {
        InstancePolicy::SharedOwner
    } else {
        InstancePolicy::Standalone
    }
}

/// True when `SharedOwner` failed only because the endpoint is already bound.
pub fn is_shared_endpoint_conflict(error: &InstanceStartupError) -> bool {
    matches!(
        error,
        InstanceStartupError::Shared(
            SharedInstanceError::PacketBindFailed | SharedInstanceError::ControlBindFailed
        )
    )
}

pub fn shared_endpoint_display(config: &ReticulumConfig) -> String {
    match config.shared_instance_type {
        SharedInstanceType::Tcp => format!("127.0.0.1:{}", config.shared_instance_port),
        SharedInstanceType::Unix => format!("rns/{}", config.instance_name),
    }
}

/// Values another app's `[reticulum]` section needs to attach to this instance.
/// `rpc_key` is included so Python RPC tools (rnstatus, rnpath) authenticate.
pub fn client_settings_json(instance_mode: &str, config: &ReticulumConfig) -> serde_json::Value {
    let shared_instance_type = match config.shared_instance_type {
        SharedInstanceType::Tcp => "tcp",
        SharedInstanceType::Unix => "unix",
    };
    serde_json::json!({
        "hosting": instance_mode == "shared",
        "shared_instance_type": shared_instance_type,
        "shared_instance_port": config.shared_instance_port,
        "instance_control_port": config.control_port,
        "instance_name": config.instance_name,
        "rpc_key": config.rpc_key.as_deref().map(hex::encode),
    })
}

pub fn instance_mode_label(mode: InstanceMode) -> &'static str {
    match mode {
        InstanceMode::Shared => "shared",
        InstanceMode::Client => "client",
        InstanceMode::Standalone => "standalone",
    }
}

pub(crate) fn init_options_from_stack_settings(config_dir: &str) -> InitOptions {
    let mut options = InitOptions::default();
    // Soft-restart / Windows Auto data-port races must not abort the whole live
    // attach: TCP hubs and other interfaces should still come up while Auto is
    // recorded in startup_interface_failures.
    options.keep_starting_after_interface_failure = true;
    let path = std::path::Path::new(config_dir);
    match crate::stack::config::get_stack_settings(path) {
        Ok(settings) => {
            // Do not map the UI aggregate `enable_stamping` (OR of stamp_destinations /
            // stamp_prs) into InitOptions.enable_stamping — that constructor override
            // forces destinations+prs+lrs on and would erase asymmetric INI emit flags.
            // `[stamps]` stamp_destinations / stamp_prs stay authoritative at startup.
            options.enforce_stamps = settings.enforce_stamps;
            // rsReticulum has no config key for the duplicate-packet hashlist cap;
            // apply the sidecar's saved value through InitOptions.
            if settings.hashlist_maxsize > 0 {
                options.hashlist_maxsize =
                    Some(usize::try_from(settings.hashlist_maxsize).unwrap_or(usize::MAX));
            }
        }
        Err(e) => {
            tracing::warn!("stack settings for InitOptions unavailable ({e}); using defaults");
        }
    }
    options
}

async fn init_once(
    config_dir: &str,
    is_foreground: Arc<AtomicBool>,
    policy: InstancePolicy,
    options: InitOptions,
) -> Result<(ReticulumHandle, ShutdownSignal), (InstanceStartupError, ShutdownSignal)> {
    let shutdown = ShutdownSignal::new();
    // rsReticulum 1.5.1 grew init_with_policy's future past clippy::large_futures.
    match Box::pin(reticulum::init_with_policy(
        Some(config_dir),
        None,
        shutdown.clone(),
        is_foreground,
        options,
        rns_runtime::prelude::RNodeStartupOptions::default(),
        policy,
    ))
    .await
    {
        Ok(handle) => Ok((handle, shutdown)),
        Err(error) => Err((error, shutdown)),
    }
}

/// rsReticulum 1.6.1 follows RNS 1.6.2: stamp enforcement is on unless the
/// process policy clears it. `[stamps] enforce_stamps = No` does not turn the
/// library default off, so mesh-client applies the saved Require-stamps choice
/// after init. Emission stays on either way, so this node can still reach
/// enforcing peers while older unstamped peers remain visible.
pub fn stamp_policy_for_enforcement(mut policy: StampPolicy, enforce: bool) -> StampPolicy {
    if enforce {
        policy.enforce();
    } else {
        policy.stamps_enforced = false;
        policy.lr_stamps_enforced = false;
    }
    policy
}

/// Push the mesh-client enforcement choice onto the live transport and the
/// destination stamper. Call immediately after init, before destinations accept
/// links. Stamp files stay under the RNS storage directory (`config/storage`).
pub async fn apply_stamp_enforcement(handle: &ReticulumHandle, config_dir: &Path, enforce: bool) {
    let policy = stamp_policy_for_enforcement(handle.config.stamps.clone(), enforce);
    if let Err(e) = handle
        .transport_tx
        .send(TransportMessage::SetStampPolicy {
            policy: policy.clone(),
        })
        .await
    {
        tracing::warn!("stamp enforcement policy was not applied: {e}");
        return;
    }
    rns_runtime::destination_stamper::configure(policy, Some(config_dir.join("storage")));
}

/// Start the runtime as shared-instance owner or standalone — never as a client.
pub async fn init_owned_or_standalone(
    config_dir: &str,
    share_instance: bool,
    is_foreground: Arc<AtomicBool>,
) -> Result<OwnedInstanceStartup, String> {
    let options = init_options_from_stack_settings(config_dir);
    match Box::pin(init_once(
        config_dir,
        is_foreground.clone(),
        policy_for_share_instance(share_instance),
        options,
    ))
    .await
    {
        Ok((handle, shutdown)) => Ok(OwnedInstanceStartup {
            handle,
            shutdown,
            shared_instance_conflict: None,
        }),
        Err((error, failed_shutdown)) if share_instance && is_shared_endpoint_conflict(&error) => {
            failed_shutdown.trigger();
            tracing::warn!(
                "shared instance endpoint owned by another Reticulum app ({error}); starting standalone"
            );
            let (handle, shutdown) = Box::pin(init_once(
                config_dir,
                is_foreground,
                InstancePolicy::Standalone,
                options,
            ))
            .await
            .map_err(|(e, s)| {
                s.trigger();
                format!("RNS init failed: {e}")
            })?;
            let endpoint = shared_endpoint_display(&handle.config);
            Ok(OwnedInstanceStartup {
                handle,
                shutdown,
                shared_instance_conflict: Some(endpoint),
            })
        }
        Err((error, failed_shutdown)) => {
            failed_shutdown.trigger();
            Err(format!("RNS init failed: {error}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforcement_off_clears_announce_and_link_stamp_checks() {
        let policy = stamp_policy_for_enforcement(StampPolicy::default(), false);
        assert!(policy.stamp_destinations);
        assert!(policy.always_stamp_lrs);
        assert!(!policy.stamps_enforced);
        assert!(!policy.lr_stamps_enforced);
    }

    #[test]
    fn enforcement_on_keeps_stamp_checks() {
        let cleared = stamp_policy_for_enforcement(StampPolicy::default(), false);
        let policy = stamp_policy_for_enforcement(cleared, true);
        assert!(policy.stamps_enforced);
        assert!(policy.lr_stamps_enforced);
    }

    #[test]
    fn share_on_requires_ownership_share_off_is_standalone() {
        assert!(matches!(
            policy_for_share_instance(true),
            InstancePolicy::SharedOwner
        ));
        assert!(matches!(
            policy_for_share_instance(false),
            InstancePolicy::Standalone
        ));
    }

    #[test]
    fn only_bind_failures_count_as_conflict() {
        assert!(is_shared_endpoint_conflict(&InstanceStartupError::Shared(
            SharedInstanceError::PacketBindFailed
        )));
        assert!(is_shared_endpoint_conflict(&InstanceStartupError::Shared(
            SharedInstanceError::ControlBindFailed
        )));
        assert!(!is_shared_endpoint_conflict(&InstanceStartupError::Shared(
            SharedInstanceError::Cancelled
        )));
        assert!(!is_shared_endpoint_conflict(&InstanceStartupError::Shared(
            SharedInstanceError::InvalidKey
        )));
    }

    fn write_tcp_shared_config(dir: &std::path::Path, share: bool, port: u16, control: u16) {
        std::fs::write(
            dir.join("config"),
            format!(
                "[reticulum]\nenable_transport = No\nshare_instance = {}\nshared_instance_type = tcp\nshared_instance_port = {port}\ninstance_control_port = {control}\n\n[logging]\nloglevel = 2\n\n[interfaces]\n",
                if share { "Yes" } else { "No" }
            ),
        )
        .unwrap();
    }

    async fn free_port() -> u16 {
        let l = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        l.local_addr().unwrap().port()
    }

    #[tokio::test]
    async fn share_on_with_foreign_owner_falls_back_to_standalone() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_instance_policy-")
            .tempdir()
            .expect("temp dir")
            .keep();
        std::fs::create_dir_all(&dir).unwrap();
        let foreign = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let port = foreign.local_addr().unwrap().port();
        let control = free_port().await;
        write_tcp_shared_config(&dir, true, port, control);

        let startup = Box::pin(init_owned_or_standalone(
            dir.to_str().unwrap(),
            true,
            Arc::new(AtomicBool::new(true)),
        ))
        .await
        .expect("standalone fallback");
        assert_eq!(startup.handle.instance_mode, InstanceMode::Standalone);
        assert_eq!(
            startup.shared_instance_conflict.as_deref(),
            Some(format!("127.0.0.1:{port}").as_str())
        );
        startup.shutdown.trigger();
        drop(foreign);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn share_on_with_free_endpoint_owns_shared_instance() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_instance_policy-")
            .tempdir()
            .expect("temp dir")
            .keep();
        std::fs::create_dir_all(&dir).unwrap();
        let port = free_port().await;
        let mut control = free_port().await;
        while control == port {
            control = free_port().await;
        }
        write_tcp_shared_config(&dir, true, port, control);

        let startup = Box::pin(init_owned_or_standalone(
            dir.to_str().unwrap(),
            true,
            Arc::new(AtomicBool::new(true)),
        ))
        .await
        .expect("shared owner");
        assert_eq!(startup.handle.instance_mode, InstanceMode::Shared);
        assert!(startup.shared_instance_conflict.is_none());
        let settings = client_settings_json(
            instance_mode_label(startup.handle.instance_mode),
            &startup.handle.config,
        );
        assert_eq!(settings["hosting"], true);
        assert_eq!(settings["shared_instance_type"], "tcp");
        assert_eq!(settings["shared_instance_port"], port);
        assert_eq!(settings["instance_control_port"], control);
        assert!(settings["rpc_key"].as_str().is_some_and(|k| !k.is_empty()));
        startup.shutdown.trigger();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn share_off_never_attaches_to_running_instance() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_instance_policy-")
            .tempdir()
            .expect("temp dir")
            .keep();
        std::fs::create_dir_all(&dir).unwrap();
        let foreign = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let port = foreign.local_addr().unwrap().port();
        let control = free_port().await;
        write_tcp_shared_config(&dir, false, port, control);

        let startup = Box::pin(init_owned_or_standalone(
            dir.to_str().unwrap(),
            false,
            Arc::new(AtomicBool::new(true)),
        ))
        .await
        .expect("standalone");
        assert_eq!(startup.handle.instance_mode, InstanceMode::Standalone);
        assert!(startup.shared_instance_conflict.is_none());
        startup.shutdown.trigger();
        drop(foreign);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mode_labels_are_stable_wire_values() {
        assert_eq!(instance_mode_label(InstanceMode::Shared), "shared");
        assert_eq!(instance_mode_label(InstanceMode::Standalone), "standalone");
        assert_eq!(instance_mode_label(InstanceMode::Client), "client");
    }

    #[test]
    fn init_options_always_keep_starting_after_interface_failure() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_instance_policy_opts-")
            .tempdir()
            .expect("temp dir")
            .keep();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("config"),
            "[reticulum]\nenable_transport = No\nshare_instance = No\n\n[logging]\nloglevel = 2\n\n[interfaces]\n",
        )
        .unwrap();
        let options = init_options_from_stack_settings(dir.to_str().unwrap());
        assert!(
            options.keep_starting_after_interface_failure,
            "Auto bind races must not abort live attach"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Two TCP servers on the same listen port: the second StartFailed. With
    /// keep_starting_after_interface_failure the stack still owns an instance and
    /// records the failure instead of aborting RNS init (same embedder path Auto
    /// data-port 10048 uses on Windows soft-restart).
    #[tokio::test]
    async fn duplicate_tcp_server_bind_keeps_starting_and_records_failure() {
        let dir = tempfile::Builder::new()
            .prefix("mesh_instance_policy-")
            .tempdir()
            .expect("temp dir")
            .keep();
        std::fs::create_dir_all(&dir).unwrap();
        let shared_port = free_port().await;
        let mut control = free_port().await;
        while control == shared_port {
            control = free_port().await;
        }
        let listen = free_port().await;
        std::fs::write(
            dir.join("config"),
            format!(
                "[reticulum]\nenable_transport = No\nshare_instance = No\nshared_instance_type = tcp\nshared_instance_port = {shared_port}\ninstance_control_port = {control}\n\n[logging]\nloglevel = 2\n\n[interfaces]\n\n  [[Server One]]\n    type = TCPServerInterface\n    enabled = Yes\n    listen_ip = 127.0.0.1\n    listen_port = {listen}\n\n  [[Server Two]]\n    type = TCPServerInterface\n    enabled = Yes\n    listen_ip = 127.0.0.1\n    listen_port = {listen}\n"
            ),
        )
        .unwrap();

        let startup = Box::pin(init_owned_or_standalone(
            dir.to_str().unwrap(),
            false,
            Arc::new(AtomicBool::new(true)),
        ))
        .await
        .expect("keep_starting must not abort on second TCPServer bind");
        let failures = startup.handle.startup_interface_failures();
        assert!(
            !failures.is_empty(),
            "expected at least one TCPServer start failure, got {failures:?}"
        );
        startup.shutdown.trigger();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
