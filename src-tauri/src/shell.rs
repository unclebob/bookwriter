use crate::bridge::{serve, Reply, RunningBridge};
use serde::Serialize;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct BookShell(Mutex<BookState>);

#[derive(Default)]
struct BookState {
    root: Option<PathBuf>,
    bridge: Option<RunningBridge>,
    shared: Arc<BridgeShared>,
}

#[derive(Default)]
struct BridgeShared {
    pending: Mutex<std::collections::HashMap<u64, SyncSender<String>>>,
    next_id: AtomicU64,
}

#[derive(Clone, Serialize)]
struct BridgeCall {
    id: u64,
    body: String,
}

#[tauri::command]
pub fn set_open_book(
    app: AppHandle,
    state: State<'_, BookShell>,
    root: String,
) -> Result<(), String> {
    let shared = lock(&state)?.shared.clone();
    attach_bridge(&state, root, editor_reply(app, shared))
}

#[tauri::command]
pub fn bridge_reply(state: State<'_, BookShell>, id: u64, body: String) -> Result<(), String> {
    let shared = shared_of(&state)?;
    deliver(&shared, id, body)
}

fn shared_of(state: &BookShell) -> Result<Arc<BridgeShared>, String> {
    Ok(lock(state)?.shared.clone())
}

pub fn attach_bridge(shell: &BookShell, root: String, reply: Reply) -> Result<(), String> {
    let path = canonical_directory(Path::new(&root))?;
    if let Some((bridge, old)) = take_previous(shell, &path)? {
        bridge.shutdown(&old);
    }
    if bridge_open(shell)? {
        return Ok(());
    }
    let running = serve(&path, reply)?;
    lock(shell)?.bridge = Some(running);
    Ok(())
}

pub fn close_bridge(shell: &BookShell) {
    let taken = lock(shell).ok().and_then(|mut state| {
        let root = state.root.clone();
        state.bridge.take().map(|bridge| (bridge, root))
    });
    if let Some((bridge, Some(root))) = taken {
        bridge.shutdown(&root);
    }
}

fn take_previous(
    shell: &BookShell,
    path: &Path,
) -> Result<Option<(RunningBridge, PathBuf)>, String> {
    let mut state = lock(shell)?;
    if state.root.as_deref() == Some(path) && state.bridge.is_some() {
        return Ok(None);
    }
    let old = state.root.clone();
    state.root = Some(path.to_path_buf());
    Ok(state.bridge.take().zip(old))
}

fn bridge_open(shell: &BookShell) -> Result<bool, String> {
    Ok(lock(shell)?.bridge.is_some())
}

fn editor_reply(app: AppHandle, shared: Arc<BridgeShared>) -> Reply {
    Arc::new(move |body: &str| ask_editor(&app, &shared, body))
}

struct Queued {
    id: u64,
    receiver: std::sync::mpsc::Receiver<String>,
}

fn ask_editor(app: &AppHandle, shared: &BridgeShared, body: &str) -> Result<String, String> {
    let queued = queue_request(shared)?;
    finish_ask(app, shared, queued, body)
}

fn finish_ask(
    app: &AppHandle,
    shared: &BridgeShared,
    queued: Queued,
    body: &str,
) -> Result<String, String> {
    emit_request(app, queued.id, body)?;
    wait_for_editor(shared, queued.id, queued.receiver, Duration::from_secs(5))
}

fn queue_request(shared: &BridgeShared) -> Result<Queued, String> {
    let id = shared.next_id.fetch_add(1, Ordering::SeqCst);
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    pending_map(shared)?.insert(id, sender);
    Ok(Queued { id, receiver })
}

fn emit_request(app: &AppHandle, id: u64, body: &str) -> Result<(), String> {
    app.emit(
        "bridge-request",
        BridgeCall {
            id,
            body: body.to_string(),
        },
    )
    .map_err(|error| error.to_string())
}

fn wait_for_editor(
    shared: &BridgeShared,
    id: u64,
    receiver: std::sync::mpsc::Receiver<String>,
    timeout: Duration,
) -> Result<String, String> {
    match receiver.recv_timeout(timeout) {
        Ok(text) => Ok(text),
        Err(_) => unanswered(shared, id),
    }
}

