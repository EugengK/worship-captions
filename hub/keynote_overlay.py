"""Captions over a Keynote slideshow (macOS only).

Keynote presents as usual. This program asks Keynote (AppleScript) which slide is up, and draws the
captions in a window of its own over the projector screen: transparent to clicks, above everything.
It takes the place of the worship player's presenter window for the hub: it switches live
translation on and off per slide and sends prepared captions to the congregation's phones.

    python3 keynote_overlay.py --captions slides.json --langs en,th
    python3 keynote_overlay.py --test          # feasibility check: big test band, no hub needed

A menu in the menu bar (자막 …) switches translation, size, position, language and screen.
Keynote and macOS decide whether another window may cover a slideshow: check with --test first.
"""

import argparse
import asyncio
import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
import traceback

from keynote_logic import CaptionFile, Show, parse_slide_line

HUB = "ws://localhost:8765"
LANG_NAMES = {"en": "English", "zh": "中文", "th": "ไทย", "vi": "Tiếng Việt"}
MAX_LANGS = 3
# CGShieldingWindowLevel(): the highest level meant for covering a captured/presenting screen
SHIELDING_LEVEL = 2147483628

# One long-lived osascript prints the slide on screen; it ends by itself after a few minutes and is
# started again, so a copy left behind by a crash never stays for long. It only runs while Keynote
# does: macOS asks for permission at the first "tell", and that needs Keynote to be open.
WATCH_SCRIPT = '''
set failed to 0
repeat 600 times
  try
    tell @APP@
      if playing then
        set d to front document
        set s to current slide of d
        log "SLIDE " & (slide number of s) & " " & (count of slides of d)
      else
        log "IDLE"
      end if
    end tell
    set failed to 0
  on error msg number n
    log "ERROR " & n & " " & msg
    set failed to failed + 1
    if failed > 6 then return
  end try
  delay 0.3
end repeat
'''
# One-line questions for the report when Keynote does not answer
PROBES = ("version", "name of every document", "playing", "slide number of current slide of front document")


