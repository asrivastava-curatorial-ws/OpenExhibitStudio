import socket, struct

def osc(port, addr, *args):
    """Minimal OSC message sender (floats and ints)."""
    def pad(b):
        return b + b"\0" * (4 - len(b) % 4)
    tags = "," + "".join("f" if isinstance(a, float) else "i" for a in args)
    data = pad(addr.encode()) + pad(tags.encode())
    for a in args:
        data += struct.pack(">f", a) if isinstance(a, float) else struct.pack(">i", a)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.sendto(data, ("127.0.0.1", port))
    s.close()


