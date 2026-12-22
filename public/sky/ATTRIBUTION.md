# Sky data

Built by scripts/make-sky-data.ts from the data of d3-celestial 0.7.35 (Copyright (c) 2015, Olaf Frohn; BSD-3-Clause:
redistribution with this notice, the conditions and the disclaimer of its LICENSE, which is in
licenses/d3-celestial-data-BSD-3-Clause.txt).
Its sources:

- Stars to magnitude 8 (positions J2000, magnitudes, colour indexes): XHIP, an extended Hipparcos compilation (Anderson
  & Francis 2012, VizieR V/137D).
- Star names and designations: HD-DM-GC-HR-HIP-Bayer-Flamsteed cross index (Kostjuk 2002, VizieR IV/27A), FK5-SAO-HD-common
  name cross index (Smith 1996, VizieR IV/22), IAU star names.
- Constellation lines and label places: the IAU constellation pages, with changes by Olaf Frohn.
- Constellation boundaries: Davenhall & Leggett 1989, VizieR VI/49.
- Messier objects: H. Frommert, SEDS Messier database. Other bright clusters and nebulae: chosen by Olaf Frohn.

stars.bin holds 41411 stars. The Milky Way picture (milkyway.jpg) is drawn by the script from a simple model of the
galaxy (not from photographs). Positions of the Sun, Moon and planets are computed with astronomy-engine (MIT).
