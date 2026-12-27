# Model Browser Bridge

Control a local Firefox browser from Pi or an MCP client on Linux. The Firefox extension communicates with a Python Native Messaging host through a Unix socket. The Pi tool is called `firefox`. The MCP server exposes `browser`. Both use [the same schema](tool.json).

## Access and privacy

The extension uses the current Firefox profile and can interact with authenticated sites. Use a separate profile for untrusted tasks. Grant access only to trusted clients and models. Tab ownership separates client sessions within the bridge, but processes running under the same OS account can access the local socket. Use the toolbar popup to pause automation, share a tab or revoke access. Treat page content as untrusted input.

## Setup

Use Firefox and Python 3 on the same Linux machine as the client. The host and MCP server use the Python standard library. Run these commands from the repository root. Check for an existing host registration before creating one.

```sh
chmod u+x native-host.py
python3 - <<'PY'
import json
from pathlib import Path
path = Path.home() / ".mozilla/native-messaging-hosts/pi_firefox_bridge.json"
path.parent.mkdir(parents=True, exist_ok=True)
with path.open("x") as out:
    json.dump(dict(name="pi_firefox_bridge", description="Model Browser Bridge",
                   path=str(Path("native-host.py").resolve()), type="stdio",
                   allowed_extensions=["pi-browser@local"]), out)
PY
```

For development, use a separate Firefox profile. Open `about:debugging#/runtime/this-firefox`, choose Load Temporary Add-on and select `addon/manifest.json`. A regular permanent installation requires a Mozilla-signed XPI. Updating source files alone does not update an installed extension.

For MCP stdio, configure `python3` as the command and the absolute path to `mcp-server.py` as its only argument. For Pi, create these links if the paths are free and reload Pi.

```sh
mkdir -p "$HOME/.pi/agent/extensions"
ln -sT "$PWD" "$HOME/.pi/agent/firefox-bridge"
ln -sT "$PWD/pi/firefox.ts" "$HOME/.pi/agent/extensions/firefox.ts"
```

## Check the connection

Call `status`, then `new_tab` with an HTTP or HTTPS URL. Use `inspect` to find controls, `read` for text and `close` to release the tab. Browser extensions that modify site styles also affect screenshots. Synthetic input may behave differently from physical input.

## Finding buttons and links in 2.3.0

Check the extension version with `status`. Use `inspect` with `control=*` to list rendered controls, or use a caption to count exact matches regardless of case and repeated whitespace. The search covers buttons, links, equivalent ARIA roles and button inputs in the current document and open shadow roots. It checks text, labels and titles. For frames, first choose the document using `frame_id`.

```json
{"action":"inspect","selector":"control=Slow download"}
```

Check the count, disabled state and position. With multiple results, use the indexed selector returned by the search. Indexes start at zero and follow the current DOM order for the caption before role, label or placeholder filters. Captions ending in the index syntax and sensitive fields may have no suggested selector. Inspect again if the page changed. For example, to bring the first result into view for a screenshot, then activate it, send these requests separately.

```json
{"action":"scroll","selector":"control=Slow download >> nth=0"}
{"action":"screenshot"}
{"action":"click","selector":"control=Slow download >> nth=0"}
```

A unique match needs no index. A selector click scrolls automatically and calls the element's click method. `inViewport` reports rectangle intersection, so an overlay may still cover a control. Check the resulting page or download before repeating a click. A normal `click_at` reports the hit target when the page can be read afterwards. Closed shadow roots, virtualized items yet to be rendered and trusted input requirements may need manual interaction.

## Coordinate input in 2.2.0

Install the matching extension and reload the client schema. Use coordinates in the original screenshot, measured from its top left. Request a fresh screenshot before each gesture.

```json
{"action":"screenshot"}
{"action":"click_at","x":120,"y":90}
{"action":"screenshot"}
{"action":"drag","x":120,"y":90,"to_x":340,"to_y":180}
```

A drag follows a straight line in one document. It sends pointer and mouse events or HTML drag events for explicit draggable elements. A drop target must cancel dragover to accept the drop. During a synchronous canvas gesture, the bridge temporarily emulates pointer capture for the synthetic mouse on that canvas and removes its methods afterwards. This does not create trusted input. Cross-document drags, long presses and gestures that require native OS input are unsupported.

For a smoke test, open a local canvas that captures the pointer on pointerdown. Verify one click paints at the specified position, a drag draws a continuous stroke, and a second gesture without another screenshot is rejected. Then drag a draggable card onto a drop zone and check its text. Repeat with both clients.

## Inspection and input

Commands have a 30-second budget including queue time. After a timeout, check the tab before retrying. Firefox may already have applied an action. Status and ping bypass the queue and omit viewport details if unavailable within one second.

- `status` reports extension and client versions, available actions and, when a page is active, viewport size, device pixel ratio and zoom. Reload the Pi extension and restart the MCP client after switching versions.
- `wait` accepts a selector or visible text and an optional state of `visible`, `hidden`, `attached` or `detached`. The default timeout is 5000 ms, with a maximum of 20000 ms.
- `inspect` includes canvas elements, bounds in CSS pixels, focus, form state and a center-point overlap check. Use `styles` for computed colors, typography, transforms and SVG paint. Select by CSS, a text filter like `li:has-text("Task") button`, or exact `role`, `label` and `placeholder` fields. These are DOM heuristics, not a complete accessibility tree.
- `screenshot` accepts `selector` to crop to the visible portion of an element and `max_width` for downscaling. Coordinate commands reject changed views and moved controls. A dynamic page can still change in place. Prefer selectors for consequential actions.
- `click` and `click_at` support `count: 2`, `button: "right"`, `ctrl` and `shift`. Right clicks dispatch a page context menu event. Browser chrome and native menus remain outside the bridge. Use `key` for editing, including `Control+a`, `Control+z` and `Control+Shift+z`.
- `console` returns up to 50 recent messages in memory from the managed top-level page. Use `clear: true` to read and then clear them. The extension listens for runtime errors, rejected promises and resource failures and temporarily wraps writable console warning/error methods. Very early events, detached resources, workers and cross-origin frames may be missed. Logging stops on page exit, pause and release. Resume starts a fresh buffer.
- Pause applies independently to global control and individual handoffs. Resuming global control keeps individual handoffs paused. A command already delivered to the page cannot be undone by revoking access.

Field filtering and diagnostic redaction are best effort. Page text, screenshots, addresses and messages may contain private information. Use trusted clients only. Keep sensitive pages out of managed tabs.

## Regression tests

Run `python3 tests/run.py` from the checkout with Firefox, Python 3.9+, Node.js and the local Native Messaging registration above. The suite uses a disposable Firefox profile and a separate runtime directory with a loopback-only fixture server. It tests MCP, coordinate input, forms, selectors, diagnostics and session isolation. A Node test simulates popup races and restoration. The Pi integration test uses a global npm installation of Pi and the configured Pi links. It is skipped if Pi is absent.

Run `python3 tests/timeout.py` separately to test queue recovery with a blocked page in a disposable profile. This takes about 35 seconds.
