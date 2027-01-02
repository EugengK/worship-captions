"""Rules of the Keynote caption window that need no Mac: the prepared-captions file, which slide is up,
what to show and whether live translation is on. Same rules as the worship player
(player/src/markers.ts and CaptionBand.tsx)."""

import json
import re

HIDE_AFTER = 8.0          # a live caption disappears this long after the last one
GRACE_AFTER_OFF = 6.0     # sentences still on their way when translation is switched off
KEEP = 4                  # live sentences kept to roll upward


class CaptionFile:
    """{"title", "slides": {"12": {"ko": check, "en": ..., "live": bool}}}; slide numbers start at 1."""

    def __init__(self, data=None):
        self.title = ""
        self.slides, self.live = {}, {}
        slides = (data or {}).get("slides", {})
        if not isinstance(slides, dict):
            raise ValueError('자막 파일 형식이 아닙니다 ("slides" 없음)')
        self.title = str((data or {}).get("title") or "")
        for key, entry in slides.items():
            if not re.fullmatch(r"[1-9]\d*", str(key)) or not isinstance(entry, dict):
                continue
            no = int(key)
            if isinstance(entry.get("live"), bool):
                self.live[no] = entry["live"]
            texts = {k: v.strip() for k, v in entry.items() if k != "ko" and isinstance(v, str) and v.strip()}
            if texts:
                self.slides[no] = texts

    @classmethod
    def load(cls, path):
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or "slides" not in data:
            raise ValueError('자막 파일 형식이 아닙니다 ("slides" 없음)')
        return cls(data)

    @property
    def last(self):
        return max([0, *self.slides, *self.live])

    def carried(self, no):
        """Live translation on slide `no`: the nearest "live" at or before it; always on with none at all."""
        if not self.live:
            return True
        before = [n for n in self.live if n <= no]
        return self.live[max(before)] if before else False


def parse_slide_line(line):
    """One line from the AppleScript: 'SLIDE 12 123' | 'IDLE' | 'NODOC' | 'OFF' | 'ERROR …' -> (kind, number, total)."""
    parts = line.strip().split()
    if len(parts) == 3 and parts[0] == "SLIDE" and parts[1].isdigit() and parts[2].isdigit():
        return "slide", int(parts[1]), int(parts[2])
    if parts and parts[0] in ("IDLE", "NODOC", "OFF", "ERROR"):
        return parts[0].lower(), 0, 0
    return None


class Show:
    """State of the caption window. Times are passed in, so tests need no clock."""

    def __init__(self, captions, langs=("en",), fixed_en_only=True):
        self.captions = captions
        self.langs = list(langs)
        self.fixed_en_only = fixed_en_only
        self.slide = 0            # 0: no slideshow running
        self.total = 0
        self.translate = False    # carried state; switched by hand from the menu
        self.hidden = False
        self.items = []           # live captions, newest last
        self.last_at = -1e9
        self.off_at = -1e9

    @property
    def fixed(self):
        return self.captions.slides.get(self.slide) if self.slide else None

    @property
    def live(self):
        """Whether the engine should listen: prepared captions replace it unless the file says live."""
        if not self.slide:
            return False
        if self.fixed and self.captions.live.get(self.slide) is not True:
            return False
        return self.translate

    def _changed(self, was_live, now):
        if was_live and not self.live:
            self.off_at = now

    def go(self, no, total, now):
        """Another slide (or 0 when the slideshow ended). Returns whether anything changed."""
        if no == self.slide:
            self.total = total or self.total
            return False
        was = self.live
        before, self.slide, self.total = self.slide, no, total
        if no:
            own = self.captions.live.get(no)
            if own is not None:
                self.translate = own
            elif abs(no - before) > 1 or not before:
                self.translate = self.captions.carried(no)
        else:
            self.items = []
        self._changed(was, now)
        return True

    def toggle(self, now):
        was = self.live
        self.translate = not self.translate
        self._changed(was, now)

    def caption(self, lines, now):
        """A live caption from the engine."""
        if not self.slide or (not self.live and now - self.off_at > GRACE_AFTER_OFF):
            return
        texts = {l["lang"]: l["text"] for l in lines
                 if isinstance(l, dict) and isinstance(l.get("text"), str) and l["text"].strip() and l.get("lang")}
        if not texts:
            return
        if now - self.last_at > HIDE_AFTER:
            self.items = []
        self.items = (self.items + [texts])[-KEEP:]
        self.last_at = now

    def clear(self):
        self.last_at = -1e9

    def view(self, now):
        """What to draw: [(language, [sentences, oldest first], prepared?)]; empty hides the window."""
        if self.hidden or not self.slide:
            return []
        fresh = self.items and now - self.last_at <= HIDE_AFTER and (self.live or now - self.off_at <= GRACE_AFTER_OFF)
        fixed = self.fixed
        # As in the player: on a prepared slide live captions only take over while live is on there
        if fresh and (self.live or not fixed):
            rows = [(c, [t[c] for t in self.items if c in t], False) for c in self.langs]
        elif fixed:
            langs = ["en"] if self.fixed_en_only and "en" in fixed else self.langs
            rows = [(c, [fixed[c]], True) for c in langs if c in fixed]
        else:
            rows = []
        return [r for r in rows if r[1]]

    def control(self):
        """For the hub: what the engine should do."""
        return {"type": "control", "translate": self.live, "langs": self.langs, "slide": self.slide or None}
