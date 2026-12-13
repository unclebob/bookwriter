use crate::shell::{atomic_private, reject_symlink};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub type Reply = Arc<dyn Fn(&str) -> Result<String, String> + Send + Sync>;

const BODY_LIMIT: usize = 2_000_000;

#[derive(Debug)]
pub struct RunningBridge {
    port: u16,
    pid: u32,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

pub fn serve(root: &Path, reply: Reply) -> Result<RunningBridge, String> {
    let listener = bind_loopback()?;
    let port = listener_port(&listener)?;
    let record = BridgeRecord::issue(port, root);
    let path = bridge_path(root);
    write_record(&path, &record)?;
    let stop = Arc::new(AtomicBool::new(false));
    let thread = spawn_loop(listener, record.token, reply, stop.clone());
    Ok(RunningBridge {
        port,
        pid: record.pid,
        stop,
        thread: Some(thread),
    })
}

impl RunningBridge {
    pub fn shutdown(mut self, root: &Path) {
        self.stop_thread();
        remove_record(root, self.pid);
    }

    fn stop_thread(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)));
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for RunningBridge {
    fn drop(&mut self) {
        self.stop_thread();
    }
}

fn bind_loopback() -> Result<TcpListener, String> {
    TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0))).map_err(|error| error.to_string())
}

fn listener_port(listener: &TcpListener) -> Result<u16, String> {
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|error| error.to_string())
}

fn spawn_loop(
    listener: TcpListener,
    token: String,
    reply: Reply,
    stop: Arc<AtomicBool>,
) -> JoinHandle<()> {
    thread::spawn(move || accept_loop(listener, token, reply, stop))
}

fn accept_loop(listener: TcpListener, token: String, reply: Reply, stop: Arc<AtomicBool>) {
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((_stream, _)) if stop.load(Ordering::SeqCst) => break,
            Ok((stream, _)) => dispatch(stream, &token, &reply),
            Err(_) => break,
        }
    }
}

fn dispatch(stream: TcpStream, token: &str, reply: &Reply) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let mut reader = BufReader::new(stream);
    if let Ok(request) = read_request(&mut reader) {
        let _ = write_response(reader.get_mut(), &answer(&request, token, reply));
    }
}

struct Incoming {
    header: String,
    body: String,
}

fn read_request(reader: &mut BufReader<TcpStream>) -> Result<Incoming, String> {
    let header = read_header(reader)?;
    let length = content_length(&header)?;
    let mut bytes = vec![u8::default(); length];
    reader
        .read_exact(&mut bytes)
        .map_err(|error| error.to_string())?;
    let body = String::from_utf8(bytes).map_err(|_| "The bridge body is not UTF-8.".to_string())?;
    Ok(Incoming { header, body })
}

fn read_header(reader: &mut BufReader<TcpStream>) -> Result<String, String> {
    let mut header = Vec::new();
    loop {
        if header.len() > 65_536 {
            return Err("The bridge header is too large.".into());
        }
        let mut byte = [u8::default()];
        let read = reader.read(&mut byte).map_err(|error| error.to_string())?;
        if read == 0 {
            return Err("The bridge request closed.".into());
        }
        header.push(byte[0]);
        if header.ends_with(b"\r\n\r\n") {
            return String::from_utf8(header)
                .map_err(|_| "The bridge header is not UTF-8.".to_string());
        }
    }
}

fn content_length(header: &str) -> Result<usize, String> {
    let Some(value) = header_value(header, "content-length") else {
        return Ok(0);
    };
    let length = value
        .parse::<usize>()
        .map_err(|_| "The bridge length is not a number.".to_string())?;
    if length > BODY_LIMIT {
        return Err("The bridge body is too large.".into());
    }
    Ok(length)
}

struct Outgoing {
    status: u16,
    reason: &'static str,
    body: String,
}

