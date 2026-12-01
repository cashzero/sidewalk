"""Shared cab-over body, glazing and wraparound front valance."""
from vehicle_mesh import FRAME, IVORY, STEEL, driver_seat

BLUE = 0x50758D
LIGHT_BLUE = 0x65869A
DARK_BLUE = 0x405966


def front_apron(mesh, trim=DARK_BLUE, step_setback=0):
    # The full-width valance wraps back to the front wheel openings.
    stations = [
        (4.25, 2.48, 0.57, 1.18), (4.82, 2.50, 0.54, 1.23),
        (4.985, 2.50, 0.55, 1.255), (5.04, 2.35, 0.598, 1.205),
    ]
    rings = [mesh.ring((0, (low + high) / 2, z), w, high - low, 0.072) for z, w, low, high in stations]
    faces = [(base + i, base + (i + 1) % 8, base + 8 + (i + 1) % 8, base + 8 + i)
             for base in range(0, 24, 8) for i in range(8)]
    mesh.add([p for ring in rings for p in ring], [tuple(reversed(range(8))), *faces, tuple(range(24, 32))], trim)
    mesh.section((0, 0.88, 5.047), (1.53, 0.16, 0.055), 0.031, FRAME)
    for y in (0.849, 0.912):
        mesh.box((0, y, 5.079), (1.36, 0.014, 0.020), trim)
    mesh.section((0, 0.739, 5.044), (0.45, 0.11, 0.046), 0.015, FRAME)
    mesh.box((0, 0.74, 5.073), (0.31, 0.074, 0.013), STEEL)

    wheel_opening = [(2.96, 0.96), (3.10, 1.021), (3.29, 1.094), (3.50, 1.119),
                     (3.72, 1.084), (3.91, 0.982), (4.03, 0.80), (4.13, 0.62), (4.25, 0.57)]
    for side in (-1, 1):
        # The lip traces the front tyre with room for it to steer inside the opening.
        strip = [(side * 1.24, low, z) for z, low in wheel_opening]
        upper = [(side * 1.232, 1.215, z) for z, _ in wheel_opening]
        inside = [(side * 1.188, low + 0.035, z) for z, low in wheel_opening]

        for a, b, c, d, e, f in zip(strip, strip[1:], upper, upper[1:], inside, inside[1:]):
            outer_face = (a, c, d, b)
            lip_face = (e, a, b, f)
            cap_face = (c, (side * 1.167, 1.223, c[2]), (side * 1.167, 1.223, d[2]), d)
            mesh.quad(*(outer_face if side == 1 else reversed(outer_face)), trim)
            mesh.quad(*(lip_face if side == 1 else reversed(lip_face)), FRAME)
            mesh.quad(*(cap_face if side == 1 else reversed(cap_face)), trim)
        mesh.section((side * 1.132, 1.077, 2.94 - step_setback), (0.25, 0.175, 0.32), 0.043, trim)
        mesh.box((side * 1.17, 1.037, 2.936 - step_setback), (0.23, 0.051, 0.30), STEEL)
        mesh.box((side * 1.186, 0.842, 2.855 - step_setback), (0.25, 0.057, 0.30), STEEL)
        mesh.section((side * 1.003, 0.826, 5.043), (0.228, 0.105, 0.051), 0.028, FRAME)
        mesh.section((side * 1.003, 0.827, 5.076), (0.165, 0.064, 0.027), 0.018, IVORY)


