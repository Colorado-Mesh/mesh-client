//! Stretching a passcode into key material, in memory this process can spare.
//!
//! Argon2id needs one large block for well under a second. The iOS packet
//! tunnel is ended at 50 MiB, so there the block is taken only when it fits
//! beside [`RESERVE`]; a passcode that cannot be checked now is refused before
//! anything counts it as a try. The block comes from the system and goes
//! straight back, so the allocator never keeps its pages.

use std::sync::OnceLock;

use argon2::{Algorithm, Argon2, Block, Params, Version};
use zeroize::Zeroizing;

use crate::{PRK_LEN, VaultError, VaultParams, assist};

/// What must stay free beside the block, for the host's own work meanwhile.
const RESERVE: usize = 8 * 1024 * 1024;

static RELIEF: OnceLock<fn()> = OnceLock::new();

/// `relief` gives back what this process can do without, before it returns;
/// it runs when a passcode check does not fit, which then looks once more.
pub fn on_low_memory(relief: fn()) {
    let _ = RELIEF.set(relief);
}

/// One derivation ready to run: its memory is held, or it is done already.
pub(crate) enum Stretch {
    Here { params: Params, memory: Blocks },
    Done(Zeroizing<[u8; PRK_LEN]>),
}

impl Stretch {
    /// Done by the app `passcode` was typed in, if its call is assisted.
    pub(crate) fn reserve(
        passcode: &str,
        salt: &[u8],
        params: VaultParams,
    ) -> Result<Self, VaultError> {
        let checked = params.checked()?;
        match assist::stretched(passcode, salt, params)? {
            Some(key) => Ok(Self::Done(key)),
            None => Self::here(checked),
        }
    }

    pub(crate) fn here(params: Params) -> Result<Self, VaultError> {
        let count = params.block_count();
        let bytes = count * Block::SIZE;
        if !fits(available(), bytes) {
            if let Some(relief) = RELIEF.get() {
                relief();
            }
            if !fits(available(), bytes) {
                tracing::warn!(reason = "no_room", bytes, "a passcode check did not fit");
                return Err(VaultError::NoRoom);
            }
        }
        let memory = Blocks::map(count).ok_or(VaultError::NoRoom)?;
        Ok(Self::Here { params, memory })
    }

    pub(crate) fn run(
        self,
        passcode: &str,
        salt: &[u8],
    ) -> Result<Zeroizing<[u8; PRK_LEN]>, VaultError> {
        let (params, mut memory) = match self {
            Self::Here { params, memory } => (params, memory),
            Self::Done(key) => return Ok(key),
        };
        let mut out = Zeroizing::new([0u8; PRK_LEN]);
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password_into_with_memory(
                passcode.as_bytes(),
                salt,
                out.as_mut(),
                memory.as_mut(),
            )
            .map_err(|e| VaultError::Kdf(e.to_string()))?;
        Ok(out)
    }
}

/// `available` is what the system still grants, `None` where it sets no limit.
fn fits(available: Option<usize>, bytes: usize) -> bool {
    available.is_none_or(|available| {
        bytes
            .checked_add(RESERVE)
            .is_some_and(|needed| available >= needed)
    })
}

#[cfg(all(target_os = "ios", not(target_abi = "sim")))]
fn available() -> Option<usize> {
    unsafe extern "C" {
        fn os_proc_available_memory() -> usize;
    }
    // SAFETY: takes nothing and only reads this process's own accounting.
    Some(unsafe { os_proc_available_memory() })
}

#[cfg(not(all(target_os = "ios", not(target_abi = "sim"))))]
fn available() -> Option<usize> {
    None
}

#[cfg(unix)]
pub(crate) struct Blocks {
    start: std::ptr::NonNull<Block>,
    count: usize,
}

#[cfg(unix)]
impl Blocks {
    fn map(count: usize) -> Option<Self> {
        let bytes = count.checked_mul(Block::SIZE).filter(|bytes| *bytes > 0)?;
        // SAFETY: a fresh private mapping of whole pages, owned by `Self`.
        let start = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                bytes,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_PRIVATE | libc::MAP_ANON,
                -1,
                0,
            )
        };
        if start == libc::MAP_FAILED {
            return None;
        }
        Some(Self {
            start: std::ptr::NonNull::new(start.cast())?,
            count,
        })
    }

    fn as_mut(&mut self) -> &mut [Block] {
        // SAFETY: the mapping holds `count` blocks, page-aligned, and the
        // system's zeroes are a valid `Block` (plain integers).
        unsafe { std::slice::from_raw_parts_mut(self.start.as_ptr(), self.count) }
    }
}

#[cfg(unix)]
impl Drop for Blocks {
    fn drop(&mut self) {
        wipe(self.as_mut());
        // SAFETY: unmaps exactly what `map` mapped, once.
        unsafe {
            libc::munmap(self.start.as_ptr().cast(), self.count * Block::SIZE);
        }
    }
}

#[cfg(not(unix))]
pub(crate) struct Blocks(Vec<Block>);

#[cfg(not(unix))]
impl Blocks {
    fn map(count: usize) -> Option<Self> {
        let mut blocks = Vec::new();
        blocks.try_reserve_exact(count).ok()?;
        blocks.resize(count, Block::default());
        Some(Self(blocks))
    }

    fn as_mut(&mut self) -> &mut [Block] {
        &mut self.0
    }
}

#[cfg(not(unix))]
impl Drop for Blocks {
    fn drop(&mut self) {
        wipe(&mut self.0);
    }
}

/// Volatile, so the writes are not dropped as dead before the memory goes.
fn wipe(blocks: &mut [Block]) {
    for block in blocks {
        for word in block.as_mut() {
            // SAFETY: `word` is a valid, exclusive reference.
            unsafe { std::ptr::from_mut(word).write_volatile(0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: usize = 1024 * 1024;

    fn params(kib: u32) -> Params {
        Params::new(kib, 2, 1, Some(PRK_LEN)).unwrap()
    }

    #[test]
    fn our_memory_derives_what_the_library_does() {
        for kib in [8, 1024, 19 * 1024] {
            let mut expected = [0u8; PRK_LEN];
            Argon2::new(Algorithm::Argon2id, Version::V0x13, params(kib))
                .hash_password_into(b"passcode", &[7; 16], &mut expected)
                .unwrap();
            let ours = Stretch::here(params(kib))
                .unwrap()
                .run("passcode", &[7; 16])
                .unwrap();
            assert_eq!(*ours, expected);
        }
    }

    // A phone's check fits a busy tunnel; a computer's never fits an idle one.
    #[test]
    fn a_tunnel_takes_only_what_leaves_its_reserve() {
        let phone = 19 * MIB;
        let computer = 47 * MIB;
        assert!(fits(Some(50 * MIB - 16 * MIB), phone));
        assert!(!fits(Some(50 * MIB - 24 * MIB), phone));
        assert!(!fits(Some(50 * MIB - 6 * MIB), computer));
        assert!(!fits(Some(0), phone));
        assert!(!fits(Some(usize::MAX), usize::MAX - 1));
        assert!(fits(None, computer));
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn memory_that_cannot_be_had_is_an_error_not_an_abort() {
        assert!(Blocks::map(usize::MAX / Block::SIZE).is_none());
    }
}
