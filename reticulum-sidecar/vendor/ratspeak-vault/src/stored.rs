//! A profile's private files. Once the profile has a key, what is written is
//! sealed; what is read may be either form, so a profile sealed part way
//! works like a finished one.
//!
//! Attachments also lose their names: the database keeps the stored name, and
//! the folder shows only [`SealKey::name`] of it. A file under its stored
//! name is plain and one under the other is sealed, whatever its bytes say.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use rns_identity::persistence::{
    DurableFileReceipt, DurableWriteError, durable_reconcile_hash, durable_remove, durable_write,
    read_file_bounded,
};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::seal::{self, SealKey, SealedReader, SealedWriter, is_sealed_file};

/// How far above a file its profile's folder can be.
#[cfg(feature = "keystore")]
const PROFILE_DEPTH: usize = 8;
const PARTIAL: &str = ".partial";
/// A partial file this old belongs to no write still running.
const ABANDONED: std::time::Duration = std::time::Duration::from_secs(3600);

/// The seal key of the profile `path` is in; `None` where none has a key.
#[cfg(feature = "keystore")]
pub fn key_for(path: &Path) -> io::Result<Option<SealKey>> {
    let Some(app_dir) = path
        .ancestors()
        .take(PROFILE_DEPTH)
        .find(|dir| crate::profile_key::exists(dir))
    else {
        return Ok(None);
    };
    let key = crate::opened::key(app_dir).map_err(io::Error::other)?;
    Ok(key.map(|key| key.files()))
}

/// Without the keystore no profile opens here.
#[cfg(not(feature = "keystore"))]
pub fn key_for(_path: &Path) -> io::Result<Option<SealKey>> {
    Ok(None)
}

fn no_key() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "the file is sealed and its profile's key is not here",
    )
}

/// `bytes` as they are kept at `path`: sealed where the profile has a key.
pub fn sealed_for(path: &Path, bytes: &[u8]) -> io::Result<Zeroizing<Vec<u8>>> {
    Ok(Zeroizing::new(match key_for(path)? {
        Some(key) => seal::seal(bytes, &key)?,
        None => bytes.to_vec(),
    }))
}

/// The contents of the small file at `path`, sealed or plain.
pub fn read_small(path: &Path, max: usize) -> io::Result<Option<Zeroizing<Vec<u8>>>> {
    let Some(bytes) = read_file_bounded(path, max + seal::overhead(max))? else {
        return Ok(None);
    };
    let bytes = Zeroizing::new(bytes);
    let contents = if seal::is_sealed(&bytes) {
        seal::open(&bytes, &key_for(path)?.ok_or_else(no_key)?)?
    } else {
        bytes
    };
    if contents.len() > max {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the file is too large",
        ));
    }
    Ok(Some(contents))
}

/// Seal the small file at `path` in place, if it is there and plain.
pub fn seal_small(path: &Path, max: usize) -> io::Result<bool> {
    let Some(key) = key_for(path)? else {
        return Ok(false);
    };
    let Some(bytes) = read_file_bounded(path, max + seal::overhead(max))?.map(Zeroizing::new)
    else {
        return Ok(false);
    };
    if seal::is_sealed(&bytes) {
        return Ok(false);
    }
    durable_write(path, &seal::seal(&bytes, &key)?).map_err(io::Error::other)?;
    Ok(true)
}

/// Keep what `from` reads at `path`, sealed where the profile has a key,
/// without holding it whole.
pub fn write_private(path: &Path, from: &mut dyn Read) -> io::Result<()> {
    write_as(path, key_for(path)?.as_ref(), from)?;
    flush_barrier(path)
}

/// Seal the file at `path` in place, if it is there and plain. The caller
/// keeps others from removing it meanwhile.
pub fn seal_in_place(path: &Path) -> io::Result<bool> {
    let Some(key) = key_for(path)? else {
        return Ok(false);
    };
    match is_sealed_file(path) {
        Ok(false) => {}
        Ok(true) => return Ok(false),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    }
    write_as(path, Some(&key), &mut File::open(path)?)?;
    Ok(true)
}

