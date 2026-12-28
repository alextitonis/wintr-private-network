"""Private network (TRADER_PRIVATE_NETWORK=1): every web request the engine makes goes through the trader's relay on
127.0.0.1 (src/mixrelay.js), which sends it through the Nym mixnet. Nothing in the engine has to know: requests' own sending
step is replaced. The bypass guard: a name that isn't this machine, the database or a listed exception isn't even looked up, so a request that
finds another way out fails instead of leaking. Plugins that use the internet don't run (their sandbox has its own HTTP).
"""
from __future__ import annotations

import os
import socket
from urllib.parse import urlsplit

import requests

ON = os.environ.get("TRADER_PRIVATE_NETWORK") == "1"
RELAY = f"http://127.0.0.1:{os.environ.get('TRADER_MIX_RELAY_PORT', '7071')}/fetch"
LOCAL = {"127.0.0.1", "localhost", "::1"}
# clearnet exceptions, each with its reason
CLEARNET = {"yields.llama.fi": "one public file of 3 MB (lending rates), the same for everyone: too big for the mixnet, and it names no wallet"}
DIRECT = LOCAL | set(CLEARNET) | {(urlsplit(os.environ.get("DATABASE_URL") or "").hostname or "").lower()} - {""}
LEAKS: list[str] = []
_send, _lookup = requests.Session.send, socket.getaddrinfo


def _through(self, request, **kw):
    if (urlsplit(request.url).hostname or "").lower() in LOCAL | set(CLEARNET):
        return _send(self, request, **kw)
    body = request.body.decode() if isinstance(request.body, bytes) else request.body
    ask = requests.Request("POST", RELAY, json={"url": request.url, "method": request.method, "headers": dict(request.headers), "body": body}).prepare()
    with requests.Session() as s:
        s.trust_env = False
        got = _send(s, ask, timeout=120)
    d = got.json()
    if got.status_code != 200:
        raise requests.ConnectionError(f"mixnet relay: {d.get('error')}", request=request)
    r = requests.Response()
    r.status_code, r._content, r.url, r.request, r.encoding = d["status"], d["body"].encode(), request.url, request, "utf-8"
    return r


def _guarded(host, *a, **k):
    h = (host.decode() if isinstance(host, bytes) else str(host or "")).lower()
    if h and h not in DIRECT:
        LEAKS.append(h)
        raise OSError(f"blocked: {h} is only reached through the mixnet (private network bypass guard)")
    return _lookup(host, *a, **k)


def install() -> None:
    requests.Session.send, socket.getaddrinfo = _through, _guarded


if ON:
    install()
