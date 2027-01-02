import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from keynote_logic import CaptionFile, Show, parse_slide_line  # noqa: E402

FILE = CaptionFile({"title": "t", "slides": {
    "1": {"live": False}, "3": {"ko": "설교", "live": True}, "5": {"en": "Psalm", "th": "สดุดี"},
    "6": {"en": "Offering", "live": True}, "8": {"live": False}, "x": {"en": "bad"}}})
EN = [{"lang": "en", "text": "Hello"}, {"lang": "th", "text": "สวัสดี"}]


def test_lines():
    assert parse_slide_line("SLIDE 12 123\n") == ("slide", 12, 123)
    assert parse_slide_line("IDLE") == ("idle", 0, 0)
    assert parse_slide_line("NODOC") == ("nodoc", 0, 0)
    assert parse_slide_line("ERROR -1743 Not authorized")[0] == "error"
    assert parse_slide_line("something else") is None


def test_live_follows_the_file():
    s = Show(FILE)
    got = {}
    for no in range(1, 10):
        s.go(no, 9, 0)
        got[no] = s.live
    # 5 has prepared captions and no "live": engine rests there, and carries on afterwards
    assert got == {1: False, 2: False, 3: True, 4: True, 5: False, 6: True, 7: True, 8: False, 9: False}
    s.go(4, 9, 0)  # a jump takes the state worked out for that slide
    assert s.live
    s.go(0, 0, 0)
    assert not s.live and s.control()["slide"] is None


def test_manual_switch_lasts_until_the_next_mark():
    s = Show(FILE)
    s.go(3, 9, 0)
    s.toggle(0)
    s.go(4, 9, 0)
    assert not s.live
    s.go(5, 9, 0); s.go(6, 9, 0)
    assert s.live


def test_no_file_means_always_on():
    s = Show(CaptionFile())
    s.go(1, 5, 0)
    assert s.live


def test_view():
    s = Show(FILE, ["en", "th"])
    assert s.view(0) == []
    s.go(3, 9, 0)
    s.caption(EN, 1)
    s.caption([{"lang": "en", "text": "World"}], 2)
    assert s.view(3) == [("en", ["Hello", "World"], False), ("th", ["สวัสดี"], False)]
    assert s.view(11) == []                       # gone after 8 s
    s.caption(EN, 20)
    assert s.view(20)[0][1] == ["Hello"]          # starts again with an empty window
    s.go(4, 9, 20); s.go(5, 9, 21)
    assert s.view(21) == [("en", ["Psalm"], True)]  # prepared, English only
    s.fixed_en_only = False
    assert [r[0] for r in s.view(21)] == ["en", "th"]
    s.go(6, 9, 22)
    s.caption(EN, 23)
    assert s.view(23)[0] == ("en", ["Hello"], False) or s.view(23)[0][1][-1] == "Hello"
    assert s.view(40) == [("en", ["Offering"], True)]  # prepared comes back


def test_late_sentences_after_switching_off():
    s = Show(FILE)
    s.go(7, 9, 0)
    s.go(8, 9, 10)
    s.caption(EN, 12)
    assert s.view(12)
    assert s.view(17) == []
    s.caption(EN, 18)
    assert s.view(18) == []
