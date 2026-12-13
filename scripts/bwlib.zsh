# A source stamp is the content of every file that can change a build.
# A payload key names one assembled app: the binary, the icon, and the plist.
# Each key has its own bundle directory, written once, so a running executable is never replaced.

function bw_sha256 {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  else
    shasum -a 256 | awk '{print $1}'
  fi
}

function bw_file_hash {
  bw_sha256 < "$1"
}

function bw_present_files {
  local root=$1
  shift
  local name
  for name in "$@"; do
    if [[ -f "$root/$name" ]]; then
      print -r -- "$name"
    fi
  done
}

function bw_files_under {
  local root=$1
  local dir=$2
  shift 2
  local abs
  find "$root/$dir" "$@" -type f ! -name '.DS_Store' | LC_ALL=C sort | while IFS= read -r abs; do
    print -r -- "${abs#$root/}"
  done
}

function bw_frontend_files {
  local root=$1
  bw_present_files "$root" package.json package-lock.json tsconfig.json vite.config.ts index.html
  if [[ -d "$root/src" ]]; then
    bw_files_under "$root" src
  fi
  if [[ -d "$root/scripts" ]]; then
    bw_files_under "$root" scripts -name '*.ts'
  fi
}

function bw_native_files {
  local root=$1
  bw_present_files "$root" \
    usage.txt \
    src-tauri/Cargo.toml \
    src-tauri/Cargo.lock \
    src-tauri/build.rs \
    src-tauri/tauri.conf.json
  local dir
  for dir in src capabilities permissions; do
    if [[ -d "$root/src-tauri/$dir" ]]; then
      bw_files_under "$root" "src-tauri/$dir"
    fi
  done
}

function bw_tool_id {
  local cmd=$1
  local missing=$2
  local version
  version=$("$cmd" --version 2>/dev/null) || version=$missing
  print -r -- "$version"
}

function bw_cargo_features {
  print -r -- custom-protocol
}

function bw_frontend_trailer {
  print -r -- "node=$(bw_tool_id node node-missing) node_env=${NODE_ENV-}"
}

function bw_native_trailer {
  print -r -- "rustc=$(bw_tool_id rustc rustc-missing) features=$(bw_cargo_features) rustflags=${RUSTFLAGS-}"
}

function bw_digest {
  local root=$1
  local trailer=$2
  shift 2
  local tmp rel
  tmp=$(mktemp)
  for rel in "$@"; do
    printf '%s\0' "$rel" >> "$tmp" || return $?
    cat -- "$root/$rel" >> "$tmp" || return $?
    printf '\0' >> "$tmp" || return $?
  done
  printf '%s\0' "$trailer" >> "$tmp"
  bw_sha256 < "$tmp"
  rm -f "$tmp"
}

function bw_digest_of {
  local root=$1
  local trailer=$2
  local output=$3
  local -a files
  files=()
  if [[ -n "$output" ]]; then
    files=("${(@f)output}")
  fi
  bw_digest "$root" "$trailer" "${files[@]}"
}

function bw_frontend_stamp {
  bw_digest_of "$1" "$(bw_frontend_trailer)" "$(bw_frontend_files "$1")"
}

function bw_native_stamp {
  bw_digest_of "$1" "$(bw_native_trailer)" "$(bw_native_files "$1")"
}

# dist_ready and binary_exists are yes or no.
# An empty recorded stamp means this tree has not been built.
function bw_plan {
  local fe=$1
  local nat=$2
  local rec_fe=$3
  local rec_nat=$4
  local dist_ready=$5
  local binary_exists=$6
  local frontend=no
  local native=no
  if [[ -z "$rec_fe" || -z "$rec_nat" || "$fe" != "$rec_fe" ]]; then
    frontend=yes
    native=yes
  elif [[ "$nat" != "$rec_nat" || "$binary_exists" == no ]]; then
    native=yes
    if [[ "$dist_ready" == no ]]; then
      frontend=yes
    fi
  fi
  print -r -- "frontend=$frontend native=$native"
}

function bw_plan_field {
  local plan=$1
  local side=$2
  local part
  for part in ${(z)plan}; do
    if [[ "$part" == ${side}=* ]]; then
      print -r -- "${part#*=}"
      return
    fi
  done
}

function bw_plist {
  cat <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>English</string>
  <key>CFBundleDisplayName</key>
  <string>Bookwriter</string>
  <key>CFBundleExecutable</key>
  <string>bookwriter</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>com.bookwriter.app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Bookwriter</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>0.1.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>10.13</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF
}

function bw_plist_hash {
  bw_plist | bw_sha256
}

function bw_payload_key {
  local bin=$1
  local icon=$2
  local tmp
  tmp=$(mktemp)
  printf 'bin\0' >> "$tmp"
  cat -- "$bin" >> "$tmp"
  printf '\0icon\0' >> "$tmp"
  cat -- "$icon" >> "$tmp"
  printf '\0plist\0' >> "$tmp"
  bw_plist >> "$tmp"
  bw_sha256 < "$tmp"
  rm -f "$tmp"
}

