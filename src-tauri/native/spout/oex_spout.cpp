// C interface to SpoutDX for the OpenExhibit core (Rust). Pictures go in and out as 8-bit BGRA or
// RGBA pixels; SpoutDX does the DirectX 11 texture sharing.
#include "SpoutDX.h"
#include <cstring>

extern "C" {

void* oex_spout_sender(const char* name) {
    spoutDX* s = new spoutDX();
    if (!s->OpenDirectX11()) { delete s; return nullptr; }
    s->SetSenderName(name);
    return s;
}

// Pixels in BGRA order (Spout's usual texture format), rows top first.
int oex_spout_send(void* p, const unsigned char* bgra, unsigned int w, unsigned int h) {
    return static_cast<spoutDX*>(p)->SendImage(bgra, w, h) ? 1 : 0;
}

void oex_spout_sender_free(void* p) {
    spoutDX* s = static_cast<spoutDX*>(p);
    s->ReleaseSender();
    s->CloseDirectX11();
    delete s;
}

void* oex_spout_receiver(const char* name) {
    spoutDX* r = new spoutDX();
    if (!r->OpenDirectX11()) { delete r; return nullptr; }
    r->SetReceiverName(name);
    return r;
}

// -1: no sender; 0: no new frame; 1: a new frame in buf (w, h and the DXGI format set);
// 2: the sender is w × h and buf is too small or it changed (call again with a w·h·4 buffer).
int oex_spout_receive(void* p, unsigned char* buf, unsigned int cap, unsigned int* w, unsigned int* h, unsigned int* fmt) {
    spoutDX* r = static_cast<spoutDX*>(p);
    unsigned int sw = r->GetSenderWidth(), sh = r->GetSenderHeight();
    bool fits = sw > 0 && sh > 0 && (unsigned long long)sw * sh * 4 <= cap;
    if (!r->ReceiveImage(fits ? buf : nullptr, sw, sh, false, false)) return -1;
    if (r->IsUpdated() || !fits) {
        *w = r->GetSenderWidth();
        *h = r->GetSenderHeight();
        *fmt = (unsigned int)r->GetSenderFormat();
        return (*w > 0 && *h > 0) ? 2 : -1;
    }
    *w = sw;
    *h = sh;
    *fmt = (unsigned int)r->GetSenderFormat();
    return r->IsFrameNew() ? 1 : 0;
}

void oex_spout_receiver_free(void* p) {
    spoutDX* r = static_cast<spoutDX*>(p);
    r->ReleaseReceiver();
    r->CloseDirectX11();
    delete r;
}

// Names of the senders on this computer, separated by '\n'. Returns the length written.
int oex_spout_senders(char* out, int cap) {
    spoutDX s;
    int n = s.GetSenderCount();
    int len = 0;
    char name[256];
    for (int i = 0; i < n; i++) {
        if (!s.GetSender(i, name, 256)) continue;
        int l = (int)strlen(name);
        if (len + l + 2 > cap) break;
        if (len) out[len++] = '\n';
        memcpy(out + len, name, l);
        len += l;
    }
    if (len < cap) out[len] = 0;
    return len;
}

}
