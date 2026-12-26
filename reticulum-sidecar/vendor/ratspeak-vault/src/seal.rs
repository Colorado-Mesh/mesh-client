//! Sealed files: XChaCha20-Poly1305 in 64 KiB pieces under a key of the
//! file's own, so any part reads without opening the rest and no two files
//! share a key.
//!
//! `RSSEAL1\n`, 32 random bytes the file's key derives from, then each piece
//! and its tag. A piece's nonce is its number and whether it is the last, so
//! pieces moved, dropped, or cut from the end do not open.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

use chacha20poly1305::aead::AeadInOut;
use chacha20poly1305::{KeyInit, Tag, XChaCha20Poly1305, XNonce};
use zeroize::Zeroizing;

use rns_crypto::{hkdf, random};

const MAGIC: &[u8; 8] = b"RSSEAL1\n";
const SALT_LEN: usize = 32;
const HEADER_LEN: usize = MAGIC.len() + SALT_LEN;
const PIECE_LEN: usize = 64 * 1024;
const TAG_LEN: usize = 16;

/// What sealed files' keys derive from: one purpose of a profile's key.
#[derive(Clone)]
pub struct SealKey(Zeroizing<[u8; 32]>);

impl SealKey {
    pub fn new(key: Zeroizing<[u8; 32]>) -> Self {
        Self(key)
    }

    fn file(&self, salt: &[u8; SALT_LEN]) -> io::Result<XChaCha20Poly1305> {
        let key = hkdf::hkdf_sha256(32, &*self.0, Some(salt), Some(b"ratspeak/file/v1"))
            .map_err(io::Error::other)?;
        XChaCha20Poly1305::new_from_slice(&key).map_err(io::Error::other)
    }
}

/// What ends a sealed file's name.
const NAME_END: &str = ".sealed";
const NAME_LEN: usize = 32;

impl SealKey {
    /// What the file stored as `name` is called in its folder: the same every
    /// time, and nothing to anyone without the key.
    pub fn name(&self, name: &str) -> String {
        let purpose = [b"ratspeak/file-name/v1\0", name.as_bytes()].concat();
        let bytes = hkdf::hkdf_sha256(NAME_LEN / 2, &*self.0, None, Some(&purpose))
            .expect("a short HKDF output length");
        format!("{}{NAME_END}", hex::encode(&bytes[..]))
    }
}

/// Whether [`SealKey::name`] could have made `name`.
pub fn is_sealed_name(name: &str) -> bool {
    name.strip_suffix(NAME_END).is_some_and(|hex| {
        hex.len() == NAME_LEN && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// The most `len` bytes grow by once sealed.
pub fn overhead(len: usize) -> usize {
    HEADER_LEN + (len / PIECE_LEN + 1) * TAG_LEN
}

/// What a sealed file of `size` bytes holds; `None` for a size none has.
pub fn contents_len(size: u64) -> Option<u64> {
    let body = size.checked_sub(HEADER_LEN as u64)?;
    let pieces = body.div_ceil((PIECE_LEN + TAG_LEN) as u64);
    body.checked_sub(pieces * TAG_LEN as u64)
        .filter(|_| pieces > 0)
}

impl std::fmt::Debug for SealKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SealKey(..)")
    }
}

fn nonce(piece: u64, last: bool) -> XNonce {
    let mut nonce = XNonce::default();
    nonce[..8].copy_from_slice(&piece.to_le_bytes());
    nonce[8] = last.into();
    nonce
}

fn damaged() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "the sealed file is damaged or its key is another's",
    )
}

/// Whether `bytes`, a file's first ones, begin a sealed file.
pub fn is_sealed(bytes: &[u8]) -> bool {
    bytes.starts_with(MAGIC)
}

/// [`is_sealed`] for the file at `path`.
pub fn is_sealed_file(path: &Path) -> io::Result<bool> {
    let mut start = [0; MAGIC.len()];
    match File::open(path)?.read_exact(&mut start) {
        Ok(()) => Ok(is_sealed(&start)),
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(error) => Err(error),
    }
}