function bw_bundle_app {
  print -r -- "$1/$2/Bookwriter.app"
}

function bw_bundle_exe {
  print -r -- "$1/Contents/MacOS/bookwriter"
}

function bw_stamp_get {
  local file=$1
  local field=$2
  [[ -f "$file" ]] || return 0
  local line
  while IFS= read -r line; do
    if [[ "$line" == ${field}\ * ]]; then
      print -r -- "${line#* }"
    fi
  done < "$file"
}

function bw_stamp_write {
  local file=$1
  local fe=$2
  local nat=$3
  local icon=$4
  local plist=$5
  local payload=$6
  local dir tmp
  dir=${file:h}
  mkdir -p -- "$dir"
  tmp=$(mktemp "$dir/.bw-stamp.XXXXXX")
  {
    print -r -- "frontend $fe"
    print -r -- "native $nat"
    print -r -- "icon $icon"
    print -r -- "plist $plist"
    print -r -- "payload $payload"
  } > "$tmp"
  mv -f -- "$tmp" "$file"
}

function install_app {
  local bin=$1
  local app=$2
  local icon=$3
  mkdir -p -- "$app/Contents/MacOS" "$app/Contents/Resources" || return $?
  cp -f -- "$icon" "$app/Contents/Resources/icon.icns" || return $?
  cp -f -- "$bin" "$app/Contents/MacOS/bookwriter" || return $?
  bw_plist > "$app/Contents/Info.plist" || return $?
  plutil -lint "$app/Contents/Info.plist" >/dev/null || return $?
}

# Returns 0 when this process holds the lock, 1 when $ready is already executable, 2 on timeout.
# $3 is how many tenths of a second to wait. The default is 30 seconds.
function bw_lock_acquire {
  local lock=$1
  local ready=$2
  local limit=${3:-300}
  local waited=0
  local holder
  while true; do
    if mkdir -- "$lock" 2>/dev/null; then
      print -r -- $$ > "$lock/pid"
      if [[ "$(cat "$lock/pid" 2>/dev/null || true)" == $$ ]]; then
        return 0
      fi
      continue
    fi
    if [[ -x "$ready" ]]; then
      return 1
    fi
    if bw_lock_abandoned "$lock"; then
      continue
    fi
    sleep 0.1
    waited=$((waited + 1))
    if [[ "$waited" -gt "$limit" ]]; then
      return 2
    fi
  done
}

function bw_lock_abandoned {
  local lock=$1
  local holder
  if [[ ! -s "$lock/pid" ]]; then
    sleep 0.2
    [[ -s "$lock/pid" ]] && return 1
  else
    holder=$(cat "$lock/pid" 2>/dev/null || true)
    if [[ -z "${holder:-}" ]] || kill -0 "$holder" 2>/dev/null; then
      return 1
    fi
  fi
  if mv -- "$lock" "$lock.stale.$$" 2>/dev/null; then
    rm -rf -- "$lock.stale.$$"
  fi
  return 0
}

function bw_install_fresh {
  local bin=$1
  local icon=$2
  local app=$3
  local apps=$4
  local stage
  if [[ -x "$(bw_bundle_exe "$app")" ]]; then
    return 0
  fi
  stage=$(mktemp -d "$apps/.stage.XXXXXX") || return $?
  install_app "$bin" "$stage/Bookwriter.app" "$icon" || { rm -rf -- "$stage"; return $?; }
  if [[ -x "$(bw_bundle_exe "$app")" ]]; then
    rm -rf -- "$stage"
    return 0
  fi
  rm -rf -- "$app"
  mkdir -p -- "${app:h}" || return $?
  mv -- "$stage/Bookwriter.app" "$app" || return $?
  rm -rf -- "$stage"
}

function bw_publish_bundle {
  local bin=$1
  local icon=$2
  local apps=$3
  local key=$4
  local app exe got
  app=$(bw_bundle_app "$apps" "$key")
  exe=$(bw_bundle_exe "$app")
  if [[ -x "$exe" ]]; then
    return 0
  fi
  mkdir -p -- "$apps"
  got=0
  bw_lock_acquire "$apps/$key.lock" "$exe" || got=$?
  if [[ "$got" -eq 1 ]]; then
    return 0
  fi
  if [[ "$got" -ne 0 ]]; then
    print -u2 "bw: timed out waiting for the app bundle"
    return 1
  fi
  if [[ ! -x "$exe" ]]; then
    bw_install_fresh "$bin" "$icon" "$app" "$apps" || {
      rm -rf -- "$apps/$key.lock"
      return 1
    }
  fi
  rm -rf -- "$apps/$key.lock"
}