/// Copy the private file at `source` to `target`, in another profile: opened
/// with the one's key and kept under the other's.
pub fn carry(source: &Path, target: &Path) -> io::Result<()> {
    let from = File::open(source)?;
    if !is_sealed_file(source)? {
        return write_as(target, key_for(target)?.as_ref(), &mut { from });
    }
    let key = key_for(source)?.ok_or_else(no_key)?;
    let mut from = SealedReader::new(BufReader::new(from), &key)?;
    write_as(target, key_for(target)?.as_ref(), &mut from)
}

/// Remove what stopped writes left in `dir`.
pub fn remove_abandoned(dir: &Path) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let partial = name
            .to_str()
            .is_some_and(|name| name.starts_with('.') && name.ends_with(PARTIAL));
        let abandoned = || {
            entry
                .metadata()
                .and_then(|meta| meta.modified())
                .is_ok_and(|at| at.elapsed().is_ok_and(|age| age > ABANDONED))
        };
        if partial && abandoned() {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// A new file beside `path`, for [`write_as`] to fill and rename.
fn partial(path: &Path) -> PathBuf {
    let name = hex::encode(&rns_crypto::random::random_32()[..12]);
    path.with_file_name(format!(".{name}{PARTIAL}"))
}

/// Fill `partial` with what `from` reads, sealed under `key`, and flush it.
fn fill(partial: &Path, key: Option<&SealKey>, from: &mut dyn Read) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(partial)?;
    match key {
        Some(key) => {
            let mut sealed = SealedWriter::new(&mut file, key)?;
            io::copy(from, &mut sealed)?;
            sealed.finish()?;
        }
        None => {
            io::copy(from, &mut file)?;
        }
    }
    file.sync_all()?;
    Ok(file)
}

fn write_as(path: &Path, key: Option<&SealKey>, from: &mut dyn Read) -> io::Result<()> {
    let partial = partial(path);
    fill(&partial, key, from)
        .map(drop)
        .and_then(|()| fs::rename(&partial, path))
        .and_then(|()| sync_dir(path.parent().unwrap_or(Path::new("."))))
        .inspect_err(|_| {
            let _ = fs::remove_file(&partial);
        })
}

/// A stored file, open for reading at any position.
pub enum Contents {
    Plain { file: File, len: u64 },
    Sealed(Box<SealedReader<BufReader<File>>>),
}

impl Contents {
    fn plain(path: &Path) -> io::Result<Self> {
        let file = File::open(path)?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok(Self::Plain {
            file,
            len: meta.len(),
        })
    }

    pub fn len(&self) -> u64 {
        match self {
            Self::Plain { len, .. } => *len,
            Self::Sealed(reader) => reader.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Read for Contents {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Plain { file, .. } => file.read(out),
            Self::Sealed(reader) => reader.read(out),
        }
    }
}

impl Seek for Contents {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        match self {
            Self::Plain { file, .. } => file.seek(to),
            Self::Sealed(reader) => reader.seek(to),
        }
    }
}

/// Held while a plain file is replaced by its sealed one, or removed: a
/// removed file must not come back sealed.
fn replacing() -> MutexGuard<'static, ()> {
    static REPLACING: Mutex<()> = Mutex::new(());
    REPLACING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One identity's attachments, by stored name.
pub struct StoredFiles {
    dir: PathBuf,
    key: Option<SealKey>,
}

impl StoredFiles {
    /// The files in `dir`, a folder of its profile.
    pub fn at(dir: &Path) -> io::Result<Self> {
        Ok(Self {
            dir: dir.to_path_buf(),
            key: key_for(dir)?,
        })
    }

    /// Where a file now stored as `name` goes.
    pub fn path(&self, name: &str) -> PathBuf {
        match &self.key {
            Some(key) => self.dir.join(key.name(name)),
            None => self.dir.join(name),
        }
    }

    /// Both places `name` can be: sealed, then plain.
    fn paths(&self, name: &str) -> (Option<PathBuf>, Option<PathBuf>) {
        let plain = is_file_name(name) && !seal::is_sealed_name(name);
        (
            self.key.as_ref().map(|key| self.dir.join(key.name(name))),
            plain.then(|| self.dir.join(name)),
        )
    }

    pub fn contains(&self, name: &str) -> bool {
        self.size_and_time(name).is_some()
    }

