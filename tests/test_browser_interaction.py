import base64
import glob
import hashlib
import http.client
import http.server
import json
import os
import queue
import re
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.parse
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
VIEWPORT = (1440, 900)
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def browser_candidates():
    managed_pattern = str(
        Path.home()
        / "Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64"
        / "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
    )

    def managed_version(path):
        match = re.search(r"/chromium-(\d+)/", path)
        return int(match.group(1)) if match else -1

    managed = sorted(glob.glob(managed_pattern), key=managed_version, reverse=True)
    system = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
    commands = [
        path
        for name in ("google-chrome", "chromium", "chromium-browser")
        if (path := shutil.which(name))
    ]
    return managed + system + commands


def find_browser():
    override = os.environ.get("CCM_BROWSER")
    allow_skip = os.environ.get("CCM_BROWSER_ALLOW_SKIP") == "1"
    if override is not None:
        if Path(override).is_file() and os.access(override, os.X_OK):
            return override
        message = (
            "CCM_BROWSER is set but points to a missing or non-executable path "
            f"{override!r}; automatic discovery fallback is disabled"
        )
        if allow_skip:
            raise unittest.SkipTest(message)
        raise RuntimeError(message)

    candidates = browser_candidates()
    for candidate in candidates:
        if Path(candidate).is_file() and os.access(candidate, os.X_OK):
            return candidate

    message = (
        "No executable Chromium browser was found. Checked:\n  - "
        + "\n  - ".join(candidates or ["no resolved candidates"])
        + "\nSet CCM_BROWSER to an executable Chromium path."
    )
    if allow_skip:
        raise unittest.SkipTest(message)
    raise RuntimeError(message)


class SilentHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, _format, *args):
        pass


class WsClient:
    def __init__(self, url, timeout=15):
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme != "ws":
            raise RuntimeError(f"Unsupported WebSocket URL: {url}")
        self.socket = socket.create_connection((parsed.hostname, parsed.port), timeout)
        self.socket.settimeout(1)
        self.closed = False
        path = parsed.path or "/"
        if parsed.query:
            path += "?" + parsed.query
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        request = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {parsed.hostname}:{parsed.port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.socket.sendall(request.encode("ascii"))
        response = self._read_headers()
        status, headers = self._parse_headers(response)
        expected = base64.b64encode(
            hashlib.sha1((key + WS_GUID).encode("ascii")).digest()
        ).decode("ascii")
        if status != 101 or headers.get("sec-websocket-accept") != expected:
            self.socket.close()
            raise RuntimeError(f"WebSocket upgrade failed: {response!r}")

    def _read_headers(self):
        data = bytearray()
        while b"\r\n\r\n" not in data:
            chunk = self.socket.recv(4096)
            if not chunk:
                raise RuntimeError("WebSocket closed during HTTP upgrade")
            data.extend(chunk)
            if len(data) > 65536:
                raise RuntimeError("Oversized WebSocket upgrade response")
        return bytes(data)

    @staticmethod
    def _parse_headers(response):
        lines = response.split(b"\r\n")
        status = int(lines[0].split()[1])
        headers = {}
        for line in lines[1:]:
            if b":" in line:
                name, value = line.split(b":", 1)
                headers[name.decode("ascii").lower()] = value.decode("ascii").strip()
        return status, headers

    def _recv_exact(self, length):
        data = bytearray()
        while len(data) < length:
            chunk = self.socket.recv(length - len(data))
            if not chunk:
                raise EOFError("WebSocket connection closed")
            data.extend(chunk)
        return bytes(data)

    def _send_frame(self, opcode, payload=b""):
        if self.closed:
            return
        mask = os.urandom(4)
        length = len(payload)
        header = bytearray([0x80 | opcode])
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
        self.socket.sendall(bytes(header) + mask + masked)

    def send_text(self, text):
        self._send_frame(0x1, text.encode("utf-8"))

    def receive_text(self):
        fragments = bytearray()
        message_opcode = None
        while not self.closed:
            first, second = self._recv_exact(2)
            final = bool(first & 0x80)
            opcode = first & 0x0F
            masked = bool(second & 0x80)
            length = second & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._recv_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._recv_exact(8))[0]
            mask = self._recv_exact(4) if masked else None
            payload = self._recv_exact(length)
            if mask:
                payload = bytes(
                    byte ^ mask[index % 4] for index, byte in enumerate(payload)
                )
            if opcode == 0x8:
                self.closed = True
                return None
            if opcode == 0x9:
                self._send_frame(0xA, payload)
                continue
            if opcode == 0xA:
                continue
            if opcode in (0x1, 0x2):
                message_opcode = opcode
                fragments = bytearray(payload)
            elif opcode == 0x0:
                fragments.extend(payload)
            else:
                continue
            if final:
                if message_opcode != 0x1:
                    raise RuntimeError("Unexpected binary WebSocket message")
                return fragments.decode("utf-8")
        return None

    def close(self):
        if not self.closed:
            try:
                self._send_frame(0x8, struct.pack("!H", 1000))
            except OSError:
                pass
        self.closed = True
        try:
            self.socket.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.socket.close()