function bw_run_frontend_build {
  local root=$1
  (cd -- "$root" && npm run build)
}

function bw_run_native_build {
  local root=$1
  local target=$2
  CARGO_TARGET_DIR="$target" cargo build --manifest-path "$root/src-tauri/Cargo.toml" --features "$(bw_cargo_features)"
}

function bw_note_exe {
  local target=$1
  local exe=$2
  print -r -- "$exe" > "$target/debug/.bw-exe"
}

# Prints the bundle executable when the recorded payload is already installed.
function bw_current_exe {
  local apps=$1
  local stampfile=$2
  local fe=$3
  local nat=$4
  local icon_hash=$5
  local plist_hash=$6
  local rec_fe rec_nat rec_icon rec_plist rec_payload ready
  rec_fe=$(bw_stamp_get "$stampfile" frontend)
  rec_nat=$(bw_stamp_get "$stampfile" native)
  rec_icon=$(bw_stamp_get "$stampfile" icon)
  rec_plist=$(bw_stamp_get "$stampfile" plist)
  rec_payload=$(bw_stamp_get "$stampfile" payload)
  if [[ "$fe" == "$rec_fe" && "$nat" == "$rec_nat" && "$icon_hash" == "$rec_icon" && "$plist_hash" == "$rec_plist" && -n "$rec_payload" ]]; then
    ready=$(bw_bundle_exe "$(bw_bundle_app "$apps" "$rec_payload")")
    if [[ -x "$ready" ]]; then
      print -r -- "$ready"
    fi
  fi
}

function bw_finish_install {
  local root=$1
  local target=$2
  local stampfile=$3
  local apps=$4
  local icon=$5
  local fe=$6
  local nat=$7
  local icon_hash=$8
  local plist_hash=$9
  local ready rec_fe rec_nat dist_ready binary_exists plan frontend native bin key
  ready=$(bw_current_exe "$apps" "$stampfile" "$fe" "$nat" "$icon_hash" "$plist_hash")
  if [[ -n "$ready" ]]; then
    bw_note_exe "$target" "$ready"
    return 0
  fi
  rec_fe=$(bw_stamp_get "$stampfile" frontend)
  rec_nat=$(bw_stamp_get "$stampfile" native)
  dist_ready=no
  binary_exists=no
  [[ -f "$root/dist/index.html" ]] && dist_ready=yes
  [[ -x "$target/debug/bookwriter" ]] && binary_exists=yes
  plan=$(bw_plan "$fe" "$nat" "$rec_fe" "$rec_nat" "$dist_ready" "$binary_exists")
  frontend=$(bw_plan_field "$plan" frontend)
  native=$(bw_plan_field "$plan" native)
  if [[ "$frontend" == yes ]]; then
    bw_run_frontend_build "$root" || return $?
  fi
  if [[ "$native" == yes ]]; then
    bw_run_native_build "$root" "$target" || return $?
  fi
  bin="$target/debug/bookwriter"
  key=$(bw_payload_key "$bin" "$icon") || return $?
  mkdir -p -- "$apps"
  bw_publish_bundle "$bin" "$icon" "$apps" "$key" || return $?
  bw_stamp_write "$stampfile" "$fe" "$nat" "$icon_hash" "$plist_hash" "$key" || return $?
  bw_note_exe "$target" "$(bw_bundle_exe "$(bw_bundle_app "$apps" "$key")")"
}

function bw_prepare {
  local root=$1
  local target="$root/src-tauri/target-bw"
  local stampfile="$target/debug/.bw-stamp"
  local icon="$root/src-tauri/icons/icon.icns"
  local apps="$target/debug/apps"
  local fe nat icon_hash plist_hash ready lock got
  mkdir -p -- "$target/debug"
  # zsh turns off errexit inside $(...), so each step has to return on its own.
  fe=$(bw_frontend_stamp "$root") || return $?
  nat=$(bw_native_stamp "$root") || return $?
  icon_hash=$(bw_file_hash "$icon") || return $?
  plist_hash=$(bw_plist_hash) || return $?
  ready=$(bw_current_exe "$apps" "$stampfile" "$fe" "$nat" "$icon_hash" "$plist_hash")
  if [[ -n "$ready" ]]; then
    bw_note_exe "$target" "$ready"
    return 0
  fi
  # One writer for dist/ and the cargo output. A debug build can take minutes.
  lock="$target/debug/.bw-build.lock"
  got=0
  bw_lock_acquire "$lock" "$target/debug/.bw-no-exe" 6000 || got=$?
  if [[ "$got" -ne 0 ]]; then
    print -u2 "bw: timed out waiting to build"
    return 1
  fi
  got=0
  bw_finish_install "$root" "$target" "$stampfile" "$apps" "$icon" "$fe" "$nat" "$icon_hash" "$plist_hash" || got=$?
  rm -rf -- "$lock"
  return $got
}
