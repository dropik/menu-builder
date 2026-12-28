# For mac.sh and mac-update.sh: finds the app's window and clicks into it, wherever this Mac has put it and however slowly it starts
key() { osascript -e "tell application \"System Events\" to $1" || failed=1; }
window() {   # of the process $1, brought to the front
  frame=; for _ in $(seq 60); do
    frame=$(osascript -e "tell application \"System Events\" to get {position, size} of window 1 of (first process whose unix id is $1)" 2> /dev/null | tr -d ,) && [ -n "$frame" ] && break; sleep 0.5
  done
  if [ -z "$frame" ]; then echo 'FAIL  no window has opened'; failed=1; frame='280 60 1360 900'; fi
  read -r left top width height <<< "$frame"; echo "      window at $left, $top, size $width x $height"
  key "set frontmost of (first process whose unix id is $1) to true"
}
from_right() { key "click at {$((left + width - $1)), $((top + $2))}"; }              # from the upper right corner
from_middle() { key "click at {$((left + width / 2 + $1)), $((top + 14 + height / 2 + $2))}"; }   # from the middle of the page, below the title bar
