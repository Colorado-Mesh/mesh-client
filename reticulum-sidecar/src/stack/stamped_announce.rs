//! Stamp-aware announce packets for destinations the sidecar announces itself.
//!
//! Python Reticulum 1.6 appends a stamp extension to a destination's announce
//! `app_data` inside `Destination._announce` (`stamp | link cost`), and RNS
//! 1.6.2 enforces it (`Transport.STAMPS_ENFORCED`): an announce without the
//! extension is filtered as `no_stamp`. The LXMF, propagation-node and rncp
//! announces are built outside `LinkManager`, so they must go through the
//! runtime's destination stamper instead of packing `AnnounceData` by hand.
//!
//! Telephony announces are emitted by rsLXST through `LinkManager`, which
//! already stamps them; the hand-built telephony helper here exists only for
//! tests and inter-stack handoff.

use rns_identity::destination::{DestType, Destination, DestinationError, Direction};
use rns_identity::identity::Identity;
use rns_runtime::destination_stamper;

/// Why a stamped announce could not be produced.
#[derive(Debug, thiserror::Error)]
pub enum StampedAnnounceError {
    /// The announce plus stamp extension does not fit the packet size limit.
    #[error("announce too large ({0} bytes)")]
    TooLarge(usize),
    /// Stamp generation was aborted (shutdown or replaced by a newer announce).
    #[error("announce cancelled before its stamp was ready")]
    Cancelled,
    /// Destination construction, hash mismatch or packet packing failed.
    #[error("{0}")]
    Build(String),
}

impl StampedAnnounceError {
    /// True when retrying with less `app_data` can make the announce fit.
    pub fn is_too_large(&self) -> bool {
        matches!(self, Self::TooLarge(_))
    }
}

/// Build a broadcast announce packet with the destination stamp extension.
///
/// The runtime generates and persists the destination stamp when the process
/// policy stamps destinations (`[stamps] stamp_destinations`), waiting for the
/// proof-of-work before packing. With stamping off the packet is identical to
/// the pre-1.6 wire format, so this is a drop-in replacement for hand packing.
pub async fn build_stamped_announce(
    identity: &Identity,
    app_name: &str,
    destination_hash: [u8; 16],
    app_data: Option<&[u8]>,
) -> Result<Vec<u8>, StampedAnnounceError> {
    let mut destination =
        Destination::new(Some(identity), Direction::In, DestType::Single, app_name).map_err(
            |e| StampedAnnounceError::Build(format!("announce destination {app_name}: {e}")),
        )?;
    if destination.hash != destination_hash {
        return Err(StampedAnnounceError::Build(format!(
            "announce destination hash mismatch for {app_name} (expected {}, got {})",
            hex::encode(destination_hash),
            hex::encode(destination.hash)
        )));
    }
    match destination_stamper::announce_packet(
        &mut destination,
        identity,
        app_data,
        None,
        false,
        None,
    )
    .await
    {
        Ok(Some(raw)) => Ok(raw),
        Ok(None) => Err(StampedAnnounceError::Cancelled),
        Err(DestinationError::AnnounceTooLarge(size)) => Err(StampedAnnounceError::TooLarge(size)),
        Err(e) => Err(StampedAnnounceError::Build(format!(
            "announce {app_name}: {e}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use rns_identity::announce::{
        ANNOUNCE_EXT_LENGTH, ANNOUNCE_EXT_MARKER, AnnounceData, AnnounceStampExt,
    };
    use rns_identity::destination::{AnnounceTime, DestType, Destination, Direction};
    use rns_identity::identity::Identity;
    use rns_runtime::destination_stamper;
    use rns_transport::stamps::StampPolicy;
    use rns_wire::header::PacketHeader;

    use super::{StampedAnnounceError, build_stamped_announce};

    fn announce_app_data(raw: &[u8]) -> Vec<u8> {
        let (header, offset) = PacketHeader::unpack(raw).expect("announce header");
        let announce = AnnounceData::unpack(&raw[offset..], header.flags.context_flag)
            .expect("announce payload");
        announce.app_data.unwrap_or_default()
    }

    #[tokio::test]
    async fn unstamped_policy_still_builds_a_valid_announce() {
        destination_stamper::configure(
            StampPolicy {
                stamp_destinations: false,
                ..StampPolicy::default()
            },
            None,
        );
        let identity = Identity::new();
        let app_name = "test.unstamped.announce";
        let destination_hash =
            Destination::hash_from_name_and_identity(app_name, Some(&identity.hash));
        let raw = build_stamped_announce(&identity, app_name, destination_hash, Some(b"x"))
            .await
            .expect("unstamped announce");
        assert_eq!(announce_app_data(&raw), b"x");
    }

    /// Contract our helper depends on: the runtime appends
    /// `marker | flags | stamp | link cost` to `app_data` on a stamped announce.
    #[test]
    fn announce_stamp_extension_is_appended_to_app_data() {
        let identity = Identity::new();
        let app_name = "test.stamp.extension";
        let mut destination =
            Destination::new(Some(&identity), Direction::In, DestType::Single, app_name)
                .expect("destination");
        let ext = AnnounceStampExt {
            stamp: [0x7A; 14],
            lr_cost: 12.5,
        };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs_f64())
            .unwrap_or(0.0);
        let time = AnnounceTime::new(now as u64, now).expect("announce time");
        let raw = destination
            .announce_packet_with_ext_at(
                &identity,
                Some(b"app-data"),
                None,
                false,
                None,
                time,
                Some(&ext),
            )
            .expect("packet");
        let app_data = announce_app_data(&raw);
        assert!(app_data.starts_with(b"app-data"));
        assert_eq!(app_data.len(), b"app-data".len() + ANNOUNCE_EXT_LENGTH);
        let ext_bytes = &app_data[b"app-data".len()..];
        assert_eq!(ext_bytes[0], ANNOUNCE_EXT_MARKER);
        assert_eq!(ext_bytes[2..16], [0x7A; 14]);
        assert_eq!(
            rns_identity::announce::parse_announce_ext(Some(&app_data)),
            rns_identity::announce::AnnounceExtParse::Present(
                rns_identity::announce::AnnounceExt {
                    flags: 0,
                    stamp: &[0x7A; 14],
                    lr_cost: 12.5,
                }
            )
        );
    }

    #[tokio::test]
    async fn destination_hash_mismatch_is_rejected() {
        let identity = rns_identity::identity::Identity::new();
        let err = build_stamped_announce(&identity, "test.mismatch", [0u8; 16], None)
            .await
            .expect_err("hash mismatch");
        assert!(
            matches!(err, StampedAnnounceError::Build(message) if message.contains("mismatch"))
        );
    }
}
