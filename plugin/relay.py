import base64, hashlib, json, os, socket, struct, sys, threading

MAX, GUID = 4 * 1024 * 1024, "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def ws_send(sock, lock, op, payload=b""):
    n = len(payload)
    if n < 126:
        h = bytes((0x80 | op, 0x80 | n))
    elif n < 65536:
        h = bytes((0x80 | op, 0xFE)) + struct.pack("!H", n)
    else:
        h = bytes((0x80 | op, 0xFF)) + struct.pack("!Q", n)
    m = os.urandom(4)
    out = bytearray(payload)
    for i in range(n):
        out[i] ^= m[i & 3]
    with lock:
        sock.sendall(h + m + bytes(out))


def connect(port, auth):
    s = socket.create_connection(("127.0.0.1", port))
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    req = (
        "GET /api/experimental/client-mcp?name=scholar HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
        f"Authorization: {auth}\r\nOrigin: http://127.0.0.1:{port}\r\n\r\n"
    )
    s.sendall(req.encode("ascii"))
    buf = bytearray()
    while b"\r\n\r\n" not in buf:
        c = s.recv(4096)
        if not c or len(buf) > 65536:
            raise ValueError
        buf.extend(c)
    i = buf.index(b"\r\n\r\n")
    head, rest = bytes(buf[:i]), bytes(buf[i + 4 :])
    parts = head.split(b"\r\n", 1)[0].split()
    if len(parts) < 2 or parts[1] != b"101":
        raise ValueError
    hdr = {}
    for ln in head.split(b"\r\n")[1:]:
        k, sep, v = ln.partition(b":")
        if sep:
            hdr[k.strip().lower()] = v.strip()
    accept = base64.b64encode(hashlib.sha1((key + GUID).encode("ascii")).digest())
    if hdr.get(b"sec-websocket-accept") != accept:
        raise ValueError
    return s, rest


def main():
    try:
        cfg = json.loads(sys.stdin.buffer.readline())
        port, auth = cfg["port"], cfg["authorization"]
        if (
            not isinstance(port, int)
            or isinstance(port, bool)
            or not 1 <= port <= 65535
            or not isinstance(auth, str)
            or not auth.startswith("Basic ")
            or not auth.isascii()
            or any(c in auth for c in "\r\n\0")
        ):
            return 1
        sock, rest = connect(port, auth)
    except Exception:
        return 1
    lock, stop = threading.Lock(), threading.Event()

    def send(op, p=b""):
        ws_send(sock, lock, op, p)

    def close(code=1000, p=b""):
        try:
            send(8, p if len(p) >= 2 else struct.pack("!H", code))
        except OSError:
            pass

    def stdin_loop():
        try:
            while not stop.is_set():
                raw = sys.stdin.buffer.readline(MAX + 2)
                if not raw:
                    break
                if not raw.endswith(b"\n") and len(raw) > MAX:
                    break
                line = raw.rstrip(b"\r\n")
                if not line:
                    continue
                if len(line) > MAX:
                    break
                try:
                    line.decode("utf-8")
                    send(1, line)
                except (OSError, UnicodeDecodeError):
                    break
        finally:
            if not stop.is_set():
                stop.set()
                close(1000)
                try:
                    sock.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    threading.Thread(target=stdin_loop, daemon=True).start()
    buf = bytearray(rest)

    def read_exact(n):
        while len(buf) < n:
            c = sock.recv(65536)
            if not c:
                raise EOFError
            buf.extend(c)
        out = bytes(buf[:n])
        del buf[:n]
        return out

    frag_op, frag = None, bytearray()
    try:
        while not stop.is_set():
            h = read_exact(2)
            fin, op, masked, n = (
                bool(h[0] & 0x80),
                h[0] & 15,
                bool(h[1] & 0x80),
                h[1] & 127,
            )
            if h[0] & 0x70:
                close(1002)
                break
            if n == 126:
                n = struct.unpack("!H", read_exact(2))[0]
            elif n == 127:
                n = struct.unpack("!Q", read_exact(8))[0]
            if n > MAX or (op in (0, 1) and len(frag) + n > MAX):
                close(1009)
                break
            if masked:
                m = read_exact(4)
                p = read_exact(n)
                p = bytes(c ^ m[i & 3] for i, c in enumerate(p))
            else:
                p = read_exact(n)
            if op >= 8:
                if not fin or n > 125:
                    close(1002)
                    break
                if op == 9:
                    send(10, p)
                elif op == 8:
                    close(1000, p[:125])
                    break
                elif op != 10:
                    close(1002)
                    break
                continue
            if op == 1:
                if frag_op is not None:
                    close(1002)
                    break
                frag_op, frag = 1, bytearray(p)
            elif op == 0:
                if frag_op is None:
                    close(1002)
                    break
                frag.extend(p)
            elif op == 2:
                close(1003)
                break
            else:
                close(1002)
                break
            if fin:
                if frag_op != 1:
                    close(1002)
                    break
                try:
                    text = bytes(frag).decode("utf-8")
                except UnicodeDecodeError:
                    close(1007)
                    break
                sys.stdout.buffer.write(
                    json.dumps(json.loads(text), ensure_ascii=False).encode("utf-8")
                    + b"\n"
                )
                sys.stdout.buffer.flush()
                frag_op, frag = None, bytearray()
    except (EOFError, OSError):
        pass
    finally:
        stop.set()
        try:
            sock.close()
        except OSError:
            pass
    return 0


if __name__ == "__main__":
    os._exit(main())
