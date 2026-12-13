#!/bin/zsh
# Behavior of the bw launch decision: when to build, and when to copy a bundle.
set -euo pipefail

ROOT=${${(%):-%x}:A:h:h}
source $ROOT/scripts/bwlib.zsh

fails=0

function note {
  print -r -- "ok $1"
}

function fail {
  print -u2 "FAIL $1"
  shift
  local line
  for line in "$@"; do
    print -u2 "  $line"
  done
  fails=$((fails + 1))
}

function check_eq {
  local name=$1 got=$2 want=$3
  if [[ "$got" == "$want" ]]; then
    note $name
  else
    fail $name "got:  $got" "want: $want"
  fi
}

function check_status {
  local name=$1 got=$2 want=$3
  if [[ $got -eq $want ]]; then
    note $name
  else
    fail $name "status $got, want $want"
  fi
}

# --- build plan ---

check_eq "no record builds both" \
  "$(bw_plan aaa bbb '' '' yes yes)" \
  "frontend=yes native=yes"

check_eq "matching sources and a binary build nothing" \
  "$(bw_plan aaa bbb aaa bbb yes yes)" \
  "frontend=no native=no"

check_eq "matching sources still build nothing when dist is gone" \
  "$(bw_plan aaa bbb aaa bbb no yes)" \
  "frontend=no native=no"

check_eq "a missing binary with dist builds native only" \
  "$(bw_plan aaa bbb aaa bbb yes no)" \
  "frontend=no native=yes"

check_eq "a missing binary and missing dist build both" \
  "$(bw_plan aaa bbb aaa bbb no no)" \
  "frontend=yes native=yes"

check_eq "a frontend change builds both" \
  "$(bw_plan aaa bbb old bbb yes yes)" \
  "frontend=yes native=yes"

check_eq "a native change with dist builds native only" \
  "$(bw_plan aaa bbb aaa old yes yes)" \
  "frontend=no native=yes"

check_eq "a native change without dist builds both" \
  "$(bw_plan aaa bbb aaa old no yes)" \
  "frontend=yes native=yes"

check_eq "a blank native record builds both" \
  "$(bw_plan aaa bbb aaa '' yes yes)" \
  "frontend=yes native=yes"

# --- source stamps ---

function fixture {
  local root=$1
  mkdir -p $root/src $root/scripts \
    $root/src-tauri/src $root/src-tauri/capabilities \
    $root/src-tauri/permissions $root/src-tauri/icons
  print 'pkg' > $root/package.json
  print 'lock' > $root/package-lock.json
  print 'ts' > $root/tsconfig.json
  print 'vite' > $root/vite.config.ts
  print 'html' > $root/index.html
  print 'app' > $root/src/main.ts
  print 'spec' > $root/scripts/write-spec-book.ts
  print 'usage' > $root/usage.txt
  print 'cargo' > $root/src-tauri/Cargo.toml
  print 'lock' > $root/src-tauri/Cargo.lock
  print 'build' > $root/src-tauri/build.rs
  print 'conf' > $root/src-tauri/tauri.conf.json
  print 'lib' > $root/src-tauri/src/lib.rs
  print 'cap' > $root/src-tauri/capabilities/default.json
  print 'perm' > $root/src-tauri/permissions/book.toml
  print 'icon' > $root/src-tauri/icons/icon.icns
  print 'readme' > $root/README.md
}

work=$(mktemp -d)
fixture $work

fe1=$(bw_frontend_stamp $work)
fe2=$(bw_frontend_stamp $work)
nat1=$(bw_native_stamp $work)
nat2=$(bw_native_stamp $work)
check_eq "frontend stamp is stable" $fe1 $fe2
check_eq "native stamp is stable" $nat1 $nat2
[[ $fe1 != $nat1 ]] && note "frontend and native stamps differ" || fail "frontend and native stamps differ" "both $fe1"

print 'edited' > $work/src/main.ts
fe_edit=$(bw_frontend_stamp $work)
nat_edit=$(bw_native_stamp $work)
[[ $fe_edit != $fe1 ]] && note "editing a frontend file changes the frontend stamp" || fail "editing a frontend file changes the frontend stamp"
check_eq "editing a frontend file leaves the native stamp" $nat_edit $nat1