    /// How long `name`'s contents are, and when they were stored.
    pub fn size_and_time(&self, name: &str) -> Option<(u64, SystemTime)> {
        let (sealed, plain) = self.paths(name);
        let look = |path: Option<PathBuf>| {
            let meta = fs::symlink_metadata(path?).ok()?;
            Some((meta.len(), meta.modified().ok()?)).filter(|_| meta.is_file())
        };
        look(sealed)
            .and_then(|(size, at)| Some((seal::contents_len(size)?, at)))
            .or_else(|| look(plain))
    }

    pub fn open(&self, name: &str) -> io::Result<Contents> {
        let (sealed, plain) = self.paths(name);
        let open_sealed = || -> io::Result<Contents> {
            let (Some(path), Some(key)) = (&sealed, &self.key) else {
                return Err(io::ErrorKind::NotFound.into());
            };
            let reader = SealedReader::new(BufReader::new(File::open(path)?), key)?;
            Ok(Contents::Sealed(Box::new(reader)))
        };
        let missing = |error: &io::Error| error.kind() == io::ErrorKind::NotFound;
        match open_sealed() {
            Err(error) if missing(&error) => {}
            done => return done,
        }
        let Some(plain) = plain else {
            return Err(io::ErrorKind::NotFound.into());
        };
        // A link would read what is not this identity's.
        match fs::symlink_metadata(&plain) {
            Ok(meta) if meta.is_file() => match Contents::plain(&plain) {
                Err(error) if missing(&error) => open_sealed(),
                done => done,
            },
            Ok(_) => Err(io::ErrorKind::NotFound.into()),
            // Sealed since the first look.
            Err(error) if missing(&error) => open_sealed(),
            Err(error) => Err(error),
        }
    }

    pub fn read(&self, name: &str) -> io::Result<Vec<u8>> {
        let mut contents = self.open(name)?;
        let mut bytes = Vec::with_capacity(usize::try_from(contents.len()).unwrap_or(0));
        contents.read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    /// Store `bytes` as `name`, past every storage barrier.
    pub fn write_durably(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        self.write(name, &mut &bytes[..])?;
        flush_barrier(&self.path(name))
    }

    /// Store what `from` reads as `name`, over any earlier file of that name
    /// and never holding a second copy.
    pub fn write(&self, name: &str, from: &mut dyn Read) -> io::Result<()> {
        write_as(&self.path(name), self.key.as_ref(), from)
    }

    /// Store the plain file at `staged` as `name`, and take it away.
    pub fn adopt(&self, name: &str, staged: &Path) -> io::Result<()> {
        if self.key.is_some() {
            self.write(name, &mut File::open(staged)?)?;
            return fs::remove_file(staged);
        }
        let path = self.path(name);
        fs::rename(staged, &path)?;
        // Windows flushes only through a writable handle.
        OpenOptions::new()
            .write(true)
            .open(&path)
            .and_then(|file| file.sync_all())
            .and_then(|()| sync_dir(&self.dir))
            .inspect_err(|_| {
                let _ = fs::remove_file(&path);
            })
    }

    /// Remove `name` in either form; one already gone is no error.
    pub fn remove(&self, name: &str) -> io::Result<()> {
        let _replacing = replacing();
        let (sealed, plain) = self.paths(name);
        for path in [sealed, plain].into_iter().flatten() {
            match fs::remove_file(path) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        }
        Ok(())
    }

    /// [`remove`](Self::remove) behind the storage barrier `witness` proves.
    pub fn remove_durably(
        &self,
        name: &str,
        witness: &DurableFileReceipt,
    ) -> Result<(), DurableWriteError> {
        let _replacing = replacing();
        let (sealed, plain) = self.paths(name);
        for path in [sealed, plain].into_iter().flatten() {
            durable_remove(&path, witness)?;
        }
        Ok(())
    }

    /// Whether `name` holds `len` bytes that hash to `sha256`, flushed to
    /// storage.
    pub fn verify(&self, name: &str, sha256: [u8; 32], len: usize) -> io::Result<()> {
        let (sealed, plain) = self.paths(name);
        match sealed {
            Some(path) if path.exists() => {
                let key = self.key.as_ref().ok_or_else(no_key)?;
                verify_sealed(&path, key, sha256, len, true)
            }
            _ => {
                let plain = plain.ok_or(io::ErrorKind::NotFound)?;
                let receipt =
                    durable_reconcile_hash(&plain, sha256, len).map_err(io::Error::other)?;
                same_length(receipt.len(), len)
            }
        }
    }

    /// Seal every plain file here, `sealed_one` after each; how many. It can
    /// stop anywhere and carry on another time.
    pub fn seal_plain(&self, sealed_one: &mut dyn FnMut() -> bool) -> io::Result<usize> {
        let Some(key) = &self.key else {
            return Ok(0);
        };
        let entries = match fs::read_dir(&self.dir) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
            entries => entries?,
        };
        remove_abandoned(&self.dir);
        let mut done = 0;
        for entry in entries {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let partial = name.starts_with('.') && name.ends_with(PARTIAL);
            if !entry.file_type()?.is_file() || partial || seal::is_sealed_name(&name) {
                continue;
            }
            let plain = entry.path();
            self.seal_one(key, &name, &plain)?;
            done += 1;
            if !sealed_one() {
                break;
            }
        }
        Ok(done)
    }