/// Seals what is written to it into `out`; nothing opens until [`finish`].
///
/// [`finish`]: SealedWriter::finish
pub struct SealedWriter<W: Write> {
    out: W,
    cipher: XChaCha20Poly1305,
    piece: Zeroizing<Vec<u8>>,
    number: u64,
}

impl<W: Write> SealedWriter<W> {
    pub fn new(mut out: W, key: &SealKey) -> io::Result<Self> {
        let salt = random::random_32();
        out.write_all(MAGIC)?;
        out.write_all(&salt)?;
        Ok(Self {
            out,
            cipher: key.file(&salt)?,
            piece: Zeroizing::new(Vec::with_capacity(PIECE_LEN)),
            number: 0,
        })
    }

    fn put(&mut self, last: bool) -> io::Result<()> {
        let tag = self
            .cipher
            .encrypt_inout_detached(
                &nonce(self.number, last),
                b"",
                self.piece.as_mut_slice().into(),
            )
            .map_err(|_| io::Error::other("the piece could not be sealed"))?;
        self.out.write_all(&self.piece)?;
        self.out.write_all(&tag)?;
        self.piece.clear();
        self.number += 1;
        Ok(())
    }

    /// Seal the last piece and give `out` back.
    pub fn finish(mut self) -> io::Result<W> {
        self.put(true)?;
        self.out.flush()?;
        Ok(self.out)
    }
}

impl<W: Write> Write for SealedWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        // A full piece waits for the next byte: only then is it not the last.
        if self.piece.len() == PIECE_LEN && !bytes.is_empty() {
            self.put(false)?;
        }
        let taken = bytes.len().min(PIECE_LEN - self.piece.len());
        self.piece.extend_from_slice(&bytes[..taken]);
        Ok(taken)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}

/// Reads a sealed file's contents, from any position.
pub struct SealedReader<R: Read + Seek> {
    from: R,
    cipher: XChaCha20Poly1305,
    /// The contents' length.
    len: u64,
    at: u64,
    piece: Zeroizing<Vec<u8>>,
    held: Option<u64>,
}

impl<R: Read + Seek> SealedReader<R> {
    pub fn new(mut from: R, key: &SealKey) -> io::Result<Self> {
        let size = from.seek(SeekFrom::End(0))?;
        from.seek(SeekFrom::Start(0))?;
        let mut header = [0; HEADER_LEN];
        from.read_exact(&mut header).map_err(|_| damaged())?;
        if !is_sealed(&header) {
            return Err(damaged());
        }
        let mut salt = [0; SALT_LEN];
        salt.copy_from_slice(&header[MAGIC.len()..]);
        let len = contents_len(size).ok_or_else(damaged)?;
        let mut reader = Self {
            from,
            cipher: key.file(&salt)?,
            len,
            at: 0,
            piece: Zeroizing::new(Vec::with_capacity(PIECE_LEN)),
            held: None,
        };
        // The last piece proves the length, whatever is read afterwards.
        reader.load(len.saturating_sub(1) / PIECE_LEN as u64)?;
        Ok(reader)
    }

    /// The contents' length in bytes.
    pub fn len(&self) -> u64 {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    fn load(&mut self, number: u64) -> io::Result<()> {
        if self.held == Some(number) {
            return Ok(());
        }
        self.held = None;
        let start = number * PIECE_LEN as u64;
        let size = (self.len - start).min(PIECE_LEN as u64) as usize;
        let last = start + size as u64 == self.len;
        self.from.seek(SeekFrom::Start(
            HEADER_LEN as u64 + number * (PIECE_LEN + TAG_LEN) as u64,
        ))?;
        self.piece.resize(size, 0);
        self.from.read_exact(&mut self.piece)?;
        let mut tag = Tag::default();
        self.from.read_exact(&mut tag)?;
        if self
            .cipher
            .decrypt_inout_detached(
                &nonce(number, last),
                b"",
                self.piece.as_mut_slice().into(),
                &tag,
            )
            .is_err()
        {
            self.piece.clear();
            return Err(damaged());
        }
        self.held = Some(number);
        Ok(())
    }
}

impl<R: Read + Seek> Read for SealedReader<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.at >= self.len || out.is_empty() {
            return Ok(0);
        }
        self.load(self.at / PIECE_LEN as u64)?;
        let from = (self.at % PIECE_LEN as u64) as usize;
        let size = out.len().min(self.piece.len() - from);
        out[..size].copy_from_slice(&self.piece[from..from + size]);
        self.at += size as u64;
        Ok(size)
    }
}

