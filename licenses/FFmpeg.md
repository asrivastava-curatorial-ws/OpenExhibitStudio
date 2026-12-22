# FFmpeg in OpenExhibit Studio

The Film workspace reads and writes media through FFmpeg and ffprobe (https://ffmpeg.org), run as
separate programs (never linked into OpenExhibit).

* **Windows installer, macOS app, Linux AppImage**: static GPL builds of FFmpeg sit beside the app
  (`ffmpeg`, `ffprobe`), fetched at build time by `scripts/fetch-ffmpeg.mjs`:
  * Windows and Linux: the `*-gpl` builds of BtbN/FFmpeg-Builds (https://github.com/BtbN/FFmpeg-Builds);
    their sources and build scripts are published there.
  * macOS: the builds of https://evermeet.cx/ffmpeg/ (Intel; Apple silicon Macs run them through Rosetta 2).
  The licence text that came with the build is installed as `licenses/FFmpeg-LICENSE.txt`.
* **Linux .deb**: the system's `ffmpeg` package (a dependency of the package).

These builds are under the GNU General Public License, version 3 or later, because they include
GPL libraries (x264, x265 and others). OpenExhibit Studio is GPL-3.0-or-later as well (`LICENSE`).
The source code of FFmpeg: https://ffmpeg.org/download.html#get-sources (git: https://git.ffmpeg.org/ffmpeg.git).

Without a bundled FFmpeg the app looks for one on the computer (the `OEX_FFMPEG` environment
variable, Film → Settings, the PATH, and the usual places of package managers). Without any, the
Film workspace still edits, grades and mixes what the viewer can play, and renders MP4 or WebM with
the viewer's own encoders.