print 'lib2' > $work/src-tauri/src/lib.rs
nat_rust=$(bw_native_stamp $work)
fe_rust=$(bw_frontend_stamp $work)
[[ $nat_rust != $nat1 ]] && note "editing Rust changes the native stamp" || fail "editing Rust changes the native stamp"
check_eq "editing Rust leaves the frontend stamp" $fe_rust $fe_edit

print 'usage2' > $work/usage.txt
nat_usage=$(bw_native_stamp $work)
[[ $nat_usage != $nat_rust ]] && note "editing usage.txt changes the native stamp" || fail "editing usage.txt changes the native stamp"

print 'readme2' > $work/README.md
check_eq "README is not a frontend input" "$(bw_frontend_stamp $work)" $fe_rust
check_eq "README is not a native input" "$(bw_native_stamp $work)" $nat_usage

print 'tool' > $work/scripts/write-spec-book.ts
fe_ts=$(bw_frontend_stamp $work)
[[ $fe_ts != $fe_rust ]] && note "a TypeScript file under scripts changes the frontend stamp" || fail "a TypeScript file under scripts changes the frontend stamp"
print 'nope' > $work/scripts/notes.zsh
check_eq "a shell file under scripts is not a frontend input" "$(bw_frontend_stamp $work)" $fe_ts
rm $work/scripts/notes.zsh
check_eq "removing that shell file leaves the frontend stamp" "$(bw_frontend_stamp $work)" $fe_ts

print 'cap2' > $work/src-tauri/capabilities/default.json
[[ $(bw_native_stamp $work) != $nat_usage ]] && note "a capability change is a native input" || fail "a capability change is a native input"

rm $work/src/main.ts
[[ $(bw_frontend_stamp $work) != $fe_ts ]] && note "deleting a frontend file changes the frontend stamp" || fail "deleting a frontend file changes the frontend stamp"

# Real tree: the lists have to name the files that actually feed the build.
real_fe=$(bw_frontend_files $ROOT)
real_nat=$(bw_native_files $ROOT)
function listed {
  local name=$1 hay=$2 needle=$3
  if print -r -- "$hay" | grep -Fxq -- "$needle"; then
    note $name
  else
    fail $name "missing $needle"
  fi
}
function absent {
  local name=$1 hay=$2 needle=$3
  if print -r -- "$hay" | grep -Fxq -- "$needle"; then
    fail $name "should not list $needle"
  else
    note $name
  fi
}
listed "frontend lists package.json" "$real_fe" package.json
listed "frontend lists the lockfile" "$real_fe" package-lock.json
listed "frontend lists tsconfig.json" "$real_fe" tsconfig.json
listed "frontend lists vite.config.ts" "$real_fe" vite.config.ts
listed "frontend lists index.html" "$real_fe" index.html
listed "frontend lists the window" "$real_fe" src/main/main.ts
listed "frontend lists the spec-book script" "$real_fe" scripts/write-spec-book.ts
listed "native lists usage.txt" "$real_nat" usage.txt
listed "native lists Cargo.toml" "$real_nat" src-tauri/Cargo.toml
listed "native lists Cargo.lock" "$real_nat" src-tauri/Cargo.lock
listed "native lists build.rs" "$real_nat" src-tauri/build.rs
listed "native lists tauri.conf.json" "$real_nat" src-tauri/tauri.conf.json
listed "native lists lib.rs" "$real_nat" src-tauri/src/lib.rs
listed "native lists capabilities" "$real_nat" src-tauri/capabilities/default.json
listed "native lists permissions" "$real_nat" src-tauri/permissions/book.toml
absent "README is not hashed as an input" "$real_fe" README.md
absent "README is not a native input" "$real_nat" README.md
absent "the icon is not a cargo input" "$real_nat" src-tauri/icons/icon.icns
absent "the launcher library is not a frontend input" "$real_fe" scripts/bwlib.zsh
check_eq "the real frontend stamp is stable" "$(bw_frontend_stamp $ROOT)" "$(bw_frontend_stamp $ROOT)"
check_eq "the real native stamp is stable" "$(bw_native_stamp $ROOT)" "$(bw_native_stamp $ROOT)"

