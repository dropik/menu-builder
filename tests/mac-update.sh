# Lets the finished Mac app update itself: bash tests/mac-update.sh <app> <folder for the pictures>
# A server on this machine offers a copy of the app as version 9.9.9, signed like a release (TAURI_SIGNING_PRIVATE_KEY).
set -u
# pwd -P: the updater refuses an app that is reached through a link, as /var is
out=$2 failed=0 work=$(cd "$(mktemp -d)" && pwd -P) data="$HOME/Library/Application Support/Menu Builder"
check() { if [ "$2" = "$3" ]; then echo "ok    $1"; else echo "FAIL  $1: $2 instead of $3"; failed=1; fi; }
. tests/mac-window.sh
mkdir "$work/installed" "$work/new" "$work/www"; app="$work/installed/Menu Builder.app"
copies() { ls "$data" | grep -c '^before-update.*menubackup$'; }
version() { plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist"; }
cp -R "$1" "$app"; before=$(version)
cp -R "$1" "$work/new/"; plutil -replace CFBundleShortVersionString -string 9.9.9 "$work/new/Menu Builder.app/Contents/Info.plist"; codesign -f -s - "$work/new/Menu Builder.app"
tar czf "$work/good.tar.gz" -C "$work/new" 'Menu Builder.app'
npx tauri signer sign --app-version 9.9.9 "$work/good.tar.gz" > /dev/null || exit 1
(cat "$work/good.tar.gz"; echo changed) > "$work/changed.tar.gz"
printf '{ "version": "9.9.9", "platforms": { "darwin-x86_64": { "url": "https://localhost:8443/app.tar.gz", "signature": "%s" } } }' "$(cat "$work/good.tar.gz.sig")" > "$work/www/latest.json"

# Its certificate comes from an authority that only the tests know
cd "$work" || exit 1
{ openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 2 -subj /CN=tests
  openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj /CN=localhost
  echo 'subjectAltName=DNS:localhost' > names; openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 2 -extfile names -out server.pem; } 2> openssl.txt || cat openssl.txt
(cd www && exec python3 -c '
import http.server, ssl
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain("../server.pem", "../server.key")
s = http.server.ThreadingHTTPServer(("localhost", 8443), http.server.SimpleHTTPRequestHandler); s.socket = c.wrap_socket(s.socket, server_side=True); s.serve_forever()') 2> server.txt & server=$!
# Its start can take half a minute
for _ in $(seq 60); do curl -sk --max-time 5 https://localhost:8443/latest.json > answer.txt && break; sleep 1; done
check 'the server of the test answers' "$(cmp answer.txt www/latest.json && echo yes)" yes
export MENU_BUILDER_UPDATES=https://localhost:8443/latest.json MENU_BUILDER_UPDATES_CA=$work/ca.pem
check 'the new version is found' "$("$app/Contents/MacOS/Menu Builder" --check-update 2>&1)" 'newer version: 9.9.9'

update() { from_right 113 54; sleep 2; screencapture -x "$out/update-$1.png"; from_middle 148 49; "${@:2}"; screencapture -x "$out/update-$1-after.png"; }
# Until the old one has ended and the new one runs
restarted() { for _ in $(seq 60); do sleep 1; kill -0 $pid 2> /dev/null || ! pgrep -f "$app/Contents/MacOS/Menu Builder" > /dev/null || break; done; sleep 10; }
rm -f "$data"/before-update* "$data"/*precedente*; echo old > "installed/Menu Builder 1.4.0 (versione precedente).zip"   # as 1.4.0 left it
"$app/Contents/MacOS/Menu Builder" 2> "$out/update.txt" & pid=$!
window $pid; sleep 14
check 'an old version left next to the app moves' "$(ls installed; cat "$data/Menu Builder 1.4.0 (versione precedente).zip")" "$(printf 'Menu Builder.app\nold')"
cp changed.tar.gz www/app.tar.gz; update changed sleep 4
check 'a changed package was fetched' "$(grep -c 'GET /app.tar.gz' server.txt)" 1; check 'and refused' "$(version)" "$before"; kill -0 $pid 2> /dev/null; check 'and the app goes on' $? 0; check 'with nothing to copy' "$(copies)" 0
cp good.tar.gz www/app.tar.gz; update good restarted
check 'the update is installed' "$(version)" 9.9.9; codesign --verify --deep --strict "$app"; check 'its signature' $? 0
kill -0 $pid 2> /dev/null; check 'the old one has ended' $? 1
check 'the new one runs' "$(pgrep -f "$app/Contents/MacOS/Menu Builder" | wc -l | tr -d ' ')" 1
check 'the previous version is kept' "$(ls installed; ls "$data" | grep precedente)" "$(printf 'Menu Builder.app\nMenu Builder %s (versione precedente).zip' "$before")"
ditto -x -k "$data/Menu Builder $before (versione precedente).zip" old; codesign --verify --deep --strict 'old/Menu Builder.app'; check 'and can be used' $? 0
check 'the data was copied before' "$(copies)" 1
pkill -f "$app/Contents/MacOS/Menu Builder"; kill $server; cat "$out/update.txt" server.txt
exit $failed
