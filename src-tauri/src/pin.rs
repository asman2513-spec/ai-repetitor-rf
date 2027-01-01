use pbkdf2::pbkdf2_hmac_array;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;

const ROUNDS: u32 = 300_000;
const FIRST_DELAY_AFTER: u8 = 5;

#[derive(Serialize, Deserialize)]
struct PinFile {
    salt: String,
    hash: String,
    #[serde(default)]
    rounds: u32,
    #[serde(default)]
    attempts: Attempts,
}

#[derive(Default, Serialize, Deserialize)]
struct Attempts {
    failed: u8,
    retry_at: u64,
}

impl Attempts {
    fn check(&self, now: u64) -> Result<(), String> {
        if self.retry_at > now {
            return Err(format!(
                "Слишком много попыток. Повторите через {} с.",
                self.retry_at - now
            ));
        }
        Ok(())
    }

    fn fail(&mut self, now: u64) {
        self.failed = self.failed.saturating_add(1);
        if self.failed >= FIRST_DELAY_AFTER {
            let shift = (self.failed - FIRST_DELAY_AFTER).min(4);
            self.retry_at = now.saturating_add((30_u64 << shift).min(300));
        }
    }
}

fn lock(path: &Path) -> Result<File, String> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))
        .map_err(|err| err.to_string())?;
    file.lock().map_err(|err| err.to_string())?;
    Ok(file)
}

fn read(path: &Path) -> Result<PinFile, String> {
    if fs::metadata(path).is_ok_and(|info| info.len() > 4096) {
        return Err("Запись ПИН повреждена.".into());
    }
    let input = fs::read_to_string(path).map_err(|err| {
        if err.kind() == ErrorKind::NotFound {
            "ПИН ещё не задан.".to_string()
        } else {
            err.to_string()
        }
    })?;
    serde_json::from_str(&input).map_err(|_| "Запись ПИН повреждена.".to_string())
}

pub fn readable(path: &Path) -> Result<bool, String> {
    if !path.try_exists().map_err(|err| err.to_string())? { return Ok(false); }
    let _guard = lock(path)?;
    let entry = read(path)?;
    if !matches!(entry.rounds, 0 | ROUNDS)
        || super::decode_hex(&entry.salt).map(|v| v.len()) != Some(16)
        || super::decode_hex(&entry.hash).map(|v| v.len()) != Some(32) {
        return Err("Запись ПИН повреждена.".into());
    }
    Ok(true)
}

fn save(path: &Path, entry: &PinFile) -> Result<(), String> {
    let temp = path.with_extension("tmp");
    let serialized = serde_json::to_vec(entry).map_err(|err| err.to_string())?;
    let mut file = File::create(&temp).map_err(|err| err.to_string())?;
    file.write_all(&serialized)
        .and_then(|_| file.sync_all())
        .map_err(|err| err.to_string())?;
    drop(file);
    fs::rename(temp, path).map_err(|err| err.to_string())
}

fn seconds() -> Result<u64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|err| err.to_string())
}

fn valid_pin(pin: &str) -> bool {
    pin.len() == 4 && pin.bytes().all(|byte| byte.is_ascii_digit())
}

fn derive(pin: &str, salt: &[u8], rounds: u32) -> [u8; 32] {
    if rounds == 0 {
        return Sha256::new()
            .chain_update(salt)
            .chain_update(pin.as_bytes())
            .finalize()
            .into();
    }
    pbkdf2_hmac_array::<Sha256, 32>(pin.as_bytes(), salt, rounds)
}

fn new_pin(pin: &str) -> Result<PinFile, String> {
    let salt = super::random_bytes()?;
    Ok(PinFile {
        salt: super::hex(&salt),
        hash: super::hex(&derive(pin, &salt, ROUNDS)),
        rounds: ROUNDS,
        attempts: Attempts::default(),
    })
}

fn verify_locked(path: &Path, pin: &str, now: u64) -> Result<bool, String> {
    let mut entry = read(path)?;
    entry.attempts.check(now)?;
    let salt = super::decode_hex(&entry.salt).filter(|value| value.len() == 16);
    let hash = super::decode_hex(&entry.hash).filter(|value| value.len() == 32);
    let (Some(salt), Some(hash)) = (salt, hash) else {
        return Err("Запись ПИН повреждена.".into());
    };
    if entry.rounds != 0 && entry.rounds != ROUNDS {
        return Err("Неизвестный формат ПИН.".into());
    }
    if valid_pin(pin) && bool::from(derive(pin, &salt, entry.rounds).as_slice().ct_eq(&hash)) {
        if entry.rounds == 0 {
            save(path, &new_pin(pin)?)?;
        } else if entry.attempts.failed != 0 {
            entry.attempts = Attempts::default();
            save(path, &entry)?;
        }
        return Ok(true);
    }
    entry.attempts.fail(now);
    save(path, &entry)?;
    entry.attempts.check(now)?;
    Ok(false)
}

pub fn check(path: &Path, pin: &str) -> Result<bool, String> {
    let _file = lock(path)?;
    verify_locked(path, pin, seconds()?)
}

pub fn set(path: &Path, pin: &str, current: &str) -> Result<(), String> {
    if !valid_pin(pin) {
        return Err("ПИН — четыре цифры.".into());
    }
    let _file = lock(path)?;
    if path.try_exists().map_err(|err| err.to_string())?
        && !verify_locked(path, current, seconds()?)?
    {
        return Err("Текущий ПИН не подошёл.".into());
    }
    save(path, &new_pin(pin)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cooldown_grows_caps_and_expires() {
        let mut attempts = Attempts::default();
        for _ in 0..4 {
            attempts.fail(100);
            assert!(attempts.check(100).is_ok());
        }
        attempts.fail(100);
        assert!(attempts.check(129).is_err());
        assert!(attempts.check(130).is_ok());
        attempts.fail(130);
        assert!(attempts.check(189).is_err());
        assert!(attempts.check(190).is_ok());
        for _ in 0..10 {
            attempts.fail(200);
        }
        assert!(attempts.check(499).is_err());
        assert!(attempts.check(500).is_ok());
    }

    #[test]
    fn pbkdf2_matches_sha256_test_vector() {
        assert_eq!(
            super::super::hex(&derive("password", b"salt", 2)),
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43",
        );
    }

    #[test]
    fn legacy_pin_upgrades_and_cooldown_survives_reopening() {
        let directory =
            std::env::temp_dir().join(super::super::hex(&super::super::random_bytes().unwrap()));
        fs::create_dir(&directory).unwrap();
        let path = directory.join("parent-pin.json");
        let salt = [7; 16];
        let original = PinFile {
            salt: super::super::hex(&salt),
            hash: super::super::hex(&derive("6834", &salt, 0)),
            rounds: 0,
            attempts: Attempts::default(),
        };
        save(&path, &original).unwrap();
        for _ in 0..4 {
            assert!(!verify_locked(&path, "0000", 100).unwrap());
        }
        assert!(verify_locked(&path, "0000", 100).is_err());
        assert_eq!(read(&path).unwrap().attempts.retry_at, 130);
        assert!(verify_locked(&path, "6834", 129).is_err());
        assert!(verify_locked(&path, "6834", 130).unwrap());
        let updated = read(&path).unwrap();
        assert_eq!(updated.rounds, ROUNDS);
        assert_eq!(updated.attempts.failed, 0);
        assert_ne!(updated.hash, original.hash);
        fs::remove_dir_all(&directory).unwrap();
    }
}