fn answer(request: &Incoming, token: &str, reply: &Reply) -> Outgoing {
    let Some((method, path)) = request_line(&request.header) else {
        return error(400, "bad_request", "The bridge request is not HTTP.");
    };
    if method != "POST" || path != "/rpc" {
        return error(404, "not_found", "The bridge only accepts POST /rpc.");
    }
    if !bearer_matches(&request.header, token) {
        return error(401, "unauthorized", "Bearer token rejected.");
    }
    if is_ping(&request.body) {
        return json_ok(r#"{"ok":true,"result":{"pong":true}}"#);
    }
    match reply(&request.body) {
        Ok(body) => json_ok(body),
        Err(message) => error(503, "unavailable", &message),
    }
}

fn request_line(header: &str) -> Option<(String, String)> {
    let line = header.lines().next()?;
    let mut parts = line.split_whitespace();
    Some((parts.next()?.to_string(), parts.next()?.to_string()))
}

fn bearer_matches(header: &str, token: &str) -> bool {
    let Some(value) = header_value(header, "authorization") else {
        return false;
    };
    value
        .strip_prefix("Bearer ")
        .is_some_and(|found| found == token)
}

fn is_ping(body: &str) -> bool {
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| {
            value
                .get("method")
                .and_then(Value::as_str)
                .map(|method| method == "ping")
        })
        .unwrap_or(false)
}

fn header_value<'a>(header: &'a str, name: &str) -> Option<&'a str> {
    header.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        if key.eq_ignore_ascii_case(name) {
            Some(value.trim())
        } else {
            None
        }
    })
}

fn json_ok(body: impl Into<String>) -> Outgoing {
    Outgoing {
        status: 200,
        reason: "OK",
        body: body.into(),
    }
}

fn error(status: u16, code: &'static str, message: &str) -> Outgoing {
    let reason = reason_for(status);
    let body = serde_json::json!({
        "ok": false,
        "error": { "code": code, "message": message }
    })
    .to_string();
    Outgoing {
        status,
        reason,
        body,
    }
}

fn reason_for(status: u16) -> &'static str {
    if status == 400 {
        return "Bad Request";
    }
    if status == 401 {
        return "Unauthorized";
    }
    if status == 404 {
        return "Not Found";
    }
    "Service Unavailable"
}

fn write_response(writer: &mut impl Write, response: &Outgoing) -> Result<(), String> {
    write!(
        writer,
        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        response.status,
        response.reason,
        response.body.len()
    )
    .map_err(|error| error.to_string())?;
    writer
        .write_all(response.body.as_bytes())
        .map_err(|error| error.to_string())
}

#[derive(Serialize, Deserialize)]
struct BridgeRecord {
    port: u16,
    token: String,
    pid: u32,
    #[serde(rename = "bookRoot")]
    book_root: String,
    #[serde(rename = "startedAt")]
    started_at: String,
}

impl BridgeRecord {
    fn issue(port: u16, root: &Path) -> Self {
        Self {
            port,
            token: random_token(),
            pid: std::process::id(),
            book_root: root.to_string_lossy().into_owned(),
            started_at: started_at(SystemTime::now()),
        }
    }
}

fn bridge_path(root: &Path) -> PathBuf {
    root.join(".bookwriter").join("bridge.json")
}

fn write_record(path: &Path, record: &BridgeRecord) -> Result<(), String> {
    reject_symlink(path)?;
    let bytes = serde_json::to_vec(record).map_err(|error| error.to_string())?;
    atomic_private(path, &bytes)
}

fn remove_record(root: &Path, pid: u32) {
    let path = bridge_path(root);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    let Ok(record) = serde_json::from_str::<BridgeRecord>(&text) else {
        return;
    };
    if record.pid == pid {
        let _ = std::fs::remove_file(path);
    }
}

fn random_token() -> String {
    let mut bytes = [0u8; 32];
    let mut file = std::fs::File::open("/dev/urandom").expect("urandom");
    file.read_exact(&mut bytes).expect("urandom");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn started_at(now: SystemTime) -> String {
    let secs = now.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let (year, month, day) = civil_from_days((secs / 86_400) as i64);
    let time = secs % 86_400;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        time / 3600,
        (time % 3600) / 60,
        time % 60
    )
}

fn civil_from_days(days: i64) -> (i32, u32, u32) {
    let (year, day_of_year) = year_and_day(days);
    month_and_day(year, day_of_year)
}

fn year_and_day(mut days: i64) -> (i32, i64) {
    let mut year = 1970;
    while days >= year_length(year) {
        days -= year_length(year);
        year += 1;
    }
    while days < 0 {
        year -= 1;
        days += year_length(year);
    }
    (year, days)
}

fn year_length(year: i32) -> i64 {
    if leap_year(year) {
        366
    } else {
        365
    }
}

fn leap_year(year: i32) -> bool {
    if year % 400 == 0 {
        return true;
    }
    if year % 100 == 0 {
        return false;
    }
    year % 4 == 0
}

