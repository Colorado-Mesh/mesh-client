//! The device's current run: how long it has been on, and a name for it that
//! the next one does not have.

use std::time::Duration;

/// The time since this device started, asleep or not.
pub fn uptime() -> Duration {
    #[cfg(unix)]
    {
        #[cfg(any(target_os = "linux", target_os = "android"))]
        const CLOCK: libc::clockid_t = libc::CLOCK_BOOTTIME;
        #[cfg(target_vendor = "apple")]
        const CLOCK: libc::clockid_t = libc::CLOCK_MONOTONIC_RAW;
        #[cfg(not(any(target_os = "linux", target_os = "android", target_vendor = "apple")))]
        const CLOCK: libc::clockid_t = libc::CLOCK_MONOTONIC;
        let mut now = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: `now` is a valid timespec for the call to fill in. A failure
        // leaves zero, which credits no time.
        unsafe { libc::clock_gettime(CLOCK, &mut now) };
        Duration::from_secs(u64::try_from(now.tv_sec).unwrap_or(0))
    }
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetTickCount64() -> u64;
        }
        // SAFETY: takes nothing and only reads the time since the start.
        Duration::from_millis(unsafe { GetTickCount64() })
    }
}

/// What names this boot; `None` where the system does not say.
#[cfg(feature = "keystore")]
pub fn id() -> Option<Vec<u8>> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        std::fs::read("/proc/sys/kernel/random/boot_id")
            .ok()
            .filter(|id| !id.is_empty())
    }
    #[cfg(target_vendor = "apple")]
    {
        let read = |name: &std::ffi::CStr| {
            let mut value = vec![0u8; 64];
            let mut len = value.len();
            // SAFETY: `value` has `len` bytes for the call to fill in.
            let result = unsafe {
                libc::sysctlbyname(
                    name.as_ptr(),
                    value.as_mut_ptr().cast(),
                    &mut len,
                    std::ptr::null_mut(),
                    0,
                )
            };
            value.truncate(len);
            (result == 0 && len > 0).then_some(value)
        };
        // The start time moves as the clock is set: then the passcode is
        // asked for once more.
        read(c"kern.bootsessionuuid").or_else(|| {
            let started = read(c"kern.boottime")?;
            Some(started.get(..8)?.to_vec())
        })
    }
    #[cfg(windows)]
    {
        windows::id()
    }
    #[cfg(not(any(
        target_os = "linux",
        target_os = "android",
        target_vendor = "apple",
        windows
    )))]
    {
        None
    }
}

/// Windows has no name for a boot: a random one, in a registry key that
/// Windows itself drops when the person signs out or the computer restarts.
#[cfg(all(windows, feature = "keystore"))]
mod windows {
    use std::ffi::c_void;

    type Key = *mut c_void;
    const HKEY_CURRENT_USER: Key = 0x8000_0001_u32 as i32 as isize as Key;
    const REG_OPTION_VOLATILE: u32 = 1;
    const KEY_READ_WRITE: u32 = 0x0002_0019 | 0x0002_0006;
    const REG_BINARY: u32 = 3;
    const RRF_RT_REG_BINARY: u32 = 8;
    const LEN: usize = 32;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegCreateKeyExW(
            key: Key,
            subkey: *const u16,
            reserved: u32,
            class: *const u16,
            options: u32,
            access: u32,
            security: *const c_void,
            result: *mut Key,
            disposition: *mut u32,
        ) -> i32;
        fn RegGetValueW(
            key: Key,
            subkey: *const u16,
            value: *const u16,
            flags: u32,
            kind: *mut u32,
            data: *mut c_void,
            len: *mut u32,
        ) -> i32;
        fn RegSetValueExW(
            key: Key,
            value: *const u16,
            reserved: u32,
            kind: u32,
            data: *const u8,
            len: u32,
        ) -> i32;
        fn RegCloseKey(key: Key) -> i32;
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    pub(super) fn id() -> Option<Vec<u8>> {
        let path = wide("Software\\Ratspeak-Boot");
        let name = wide("Id");
        let mut key: Key = std::ptr::null_mut();
        // SAFETY: every pointer is to a live, NUL-ended string or a local of
        // the size given, and the key opened here is closed below.
        unsafe {
            if RegCreateKeyExW(
                HKEY_CURRENT_USER,
                path.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_VOLATILE,
                KEY_READ_WRITE,
                std::ptr::null(),
                &mut key,
                std::ptr::null_mut(),
            ) != 0
            {
                return None;
            }
            let read = || {
                let mut id = vec![0u8; LEN];
                let mut len = LEN as u32;
                let found = RegGetValueW(
                    key,
                    std::ptr::null(),
                    name.as_ptr(),
                    RRF_RT_REG_BINARY,
                    std::ptr::null_mut(),
                    id.as_mut_ptr().cast(),
                    &mut len,
                ) == 0;
                (found && len as usize == LEN).then_some(id)
            };
            let id = read().or_else(|| {
                let new = rns_crypto::random::random_32();
                RegSetValueExW(key, name.as_ptr(), 0, REG_BINARY, new.as_ptr(), LEN as u32);
                read()
            });
            RegCloseKey(key);
            id
        }
    }
}

#[cfg(all(test, feature = "keystore"))]
mod tests {
    #[test]
    fn a_boot_has_one_id_and_a_running_clock() {
        let id = super::id().unwrap();
        assert!(id.len() >= 8);
        assert_eq!(super::id().unwrap(), id);
        assert!(super::uptime() > std::time::Duration::ZERO);
    }
}