def quoted(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


class KeynoteWatcher(threading.Thread):
    def __init__(self, out):
        super().__init__(daemon=True)
        self.out, self.app, self.proc, self.stopped, self.last = out, None, None, False, None

    def set_app(self, app):
        """(path, bundle id) of the running Keynote, or None."""
        if app != self.app:
            self.app = app
            self._end()

    def _say(self, line):
        if line and line != self.last:
            self.last = line
            self.out.put(("keynote", line))

    @staticmethod
    def ways(app):
        """Ways to address the program. A new Keynote (Creator Studio) on a real Mac answered by its
        path once and refused it later, so all of them are tried in turn."""
        path, ident = app
        found = [f"application id {quoted(ident)}"] if ident else []
        return found + [f"application {quoted(path)}", f"application {quoted(os.path.basename(path)[:-4])}"]

    def run(self):
        app, way, bad, told = None, 0, 0, False
        while not self.stopped:
            if self.app != app:
                app, way, bad = self.app, 0, 0
            if not app:
                self._say("OFF")
                time.sleep(0.3)
                continue
            ways = self.ways(app)
            # "log" writes to stderr at once (stdout would wait until the script ends)
            self.proc = subprocess.Popen(["osascript", "-"], stdin=subprocess.PIPE,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
            self.proc.stdin.write(WATCH_SCRIPT.replace("@APP@", ways[way % len(ways)]))
            self.proc.stdin.close()
            answered = False
            for line in self.proc.stderr:
                answered = answered or line.startswith(("SLIDE", "IDLE"))
                self._say(line.strip())
            self.proc.wait()
            if self.stopped or self.app != app:
                continue
            if answered:
                bad = 0
            else:
                way, bad = way + 1, bad + 1
                if bad == len(ways) and not told:
                    told = True
                    self.report(ways)
            time.sleep(0.5)

    def report(self, ways):
        lines = []
        for w in ways:
            for q in PROBES:
                try:
                    got = subprocess.run(["osascript", "-e", f"tell {w} to get {q}"], capture_output=True, text=True,
                                         timeout=8)
                    text = (got.stdout if got.returncode == 0 else got.stderr).strip()
                except subprocess.TimeoutExpired:
                    text = "(8초 동안 답 없음)"
                lines.append(f"    {w} | {q} → {text[:160]}")
        self.out.put(("report", lines))

    def _end(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()

    def stop(self):
        self.stopped = True
        self._end()


class HubLink(threading.Thread):
    """Keeps the hub connection: captions in, control and prepared captions out."""

    def __init__(self, out):
        super().__init__(daemon=True)
        self.out, self.state, self.ws, self.loop = out, [], None, asyncio.new_event_loop()

    def run(self):
        self.loop.run_until_complete(self._run())

    async def _run(self):
        from websockets.asyncio.client import connect
        while True:
            try:
                async with connect(HUB) as ws:
                    self.ws = ws
                    self.out.put(("hub", True))
                    for m in self.state:
                        await ws.send(m)
                    async for raw in ws:
                        try:
                            self.out.put(("message", json.loads(raw)))
                        except ValueError:
                            pass
            except Exception:  # hub not up yet, or restarted
                pass
            if self.ws:
                self.out.put(("hub", False))
            self.ws = None
            await asyncio.sleep(2)

    def send(self, messages):
        """Latest state; sent again after a reconnect."""
        state = [json.dumps(m, ensure_ascii=False) for m in messages]

        async def go():
            self.state = state
            if self.ws:
                try:
                    for m in state:
                        await self.ws.send(m)
                except Exception:
                    pass
        asyncio.run_coroutine_threadsafe(go(), self.loop)


def run_app(args, show):
    import objc
    from AppKit import (
        NSApplication, NSApplicationActivationPolicyAccessory, NSBackingStoreBuffered, NSBezierPath, NSColor, NSFont,
        NSFontAttributeName, NSForegroundColorAttributeName, NSGraphicsContext, NSMakeRect, NSMenu, NSMenuItem,
        NSMutableParagraphStyle, NSParagraphStyleAttributeName, NSScreen, NSStatusBar, NSTextAlignmentCenter,
        NSVariableStatusItemLength, NSView, NSWindow, NSWorkspace,
        NSWindowCollectionBehaviorCanJoinAllSpaces, NSWindowCollectionBehaviorFullScreenAuxiliary,
        NSWindowCollectionBehaviorIgnoresCycle, NSWindowCollectionBehaviorStationary, NSWindowStyleMaskBorderless,
    )
    from Foundation import (
        NSActivityLatencyCritical, NSActivityUserInitiated, NSMakeSize, NSObject, NSProcessInfo, NSString, NSTimer,
    )

    LINES = 1 | 2           # NSStringDrawingUsesLineFragmentOrigin | UsesFontLeading
    COLORS = [(1, 1, 1), (1, .88, .54), (.62, .83, 1)]
    inbox = queue.Queue()
    opts = {"scale": 1.0, "lift": 0.08, "screen": None}

    def attrs(size, color):
        style = NSMutableParagraphStyle.alloc().init()
        style.setAlignment_(NSTextAlignmentCenter)
        return {NSFontAttributeName: NSFont.systemFontOfSize_weight_(size, 0.23),
                NSForegroundColorAttributeName: NSColor.colorWithSRGBRed_green_blue_alpha_(*color, 1),
                NSParagraphStyleAttributeName: style}

    def height(text, size, width):
        r = NSString.stringWithString_(text).boundingRectWithSize_options_attributes_(
            NSMakeSize(width, 1e6), LINES, attrs(size, COLORS[0]))
        return r.size.height

    class BandView(NSView):
        rows = objc.ivar()

        def isFlipped(self):
            return True

        def drawRect_(self, _):
            rows = self.rows or []
            if not rows:
                return
            w, h = self.bounds().size.width, self.bounds().size.height
            NSColor.colorWithSRGBRed_green_blue_alpha_(0, 0, 0, .74).set()
            NSBezierPath.fillRect_(self.bounds())
            pad, each = h * .05, h * .9 / len(rows)
            for i, (_lang, texts, prepared) in enumerate(rows):
                top, width = pad + i * each, w * .92
                size = each * .36
                least = size * (.45 if prepared else .6)
                while size > least and height(texts[-1], size, width) > each:
                    size *= .94
                look = attrs(size, COLORS[min(i, 2)])
                NSGraphicsContext.saveGraphicsState()
                NSBezierPath.clipRect_(NSMakeRect(0, top, w, each))  # a language never runs into the next one
                # Newest sentence at the bottom, earlier ones above it as far as they fit
                heights = [height(t, size, width) for t in texts]
                bottom = top + (each + heights[-1]) / 2 if len(texts) == 1 else top + each
                if heights[-1] > each:
                    bottom = top + heights[-1]  # still too long at the smallest size: keep its beginning
                for text, hh in zip(reversed(texts), reversed(heights)):
                    if bottom <= top:
                        break
                    NSString.stringWithString_(text).drawWithRect_options_attributes_(
                        NSMakeRect(w * .04, bottom - hh, width, hh), LINES, look)
                    bottom -= hh * 1.08
                NSGraphicsContext.restoreGraphicsState()

    app = NSApplication.sharedApplication()
    # No Dock icon; such programs are allowed to put windows over another program's full screen
    app.setActivationPolicy_(NSApplicationActivationPolicyAccessory)
    win = NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(
        NSMakeRect(0, 0, 100, 100), NSWindowStyleMaskBorderless, NSBackingStoreBuffered, False)
    win.setReleasedWhenClosed_(False)
    win.setOpaque_(False)
    win.setBackgroundColor_(NSColor.clearColor())
    win.setHasShadow_(False)
    win.setIgnoresMouseEvents_(True)
    win.setHidesOnDeactivate_(False)
    win.setLevel_(SHIELDING_LEVEL)
    win.setCollectionBehavior_(
        NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary
        | NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle)
    view = BandView.alloc().initWithFrame_(NSMakeRect(0, 0, 100, 100))
    win.setContentView_(view)

    def screen():
        """The projector: any screen but the one with the menu bar, unless picked in the menu."""
        all_ = list(NSScreen.screens())
        i = opts["screen"]
        if i is None or i >= len(all_):
            i = 1 if len(all_) > 1 else 0
        return all_[i], i

    hub = None
    watcher = KeynoteWatcher(inbox)
    found = {"at": -10.0, "app": None}

    def find_keynote(now):
        """The Keynote that is open, whatever this version of the program is called."""
        if now - found["at"] < 1:
            return
        found["at"] = now
        want, app = (args.app or "").lower(), None
        for a in NSWorkspace.sharedWorkspace().runningApplications():
            url, ident = a.bundleURL(), str(a.bundleIdentifier() or "").lower()
            if not url or a.activationPolicy() != 0:  # 0: an ordinary program with windows
                continue
            path = str(url.path())
            if not a.isFinishedLaunching():
                continue
            name = os.path.basename(path).lower()
            if want in (name, name[:-4]) if want else "keynote" in name or ident.endswith("keynote"):
                app = (path, str(a.bundleIdentifier() or ""))
                break
        if app != found["app"]:
            found["app"] = app
            print(f"  키노트 찾음: {app[0]} ({app[1]})" if app else "  키노트가 꺼졌습니다.", flush=True)
            if app:
                print("  → 허용을 묻는 창이 뜨면 '허용(확인)'을 누르세요.", flush=True)
            watcher.set_app(app)

    drawn = {"key": None, "up": 0.0}
    status = {"keynote": "키노트를 먼저 열어 주세요", "hub": False, "warned": False}

    def redraw(now):
        if args.test:
            no = f"지금 슬라이드: {show.slide} / {show.total}" if show.slide else status["keynote"]
            rows = [("en", [f"자막 시험  {time.strftime('%H:%M:%S')}  ·  {no}"], True)]
        else:
            rows = show.view(now)
        s, _i = screen()
        f = s.frame()
        n = max(1, len(rows))
        per = {1: .13, 2: .12, 3: .10}[min(n, 3)] * opts["scale"]
        frame = NSMakeRect(f.origin.x, f.origin.y + f.size.height * opts["lift"], f.size.width, f.size.height * per * n)
        key = (repr(rows), repr(frame))
        if key != drawn["key"]:
            drawn["key"] = key
            if rows:
                win.setFrame_display_(frame, False)
                view.rows = rows
                view.setNeedsDisplay_(True)
                win.orderFrontRegardless()
            else:
                win.orderOut_(None)
        elif rows and now - drawn["up"] > 1:
            drawn["up"] = now
            win.orderFrontRegardless()  # Keynote may have put its own window on top meanwhile

    def publish():
        title = f"자막 {show.slide}" if show.slide else "자막 –"
        title += " · 번역 켜짐" if show.live else " · 준비된 자막" if show.fixed else " · 번역 꺼짐"
        item.button().setTitle_(title)
        if hub:
            out = [show.control()]
            if show.fixed:
                out.append({"type": "caption", "source": "slide",
                            "lines": [{"lang": c, "text": t} for c, t in show.fixed.items()]})
            hub.send(out)
        build_menu()

    def on_keynote(line, now):
        got = parse_slide_line(line)
        if not got:
            print(f"⚠ 키노트를 읽지 못했습니다: {line}", flush=True)
            return
        kind, no, total = got
        if kind == "error":
            # The slideshow is starting or ending for a moment: keep the last slide
            if line.split()[1:2] == ["-1743"]:  # errAEEventNotPermitted
                status["keynote"] = "키노트를 읽을 권한이 없음 (터미널 안내 참고)"
                print("⚠ 키노트를 읽을 권한이 없습니다. 시스템 설정(환경설정) → 개인 정보 보호 → 자동화 → "
                      "터미널 → Keynote를 켜고 다시 실행하세요.", flush=True)
            elif line.split()[1:2] == ["-1700"]:  # no slide number yet: seen on a real Mac as the show starts
                print("  (슬라이드쇼가 시작되는 중…)", flush=True)
            else:
                if not show.slide:
                    status["keynote"] = "키노트가 대답하지 않음"
                print(f"  (키노트 응답: {line})", flush=True)
            return
        if not status.get("said") and kind != "off":
            status["said"] = True
            print("  ✔ 키노트와 연결됨 (권한 문제 없음)", flush=True)
        if kind == "idle" and not show.slide:
            print("  이제 키노트에서 예배 파일을 재생하세요.", flush=True)
        status["keynote"] = {"idle": "키노트가 재생 중이 아님", "off": "키노트를 먼저 열어 주세요"}.get(kind, "")
        if show.go(no, total, now):
            what = "실시간 번역 켜짐" if show.live else "준비된 자막" if show.fixed else "번역 꺼짐"
            print(f"  키노트 슬라이드 {no} / {total}  {'' if args.test else what}" if no
                  else f"  {status['keynote']}", flush=True)
            if no and not status["warned"] and show.captions.last > total:
                status["warned"] = True
                print(f"⚠ 자막 파일은 {show.captions.last}번까지 있는데 키노트는 {total}장입니다. 다른 주 파일이 아닌지 확인하세요.",
                      flush=True)
            publish()

    class Delegate(NSObject):
        def translate_(self, _):
            show.toggle(time.monotonic())
            publish()

        def hide_(self, _):
            show.hidden = not show.hidden
            publish()

        def size_(self, sender):
            opts["scale"] = max(.6, min(2.0, round(opts["scale"] + .1 * sender.tag(), 1)))
            build_menu()

        def lift_(self, sender):
            opts["lift"] = max(0.0, min(.8, round(opts["lift"] + .02 * sender.tag(), 2)))

        def lang_(self, sender):
            code = list(LANG_NAMES)[sender.tag()]
            on = set(show.langs) ^ {code} | {"en"}
            if len(on) <= MAX_LANGS:
                show.langs = [c for c in LANG_NAMES if c in on]
            publish()

        def fixed_(self, _):
            show.fixed_en_only = not show.fixed_en_only
            build_menu()

        def screen_(self, sender):
            opts["screen"] = sender.tag()
            build_menu()

        def quit_(self, _):
            stop()

    delegate = Delegate.alloc().init()
    item = NSStatusBar.systemStatusBar().statusItemWithLength_(NSVariableStatusItemLength)

    def build_menu():
        menu = NSMenu.alloc().init()
        menu.setAutoenablesItems_(False)

        def add(title, action=None, tag=0, on=False, enabled=True):
            m = NSMenuItem.alloc().initWithTitle_action_keyEquivalent_(title, action, "")
            m.setTarget_(delegate)
            m.setTag_(tag)
            m.setState_(1 if on else 0)
            m.setEnabled_(enabled)
            menu.addItem_(m)
        line = lambda: menu.addItem_(NSMenuItem.separatorItem())
        add("실시간 번역", "translate:", on=show.translate)
        add("자막 숨기기", "hide:", on=show.hidden)
        line()
        add(f"글씨 크게 (지금 {round(opts['scale'] * 100)}%)", "size:", 1)
        add("글씨 작게", "size:", -1)
        add("자막 위로", "lift:", 1)
        add("자막 아래로", "lift:", -1)
        line()
        for i, (code, name) in enumerate(LANG_NAMES.items()):
            add(f"언어: {name}", "lang:", i, code in show.langs, code != "en")
        add("준비된 자막은 영어만", "fixed:", on=show.fixed_en_only)
        line()
        for i, s in enumerate(NSScreen.screens()):
            f = s.frame()
            add(f"화면 {i + 1}에 띄우기 ({int(f.size.width)}×{int(f.size.height)})", "screen:", i, screen()[1] == i)
        line()
        add("끝내기", "quit:")
        item.setMenu_(menu)

    def tick(_timer):
        try:
            step(time.monotonic())
        except Exception:  # one bad moment must not take the captions down for the whole service
            traceback.print_exc()

    def step(now):
        find_keynote(now)
        while True:
            try:
                kind, value = inbox.get_nowait()
            except queue.Empty:
                break
            if kind == "keynote":
                on_keynote(value, now)
            elif kind == "report":
                print("\n⚠ 키노트가 여러 방법에 모두 대답하지 않습니다. 계속 시도합니다.\n"
                      "  키노트를 완전히 끝냈다가(⌘Q) 파일을 다시 열어 보세요. 그래도 안 되면 아래를 Claude에게 보내 주세요.",
                      *value, "", sep="\n", flush=True)
            elif kind == "hub":
                print("  자막 서버 연결됨" if value else "  자막 서버 끊김 (다시 연결 중)", flush=True)
            elif value.get("type") == "caption" and value.get("source") != "slide" and isinstance(value.get("lines"), list):
                show.caption(value["lines"], now)
            elif value.get("type") == "clear":
                show.clear()
        redraw(now)
        if args.seconds and now - started > args.seconds:
            stop()

    def stop(*_):
        watcher.stop()
        app.terminate_(None)

    started = time.monotonic()
    if not args.test:
        hub = HubLink(inbox)
        hub.start()
    watcher.start()
    publish()
    # Without this macOS may slow the timer down ("App Nap") while the program has no window showing
    awake = NSProcessInfo.processInfo().beginActivityWithOptions_reason_(
        NSActivityUserInitiated | NSActivityLatencyCritical, "live captions")
    timer = NSTimer.scheduledTimerWithTimeInterval_repeats_block_(0.1, True, tick)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, stop)
    app.run()  # a full event loop: the menu needs it
    del awake, timer


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--captions", help="prepared captions (.json), by slide number")
    p.add_argument("--langs", default="en")
    p.add_argument("--app", default="", help="name of the Keynote program, if it is not found by itself")
    p.add_argument("--test", action="store_true", help="show a test band and print the slide number")
    p.add_argument("--seconds", type=float, default=0, help="stop by itself after this long")
    args = p.parse_args()
    if sys.platform != "darwin":
        sys.exit("이 기능은 맥에서만 됩니다.")
    captions = CaptionFile()
    if args.captions:
        captions = CaptionFile.load(os.path.expanduser(args.captions))
        print(f"  자막 파일: {captions.title or args.captions} (자막 {len(captions.slides)}장)", flush=True)
    langs = [c for c in LANG_NAMES if c == "en" or c in args.langs.split(",")][:MAX_LANGS]
    run_app(args, Show(captions, langs))


if __name__ == "__main__":
    main()