class CdpConnection:
    def __init__(self, websocket):
        self.websocket = websocket
        self.next_id = 0
        self.pending = {}
        self.events = []
        self.recent = []
        self.lock = threading.Lock()
        self.condition = threading.Condition(self.lock)
        self.reader_error = None
        self.reader = threading.Thread(target=self._read_loop, daemon=True)
        self.reader.start()

    def _read_loop(self):
        try:
            while True:
                try:
                    text = self.websocket.receive_text()
                except socket.timeout:
                    continue
                if text is None:
                    break
                message = json.loads(text)
                with self.condition:
                    self.recent.append(message)
                    self.recent = self.recent[-30:]
                    if "id" in message:
                        self.pending[message["id"]] = message
                    else:
                        self.events.append(message)
                    self.condition.notify_all()
        except (OSError, EOFError, ValueError, RuntimeError) as error:
            if not self.websocket.closed:
                self.reader_error = error
            with self.condition:
                self.condition.notify_all()

    def send(self, method, params=None, session_id=None, timeout=15):
        with self.condition:
            self.next_id += 1
            message_id = self.next_id
        message = {"id": message_id, "method": method}
        if params is not None:
            message["params"] = params
        if session_id is not None:
            message["sessionId"] = session_id
        self.websocket.send_text(json.dumps(message, separators=(",", ":")))
        deadline = time.monotonic() + timeout
        with self.condition:
            while message_id not in self.pending:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or self.reader_error:
                    raise AssertionError(
                        f"CDP timeout/error: method={method!r}, sessionId={session_id!r}, "
                        f"id={message_id}, reader_error={self.reader_error!r}, "
                        f"recent_events={self.recent!r}"
                    )
                self.condition.wait(remaining)
            response = self.pending.pop(message_id)
        if "error" in response:
            raise AssertionError(
                f"CDP protocol error: method={method!r}, sessionId={session_id!r}, "
                f"id={message_id}, error={response['error']!r}"
            )
        return response.get("result", {})

    def event_snapshot(self):
        with self.lock:
            return list(self.events)

    def reset_events(self):
        with self.lock:
            self.events.clear()

    def wait_for_event(self, method, session_id=None, predicate=None, timeout=15):
        deadline = time.monotonic() + timeout
        with self.condition:
            while True:
                for event in self.events:
                    if event.get("method") != method:
                        continue
                    if session_id is not None and event.get("sessionId") != session_id:
                        continue
                    if predicate is None or predicate(event):
                        return event
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise AssertionError(
                        f"Timed out waiting for {method}; recent_events={self.recent!r}"
                    )
                self.condition.wait(remaining)

    def close(self):
        self.websocket.close()
        self.reader.join(timeout=5)
        if self.reader.is_alive():
            raise RuntimeError("CDP reader thread did not stop")


class BrowserInteractionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        handler = lambda *args, **kwargs: SilentHandler(*args, directory=ROOT, **kwargs)
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.server_thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.server_thread.start()
        cls.addClassCleanup(cls._stop_server)
        cls.port = cls.server.server_address[1]
        cls.origin = ("http", "127.0.0.1", cls.port)
        cls.page_url = f"http://127.0.0.1:{cls.port}/index.html"

        cls.profile_dir = tempfile.mkdtemp(prefix="ccm-browser-")
        cls.addClassCleanup(shutil.rmtree, cls.profile_dir, ignore_errors=True)

        browser = find_browser()
        cls.stderr_path = Path(cls.profile_dir) / "browser.stderr"
        cls.stderr_file = cls.stderr_path.open("w+b")
        args = [
            browser,
            "--headless=new",
            "--remote-debugging-port=0",
            f"--user-data-dir={cls.profile_dir}",
            "--no-first-run",
            "--no-default-browser-check",
            "--window-size=1440,900",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "about:blank",
        ]
        cls.browser_process = subprocess.Popen(
            args, stdout=subprocess.DEVNULL, stderr=cls.stderr_file
        )
        cls.addClassCleanup(cls._stop_browser)

        debugger_port = cls._wait_for_debugger_port()
        websocket_url = cls._browser_websocket_url(debugger_port)
        try:
            websocket = WsClient(websocket_url)
        except Exception as error:
            raise RuntimeError(
                f"WebSocket handshake failed: {error!r}; "
                f"stderr={cls._stderr_tail()!r}"
            ) from error
        try:
            cls.cdp = CdpConnection(websocket)
        except Exception:
            websocket.close()
            raise
        cls.addClassCleanup(cls.cdp.close)

        if os.environ.get("CCM_INJECT_SETUP_FAILURE") == "1":
            raise RuntimeError(
                "CCM_INJECT_SETUP_FAILURE: intentional post-setup failure"
            )

        target = cls.cdp.send("Target.createTarget", {"url": "about:blank"})
        attached = cls.cdp.send(
            "Target.attachToTarget", {"targetId": target["targetId"], "flatten": True}
        )
        cls.session_id = attached["sessionId"]
        for method, params in (
            ("Page.enable", None),
            ("Runtime.enable", None),
            ("Network.enable", None),
            ("Log.enable", None),
            ("Network.setCacheDisabled", {"cacheDisabled": True}),
            (
                "Emulation.setDeviceMetricsOverride",
                {
                    "width": VIEWPORT[0],
                    "height": VIEWPORT[1],
                    "deviceScaleFactor": 1,
                    "mobile": False,
                },
            ),
        ):
            cls.cdp.send(method, params, cls.session_id)

    @classmethod
    def _stop_server(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.server_thread.join(timeout=5)

    @classmethod
    def _stderr_tail(cls):
        cls.stderr_file.flush()
        cls.stderr_file.seek(0)
        return cls.stderr_file.read().decode("utf-8", "replace").splitlines()[-20:]

    @classmethod
    def _stop_browser(cls):
        if cls.browser_process.poll() is None:
            cls.browser_process.terminate()
            try:
                cls.browser_process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.browser_process.kill()
                cls.browser_process.wait(timeout=5)
        cls.stderr_file.close()

    @classmethod
    def _wait_for_debugger_port(cls):
        active_port = Path(cls.profile_dir) / "DevToolsActivePort"
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if cls.browser_process.poll() is not None:
                raise RuntimeError(
                    f"Browser exited before CDP was ready; stderr={cls._stderr_tail()!r}"
                )
            try:
                lines = active_port.read_text(encoding="utf-8").splitlines()
                if lines:
                    return int(lines[0])
            except (FileNotFoundError, ValueError):
                pass
            time.sleep(0.05)
        raise RuntimeError(
            f"Timed out waiting for DevToolsActivePort; stderr={cls._stderr_tail()!r}"
        )

    @classmethod
    def _browser_websocket_url(cls, port):
        deadline = time.monotonic() + 15
        last_error = None
        while time.monotonic() < deadline:
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
            try:
                connection.request("GET", "/json/version")
                response = connection.getresponse()
                payload = json.loads(response.read())
                if response.status == 200:
                    return payload["webSocketDebuggerUrl"]
            except (OSError, ValueError, KeyError) as error:
                last_error = error
            finally:
                connection.close()
            time.sleep(0.05)
        raise RuntimeError(
            f"Could not obtain browser WebSocket URL: {last_error!r}; "
            f"stderr={cls._stderr_tail()!r}"
        )

    def evaluate(self, expression):
        result = self.cdp.send(
            "Runtime.evaluate",
            {"expression": expression, "returnByValue": True, "awaitPromise": True},
            self.session_id,
        )
        if "exceptionDetails" in result:
            self.fail(f"Runtime.evaluate failed: {result['exceptionDetails']!r}")
        return result["result"].get("value")

    def reset_telemetry(self):
        self.cdp.reset_events()

    def telemetry(self):
        return [
            event
            for event in self.cdp.event_snapshot()
            if event.get("sessionId") == self.session_id
        ]

    def wait_until(self, predicate, description, timeout=5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            value = predicate()
            if value:
                return value
            time.sleep(0.05)
        self.fail(f"Timed out waiting for {description}; telemetry={self.telemetry()!r}")

    def network_state(self):
        requests = {}
        responses = {}
        finished = set()
        failed = {}
        for event in self.telemetry():
            method = event.get("method")
            params = event.get("params", {})
            request_id = params.get("requestId")
            if method == "Network.requestWillBeSent":
                requests[request_id] = params["request"]["url"]
            elif method == "Network.responseReceived":
                responses[request_id] = params["response"]
            elif method == "Network.loadingFinished":
                finished.add(request_id)
            elif method == "Network.loadingFailed":
                failed[request_id] = params
        return requests, responses, finished, failed

    def settle_network(self, timeout=3, quiet=0.5):
        deadline = time.monotonic() + timeout
        last_count = -1
        quiet_since = time.monotonic()
        while time.monotonic() < deadline:
            requests, _responses, finished, failed = self.network_state()
            if len(requests) != last_count:
                last_count = len(requests)
                quiet_since = time.monotonic()
            terminal = finished | set(failed)
            if set(requests) <= terminal and time.monotonic() - quiet_since >= quiet:
                return
            time.sleep(0.05)

    def assert_network_healthy(self, context_msg):
        requests, responses, finished, failed = self.network_state()
        problems = []
        local_ids = set()
        for request_id, url in requests.items():
            parsed = urllib.parse.urlsplit(url)
            if parsed.scheme == "data":
                continue
            if parsed.scheme not in ("http", "https"):
                continue
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            request_origin = (parsed.scheme, parsed.hostname, port)
            if request_origin != self.origin:
                problems.append(f"remote origin request: {url}")
                continue
            local_ids.add(request_id)
            if request_id not in finished:
                problems.append(f"request did not reach loadingFinished: {url}")
            if request_id in failed:
                problems.append(f"request failed: {url}: {failed[request_id]!r}")
        for request_id, response in responses.items():
            if request_id in local_ids and response.get("status") != 200:
                problems.append(
                    f"non-200 response: {response.get('url')}: {response.get('status')}"
                )
        self.assertFalse(
            problems,
            f"{context_msg}: unhealthy network: {problems!r}; telemetry={self.telemetry()!r}",
        )

    def assert_runtime_clean(self, context_msg):
        problems = []
        for event in self.telemetry():
            method = event.get("method")
            params = event.get("params", {})
            if method == "Runtime.exceptionThrown":
                problems.append(event)
            elif method == "Runtime.consoleAPICalled" and params.get("type") in (
                "error",
                "warning",
            ):
                problems.append(event)
            elif method == "Log.entryAdded" and params.get("entry", {}).get("level") == "error":
                problems.append(event)
            elif method == "Network.loadingFailed":
                problems.append(event)
        self.assertFalse(problems, f"{context_msg}: runtime errors: {problems!r}")

    def navigate_and_settle(self):
        self.reset_telemetry()
        self.cdp.send("Page.navigate", {"url": self.page_url}, self.session_id)
        self.cdp.wait_for_event("Page.loadEventFired", self.session_id, timeout=15)
        expected = {
            self.page_url,
            f"http://127.0.0.1:{self.port}/styles.css",
            f"http://127.0.0.1:{self.port}/app.js",
        }

        def resources_finished():
            requests, _responses, finished, _failed = self.network_state()
            completed_urls = {url for request_id, url in requests.items() if request_id in finished}
            return expected <= completed_urls

        self.wait_until(resources_finished, "all production resources to finish", timeout=15)
        self.settle_network()
        self.assert_network_healthy("after navigation")
        self.assertEqual(
            self.evaluate(
                "document.querySelector('#verification-status')?.textContent.trim()"
            ),
            "Waiting",
        )

    def assert_status_visible_verified(self):
        state = self.evaluate(
            """(() => {
              const element = document.querySelector('#verification-status');
              if (!element) return {missing: true};
              const rects = [...element.getClientRects()].map(r => ({
                left: r.left, top: r.top, right: r.right, bottom: r.bottom,
                width: r.width, height: r.height
              }));
              const style = getComputedStyle(element);
              const box = element.getBoundingClientRect();
              return {text: element.textContent.trim(), rects, display: style.display,
                visibility: style.visibility, box: {left: box.left, top: box.top,
                right: box.right, bottom: box.bottom}};
            })()"""
        )
        self.assertEqual(state.get("text"), "Verified", state)
        self.assertTrue(state.get("rects"), state)
        self.assertTrue(all(rect["width"] > 0 and rect["height"] > 0 for rect in state["rects"]), state)
        self.assertNotEqual(state.get("display"), "none", state)
        self.assertEqual(state.get("visibility"), "visible", state)
        box = state["box"]
        self.assertTrue(
            box["left"] >= 0
            and box["top"] >= 0
            and box["right"] <= VIEWPORT[0]
            and box["bottom"] <= VIEWPORT[1],
            state,
        )

    def assert_post_interaction_healthy(self, context_msg):
        self.settle_network()
        self.assert_network_healthy(context_msg)
        self.assert_runtime_clean(context_msg)

    def activate_button_with_mouse(self):
        center = self.evaluate(
            """(() => {
              const button = [...document.querySelectorAll('button')]
                .find(item => item.textContent.trim() === 'Run verification');
              if (!button) return null;
              const box = button.getBoundingClientRect();
              return {x: box.left + box.width / 2, y: box.top + box.height / 2};
            })()"""
        )
        self.assertIsNotNone(center, "Run verification button not found")
        for event_type in ("mousePressed", "mouseReleased"):
            self.cdp.send(
                "Input.dispatchMouseEvent",
                {
                    "type": event_type,
                    "x": center["x"],
                    "y": center["y"],
                    "button": "left",
                    "clickCount": 1,
                },
                self.session_id,
            )

    def test_load_is_runtime_and_network_clean(self):
        self.navigate_and_settle()
        self.assert_runtime_clean("initial load")

    def test_title_heading_and_initial_status(self):
        self.navigate_and_settle()
        state = self.evaluate(
            """({title: document.title,
              headings: [...document.querySelectorAll('h1')].map(h => h.textContent.trim()),
              status: document.querySelector('#verification-status')?.textContent.trim()})"""
        )
        self.assertEqual(state["title"], "Full Delivery Loop Demo")
        self.assertEqual(state["headings"], ["Full Delivery Loop Demo"])
        self.assertEqual(state["status"], "Waiting")

    def test_layout_at_1440_by_900(self):
        self.navigate_and_settle()
        layout = self.evaluate(
            """(() => {
              const button = [...document.querySelectorAll('button')]
                .find(item => item.textContent.trim() === 'Run verification');
              const elements = [document.querySelector('h1'),
                ...document.querySelectorAll('#stage-list > li'), button,
                document.querySelector('#verification-status')];
              const describe = element => {
                if (!element) return {missing: true};
                const r = element.getBoundingClientRect();
                const style = getComputedStyle(element);
                return {element, label: `${element.tagName}:${element.textContent.trim().slice(0, 40)}`,
                  rect: {left:r.left, top:r.top, right:r.right, bottom:r.bottom,
                    width:r.width, height:r.height}, rectCount: element.getClientRects().length,
                  visibility: style.visibility};
              };
              const items = elements.map(describe);
              const overlaps = [];
              for (let i = 0; i < items.length; i++) {
                for (let j = i + 1; j < items.length; j++) {
                  const a = items[i], b = items[j];
                  if (!a.element || !b.element || a.element.contains(b.element) || b.element.contains(a.element)) continue;
                  const overlapX = Math.min(a.rect.right,b.rect.right)-Math.max(a.rect.left,b.rect.left);
                  const overlapY = Math.min(a.rect.bottom,b.rect.bottom)-Math.max(a.rect.top,b.rect.top);
                  if (overlapX > 0 && overlapY > 0) overlaps.push({a:a.label,b:b.label,aRect:a.rect,bRect:b.rect});
                }
              }
              return {width:innerWidth, height:innerHeight,
                scrollWidth:document.documentElement.scrollWidth,
                items:items.map(({element,...item}) => item), overlaps};
            })()"""
        )
        self.assertEqual((layout["width"], layout["height"]), VIEWPORT, layout)
        self.assertLessEqual(layout["scrollWidth"], VIEWPORT[0], layout)
        self.assertEqual(len(layout["items"]), 8, layout)
        for item in layout["items"]:
            self.assertNotIn("missing", item, item)
            self.assertGreater(item["rectCount"], 0, item)
            self.assertNotEqual(item["visibility"], "hidden", item)
            rect = item["rect"]
            self.assertTrue(
                rect["left"] >= 0
                and rect["top"] >= 0
                and rect["right"] <= VIEWPORT[0]
                and rect["bottom"] <= VIEWPORT[1],
                item,
            )
        self.assertFalse(layout["overlaps"], f"overlapping key elements: {layout['overlaps']!r}")

    def test_mouse_activation_verifies_visible_status(self):
        self.navigate_and_settle()
        self.activate_button_with_mouse()
        self.wait_until(
            lambda: self.evaluate(
                "document.querySelector('#verification-status')?.textContent.trim() === 'Verified'"
            ),
            "mouse activation to verify status",
        )
        self.assert_status_visible_verified()
        self.assert_post_interaction_healthy("after mouse activation")

    def test_keyboard_focus_and_activation_verifies_visible_status(self):
        self.navigate_and_settle()
        focused = False
        for _ in range(5):
            for event_type in ("rawKeyDown", "keyUp"):
                self.cdp.send(
                    "Input.dispatchKeyEvent",
                    {
                        "type": event_type,
                        "key": "Tab",
                        "code": "Tab",
                        "windowsVirtualKeyCode": 9,
                    },
                    self.session_id,
                )
            focused = self.evaluate(
                "document.activeElement?.tagName === 'BUTTON' && "
                "document.activeElement.textContent.trim() === 'Run verification'"
            )
            if focused:
                break
        self.assertTrue(focused, "Run verification button was not reachable within five Tab presses")
        self.cdp.send(
            "Input.dispatchKeyEvent",
            {
                "type": "keyDown",
                "key": "Enter",
                "code": "Enter",
                "text": "\r",
                "windowsVirtualKeyCode": 13,
            },
            self.session_id,
        )
        self.cdp.send(
            "Input.dispatchKeyEvent",
            {
                "type": "keyUp",
                "key": "Enter",
                "code": "Enter",
                "windowsVirtualKeyCode": 13,
            },
            self.session_id,
        )
        self.wait_until(
            lambda: self.evaluate(
                "document.querySelector('#verification-status')?.textContent.trim() === 'Verified'"
            ),
            "keyboard activation to verify status",
        )
        self.assert_status_visible_verified()
        self.assert_post_interaction_healthy("after keyboard activation")


if __name__ == "__main__":
    unittest.main()