fn unanswered(shared: &BridgeShared, id: u64) -> Result<String, String> {
    let _ = pending_map(shared).map(|mut pending| pending.remove(&id));
    Err("Bookwriter did not answer the bridge.".into())
}

fn deliver(shared: &BridgeShared, id: u64, body: String) -> Result<(), String> {
    let sender = pending_map(shared)?
        .remove(&id)
        .ok_or_else(|| "The bridge request is no longer waiting.".to_string())?;
    sender
        .send(body)
        .map_err(|_| "The bridge dropped the reply.".to_string())
}

fn pending_map(
    shared: &BridgeShared,
) -> Result<std::sync::MutexGuard<'_, std::collections::HashMap<u64, SyncSender<String>>>, String> {
    shared
        .pending
        .lock()
        .map_err(|_| "Book state is unavailable.".to_string())
}

#[cfg(test)]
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
    replace_temp(path, bytes, false)
}

pub(crate) fn atomic_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    reject_symlink(path)?;
    replace_temp(path, bytes, true)
}

fn replace_temp(path: &Path, bytes: &[u8], private: bool) -> Result<(), String> {
    let parent = path.parent().ok_or("path has no folder")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temp = parent.join(format!(
        ".{}.tmp",
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("place")
    ));
    write_temp(&temp, bytes)?;
    if private {
        private_mode(&temp)?;
    }
    fs::rename(&temp, path).map_err(|error| error.to_string())?;
    if private {
        private_mode(path)?;
    }
    Ok(())
}

fn private_mode(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        Ok(())
    }
}

fn write_temp(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::File::create(path).map_err(|error| error.to_string())?;
    file.write_all(bytes).map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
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
    fn a_reply_reaches_the_waiting_editor_request() {
        let shared = BridgeShared::default();
        let queued = queue_request(&shared).unwrap();
        let again = queue_request(&shared).unwrap();
        assert_ne!(queued.id, again.id);
        let id = queued.id;
        let receiver = queued.receiver;
        deliver(&shared, id, "kept".into()).unwrap();
        assert_eq!(receiver.recv().unwrap(), "kept");
        let missing = deliver(&shared, id, "again".into()).unwrap_err();
        assert!(missing.contains("no longer waiting"));
    }

    #[test]
    fn a_missed_reply_drops_the_waiting_request() {
        let shared = BridgeShared::default();
        let queued = queue_request(&shared).unwrap();
        let error = wait_for_editor(
            &shared,
            queued.id,
            queued.receiver,
            std::time::Duration::from_millis(1),
        )
        .unwrap_err();
        assert!(error.contains("did not answer"));
        assert!(shared.pending.lock().unwrap().is_empty());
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
        let mode = fs::metadata(&place).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o644);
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
    fn switching_books_moves_the_bridge_and_the_same_book_keeps_it() {
        let first = temp_dir().canonicalize().unwrap();
        let second = temp_dir().canonicalize().unwrap();
        let shell = BookShell::default();
        let reply = quiet_reply();
        attach_bridge(&shell, first.to_string_lossy().into_owned(), reply.clone()).unwrap();
        let port = bridge_port(&first);
        attach_bridge(&shell, first.to_string_lossy().into_owned(), reply.clone()).unwrap();
        assert_eq!(bridge_port(&first), port);
        attach_bridge(&shell, second.to_string_lossy().into_owned(), quiet_reply()).unwrap();
        assert!(!first.join(".bookwriter").join("bridge.json").exists());
        assert_ne!(bridge_port(&second), port);
        close_bridge(&shell);
        assert!(!second.join(".bookwriter").join("bridge.json").exists());
    }

    fn quiet_reply() -> crate::bridge::Reply {
        std::sync::Arc::new(|body: &str| Ok(body.to_string()))
    }

    fn bridge_port(root: &Path) -> u16 {
        let text = fs::read_to_string(root.join(".bookwriter").join("bridge.json")).unwrap();
        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
        value["port"].as_u64().unwrap() as u16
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
