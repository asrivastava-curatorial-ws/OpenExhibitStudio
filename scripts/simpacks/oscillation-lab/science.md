# The model

## Mass on a spring

A mass *m* hangs from a spring of stiffness *k*. Measured from where it rests, its displacement *x* obeys Newton's second law with Hooke's law for the spring, a friction force proportional to speed (coefficient *c*), and a push of amplitude *F*₀ repeated *f* times a second:

    m x″ = −k x − c x′ + F₀ cos(2π f t)

Without friction and push it swings for ever with the period

    T₀ = 2π √(m / k)

so four times the mass doubles the period, and four times the stiffness halves it.

## Pendulum

A small heavy bob on a light rod of length *L*, under gravity *g*, with friction proportional to its angular speed (coefficient *b*):

    θ″ = −(g / L) sin θ − b θ′

The sine is kept, so wide swings are slower than the small-swing formula says:

    T₀ = 2π √(L / g)     (small swings)

At 90° the true period is about 18 % longer.

| World | g (m/s²) |
| --- | ---: |
| Earth | 9.81 |
| Moon | 1.62 |
| Mars | 3.71 |
| Jupiter | 24.79 |

## How it is computed

The equations are stepped with the fourth-order Runge–Kutta method, at least 500 steps a second. The period is timed between upward crossings of the rest position, found between two steps by straight-line interpolation.

## Checks

- Spring, *m* = 1 kg, *k* = 20 N/m: T₀ = 1.405 s; the timed period agrees to 0.001 s.
- Pendulum, *L* = 1 m on Earth, 5° swing: T₀ = 2.006 s.
- Without friction and push the energy stays constant (the "energy left" bar stays at 100 %).

## Left out

The mass of the spring and of the string, air drag that grows with the square of the speed, the stretching of the string, and the swaying of the support.