# --- payload and bundle ---

bin_a=$work/bin-a
bin_b=$work/bin-b
icon_a=$work/icon-a
icon_b=$work/icon-b
print -n 'binary-a' > $bin_a
print -n 'binary-b' > $bin_b
print -n 'icon-a' > $icon_a
print -n 'icon-b' > $icon_b
key_a=$(bw_payload_key $bin_a $icon_a)
key_a2=$(bw_payload_key $bin_a $icon_a)
key_bin=$(bw_payload_key $bin_b $icon_a)
key_icon=$(bw_payload_key $bin_a $icon_b)
check_eq "payload key is stable" $key_a $key_a2
[[ $key_bin != $key_a ]] && note "a different binary is a different payload" || fail "a different binary is a different payload"
[[ $key_icon != $key_a ]] && note "a different icon is a different payload" || fail "a different icon is a different payload"

functions -c bw_plist bw_plist_saved
function bw_plist { print -r -- 'other-plist'; }
key_plist=$(bw_payload_key $bin_a $icon_a)
[[ $key_plist != $key_a ]] && note "a different plist is a different payload" || fail "a different plist is a different payload"
functions -c bw_plist_saved bw_plist
unfunction bw_plist_saved

app_a=$(bw_bundle_app $work/apps $key_a)
app_b=$(bw_bundle_app $work/apps $key_bin)
[[ $app_a != $app_b ]] && note "two payloads do not share a bundle directory" || fail "two payloads do not share a bundle directory"
check_eq "the executable lives inside the bundle" \
  "$(bw_bundle_exe $app_a)" \
  "$app_a/Contents/MacOS/bookwriter"

# --- prepare: build, then reuse, and never clobber an old bundle ---

stub=$(mktemp -d)
print -r -- '#!/bin/sh' > $stub/plutil
print -r -- 'exit 0' >> $stub/plutil
chmod +x $stub/plutil
PATH=$stub:$PATH

book=$(mktemp -d)
fixture $book
log=$book/build.log
: > $log
typeset -g BW_BYTES
BW_BYTES='v1'
function prepared {
  bw_prepare "$1" || return $?
  cat "$1/src-tauri/target-bw/debug/.bw-exe"
}
function bw_run_frontend_build {
  print -r -- frontend >> $log
  mkdir -p $1/dist
  print '<html></html>' > $1/dist/index.html
}
function bw_run_native_build {
  local root=$1 target=$2
  print -r -- native >> $log
  mkdir -p $target/debug
  print -n $BW_BYTES > $target/debug/bookwriter
  chmod +x $target/debug/bookwriter
}

exe1=$(prepared $book)
check_eq "the first launch builds the frontend and the native binary" "$(cat $log)" "frontend
native"
[[ -x $exe1 ]] && note "the first launch installs a bundle executable" || fail "the first launch installs a bundle executable"
sum1=$(cksum $exe1)
icon_sum1=$(cksum ${exe1:h:h}/Resources/icon.icns)
plist_want=$(mktemp)
bw_plist > $plist_want
cmp -s ${exe1:h:h}/Info.plist $plist_want && note "the bundle plist is the launcher plist" || fail "the bundle plist is the launcher plist"

: > $log
exe2=$(prepared $book)
check_eq "a second launch builds nothing" "$(cat $log)" ""
check_eq "a second launch reuses the same executable" $exe1 $exe2
check_eq "a second launch does not rewrite the executable" "$(cksum $exe1)" $sum1

rm -rf $book/dist
: > $log
exe_dist=$(prepared $book)
check_eq "a missing dist does not rebuild when the bundle is current" "$(cat $log)" ""
check_eq "a missing dist still opens the same bundle" $exe_dist $exe1
mkdir -p $book/dist
print '<html></html>' > $book/dist/index.html

