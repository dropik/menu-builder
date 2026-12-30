"""Opens the pages of the Mac version in WebKitGTK 2.20, the Linux relative of the Safari 11.1 in macOS 10.13, and checks that they
fit the window and scroll. Runs in a container: see .github/workflows/old-view.yml. The app's answers come from old-view.json."""
import gi, json, os, sys, threading
gi.require_version('Gtk', '3.0'); gi.require_version('WebKit2', '4.0')
from gi.repository import GLib, Gtk, WebKit2
from http.server import HTTPServer, SimpleHTTPRequestHandler

here, out = os.path.dirname(os.path.abspath(__file__)), sys.argv[1]
os.makedirs(out, exist_ok=True); os.chdir(os.path.join(here, '..', 'out'))
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
Quiet.extensions_map = dict(SimpleHTTPRequestHandler.extensions_map, **{'.js': 'text/javascript'})
server = HTTPServer(('127.0.0.1', 0), Quiet); threading.Thread(target=server.serve_forever, daemon=True).start()

STAND_IN = '''
(function () {
  var data = %s, failed = window.failed = []
  addEventListener('error', function (e) { failed.push(e.message) }); addEventListener('unhandledrejection', function (e) { failed.push(String(e.reason)) })
  // Enough past days for a long list
  var one = data.history[0]; for (var i = 1; i < 60; i++) data.history.push(Object.assign({}, one, { id: 1000 + i, date: '2026-' + (i %% 2 ? '10' : '11') + '-' + ('0' + (1 + i %% 30)).slice(-2) }))
  var answers = {
    bootstrap: function () { return data.bootstrap }, history: function () { return data.history }, last_served: function () { return data.last_served },
    menus_on: function (a) { return data.menus_on[window.day || '2026-12-28'].map(function (m) { return Object.assign({}, m, { date: a.date }) }) },
    menu_type: function (a) { return data.menu_type[a.id] }, data_folder: function () { return '/data' }, printers: function () { return [] },
    check_update: function () { return '9.9.9' }, 'plugin:app|version': function () { return '1.0.0' },
    template_data: function (a) { return Uint8Array.from(atob(data.template_data[a.id]), function (c) { return c.charCodeAt(0) }).buffer }
  }
  window.__TAURI_INTERNALS__ = { transformCallback: function () { return 1 }, unregisterCallback: function () {}, metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } }, plugins: {},
    invoke: function (c, a) { return new Promise(function (r) { r(answers[c] ? answers[c](a) : null) }) } }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: function () {} }
  var q = window.q = function (s) { var e = document.querySelector(s); if (!e) throw Error('missing: ' + s); return e }
  window.byText = function (s, t) { var e = [].filter.call(document.querySelectorAll(s), function (e) { return e.textContent.indexOf(t) >= 0 })[0]; if (!e) throw Error('missing: ' + t); return e }
  window.press = function (e) { ['mousedown', 'mouseup', 'click'].forEach(function (t) { e.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true })) }) }
  // Scrolls an area to its end and tells whether its last part can then be seen
  window.scrolls = function (area, last) {
    var a = q(area), l = typeof last === 'string' ? q(last) : last
    a.scrollTop = 0
    var hidden = l.getBoundingClientRect().bottom > innerHeight + 1
    a.scrollTop = 1e6
    var r = a.getBoundingClientRect(), b = l.getBoundingClientRect().bottom
    if (r.bottom > innerHeight + 1) return area + ' reaches ' + Math.round(r.bottom) + ' in a window of ' + innerHeight
    if (hidden && !a.scrollTop) return area + ' does not scroll'
    if (b > r.bottom + 1) return 'the end of ' + area + ' stays hidden at ' + Math.round(b) + ', the area ends at ' + Math.round(r.bottom)
    return hidden ? 'scrolled' : 'fits'
  }
})()''' % open(os.path.join(here, 'old-view.json'), encoding='utf8').read()

