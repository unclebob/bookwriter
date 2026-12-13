use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

#[derive(Default)]
pub struct BookShell(Mutex<BookState>);

#[derive(Default)]
struct BookState {
    root: Option<PathBuf>,
}

#[tauri::command]
pub fn set_open_book(state: State<'_, BookShell>, root: String) -> Result<(), String> {
    open_book(&state, root)
}

pub fn open_book(shell: &BookShell, root: String) -> Result<(), String> {
    let path = canonical_directory(Path::new(&root))?;
    lock(shell)?.root = Some(path);
    Ok(())
}

#[tauri::command]
pub fn read_refresh(state: State<'_, BookShell>) -> Result<Option<String>, String> {
    refresh_token(&state)
}

pub fn refresh_token(shell: &BookShell) -> Result<Option<String>, String> {
    let root = active_root(shell)?;
    read_refresh_file(&root)
}

fn read_refresh_file(root: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(root.join(".bookwriter").join("refresh")) {
        Ok(text) => Ok(first_token(text)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn first_token(text: String) -> Option<String> {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

#[tauri::command]
pub fn write_place(state: State<'_, BookShell>, json: String) -> Result<(), String> {
    write_place_file(&state, &json)
}

pub fn write_place_file(shell: &BookShell, json: &str) -> Result<(), String> {
    let root = active_root(shell)?;
    let path = root.join(".bookwriter").join("place.json");
    reject_symlink(&path)?;
    atomic_replace(&path, json.as_bytes())
}

#[tauri::command]
pub fn clear_place(state: State<'_, BookShell>) -> Result<(), String> {
    clear_place_file(&state)
}

pub fn clear_place_file(shell: &BookShell) -> Result<(), String> {
    let Ok(root) = active_root(shell) else {
        return Ok(());
    };
    match fs::remove_file(root.join(".bookwriter").join("place.json")) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

fn active_root(shell: &BookShell) -> Result<PathBuf, String> {
    lock(shell)?
        .root
        .clone()
        .ok_or_else(|| "No book is open.".to_string())
}

fn lock(shell: &BookShell) -> Result<std::sync::MutexGuard<'_, BookState>, String> {
    shell
        .0
        .lock()
        .map_err(|_| "Book state is unavailable.".to_string())
}

fn canonical_directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_dir() {
        return Err(format!("not a directory: {}", path.display()));
    }
    path.canonicalize().map_err(|error| error.to_string())
}

pub(crate) fn reject_symlink(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(format!(
            "refusing to replace symbolic link: {}",
            path.display()
        )),
        Ok(metadata) if !metadata.is_file() => {
            Err(format!("not a regular file: {}", path.display()))
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn atomic_replace(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("path has no folder")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temp = parent.join(format!(
        ".{}.tmp",
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("place")
    ));
    write_temp(&temp, bytes)?;
    fs::rename(&temp, path).map_err(|error| error.to_string())
}

fn write_temp(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::File::create(path).map_err(|error| error.to_string())?;
    file.write_all(bytes).map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("bookwriter-shell-{nanos}"));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn opening_a_book_does_not_write_a_companion_file() {
        let dir = temp_dir().canonicalize().unwrap();
        let shell = BookShell::default();
        open_book(&shell, dir.to_string_lossy().into_owned()).unwrap();
        assert!(!dir.join(".bookwriter").join("companion.txt").exists());
        assert!(refresh_token(&shell).unwrap().is_none());
    }

    #[test]
    fn reads_a_refresh_token_and_writes_place() {
        let dir = temp_dir().canonicalize().unwrap();
        let shell = BookShell::default();
        open_book(&shell, dir.to_string_lossy().into_owned()).unwrap();
        assert!(refresh_token(&shell).unwrap().is_none());
        fs::create_dir_all(dir.join(".bookwriter")).unwrap();
        fs::write(dir.join(".bookwriter").join("refresh"), " \n2\n").unwrap();
        assert_eq!(refresh_token(&shell).unwrap().as_deref(), Some("2"));
        assert_eq!(refresh_token(&shell).unwrap().as_deref(), Some("2"));
        write_place_file(&shell, "{\"kind\":\"manuscript\"}").unwrap();
        let place = dir.join(".bookwriter").join("place.json");
        assert_eq!(
            fs::read_to_string(&place).unwrap(),
            "{\"kind\":\"manuscript\"}"
        );
        write_place_file(&shell, "{\"kind\":\"reading\",\"groupId\":\"naming\"}").unwrap();
        assert_eq!(
            fs::read_to_string(&place).unwrap(),
            "{\"kind\":\"reading\",\"groupId\":\"naming\"}"
        );
        clear_place_file(&shell).unwrap();
        assert!(!place.exists());
        clear_place_file(&shell).unwrap();
    }

    #[test]
    fn refuses_to_replace_a_symlinked_place_file() {
        let dir = temp_dir().canonicalize().unwrap();
        let shell = BookShell::default();
        open_book(&shell, dir.to_string_lossy().into_owned()).unwrap();
        let bookwriter = dir.join(".bookwriter");
        fs::create_dir_all(&bookwriter).unwrap();
        let real = bookwriter.join("place-real.json");
        fs::write(&real, "kept").unwrap();
        let link = bookwriter.join("place.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let error = write_place_file(&shell, "{\"kind\":\"manuscript\"}").unwrap_err();
        assert!(error.contains("symbolic link"));
        assert_eq!(fs::read_to_string(&real).unwrap(), "kept");
    }
}
