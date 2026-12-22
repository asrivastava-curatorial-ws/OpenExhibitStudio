# The model

Two bodies under Newton's gravity: a star much heavier than its planet, so the star stays put. In astronomical units (AU) and years, the Sun's gravity is *G M* = 4π² AU³/yr², and

    r″ = −G M r / |r|³

is stepped with the fourth-order Runge–Kutta method (at least 2000 steps per simulated year).

Thrown at the speed of a circular orbit, √(G M / r), the planet circles. Slower or faster (below √2 times that speed) it follows an **ellipse** with the star at one focus (Kepler's first law). The line from the star sweeps **equal areas in equal times** (the second law: angular momentum is kept). The year grows with the size of the orbit: *T*² = *a*³ / *M* in years, AU and solar masses (the third law). At √2 times the circular speed or more, the planet escapes.

Speeds are shown in km/s: 1 AU/yr = 4.74 km/s. The Earth moves at about 29.8 km/s.

## Checks

- Distance 1 AU, speed 1, one solar mass: a circle, a year of 1.00 year, 29.8 km/s.
- Speed 0.7 at 1 AU: an ellipse with e = 0.51, a = 0.66 AU, a year of 0.54 years.

## Left out

The pull of the planet on the star, other planets, and relativity.
