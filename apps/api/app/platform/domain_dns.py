"""DNS TXT lookup for custom-domain ownership verification (stdlib only).

No new dependency: one DNS query, built and parsed by hand, sent ONLY to the
system resolver from /etc/resolv.conf (never to a caller-chosen server, so
this cannot be aimed at internal services). The queried name is a validated
hostname under `_fss-verify.`, the reply must come from the resolver we asked
with the query id we sent, and parsing is bounded (label/pointer limits), so
a hostile or broken answer can only fail verification, never hang or crash
the platform service. Tests monkeypatch `lookup_txt`.
"""

import asyncio
import secrets
import socket
import struct
import time

# One TOTAL deadline for the whole lookup (UDP + CNAME hop + TCP retry):
# junk packets from the wrong source and a dripping TCP reply must not be
# able to hold the verify request (and its DB transaction) open (S4).
DNS_TIMEOUT_SECONDS = 3.0
_TYPE_TXT = 16
_TYPE_CNAME = 5
_CLASS_IN = 1
_MAX_NAME_JUMPS = 16


class DnsLookupError(Exception):
    """The TXT records could not be read (no resolver, timeout, bad reply)."""


def _system_resolver() -> str:
    """First nameserver in /etc/resolv.conf; no hardcoded public fallback."""
    try:
        with open("/etc/resolv.conf", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                parts = line.split()
                if len(parts) >= 2 and parts[0] == "nameserver":
                    return parts[1]
    except OSError:
        pass
    raise DnsLookupError("no system DNS resolver is configured")


def _encode_name(name: str) -> bytes:
    out = bytearray()
    for label in name.rstrip(".").split("."):
        raw = label.encode("ascii")  # hostnames are IDNA/punycode by now
        if not 0 < len(raw) <= 63:
            raise DnsLookupError("invalid DNS name")
        out.append(len(raw))
        out += raw
    out.append(0)
    return bytes(out)


def _read_name(packet: bytes, offset: int) -> tuple[str, int]:
    """A possibly-compressed DNS name and the offset just past it in place."""
    labels: list[str] = []
    next_offset: int | None = None
    jumps = 0
    while True:
        if offset >= len(packet):
            raise DnsLookupError("truncated DNS reply")
        length = packet[offset]
        if length == 0:
            offset += 1
            break
        if length & 0xC0 == 0xC0:  # compression pointer
            if offset + 1 >= len(packet):
                raise DnsLookupError("truncated DNS reply")
            pointer = ((length & 0x3F) << 8) | packet[offset + 1]
            if next_offset is None:
                next_offset = offset + 2
            jumps += 1
            if jumps > _MAX_NAME_JUMPS or pointer >= len(packet):
                raise DnsLookupError("invalid DNS name compression")
            offset = pointer
            continue
        if length & 0xC0 or offset + 1 + length > len(packet):
            raise DnsLookupError("invalid DNS label")
        labels.append(packet[offset + 1 : offset + 1 + length].decode("ascii", "replace"))
        offset += 1 + length
    return ".".join(labels), (next_offset if next_offset is not None else offset)


def _parse_answers(packet: bytes, query_id: int) -> tuple[list[str], str | None, bool]:
    """(TXT values, CNAME target, truncated) from one DNS reply packet."""
    if len(packet) < 12:
        raise DnsLookupError("short DNS reply")
    reply_id, flags, qdcount, ancount = struct.unpack(">HHHH", packet[:8])
    if reply_id != query_id or not flags & 0x8000:  # not a response to our query
        raise DnsLookupError("unexpected DNS reply")
    if flags & 0x000F not in (0, 3):  # SERVFAIL etc.; NXDOMAIN (3) = no records
        raise DnsLookupError("DNS resolver returned an error")
    truncated = bool(flags & 0x0200)
    offset = 12
    for _ in range(qdcount):
        _, offset = _read_name(packet, offset)
        offset += 4
        if offset > len(packet):
            raise DnsLookupError("truncated DNS reply")
    txt_values: list[str] = []
    cname_target: str | None = None
    for _ in range(ancount):
        _, offset = _read_name(packet, offset)
        if offset + 10 > len(packet):
            raise DnsLookupError("truncated DNS reply")
        rtype, _rclass, _ttl, rdlength = struct.unpack(">HHIH", packet[offset : offset + 10])
        offset += 10
        rdata = packet[offset : offset + rdlength]
        if len(rdata) != rdlength:
            raise DnsLookupError("truncated DNS reply")
        if rtype == _TYPE_TXT:
            # One or more length-prefixed character-strings, joined (RFC 1035).
            chunks: list[bytes] = []
            pos = 0
            while pos < len(rdata):
                size = rdata[pos]
                chunks.append(rdata[pos + 1 : pos + 1 + size])
                pos += 1 + size
            txt_values.append(b"".join(chunks).decode("utf-8", "replace"))
        elif rtype == _TYPE_CNAME:
            cname_target, _ = _read_name(packet, offset)
        offset += rdlength
    return txt_values, cname_target, truncated


def _remaining(deadline: float) -> float:
    left = deadline - time.monotonic()
    if left <= 0:
        raise DnsLookupError("DNS lookup timed out")
    return left


def _recv_exactly(tcp: socket.socket, size: int, deadline: float) -> bytes:
    body = b""
    while len(body) < size:
        tcp.settimeout(_remaining(deadline))  # a drip cannot reset the clock
        chunk = tcp.recv(size - len(body))
        if not chunk:
            raise DnsLookupError("short DNS reply")
        body += chunk
    return body


def _query_sync(name: str, resolver: str, deadline: float) -> tuple[list[str], str | None]:
    """One TXT query over UDP, retried over TCP only when truncated."""
    query_id = secrets.randbelow(65536)
    packet = struct.pack(">HHHHHH", query_id, 0x0100, 1, 0, 0, 0)
    packet += _encode_name(name) + struct.pack(">HH", _TYPE_TXT, _CLASS_IN)
    family = socket.AF_INET6 if ":" in resolver else socket.AF_INET
    with socket.socket(family, socket.SOCK_DGRAM) as udp:
        udp.settimeout(_remaining(deadline))
        udp.sendto(packet, (resolver, 53))
        while True:
            udp.settimeout(_remaining(deadline))  # wrong-source junk: same clock
            data, addr = udp.recvfrom(4096)
            if addr[0] == resolver and addr[1] == 53:
                break  # ignore anything not from the resolver we asked
    txt_values, cname_target, truncated = _parse_answers(data, query_id)
    if not truncated:
        return txt_values, cname_target
    with socket.create_connection((resolver, 53), timeout=_remaining(deadline)) as tcp:
        tcp.settimeout(_remaining(deadline))
        tcp.sendall(struct.pack(">H", len(packet)) + packet)
        (size,) = struct.unpack(">H", _recv_exactly(tcp, 2, deadline))
        body = _recv_exactly(tcp, size, deadline)
    txt_values, cname_target, _ = _parse_answers(body, query_id)
    return txt_values, cname_target


def _lookup_txt_sync(name: str, deadline: float | None = None) -> list[str]:
    if deadline is None:
        deadline = time.monotonic() + DNS_TIMEOUT_SECONDS
    resolver = _system_resolver()
    try:
        txt_values, cname_target = _query_sync(name, resolver, deadline)
        if not txt_values and cname_target:  # follow one CNAME hop, no chains
            txt_values, _ = _query_sync(cname_target, resolver, deadline)
    except DnsLookupError:
        raise
    except (OSError, UnicodeError) as exc:
        raise DnsLookupError("DNS lookup failed") from exc
    return txt_values


async def lookup_txt(name: str) -> list[str]:
    """All TXT values at `name` ([] when none). Raises DnsLookupError.

    Runs in a thread so the blocking socket never stalls the event loop.
    """
    return await asyncio.to_thread(_lookup_txt_sync, name)