    fn seal_one(&self, key: &SealKey, name: &str, plain: &Path) -> io::Result<()> {
        let modified = fs::metadata(plain).and_then(|meta| meta.modified()).ok();
        let staged = partial(plain);
        let sealed = (|| {
            let file = fill(&staged, Some(key), &mut File::open(plain)?)?;
            if let Some(modified) = modified {
                let _ = file.set_times(fs::FileTimes::new().set_modified(modified));
            }
            drop(file);
            let _replacing = replacing();
            // Deleted meanwhile.
            if !plain.exists() {
                return fs::remove_file(&staged);
            }
            fs::rename(&staged, self.dir.join(key.name(name)))?;
            sync_dir(&self.dir)?;
            fs::remove_file(plain)
        })();
        sealed.inspect_err(|_| {
            let _ = fs::remove_file(&staged);
        })
    }
}

/// Whether the small file at `path`, sealed or plain, holds bytes that hash
/// to `sha256`, flushed to storage.
pub fn verify_small(path: &Path, sha256: [u8; 32], max: usize) -> io::Result<()> {
    if is_sealed_file(path)? {
        let key = key_for(path)?.ok_or_else(no_key)?;
        return verify_sealed(path, &key, sha256, max, false);
    }
    durable_reconcile_hash(path, sha256, max)
        .map(drop)
        .map_err(io::Error::other)
}

fn verify_sealed(
    path: &Path,
    key: &SealKey,
    sha256: [u8; 32],
    len: usize,
    exact: bool,
) -> io::Result<()> {
    let differs = || io::Error::new(io::ErrorKind::InvalidData, "the stored file has changed");
    let mut contents = SealedReader::new(BufReader::new(File::open(path)?), key)?;
    let held = usize::try_from(contents.len()).map_err(|_| differs())?;
    if exact {
        same_length(held, len)?;
    }
    if held > len || hash(&mut contents)? != sha256 {
        return Err(differs());
    }
    flush_barrier(path)
}

/// Past every storage barrier with the file at `path`, as it is.
fn flush_barrier(path: &Path) -> io::Result<()> {
    let kept = hash(&mut File::open(path)?)?;
    let size = usize::try_from(fs::metadata(path)?.len()).map_err(io::Error::other)?;
    durable_reconcile_hash(path, kept, size)
        .map(drop)
        .map_err(io::Error::other)
}

fn same_length(held: usize, expected: usize) -> io::Result<()> {
    if held == expected {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the stored file's length has changed",
        ))
    }
}

fn hash(from: &mut dyn Read) -> io::Result<[u8; 32]> {
    let mut hasher = Sha256::new();
    let mut piece = Zeroizing::new(vec![0; 64 * 1024]);
    loop {
        match from.read(&mut piece)? {
            0 => return Ok(hasher.finalize().into()),
            read => hasher.update(&piece[..read]),
        }
    }
}

fn is_file_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', '\0'])
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

#[cfg(test)]
mod tests;