rm -f $book/src-tauri/target-bw/debug/bookwriter
: > $log
exe_bin=$(prepared $book)
check_eq "a missing cargo binary does not rebuild when the bundle is current" "$(cat $log)" ""
check_eq "a missing cargo binary still opens the same bundle" $exe_bin $exe1

# Restore the cargo binary the way the last native build left it, then drop the bundle.
mkdir -p $book/src-tauri/target-bw/debug
print -n $BW_BYTES > $book/src-tauri/target-bw/debug/bookwriter
chmod +x $book/src-tauri/target-bw/debug/bookwriter
rm -rf $book/src-tauri/target-bw/debug/apps
: > $log
exe_re=$(prepared $book)
check_eq "a deleted bundle is reinstalled without building" "$(cat $log)" ""
check_eq "the reinstalled executable matches the binary" "$(cat $exe_re)" $BW_BYTES

print 'lib3' > $book/src-tauri/src/lib.rs
BW_BYTES='v2'
: > $log
exe3=$(prepared $book)
check_eq "a Rust edit builds native only" "$(cat $log)" "native"
[[ $exe3 != $exe1 ]] && note "a new binary is installed beside the running one" || fail "a new binary is installed beside the running one"
check_eq "the previous bundle executable is untouched" "$(cksum $exe1)" $sum1
check_eq "the previous bundle icon is untouched" "$(cksum ${exe1:h:h}/Resources/icon.icns)" $icon_sum1
check_eq "the new bundle contains the new binary" "$(cat $exe3)" "v2"

# Same bytes again: cargo may run, but the copy must not.
print 'lib4' > $book/src-tauri/src/lib.rs
sum3=$(cksum $exe3)
: > $log
exe4=$(prepared $book)
check_eq "an edit still builds when the compiler output does not change" "$(cat $log)" "native"
check_eq "identical bytes reuse the bundle" $exe4 $exe3
check_eq "identical bytes do not rewrite the bundle" "$(cksum $exe3)" $sum3

: > $log
exe5=$(prepared $book)
check_eq "the following launch builds nothing" "$(cat $log)" ""
check_eq "the following launch reuses the bundle" $exe5 $exe3

print 'icon2' > $book/src-tauri/icons/icon.icns
: > $log
exe_icon=$(prepared $book)
check_eq "an icon edit does not rebuild" "$(cat $log)" ""
[[ $exe_icon != $exe3 ]] && note "an icon edit installs a new bundle" || fail "an icon edit installs a new bundle"
check_eq "an icon edit leaves the previous executable" "$(cksum $exe3)" $sum3
check_eq "the new bundle carries the new icon" "$(cat ${exe_icon:h:h}/Resources/icon.icns)" "icon2"

# A failed build does not record a stamp, so the next launch tries again.
print 'lib5' > $book/src-tauri/src/lib.rs
function bw_run_native_build { return 1 }
stamp=$book/src-tauri/target-bw/debug/.bw-stamp
stamp_before=$(cksum $stamp)
code=0
bw_prepare $book >/dev/null || code=$?
check_status "a failed native build aborts the launch" $code 1
check_eq "a failed native build does not record a new stamp" "$(cksum $stamp)" $stamp_before

print 'app2' > $book/src/main.ts
function bw_run_frontend_build { return 1 }
code=0
bw_prepare $book >/dev/null || code=$?
check_status "a failed frontend build aborts the launch" $code 1
check_eq "a failed frontend build does not record a new stamp" "$(cksum $stamp)" $stamp_before

