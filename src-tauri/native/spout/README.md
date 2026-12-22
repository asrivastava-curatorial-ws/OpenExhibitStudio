# Spout (vendored)

SpoutDX and the shared Spout SDK files from https://github.com/leadedge/Spout2
(commit 2bd42d21cd1825b2fd61224d914c555e59545ab5), BSD 2-Clause licence (LICENSE). Built into the OpenExhibit core on
Windows by build.rs, with oex_spout.cpp as a small C interface for Rust.

Change: SpoutUtils.h skips its Common Controls manifest pragma when OEX_APP_MANIFEST is defined (the
app's manifest already has that dependency).
