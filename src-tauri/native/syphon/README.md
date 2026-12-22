# Syphon (vendored)

The core of the Syphon framework (server and client bases, the server directory and its messaging)
from https://github.com/Syphon/Syphon-Framework (commit f4761677a45b8034a3c2069ec0f3d2553da81fba), BSD licence
(LICENSE). Built into the OpenExhibit core on macOS by build.rs, with oex_syphon.m as a small C
interface for Rust. Pictures go through IOSurfaces from the CPU, so the OpenGL and Metal parts of
the framework are not needed.

Change: Syphon_Prefix.pch is renamed Syphon_Prefix.h (it is included as a plain header).