# Two installs of one new payload must not tear the bundle.
race=$(mktemp -d)
fixture $race
mkdir -p $race/src-tauri/target-bw/debug $race/src-tauri/target-bw/debug/apps
print -n 'race-binary' > $race/src-tauri/target-bw/debug/bookwriter
chmod +x $race/src-tauri/target-bw/debug/bookwriter
race_key=$(bw_payload_key $race/src-tauri/target-bw/debug/bookwriter $race/src-tauri/icons/icon.icns)
race_log=$race/installs.log
: > $race_log
race_src=$race/publish.zsh
cat > $race_src <<EOF
#!/bin/zsh
set -euo pipefail
source $ROOT/scripts/bwlib.zsh
PATH=$stub:\$PATH
functions -c install_app install_app_real
function install_app {
  print -r -- install >> $race_log
  sleep 0.3
  install_app_real "\$@"
}
bw_publish_bundle $race/src-tauri/target-bw/debug/bookwriter $race/src-tauri/icons/icon.icns $race/src-tauri/target-bw/debug/apps $race_key
EOF
chmod +x $race_src
zsh $race_src &
zsh $race_src &
wait
race_exe=$(bw_bundle_exe $(bw_bundle_app $race/src-tauri/target-bw/debug/apps $race_key))
check_eq "two concurrent installs copy the binary once" "$(wc -l < $race_log | tr -d ' ')" "1"
check_eq "two concurrent installs leave the binary intact" "$(cat $race_exe)" "race-binary"
check_eq "two concurrent installs leave the plist intact" "$(cat ${race_exe:h:h}/Info.plist)" "$(bw_plist)"

# Two launches that both need a build must not run the build twice.
pair=$(mktemp -d)
fixture $pair
pair_log=$pair/build.log
: > $pair_log
pair_src=$pair/prepare.zsh
cat > $pair_src <<EOF
#!/bin/zsh
set -euo pipefail
source $ROOT/scripts/bwlib.zsh
PATH=$stub:\$PATH
function bw_run_frontend_build {
  print -r -- frontend >> $pair_log
  sleep 0.4
  mkdir -p "\$1/dist"
  print '<html></html>' > "\$1/dist/index.html"
}
function bw_run_native_build {
  print -r -- native >> $pair_log
  mkdir -p "\$2/debug"
  print -n 'pair' > "\$2/debug/bookwriter"
  chmod +x "\$2/debug/bookwriter"
}
bw_prepare $pair
EOF
chmod +x $pair_src
zsh $pair_src &
zsh $pair_src &
wait
check_eq "two concurrent launches build the frontend once" "$(grep -c frontend $pair_log)" "1"
check_eq "two concurrent launches build the native binary once" "$(grep -c native $pair_log)" "1"
pair_exe=$(cat $pair/src-tauri/target-bw/debug/.bw-exe)
check_eq "two concurrent launches agree on the executable" "$(cat $pair_exe)" "pair"

# --- argument checks, unchanged ---

help_out=$(mktemp)
$ROOT/bw --help > $help_out
cmp -s $help_out $ROOT/usage.txt && note "bw --help prints the usage" || fail "bw --help prints the usage"
code=0
$ROOT/bw -h > $help_out || code=$?
check_status "bw -h exits 0" $code 0
cmp -s $help_out $ROOT/usage.txt && note "bw -h prints the usage" || fail "bw -h prints the usage"

empty=$(mktemp)
err=$(mktemp)
code=0
$ROOT/bw > $empty 2> $err || code=$?
check_status "bw with no directory exits 64" $code 64
[[ ! -s $empty ]] && note "bw with no directory is quiet on stdout" || fail "bw with no directory is quiet on stdout"
cmp -s $err $ROOT/usage.txt && note "bw with no directory prints the usage on stderr" || fail "bw with no directory prints the usage on stderr"

code=0
$ROOT/bw one two > $empty 2> $err || code=$?
check_status "bw with two arguments exits 64" $code 64
cmp -s $err $ROOT/usage.txt && note "bw with two arguments prints the usage" || fail "bw with two arguments prints the usage"

code=0
$ROOT/bw -- --help > $empty 2> $err || code=$?
check_status "bw -- --help is not a help request" $code 64

code=0
$ROOT/bw $work/no-such-book > $empty 2> $err || code=$?
check_status "bw rejects a missing directory" $code 1
check_eq "bw names the missing directory" "$(cat $err)" "bw: not a directory: $work/no-such-book"

rm -rf $work $stub $book $race $pair $help_out $empty $err $plist_want

if [[ $fails -ne 0 ]]; then
  print -u2 "$fails failed"
  exit 1
fi
print -r -- "all passed"
