# VMX codec (vendored)

The video codec of Open Media Transport, from https://github.com/openmediatransport/libvmx
(commit 31724bb96530325a989bc157c8e07538d6f1c4db), MIT licence (LICENSE.txt).
Compiled into the OpenExhibit core by build.rs; the AVX2 file alone is built with AVX2 enabled
(the codec checks the CPU before using it). sse2neon.h (MIT) maps SSE to NEON on ARM.