fn month_and_day(year: i32, mut day: i64) -> (i32, u32, u32) {
    let lengths = month_lengths(leap_year(year));
    for (month, length) in (1u32..).zip(lengths.into_iter().take(11)) {
        if day < length {
            return (year, month, (day + 1) as u32);
        }
        day -= length;
    }
    (year, 12, (day + 1) as u32)
}

fn month_lengths(leap: bool) -> [i64; 12] {
    let february = if leap { 29 } else { 28 };
    [31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::AtomicUsize;

    fn temp_dir() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("bookwriter-bridge-{nanos}"));
        fs::create_dir_all(&path).unwrap();
        path.canonicalize().unwrap()
    }

    fn echo_reply(calls: &Arc<AtomicUsize>) -> Reply {
        let calls = calls.clone();
        Arc::new(move |body: &str| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(body.to_string())
        })
    }

    fn post_raw(port: u16, bytes: &[u8]) -> (u16, String) {
        let mut stream = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream.write_all(bytes).unwrap();
        let mut text = String::new();
        stream.read_to_string(&mut text).unwrap();
        let status = text.split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, text)
    }

    fn post_bytes(port: u16, bytes: &str) -> (u16, String) {
        post_raw(port, bytes.as_bytes())
    }

    fn post(port: u16, token: Option<&str>, body: &str) -> (u16, String) {
        let mut stream = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut head = format!(
            "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
            body.len()
        );
        if let Some(token) = token {
            head.push_str(&format!("Authorization: Bearer {token}\r\n"));
        }
        head.push_str("\r\n");
        stream.write_all(head.as_bytes()).unwrap();
        stream.write_all(body.as_bytes()).unwrap();
        let mut text = String::new();
        stream.read_to_string(&mut text).unwrap();
        let status = text.split_whitespace().nth(1).unwrap().parse().unwrap();
        let body = text.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
        (status, body)
    }

    fn record(root: &Path) -> BridgeRecord {
        let text = fs::read_to_string(bridge_path(root)).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    #[test]
    fn reports_a_bad_request_and_an_editor_that_is_down() {
        let dir = temp_dir();
        let bridge = serve(&dir, Arc::new(|_| Err("editor down".into()))).unwrap();
        let saved = record(&dir);
        let (status, body) = post_bytes(saved.port, "HELLO\r\n\r\n");
        assert_eq!(status, 400);
        assert!(body.contains("Bad Request"));
        let (status, body) = post(saved.port, Some(&saved.token), r#"{"method":"read_node"}"#);
        assert_eq!(status, 503);
        assert!(body.contains("editor down"));
        bridge.shutdown(&dir);
    }

    #[test]
    fn names_the_epoch_in_utc() {
        assert_eq!(started_at(UNIX_EPOCH), "1970-01-01T00:00:00Z");
        let later = UNIX_EPOCH + Duration::from_secs(1_766_000_000);
        assert_eq!(started_at(later), "2025-12-17T19:33:20Z");
    }

    #[test]
    fn names_month_boundaries_leap_days_and_the_day_before_the_epoch() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(31), (1970, 2, 1));
        assert_eq!(civil_from_days(304), (1970, 11, 1));
        assert_eq!(civil_from_days(350), (1970, 12, 17));
        assert_eq!(civil_from_days(365), (1971, 1, 1));
        assert_eq!(civil_from_days(789), (1972, 2, 29));
        assert_eq!(civil_from_days(790), (1972, 3, 1));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
        assert_eq!(civil_from_days(-25567), (1900, 1, 1));
        assert_eq!(civil_from_days(-25509), (1900, 2, 28));
        assert_eq!(civil_from_days(11016), (2000, 2, 29));
        let leap_day = UNIX_EPOCH + Duration::from_secs(789 * 86_400);
        assert_eq!(started_at(leap_day), "1972-02-29T00:00:00Z");
    }

    #[test]
    fn allows_a_body_at_the_limit_and_rejects_one_byte_past_it() {
        let at_limit = format!("Content-Length: {BODY_LIMIT}\r\n");
        assert_eq!(content_length(&at_limit).unwrap(), BODY_LIMIT);
        let over = format!("Content-Length: {}\r\n", BODY_LIMIT + 1);
        let error = content_length(&over).unwrap_err();
        assert!(error.contains("too large"));
    }

    #[test]
    fn tells_a_missing_token_from_a_missing_route_and_from_a_ping() {
        let dir = temp_dir();
        let bridge = serve(&dir, Arc::new(|body| Ok(body.to_string()))).unwrap();
        let saved = record(&dir);
        let (status, text) = post_bytes(
            saved.port,
            "POST /rpc HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}",
        );
        assert_eq!(status, 401);
        assert!(text.starts_with("HTTP/1.1 401 Unauthorized"));
        assert!(text.contains("\"ok\":false"));

        let (status, text) = post_bytes(
            saved.port,
            &format!("GET /rpc HTTP/1.1\r\nAuthorization: Bearer {}\r\n\r\n", saved.token),
        );
        assert_eq!(status, 404);
        assert!(text.starts_with("HTTP/1.1 404 Not Found"));
        assert!(text.contains("\"ok\":false"));

        let (status, body) = post(saved.port, Some(&saved.token), "not-json");
        assert_eq!(status, 200);
        assert_eq!(body, "not-json");

        let mut header = format!(
            "POST /rpc HTTP/1.1\r\nAuthorization: Bearer {}\r\nX-Pad: ",
            saved.token
        )
        .into_bytes();
        header.resize(65_533, b'A');
        header.extend(b"\r\n\r\n");
        let (status, text) = post_raw(saved.port, &header);
        assert_eq!(status, 200);
        assert!(text.contains("HTTP/1.1 200 OK"));
        bridge.shutdown(&dir);
    }

    #[test]
    fn serves_on_an_ephemeral_port_and_requires_the_bearer_token() {
        let first = temp_dir();
        let second = temp_dir();
        let calls = Arc::new(AtomicUsize::new(0));
        let bridge = serve(&first, echo_reply(&calls)).unwrap();
        let other = serve(&second, echo_reply(&calls)).unwrap();
        let left = record(&first);
        let right = record(&second);
        assert_ne!(left.port, right.port);
        assert_ne!(left.port, 0);
        assert_ne!(left.token, right.token);
        assert_eq!(left.token.len(), 64);
        assert_eq!(left.pid, std::process::id());
        assert_eq!(left.book_root, first.to_string_lossy());
        assert!(left.started_at.ends_with('Z'));
        let mode = fs::metadata(bridge_path(&first))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);

        let (status, body) = post(left.port, None, r#"{"method":"ping"}"#);
        assert_eq!(status, 401);
        assert!(body.contains("unauthorized"));
        assert!(!body.contains(&left.token));
        let (status, _) = post(left.port, Some("nope"), r#"{"method":"ping"}"#);
        assert_eq!(status, 401);
        assert_eq!(calls.load(Ordering::SeqCst), 0);

        let (status, body) = post(left.port, Some(&left.token), r#"{"method":"ping"}"#);
        assert_eq!(status, 200);
        assert_eq!(body, r#"{"ok":true,"result":{"pong":true}}"#);
        assert_eq!(calls.load(Ordering::SeqCst), 0);

        let (status, body) = post(
            right.port,
            Some(&right.token),
            r#"{"method":"read_node","params":{"node_id":"inward"}}"#,
        );
        assert_eq!(status, 200);
        assert_eq!(
            body,
            r#"{"method":"read_node","params":{"node_id":"inward"}}"#
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        bridge.shutdown(&first);
        other.shutdown(&second);
        assert!(!bridge_path(&first).exists());
        assert!(!bridge_path(&second).exists());
    }

    #[test]
    fn refuses_to_replace_a_symlinked_discovery_file() {
        let dir = temp_dir();
        let bookwriter = dir.join(".bookwriter");
        fs::create_dir_all(&bookwriter).unwrap();
        let real = bookwriter.join("kept.json");
        fs::write(&real, "kept").unwrap();
        std::os::unix::fs::symlink(&real, bridge_path(&dir)).unwrap();
        let error = serve(&dir, echo_reply(&Arc::new(AtomicUsize::new(0)))).unwrap_err();
        assert!(error.contains("symbolic link"));
        assert_eq!(fs::read_to_string(&real).unwrap(), "kept");
    }

    #[test]
    fn leaves_a_discovery_file_owned_by_another_process() {
        let dir = temp_dir();
        let bridge = serve(&dir, echo_reply(&Arc::new(AtomicUsize::new(0)))).unwrap();
        let mut foreign = record(&dir);
        foreign.pid = 0;
        fs::write(bridge_path(&dir), serde_json::to_vec(&foreign).unwrap()).unwrap();
        bridge.shutdown(&dir);
        let left = record(&dir);
        assert_eq!(left.pid, 0);
    }
}