impl<R: Read + Seek> Seek for SealedReader<R> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let at = match to {
            SeekFrom::Start(at) => Some(at),
            SeekFrom::End(by) => self.len.checked_add_signed(by),
            SeekFrom::Current(by) => self.at.checked_add_signed(by),
        };
        self.at = at.ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "before the file's start")
        })?;
        Ok(self.at)
    }
}

/// `contents` as a sealed file's bytes.
pub fn seal(contents: &[u8], key: &SealKey) -> io::Result<Vec<u8>> {
    let out = Vec::with_capacity(contents.len() + overhead(contents.len()));
    let mut writer = SealedWriter::new(out, key)?;
    writer.write_all(contents)?;
    writer.finish()
}

/// What [`seal`] sealed.
pub fn open(sealed: &[u8], key: &SealKey) -> io::Result<Zeroizing<Vec<u8>>> {
    let mut reader = SealedReader::new(io::Cursor::new(sealed), key)?;
    let mut contents = Zeroizing::new(vec![0; reader.len() as usize]);
    reader.read_exact(&mut contents)?;
    Ok(contents)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(byte: u8) -> SealKey {
        SealKey::new(Zeroizing::new([byte; 32]))
    }

    fn contents(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i * 31 % 251) as u8).collect()
    }

    #[test]
    fn every_length_comes_back() {
        for len in [
            0,
            1,
            PIECE_LEN - 1,
            PIECE_LEN,
            PIECE_LEN + 1,
            3 * PIECE_LEN,
            3 * PIECE_LEN + 7,
        ] {
            let sealed = seal(&contents(len), &key(1)).unwrap();
            assert!(is_sealed(&sealed));
            assert_eq!(*open(&sealed, &key(1)).unwrap(), contents(len), "{len}");
            assert!(open(&sealed, &key(2)).is_err(), "another key, {len}");
        }
    }

    #[test]
    fn any_part_reads_alone() {
        let whole = contents(3 * PIECE_LEN + 100);
        let sealed = seal(&whole, &key(1)).unwrap();
        let mut reader = SealedReader::new(io::Cursor::new(&sealed), &key(1)).unwrap();
        assert_eq!(reader.len(), whole.len() as u64);
        for (at, len) in [
            (0, 10),
            (PIECE_LEN - 5, 10),
            (2 * PIECE_LEN, PIECE_LEN + 50),
        ] {
            reader.seek(SeekFrom::Start(at as u64)).unwrap();
            let mut part = vec![0; len];
            reader.read_exact(&mut part).unwrap();
            assert_eq!(part, whole[at..at + len]);
        }
        reader.seek(SeekFrom::End(5)).unwrap();
        assert_eq!(reader.read(&mut [0; 4]).unwrap(), 0);
    }

    #[test]
    fn a_changed_moved_or_cut_file_does_not_open() {
        let sealed = seal(&contents(3 * PIECE_LEN), &key(1)).unwrap();
        let piece = PIECE_LEN + TAG_LEN;
        let read = |bytes: &[u8]| open(bytes, &key(1));
        for at in [
            MAGIC.len(),
            HEADER_LEN,
            HEADER_LEN + piece,
            sealed.len() - 1,
        ] {
            let mut changed = sealed.clone();
            changed[at] ^= 1;
            assert!(read(&changed).is_err(), "byte {at}");
        }
        let mut moved = sealed.clone();
        moved.copy_within(HEADER_LEN..HEADER_LEN + piece, HEADER_LEN + piece);
        assert!(read(&moved).is_err());
        for cut in [1, TAG_LEN, piece, 2 * piece, 3 * piece] {
            assert!(read(&sealed[..sealed.len() - cut]).is_err(), "cut {cut}");
        }
        assert!(read(b"").is_err());
        assert!(read(b"RSSEAL1\n").is_err());
    }
}
