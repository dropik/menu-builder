# Tries the finished Mac app: bash tests/mac.sh <program> <folder for the results>
# WebKit cannot be driven from outside, so the app exports and "prints" menus by itself, and is then opened for pictures.
set -u
app=$1 out=$2 failed=0
export MENU_BUILDER_DATA=$out/data OLD_MAC_LIST=$out/old-mac.txt OLD_MAC_LOG=$out/old-mac.log OLD_MAC=$PWD/old-mac.dylib
# As on macOS 10.13 (tests/old-mac.m). perl has to pass the library on by itself: macOS takes it away from its own programs
run() { perl -e 'alarm 60; $ENV{DYLD_INSERT_LIBRARIES} = $ENV{OLD_MAC}; exec @ARGV' "$app" "$@"; }
check() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: $2 instead of $3"; failed=1; fi; }
pages() { python3 -c 'import re, sys; print(len(re.findall(rb"/Type\s*/Page\b", open(sys.argv[1], "rb").read())))' "$1"; }

run --pdf 2026-12-26 "$out/none.pdf"; check 'a day without a menu is refused' $? 1
sqlite3 "$out/data/menu-builder.db" < tests/mac-menus.sql; check 'menus for the test' $? 0
run --pdf 2026-12-26 "$out/menu.pdf" "$out/menu-sheet.pdf"; check 'export and print' $? 0
check 'pages of the PDF' "$(pages "$out/menu.pdf")" 1; check 'sheets of paper' "$(pages "$out/menu-sheet.pdf")" 1
run --pdf 2026-11-28 "$out/long.pdf" "$out/long-sheet.pdf"; check 'a long menu' $? 0
check 'pages of the long PDF' "$(pages "$out/long.pdf")" 2; check 'sheets of the long menu' "$(pages "$out/long-sheet.pdf")" 2

. tests/mac-window.sh
DYLD_INSERT_LIBRARIES=$OLD_MAC "$app" 2> "$out/window.txt" & pid=$!
window $pid; sleep 8; screencapture -x "$out/window.png"
key 'keystroke "p" using command down'; sleep 4; screencapture -x "$out/print.png"
from_middle -115 73; sleep 6; screencapture -x "$out/system-print.png"   # the link to the print window of macOS
key 'key code 53'; sleep 2; key 'key code 53'; sleep 1
from_right 175 105; sleep 1; screencapture -x "$out/word-pdf.png"
from_right 236 210; sleep 5; screencapture -x "$out/save.png"   # Salva come PDF…
key 'key code 53'; sleep 2
key 'click menu item 1 of menu 1 of menu bar item 2 of menu bar 1 of (first process whose unix id is '$pid')'; sleep 2; screencapture -x "$out/about.png"
key 'keystroke "w" using command down'; sleep 1
key 'keystroke "q" using command down'; sleep 4
if kill -0 $pid 2> /dev/null; then check 'closing with Cmd+Q' open closed; kill $pid; else check 'closing with Cmd+Q' closed closed; fi

# As the user starts it: with its usual data folder, and only once
unset MENU_BUILDER_DATA; usual="$HOME/Library/Application Support/Menu Builder/menu-builder.db"
DYLD_INSERT_LIBRARIES=$OLD_MAC "$app" 2>> "$out/window.txt" & pid=$!
window $pid; sleep 6; screencapture -x "$out/usual.png"
check 'usual data folder' "$([ -s "$usual" ] && echo there)" there
run 2>> "$out/window.txt"; check 'a second start only shows the first' $? 0
kill -0 $pid 2> /dev/null; check 'the first is still open' $? 0; kill $pid

# The real address of the updates, through certificates that 10.13 can check. Without a public release, the answer is that there is none
found=$(run --check-update 2>&1); echo "$found" > "$out/check-update.txt"
check 'asking GitHub for updates' "$(grep -cE 'newer version|up to date|ReleaseNotFound' <<< "$found")" 1

cat "$OLD_MAC_LOG"
check 'watched as macOS 10.13' "$(grep -c '^told the app' "$OLD_MAC_LOG" | sed 's/^[1-9].*/yes/')" yes
check 'things that macOS 10.13 does not have' "$(grep -c '^MISSING' "$OLD_MAC_LOG")" 0
exit $failed