LAST = "[].slice.call(document.querySelectorAll('main .page *')).filter(function (e) { return e.offsetHeight }).pop()"
SIZES = [(1360, 860), (980, 612), (820, 480)]   # the last one: on a small screen, macOS may make the window smaller than it should be
STEPS = [   # name, what to do, what to check after a moment
    ('menu, left side', '', "scrolls('.compose-pane', '.compose-foot')"),
    ('menu, preview', '', "scrolls('.preview', '.sheet')"),
    ('list of dishes to pick', "q('.compose-pane').scrollTop = 0; press(q('.slot-main'))", "scrolls('.picker-list', '.picker-list > :last-child') === 'scrolled' ? 'scrolled' : (q('.picker-list').scrollTop ? 'scrolled' : 'the list does not scroll')"),
    ('history', "press(document.body); press(byText('nav button', 'Storico'))", "scrolls('main', %s)" % LAST),
    ('dishes', "press(byText('nav button', 'Piatti'))", "scrolls('main', %s)" % LAST),
    ('heading of the dishes stays', '', "Math.abs(q('.page-head').getBoundingClientRect().top - q('main').getBoundingClientRect().top) < 2 ? 'stays' : 'moves away'"),
    ('settings', "press(byText('nav button', 'Impostazioni'))", "scrolls('main', %s)" % LAST),
    ('offer of a new version', '', "(function (r) { return r.right <= innerWidth && r.bottom <= q('main').getBoundingClientRect().top ? 'fits' : 'ends at ' + r.right + ', ' + r.bottom })(q('.newer').getBoundingClientRect())"),
    ('small dialog is sharp and in the middle', "press(byText('button', 'Inserisci chiave'))", "(function (d) { var r = d.getBoundingClientRect(), t = getComputedStyle(d).transform; return t === 'none' && r.height < 300 && Math.abs(r.left + r.right - innerWidth) <= 1 && Math.abs(r.top + r.bottom - innerHeight) <= 1 ? 'fits' : [t, r.left, r.top, r.width, r.height].join(' ') })(q('.dialog'))"),
    ('large dialog', "press(byText('.dialog button', 'Annulla')); q('main').scrollTop = 0; press(byText('button', 'Nuovo tipo di menu'))", "scrolls('.dialog', '.dialog-foot')"),
]
GOOD = ('scrolled', 'fits', 'stays')
jobs = [(size, step) for size in SIZES for step in [('', '', '')] + STEPS]
failed, seen, state = [], {}, {'n': -1}

manager = WebKit2.UserContentManager()
manager.add_script(WebKit2.UserScript.new(STAND_IN, WebKit2.UserContentInjectedFrames.ALL_FRAMES, WebKit2.UserScriptInjectionTime.START, None, None))
view = WebKit2.WebView.new_with_user_content_manager(manager)
view.get_settings().set_enable_write_console_messages_to_stdout(True)
window = Gtk.OffscreenWindow(); window.add(view)
print('WebKitGTK %d.%d.%d' % (WebKit2.get_major_version(), WebKit2.get_minor_version(), WebKit2.get_micro_version()), flush=True)

def next_job():
    state['n'] += 1
    if state['n'] >= len(jobs): return Gtk.main_quit()
    (w, h), (name, act, _) = jobs[state['n']]
    if not name:
        window.set_default_size(w, h); view.set_size_request(w, h); window.show_all()
        view.load_uri('http://127.0.0.1:%d/index.html' % server.server_port); GLib.timeout_add(5000, next_job); return False
    view.run_javascript('try { %s } catch (e) { failed.push(e.message) }' % act, None, None); GLib.timeout_add(900, check); return False
def check():
    (w, h), (_, _, test) = jobs[state['n']]
    view.run_javascript("(function () { var r; try { r = %s } catch (e) { r = e.message } document.title = 'R' + JSON.stringify([%d, innerWidth, innerHeight, r, failed.splice(0)]) })()" % (test, state['n']), None, None)
    return False
def answered(*_):
    t = view.get_title() or ''
    if not t.startswith('R'): return
    n, iw, ih, r, errors = json.loads(t[1:])
    if n in seen: return
    seen[n] = r; (w, h), (name, _, _) = jobs[n]
    ok = r in GOOD and not errors and (iw, ih) == (w, h)
    if not ok: failed.append(name)
    print('%s  %dx%d  %s: %s %s' % ('ok  ' if ok else 'FAIL', iw, ih, name, r, errors or ''), flush=True)
    GLib.timeout_add(300, picture, n)
def picture(n):
    def done(v, result):
        try: v.get_snapshot_finish(result).write_to_png('%s/%02d.png' % (out, n))
        except Exception as e: print('no picture:', e)
        next_job()
    view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, done); return False
view.connect('notify::title', answered)
GLib.idle_add(next_job); GLib.timeout_add_seconds(150, Gtk.main_quit); Gtk.main()
if len(seen) != len(SIZES) * len(STEPS): print('FAIL  only %d checks ran' % len(seen)); sys.exit(1)
sys.exit(1 if failed else 0)