def truck_cab(body, glass, headlamp, colors=(BLUE, LIGHT_BLUE, DARK_BLUE)):
    cab_paint, roof_paint, trim = colors
    # A cab-over layout with a nearly vertical front, stepped grille and distinct door apertures.
    body.section((0, 1.55, 3.92), (2.34, 0.86, 2.04), 0.105, cab_paint)
    body.section((0, 2.86, 3.77), (2.33, 0.22, 1.83), 0.09, cab_paint)
    body.section((0, 2.99, 3.81), (2.11, 0.09, 1.64), 0.036, roof_paint)
    body.section((0, 1.97, 4.76), (2.23, 0.12, 0.36), 0.038, trim)
    body.box((0, 2.24, 2.96), (2.27, 0.56, 0.125), cab_paint)
    body.box((0, 2.69, 2.96), (2.27, 0.15, 0.125), cab_paint)
    body.box((0, 2.55, 2.957), (1.21, 0.26, 0.082), trim)
    body.section((0, 1.499, 4.943), (1.54, 0.45, 0.104), 0.061, FRAME)
    body.section((0, 1.778, 4.956), (1.56, 0.083, 0.078), 0.023, trim)
    for i in range(5):
        body.box((0, 1.333 + i * 0.077, 5.003), (1.43 if i not in (0, 4) else 1.36, 0.023, 0.036), STEEL)
    for side in (-1, 1):
        x = side * 1.157
        body.section((side * 1.01, 1.459, 4.932), (0.38, 0.39, 0.147), 0.037, trim)
        headlamp.section((side * 1.005, 1.457, 5.016), (0.28, 0.141, 0.047), 0.024, IVORY)
        headlamp.section((side * 1.005, 1.342, 5.016), (0.22, 0.057, 0.040), 0.018, IVORY)
        body.section((side * 1.013, 1.588, 5.012), (0.26, 0.075, 0.048), 0.016, 0xBF8629)
        body.box((x, 1.67, 3.687), (0.039, 0.50, 1.28), trim)
        body.box((side * 1.181, 1.70, 3.687), (0.032, 0.44, 1.22), cab_paint)
        body.box((side * 1.207, 1.848, 3.236), (0.028, 0.046, 0.20), FRAME)
        # Separate the quarter-light from the door glass.
        body.cylinder((side * 1.06, 1.985, 4.87), (side * 1.09, 2.80, 4.62), 0.068, cab_paint, 7)
        body.cylinder((x, 1.945, 3.06), (x, 2.80, 3.06), 0.057, cab_paint, 7)
        body.cylinder((side * 1.12, 2.06, 4.35), (side * 1.13, 2.79, 4.40), 0.027, FRAME, 6)
        body.box((side * 1.137, 2.012, 3.855), (0.078, 0.08, 1.53), FRAME)
        glass.quad((side * 1.12, 2.05, 4.34), (side * 1.11, 2.76, 4.373),
                   (side * 1.126, 2.76, 3.11), (side * 1.126, 2.05, 3.11), IVORY)
        glass.quad((side * 1.106, 2.05, 4.81), (side * 1.10, 2.76, 4.585),
                   (side * 1.11, 2.76, 4.422), (side * 1.118, 2.05, 4.392), IVORY)
        body.cylinder((side * 1.09, 2.51, 4.55), (side * 1.37, 2.51, 4.55), 0.025, FRAME, 6)
        body.cylinder((side * 1.37, 2.50, 4.55), (side * 1.37, 2.13, 4.62), 0.026, FRAME, 6)
        body.section((side * 1.37, 2.29, 4.60), (0.118, 0.28, 0.14), 0.045, FRAME)
        body.section((side * 1.37, 2.095, 4.63), (0.098, 0.10, 0.108), 0.030, FRAME)
        body.cylinder((side * 0.60, 2.039, 4.882), (side * 0.47, 2.19, 4.842), 0.011, FRAME, 5)
        body.cylinder((side * 0.79, 2.16, 4.861), (side * 0.25, 2.20, 4.842), 0.013, FRAME, 5)
    glass.quad((-1.032, 2.027, 4.857), (1.032, 2.027, 4.857),
               (1.038, 2.760, 4.642), (-1.038, 2.760, 4.642), IVORY)
    body.box((0, 2.786, 4.636), (2.22, 0.069, 0.09), FRAME)
    body.box((0, 1.95, 4.59), (2.08, 0.13, 0.43), FRAME)
    body.section((0.12, 1.98, 4.27), (0.35, 0.13, 0.28), 0.028, FRAME)
    body.box((0.58, 1.53, 3.63), (0.44, 0.14, 0.43), FRAME)
    body.section((0.58, 1.79, 3.49), (0.45, 0.48, 0.13), 0.052, FRAME)
    driver_seat(body, -0.58, 1.15, 3.88, 1.95, True)
