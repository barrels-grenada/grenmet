import contextlib
import socket

import pytest

from tests.network_guard import NetworkBlockedError


def test_guard_blocks_outside_hosts_and_names_the_host() -> None:
    with pytest.raises(NetworkBlockedError, match=r"example\.com"):
        socket.getaddrinfo("example.com", 443)
    with pytest.raises(NetworkBlockedError, match=r"example\.org"):
        socket.create_connection(("example.org", 80), timeout=1)
    with pytest.raises(NetworkBlockedError, match=r"93\.184\.216\.34"):
        socket.socket().connect(("93.184.216.34", 80))


def test_guard_allows_loopback() -> None:
    socket.getaddrinfo("localhost", 5432)


@pytest.mark.allow_network
def test_allow_network_marker_lifts_the_guard() -> None:
    # Resolution of a name may fail offline, but never with the guard's error.
    with contextlib.suppress(OSError):
        socket.getaddrinfo("example.com", 443)


def test_guard_lets_address_literals_resolve_but_not_connect() -> None:
    # SSRF checks resolve literals such as 10.0.0.1 without touching the network.
    socket.getaddrinfo("10.1.2.3", None)
    socket.getaddrinfo("0x7f000001", None)
    with pytest.raises(NetworkBlockedError, match=r"10\.1\.2\.3"):
        socket.create_connection(("10.1.2.3", 80), timeout=1)


def test_guard_fails_invalid_names_like_dns() -> None:
    with pytest.raises(socket.gaierror):
        socket.getaddrinfo("no-such-host.invalid", None)


def test_blocked_call_inside_fail_open_except_exception_still_fails() -> None:
    swallowed = False
    try:
        try:
            socket.create_connection(("example.net", 80), timeout=1)
        except Exception:
            # Mimics the fail-open handlers in src/auth/lockout.py.
            swallowed = True
    except NetworkBlockedError:
        pass
    assert not swallowed


def test_guard_blocks_udp_sendto() -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        with pytest.raises(NetworkBlockedError, match=r"203\.0\.113\.5"):
            sock.sendto(b"x", ("203.0.113.5", 53))
    finally:
        sock.close()
