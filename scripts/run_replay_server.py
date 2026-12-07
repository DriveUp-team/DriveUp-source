"""Local browser demonstration. Block outbound sockets before importing the app."""
import ipaddress
from pathlib import Path
import socket
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))


def allow_loopback(address):
    try:
        return isinstance(address, tuple) and ipaddress.ip_address(address[0]).is_loopback
    except ValueError:
        return False


def block_external_network():
    original_connect, original_connect_ex = socket.socket.connect, socket.socket.connect_ex
    original_dns = socket.getaddrinfo
    def connect(sock, address):
        if not allow_loopback(address):
            raise OSError("external network disabled in replay server")
        return original_connect(sock, address)
    def connect_ex(sock, address):
        if not allow_loopback(address):
            raise OSError("external network disabled in replay server")
        return original_connect_ex(sock, address)
    def resolve(host, *args, **kwargs):
        if host not in {None, "localhost", "127.0.0.1", "::1"}:
            raise OSError("external DNS disabled in replay server")
        return original_dns(host, *args, **kwargs)
    socket.socket.connect, socket.socket.connect_ex, socket.getaddrinfo = connect, connect_ex, resolve


if __name__ == "__main__":
    block_external_network()
    from app.main import create_app
    from app.replay import ReplayProvider
    import uvicorn
    app = create_app(db_path=ROOT / "data/private/browser_replay.db", mode="replay",
                     replay_provider=ReplayProvider(ROOT / "data/private"))
    print("REPLAY only; external sockets/DNS blocked; no live Kakao calls or driving rewards.", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=8000, proxy_headers=False, access_log=False)
