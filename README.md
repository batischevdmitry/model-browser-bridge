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
