import re
import unittest
from html.parser import HTMLParser
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
EXPECTED_STAGES = [
    "Plan",
    "Development",
    "Code Review",
    "Frontend Review",
    "PR Gate",
]


class PageParser(HTMLParser):
    VOID_ELEMENTS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.elements = []

    def handle_starttag(self, tag, attrs):
        element = {
            "tag": tag,
            "attrs": dict(attrs),
            "parent": self.stack[-1] if self.stack else None,
            "text": [],
        }
        self.elements.append(element)
        if tag not in self.VOID_ELEMENTS:
            self.stack.append(element)

    def handle_startendtag(self, tag, attrs):
        self.elements.append(
            {
                "tag": tag,
                "attrs": dict(attrs),
                "parent": self.stack[-1] if self.stack else None,
                "text": [],
            }
        )

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index]["tag"] == tag:
                del self.stack[index:]
                break

    def handle_data(self, data):
        for element in self.stack:
            element["text"].append(data)

    @staticmethod
    def text(element):
        return " ".join("".join(element["text"]).split())

    def find(self, tag=None, **attrs):
        return [
            element
            for element in self.elements
            if (tag is None or element["tag"] == tag)
            and all(element["attrs"].get(key) == value for key, value in attrs.items())
        ]


class StaticPageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sources = {
            name: (ROOT / name).read_text(encoding="utf-8")
            for name in ("index.html", "styles.css", "app.js")
        }
        cls.parser = PageParser()
        cls.parser.feed(cls.sources["index.html"])

    def test_required_files_exist_and_are_not_empty(self):
        for name in ("index.html", "styles.css", "app.js"):
            path = ROOT / name
            with self.subTest(name=name):
                self.assertTrue(path.is_file())
                self.assertTrue(path.read_text(encoding="utf-8").strip())

    def test_exact_title(self):
        titles = self.parser.find("title")
        self.assertEqual(len(titles), 1)
        self.assertEqual(self.parser.text(titles[0]), "Full Delivery Loop Demo")

    def test_exact_single_heading(self):
        headings = self.parser.find("h1")
        self.assertEqual(len(headings), 1)
        self.assertEqual(self.parser.text(headings[0]), "Full Delivery Loop Demo")

    def test_stage_list_is_unique_and_exact(self):
        stage_lists = self.parser.find("ol", id="stage-list")
        self.assertEqual(len(stage_lists), 1)
        stages = [
            self.parser.text(element)
            for element in self.parser.find("li")
            if element["parent"] is stage_lists[0]
        ]
        self.assertEqual(stages, EXPECTED_STAGES)

    def test_verification_button(self):
        buttons = self.parser.find("button", type="button")
        self.assertTrue(
            any(self.parser.text(button) == "Run verification" for button in buttons)
        )

    def test_waiting_status_and_verified_click_logic(self):
        statuses = self.parser.find("output", id="verification-status")
        self.assertEqual(len(statuses), 1)
        self.assertEqual(self.parser.text(statuses[0]), "Waiting")
        self.assertIn('addEventListener("click"', self.sources["app.js"])
        self.assertRegex(
            self.sources["app.js"], r'textContent\s*=\s*["\']Verified["\']'
        )

    def test_no_remote_resource_references(self):
        remote_reference = re.compile(
            r"(?:src|href)\s*=\s*[\"'](?:https?:)?//|"
            r"url\(\s*[\"']?(?:https?:)?//|"
            r"@import\s+(?:url\()?\s*[\"'](?:https?:)?//",
            re.IGNORECASE,
        )
        for name, source in self.sources.items():
            with self.subTest(name=name):
                self.assertIsNone(remote_reference.search(source))

    def test_local_assets_and_data_favicon_are_linked(self):
        stylesheet = self.parser.find("link", rel="stylesheet", href="styles.css")
        scripts = self.parser.find("script", src="app.js")
        favicons = self.parser.find("link", rel="icon", href="data:,")
        self.assertEqual(len(stylesheet), 1)
        self.assertEqual(len(scripts), 1)
        self.assertEqual(len(favicons), 1)

    def test_semantic_landmarks(self):
        for tag in ("header", "main", "section"):
            with self.subTest(tag=tag):
                self.assertTrue(self.parser.find(tag))


if __name__ == "__main__":
    unittest.main()
