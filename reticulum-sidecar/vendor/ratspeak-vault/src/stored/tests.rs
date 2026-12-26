use super::*;

fn plain_profile() -> (tempfile::TempDir, PathBuf) {
    let app_dir = tempfile::tempdir().unwrap();
    let files = app_dir.path().join("identities/ab/files");
    fs::create_dir_all(&files).unwrap();
    (app_dir, files)
}

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[cfg(feature = "keystore")]
mod with_a_key {
    use super::*;
    use crate::opened::{KeystoreChoice, key_or_new};

    const NAME: &str = "1700-ab_Holiday photo.jpg";

    fn give_key(app_dir: &Path) {
        key_or_new(app_dir, KeystoreChoice::File).unwrap();
    }

    fn bytes(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i * 7 % 253) as u8).collect()
    }

    #[test]
    fn a_plain_file_is_read_before_and_after_it_is_sealed() {
        let (app, dir) = plain_profile();
        let photo = bytes(200_000);
        fs::write(dir.join(NAME), &photo).unwrap();
        let before = StoredFiles::at(&dir).unwrap();
        assert_eq!(before.read(NAME).unwrap(), photo);
        assert_eq!(before.seal_plain(&mut || true).unwrap(), 0);

        give_key(app.path());
        let files = StoredFiles::at(&dir).unwrap();
        assert_eq!(files.read(NAME).unwrap(), photo);
        assert_eq!(files.seal_plain(&mut || true).unwrap(), 1);
        assert_eq!(files.seal_plain(&mut || true).unwrap(), 0);

        let [only] = &names(&dir)[..] else { panic!() };
        assert!(seal::is_sealed_name(only) && !only.contains("Holiday"));
        let kept = fs::read(dir.join(only)).unwrap();
        assert!(!kept.windows(64).any(|part| part == &photo[..64]));
        assert!(files.contains(NAME));
        assert_eq!(files.read(NAME).unwrap(), photo);

        let mut open = files.open(NAME).unwrap();
        assert_eq!(open.len(), 200_000);
        open.seek(SeekFrom::Start(131_000)).unwrap();
        let mut part = [0; 500];
        open.read_exact(&mut part).unwrap();
        assert_eq!(part[..], photo[131_000..131_500]);
    }

    #[test]
    fn a_stopped_sealing_carries_on_and_a_finished_copy_is_not_doubled() {
        let (app, dir) = plain_profile();
        for name in ["a.bin", "b.bin", "c.bin"] {
            fs::write(dir.join(name), name).unwrap();
        }
        give_key(app.path());
        let files = StoredFiles::at(&dir).unwrap();
        assert_eq!(files.seal_plain(&mut || false).unwrap(), 1);
        // Stopped between the sealed file's arrival and the plain one's end.
        files.write("b.bin", &mut &b"b.bin"[..]).unwrap();
        files.seal_plain(&mut || true).unwrap();
        assert_eq!(names(&dir).len(), 3);
        for name in ["a.bin", "b.bin", "c.bin"] {
            assert_eq!(files.read(name).unwrap(), name.as_bytes());
        }
    }

    #[test]
    fn removing_takes_both_forms() {
        let (app, dir) = plain_profile();
        fs::write(dir.join(NAME), b"x").unwrap();
        give_key(app.path());
        let files = StoredFiles::at(&dir).unwrap();
        files.write(NAME, &mut &b"x"[..]).unwrap();
        assert_eq!(names(&dir).len(), 2);
        files.remove(NAME).unwrap();
        files.remove(NAME).unwrap();
        assert!(names(&dir).is_empty() && !files.contains(NAME));
        assert_eq!(
            files.open(NAME).err().unwrap().kind(),
            io::ErrorKind::NotFound
        );
    }

    #[test]
    fn what_a_sender_puts_in_a_file_never_makes_it_a_sealed_one() {
        let (app, dir) = plain_profile();
        let sent = [b"RSSEAL1\n".as_slice(), &bytes(90)].concat();
        fs::write(dir.join("sent.bin"), &sent).unwrap();
        give_key(app.path());
        let files = StoredFiles::at(&dir).unwrap();
        assert_eq!(files.read("sent.bin").unwrap(), sent);
        assert_eq!(files.seal_plain(&mut || true).unwrap(), 1);
        assert_eq!(files.read("sent.bin").unwrap(), sent);
        // The name on disk is not a stored name.
        assert!(files.open(&names(&dir)[0]).is_err());
    }

    #[test]
    fn a_name_cannot_leave_its_folder() {
        let (app, dir) = plain_profile();
        fs::write(app.path().join("secret"), b"s").unwrap();
        give_key(app.path());
        let files = StoredFiles::at(&dir).unwrap();
        for name in ["../../../secret", "..", ".", ""] {
            assert!(files.open(name).is_err() && !files.contains(name));
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(app.path().join("secret"), dir.join("link")).unwrap();
            assert!(files.open("link").is_err() && !files.contains("link"));
            assert_eq!(files.seal_plain(&mut || true).unwrap(), 0);
        }
    }

    #[test]
    fn verifying_sees_a_changed_or_short_file() {
        let (app, dir) = plain_profile();
        give_key(app.path());
        let files = StoredFiles::at(&dir).unwrap();
        let held = bytes(70_000);
        let sum = rns_crypto::sha::sha256(&held);
        files.write_durably("m.bin", &held).unwrap();
        files.verify("m.bin", sum, held.len()).unwrap();
        assert!(files.verify("m.bin", sum, held.len() + 1).is_err());
        assert!(files.verify("m.bin", [0; 32], held.len()).is_err());
        let path = files.path("m.bin");
        let mut kept = fs::read(&path).unwrap();
        kept[60_000] ^= 1;
        fs::write(&path, kept).unwrap();
        assert!(files.verify("m.bin", sum, held.len()).is_err());
        assert!(files.read("m.bin").is_err());
    }

    #[test]
    fn small_files_are_sealed_in_place() {
        let (app, _) = plain_profile();
        let path = app.path().join("identities/ab/identity.seed");
        fs::write(&path, b"twelve words").unwrap();
        assert!(!seal_small(&path, 100).unwrap());
        give_key(app.path());
        assert_eq!(
            &read_small(&path, 100).unwrap().unwrap()[..],
            b"twelve words"
        );
        assert!(seal_small(&path, 100).unwrap());
        assert!(!seal_small(&path, 100).unwrap());
        assert!(seal::is_sealed_file(&path).unwrap());
        assert_eq!(
            &read_small(&path, 100).unwrap().unwrap()[..],
            b"twelve words"
        );
        assert!(read_small(&path, 5).is_err());
        assert!(read_small(&app.path().join("none"), 5).unwrap().is_none());
        assert!(!seal_small(&app.path().join("none"), 5).unwrap());
    }

    #[test]
    fn another_profiles_file_does_not_open() {
        let ((a, a_dir), (b, b_dir)) = (plain_profile(), plain_profile());
        give_key(a.path());
        give_key(b.path());
        let (from, to) = (
            StoredFiles::at(&a_dir).unwrap(),
            StoredFiles::at(&b_dir).unwrap(),
        );
        from.write("f", &mut &b"hello"[..]).unwrap();
        assert!(!to.contains("f"));
        fs::copy(from.path("f"), to.path("f")).unwrap();
        assert!(to.read("f").is_err());
        to.write("f", &mut from.open("f").unwrap()).unwrap();
        assert_eq!(to.read("f").unwrap(), b"hello");
    }
}

#[test]
fn a_profile_without_a_key_keeps_its_files_plain() {
    let (_app, dir) = plain_profile();
    let files = StoredFiles::at(&dir).unwrap();
    files.write("note.txt", &mut &b"hi"[..]).unwrap();
    assert_eq!(names(&dir), ["note.txt"]);
    assert_eq!(files.read("note.txt").unwrap(), b"hi");
    files
        .verify("note.txt", rns_crypto::sha::sha256(b"hi"), 2)
        .unwrap();
    files.remove("note.txt").unwrap();
    assert!(names(&dir).is_empty());
}
