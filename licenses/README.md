# Third-party software and data in OpenExhibit Studio

OpenExhibit Studio itself is licensed under the GNU General Public License, version 3 or (at your
option) any later version (GPL-3.0-or-later, see `LICENSE`). It ships these components, unchanged
unless the README in their folder lists a change:

| Component | Use | Licence | File |
|---|---|---|---|
| three.js 0.187 | rendering | MIT | three.js-MIT.txt |
| three-bvh-csg 0.0.19, three-mesh-bvh 0.10.1 | 3D model editing: booleans (Model workspace) | MIT | three-bvh-csg-MIT.txt, three-mesh-bvh-MIT.txt |
| Preact 11, @preact/signals | interface | MIT | preact-MIT.txt, preact-signals-MIT.txt |
| pdf.js 6 | PDF pages to pictures | Apache-2.0 | pdf.js-Apache-2.0.txt |
| JSZip 3 | PowerPoint import, 3MF files, diorama print packs | MIT (dual MIT/GPLv3, used under MIT) | jszip-MIT-or-GPLv3.md |
| js-aruco2 2 | markers (books, camera alignment) | MIT | js-aruco2-MIT.txt |
| qrcode-generator 2 | QR codes | MIT | qrcode-generator-MIT.txt |
| MediaPipe Selfie Segmentation | AI cut-out in the booth (offline) | Apache-2.0 | MediaPipe-Apache-2.0.txt |
| MediaPipe Hands, Pose and Face Mesh 0.4/0.5 (`public/vendor/hands`, `pose`, `facemesh`, from npm) | hand, body and face tracking in nodes (offline) | Apache-2.0 | MediaPipe-Apache-2.0.txt |
| Noto Sans (Latin, Devanagari, Bengali, Tamil, Telugu, Kannada) | exhibit text | SIL OFL 1.1 | Noto.txt, ../public/fonts/OFL.txt |
| JetBrains Mono | interface text | SIL OFL 1.1 | JetBrains-Mono-OFL.txt |
| Blockly 12 (firmware/blockly) | block editor for firmware | Apache-2.0 | Blockly-Apache-2.0.txt |
| Natural Earth (example 03-earth) | world map | public domain | Natural-Earth-QGIS.md |
| Ruffle 0.8 (`public/vendor/ruffle`, built from npm) | Flash (SWF) player | MIT OR Apache-2.0 | Ruffle-MIT.txt, Ruffle-Apache-2.0.txt |
| dirplayer-rs 0.8.1 (`public/vendor/dirplayer`, release download) | Shockwave (DCR/DIR) player | GPL-3.0-or-later | ../LICENSE |
| Open Media Transport VMX codec (`src-tauri/native/vmx`) | OMT video in and out | MIT | libvmx-OMT-MIT.txt |
| sse2neon (`src-tauri/native/vmx/sse2neon.h`) | the VMX codec on ARM | MIT | sse2neon-MIT.txt |
| Spout SDK: SpoutDX and shared files (`src-tauri/native/spout`, Windows build) | Spout video in and out | BSD-2-Clause | Spout-BSD-2-Clause.txt |
| Syphon framework core (`src-tauri/native/syphon`, macOS build) | Syphon video in and out | BSD-3-Clause | Syphon-BSD.txt |
| Ableton Link 3.1.5 and its C extension abl_link (`src-tauri/native/link`) | tempo and beat shared with other apps | GPL-2.0-or-later (used under GPL-3.0) | Ableton-Link-LICENSE.md |
| asio (standalone, headers in `src-tauri/native/link/asio`) | networking for Link | Boost Software License 1.0 | asio-BSL-1.0.txt |
| astronomy-engine 2.1 | Sun, Moon and planet positions, rising and setting, eclipses (Sky) | MIT | astronomy-engine-MIT.txt |
| FFmpeg and ffprobe (static GPL builds beside the app in the installers; the system's on Linux .deb) | Film: reading and writing every media format, renders | GPL-3.0-or-later (separate programs) | FFmpeg.md, installed FFmpeg-LICENSE.txt |
| d3-celestial 0.7 data (`public/sky`: stars to magnitude 8, names, constellation lines and boundaries, Messier and bright deep-sky objects; reformatted) | the planetarium's catalogue | BSD-3-Clause | d3-celestial-data-BSD-3-Clause.txt, ../public/sky/ATTRIBUTION.md |
| p5.js 1.11 | creative-coding sketches (Sketch) | LGPL-2.1 (used under GPL-3.0) | p5.js-LGPL-2.1.txt |
| acorn 8 | checking sketch code before it runs | MIT | acorn-MIT.txt |
| Planck.js 1.5, poly-decomp 0.3, polygon-clipping 0.15 | 2D physics in the Sandbox | MIT | Planck.js-MIT.txt, poly-decomp-MIT.txt, polygon-clipping-MIT.md |
| gifenc 1, webm-muxer 5, mp4-muxer 5 | GIF, WebM and MP4 export (Animate, Hologram) | MIT | gifenc-MIT.md, webm-muxer-MIT.txt, mp4-muxer-MIT.txt |
| jsQR 1.4 | reading passport QR codes with a camera | Apache-2.0 | jsQR-Apache-2.0.txt |
| Spark 2.4 (@sparkjsdev/spark) | Gaussian splats | MIT | Spark-MIT.txt |
| es-module-lexer 3 | simulation packs' modules | MIT | es-module-lexer-MIT.txt |
| Paper.js 0.17, paperjs-offset 2 | Design: shaping (weld, trim, intersect) and contours | MIT | Paper.js-MIT.txt, paperjs-offset-MIT.txt |
| harfbuzzjs 1.6 (HarfBuzz in WebAssembly) | Design: text shaping (Devanagari, Bengali, Tamil, Telugu, Kannada …) | MIT; HarfBuzz "Old MIT" | harfbuzzjs-MIT.txt, HarfBuzz-Old-MIT.txt |
| wawoff2 2 (WOFF2 and Brotli in WebAssembly) | Design: WOFF2 fonts for PDF export | MIT | WOFF2-MIT.txt, Brotli-MIT.txt |
| replicad 1.2 | Mechanics: solid modelling | MIT | replicad-MIT.txt |
| replicad-opencascadejs 1.2 (Open CASCADE Technology in WebAssembly, a separate file loaded at run time) | Mechanics: the geometry kernel, STEP and IGES | LGPL-2.1 with the Open CASCADE exception | OpenCascade-LGPL-2.1.txt, OpenCascade-LGPL-exception.txt |
| planegcs 1.3 (@salusoft89/planegcs: the FreeCAD sketch solver in WebAssembly) | Mechanics: constrained sketches | LGPL-2.0-or-later (LGPL 2.1 text) | planegcs-LGPL-2.1.txt |
| dxf-parser 1.1, @tarikjabiri/dxf 2.10 | Mechanics and Planner: DXF in and out | MIT | dxf-parser-MIT.txt, dxf-writer-tarikjabiri-MIT.md |
| MicroPython 1.29 WebAssembly port (@micropython/micropython-webassembly-pyscript) | Circuits: running MicroPython programs in the simulator | MIT | MicroPython-MIT.txt |
| Rust crates (Tauri 2, axum, tokio, rusqlite/SQLite, tokio-postgres, mysql_async, tokio-rustls, serialport, rumqttc, midir, hidapi, mdns-sd, libloading …) | core | MIT / Apache-2.0 / BSD / ISC / Zlib / MPL-2.0 / Unicode; the bundled root certificates (webpki-roots) CDLA-Permissive-2.0 | rust-crates.md |

NDI is not included. When the NDI Runtime (NDI Tools, from ndi.video) is installed on a computer,
OpenExhibit loads it at run time to send and receive NDI; NDI® is a registered trademark of Vizrt NDI AB.
The Open Media Transport protocol code (`src-tauri/src/video/omt.rs`) is a Rust port of libomtnet
(MIT, © Open Media Transport Contributors).

The LGPL components (p5.js, Open CASCADE, planegcs) are separate files of the installed program
(JavaScript and WebAssembly): they can be replaced with modified versions, and their source code
is at the addresses in their packages (npm) and in each licence's notice.

OpenExhibit reads and writes the formats of its author's other free apps — 5Dx Editor cue
control, Simulatorium simulation packs, OpenLift Studio job folders and Universal Transliterator
schemes — with its own code; nothing of theirs is copied in.
