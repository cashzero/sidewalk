"""Build the ambient traffic fleet with three hand-authored levels of detail."""
from dataclasses import dataclass
from math import cos, pi, sin, sqrt, tau
from pathlib import Path
import sys

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_lod import triangles
from vehicle_mesh import Mesh, blender_point, material, pivot, rgb
from city_bodywork import passenger_shell


GRAPHITE = 0x28333A
BLACK = 0x1D252B
WINDOW = 0x354B5A
STEEL = 0xA7B1B4
IVORY = 0xE8E9DF
AMBER = 0xD8A83F


@dataclass(frozen=True)
class Car:
    # Lower body stations: z, half width, shoulder height, underside height.
    body: tuple
    # Cabin corners, from rear to front: sill (z, half width, y), roof (z, half width, y).
    rear: tuple
    front: tuple
    panes: tuple
    axles: tuple
    track: float
    radius: float
    tyre_width: float
    paint: int
    head: float
    tail: float


@dataclass(frozen=True)
class Passenger:
    body: tuple
    sills: tuple
    roof: tuple
    axles: tuple
    track: float
    radius: float
    tyre_width: float
    paint: int


TAXI = Car(
    ((-2.24, .76, .77, .40), (-2.09, .88, .89, .26), (-1.66, .91, .92, .25),
     (-.65, .90, .93, .25), (.65, .89, .91, .25), (1.68, .90, .87, .25),
     (2.13, .83, .81, .27), (2.24, .72, .76, .37)),
    ((-1.64, .77, .91), (-.99, .67, 1.46)),
    ((1.02, .76, .89), (.32, .645, 1.47)),
    (0, .41, .57, 1), (-1.35, 1.35), .77, .33, .215, 0x567988, .675, .677,
)
SEDAN = Passenger(
    ((-2.24, .829, .813, .43), (-2.02, .913, .897, .27), (-1.47, .934, .936, .22),
     (-.69, .925, .911, .208), (.50, .915, .894, .214), (1.24, .926, .895, .24),
     (1.85, .937, .834, .26), (2.24, .870, .746, .37)),
    (-1.54, 1.24), ((-.84, .641, 1.382), (.27, .652, 1.40)),
    (-1.35, 1.35), .77, .33, .215, 0x567988,
)
SUV = Passenger(
    ((-2.25, .863, .989, .48), (-2.07, .923, 1.061, .34), (-1.55, .950, 1.106, .265),
     (-.50, .926, 1.076, .26), (.58, .914, 1.049, .26), (1.18, .943, 1.059, .28),
     (1.87, .952, 1.066, .315), (2.25, .89, 1.007, .426)),
    (-2.15, 1.12), ((-1.78, .705, 1.656), (.31, .704, 1.674)),
    (-1.34, 1.37), .79, .36, .248, 0x6F807F,
)
VAN = Passenger(
    ((-2.45, .895, 1.164, .50), (-2.24, .966, 1.193, .32), (-1.50, .974, 1.192, .275),
     (.50, .971, 1.166, .273), (1.67, .970, 1.202, .285), (2.15, .941, 1.138, .31),
     (2.45, .864, 1.039, .423)),
    (-2.45, 1.80), ((-2.255, .823, 1.928), (1.15, .794, 1.941)),
    (-1.58, 1.60), .79, .36, .23, 0xDFDDD2,
)
BUS = Car(
    ((-5.22, 1.02, 1.50, .60), (-5.08, 1.225, 1.55, .39), (-4.70, 1.245, 1.54, .34),
     (4.72, 1.245, 1.54, .34), (5.11, 1.225, 1.48, .38), (5.22, 1.01, 1.42, .52)),
    ((-5.19, 1.14, 1.49), (-5.00, 1.10, 2.88)),
    ((5.19, 1.12, 1.46), (4.91, 1.09, 2.93)),
    (0, .15, .29, .43, .57, .70, .83, .96, 1), (-3.00, 3.60), 1.08, .50, .245,
    0x4C947A, .86, 1.09,
)


def lerp(a, b, t):
    return a + (b - a) * t


def mix(a, b, t):
    return tuple(lerp(u, v, t) for u, v in zip(a, b))


def at_station(body, z):
    for a, b in zip(body, body[1:]):
        if z <= b[0]:
            return mix(a, b, (z - a[0]) / (b[0] - a[0]))
    return body[-1]


def hull(spec, lod, style, paint, trim):
    body = spec.body
    fender_r = spec.radius + (.08 if style == 'bus' else .075)
    steps = (10, 6, 4)[lod]
    # The points on the wheel openings trace an enclosing polygon, including at low LOD.
    arch_r = fender_r / cos(tau / (4 * steps))
    openings = [arch_r * cos(tau * i / (2 * steps)) for i in range(steps + 1)]
    checks = [-.75 + i * .15 for i in range(11)] if style == 'taxi' and lod == 0 else []
    stations = sorted({station[0] for station in body} |
                      {axle + point for axle in spec.axles for point in openings} | set(checks))
    layout = []
    for z in stations:
        _, w, top, low = at_station(body, z)
        d = min(abs(z - axle) for axle in spec.axles)
        if d <= arch_r + 1e-6:
            low = max(low, spec.radius + sqrt(max(0, arch_r ** 2 - d ** 2)))
        mid = lerp(low, top, .48)
        if lod == 2:
            right = [(.73*w, low), (w, low + .04), (.972*w, top - .05), (.71*w, top)]
        else:
            right = [(.64*w, low), (.91*w, low), (w, low + .059), (w, mid),
                     (.972*w, top - .052), (.875*w, top - .014), (.58*w, top)]
            if lod == 1:
                right.pop(4)
                if style != 'bus':
                    right.pop(3)
        layout.append([(x, y, z) for x, y in [(-x, y) for x, y in right] +
                       list(reversed(right))])
    count = len(layout[0])
    for a, b in zip(layout, layout[1:]):
        z = (a[0][2] + b[0][2]) / 2
        for i in range(count):
            j = (i + 1) % count
            edge = min(i, count - 2 - i)
            surface, color = paint, 0xFFFFFF
            if i == count - 1 or (edge == 0 and lod < 2):
                surface, color = trim, BLACK
            elif edge == 1 and lod < 2:
                surface, color = trim, GRAPHITE
            elif edge == (0 if lod == 2 else 2) and style == 'suv':
                surface, color = trim, 0x444B4B
            elif edge == (2 if lod == 2 else 3) and style == 'bus':
                surface, color = trim, 0xD5E7DC
            elif edge == 3 and checks and checks[0] < z < checks[-1] and int((z - checks[0]) / .15) % 2 == 0:
                surface, color = trim, 0x594A30
            elif edge <= 3:
                color = 0xDCE0DD if edge == 2 else 0xF3F4F1
            surface.quad(a[i], b[i], b[j], a[j], color)
    # Cross-sections wind clockwise when viewed from the front.
    paint.add(layout[0], [tuple(range(count))], 0xDCE0DD)
    paint.add(layout[-1], [tuple(reversed(range(count)))], 0xF3F4F1)


def panel(mesh, corners, u0, u1, v0, v1, color, flip=False):
    a, b, c, d = corners

    def uv(u, v):
        return mix(mix(a, b, u), mix(d, c, u), v)

    points = (uv(u0, v0), uv(u1, v0), uv(u1, v1), uv(u0, v1))
    mesh.quad(*(points[::-1] if flip else points), color)


def greenhouse(spec, lod, style, paint, trim, glass):
    is_bus = style == 'bus'
    is_van = style == 'van'

    def corner(section, side, level):
        z, width, height = section[level]
        return (side * width, height, z)

    def glazing(corners, u0, u1, low, high, frame, flip=False):
        if lod == 2:
            panel(trim, corners, u0, u1, 0, 1, WINDOW, flip)
            return
        reveal = min((u1 - u0) * .19, .018 if is_bus else .039)
        panel(frame, corners, u0, u0 + reveal, 0, 1, 0xE6EBE8 if frame is paint else GRAPHITE, flip)
        panel(frame, corners, u1 - reveal, u1, 0, 1, 0xE6EBE8 if frame is paint else GRAPHITE, flip)
        panel(trim, corners, u0 + reveal, u1 - reveal, 0, low, BLACK, flip)
        panel(trim, corners, u0 + reveal, u1 - reveal, high, 1, GRAPHITE, flip)
        panel(glass, corners, u0 + reveal, u1 - reveal, low, high, WINDOW, flip)

    for side in (-1, 1):
        corners = (corner(spec.rear, side, 0), corner(spec.front, side, 0),
                   corner(spec.front, side, 1), corner(spec.rear, side, 1))
        panes = spec.panes
        if lod == 2:
            panes = (0, .83, 1) if is_bus else (0, .70, 1) if is_van else (0, 1)
        for i, (u, v) in enumerate(zip(panes, panes[1:])):
            if is_van and v < 1:
                panel(paint, corners, u, v, 0, 1, 0xF4F5F2, side > 0)
            else:
                glazing(corners, u, v, .07, .77 if is_bus else .91, trim if is_bus else paint, side > 0)
        if lod == 0:
            z = spec.front[0][0] - (.17 if is_bus else .22)
            y = spec.front[0][2] + (.35 if is_bus else .11)
            x = side * (spec.front[0][1] + .08)
            trim.box((x - side * .048, y - .052, z + .02), (.13, .049, .095), GRAPHITE)
            mirrors = (.14, .29, .16) if is_bus else (.19, .115, .18)
            trim.section((x, y, z), mirrors, .026, GRAPHITE)
            for door in ([.44, .77] if style in ('sedan', 'taxi', 'suv') else [.60, .87] if is_van else []):
                at = mix(corners[0], corners[1], door)
                _, width, top, _ = at_station(spec.body, at[2])
                trim.box((side * (width + .008), top - .14, at[2]), (.022, .026, .133), GRAPHITE)

    for section, front in ((spec.rear, False), (spec.front, True)):
        corners = (corner(section, -1, 0), corner(section, 1, 0),
                   corner(section, 1, 1), corner(section, -1, 1))
        glazing(corners, 0, 1, .08, .76 if is_bus else .92, trim if is_bus else paint, not front)
        if is_bus and front:
            # Destination display sits proud of the dark band above the windscreen.
            z = lerp(section[0][0], section[1][0], .86) + .038
            y = lerp(section[0][2], section[1][2], .86)
            trim.box((0, y, z), (1.33, .123, .027), 0x86723C)
            trim.box((0, y, z + .027), (1.12, .038, .022), AMBER)

    r0, r1 = corner(spec.rear, -1, 1), corner(spec.rear, 1, 1)
    f0, f1 = corner(spec.front, -1, 1), corner(spec.front, 1, 1)
    rear = mix(r0, r1, .5)
    front = mix(f0, f1, .5)
    rear = (rear[0], rear[1] + .044, rear[2])
    front = (front[0], front[1] + .044, front[2])
    roof, color = (trim, IVORY) if is_bus else (paint, 0xFFFFFF)
    roof.quad(r0, f0, front, rear, color)
    roof.quad(rear, front, f1, r1, color)
    roof.add((r1, r0, rear, f0, f1, front), [(0, 1, 2), (3, 4, 5)], color)
    if style == 'taxi':
        trim.section((0, 1.565, -.32), (.44, .18, .26), .035, IVORY)
        if lod == 0:
            trim.box((0, 1.58, -.175), (.25, .047, .019), 0x554B39)
    elif style == 'suv' and lod < 2:
        for side in (-1, 1):
            trim.section((side * .57, 1.805, -.67), (.074, .075, 1.72), .024, GRAPHITE)
    elif is_bus and lod < 2:
        trim.section((0, 3.00, -.72), (1.61, .145, 2.48), .043, 0xBCC4BD)


def interiors(spec, style, trim):
    # Seats, steering wheel and a seated driver sit inside the window band.
    _, width, sill = spec.front[0]
    front_z = spec.front[0][0]
    z = front_z - (.95 if style == 'bus' else .87 if style == 'van' else .69)
    x = -width * .51
    driver_y = sill + (.56 if style == 'bus' else .40 if style == 'van' else .29)
    trim.box((0, sill + .012, front_z - .25), (width * 1.73, .105, .25), BLACK)
    trim.box((x, sill + .13, z - .15), (.32, .42, .105), GRAPHITE)
    trim.section((x, driver_y - .19, z), (.27, .29, .16), .034, 0x596676)
    trim.section((x, driver_y + .03, z + .017), (.157, .23, .17), .041, 0xA5785F)
    trim.section((x, driver_y + .112, z + .015), (.166, .07, .177), .028, 0x393330)
    wheel_z = z + .30
    trim.cylinder((x, driver_y - .27, wheel_z), (x, driver_y - .22, wheel_z - .031), .094, BLACK, 8)
    for side in (-1, 1):
        trim.cylinder((x + side * .117, driver_y - .13, z + .018),
                      (x + side * .065, driver_y - .24, wheel_z), .032, 0xA5785F, 5)
    if style == 'bus':
        for row in (-2.58, -.94, .70, 2.34):
            for side in (-1, 1):
                trim.box((side * .68, 1.62, row), (.66, .55, .11), 0x415A59)


def fascia(spec, lod, style, trim, head, tail):
    for sign, mesh, height, finish in ((1, head, spec.head, IVORY), (-1, tail, spec.tail, 0xBD292E)):
        z, width, _, _ = spec.body[-1 if sign == 1 else 0]
        for side in (-1, 1):
            x = side * width * .722
            h = .075 if lod < 2 else .086
            if style == 'van' and sign == -1:
                h = .15
            lamp_w = width * (.43 if style != 'van' or sign == 1 else .23)
            outer = x + side * lamp_w / 2
            inner = x - side * lamp_w / 2
            lens = [(inner, height - h, z + sign * .042), (outer, height - h * .79, z + sign * .041),
                    (outer, height + h * .84, z + sign * .037), (inner, height + h, z + sign * .043)]
            mesh.quad(*(lens if side == sign else lens[::-1]), finish)
            if lod == 0:
                trim.box((x - side * .03, height - h - .036, z + sign * .014),
                         (lamp_w * .63, .055, .028), 0x99662E if sign > 0 else 0x8C3C39)
        if sign == 1:
            grille_scale = .99 if style in ('suv', 'van') else .83
            trim.section((0, height - .08, z + .005), (width * grille_scale, .19, .068), .044, BLACK)
            if lod == 0:
                if style == 'suv':
                    for rib in (-.28, -.14, 0, .14, .28):
                        trim.box((rib, height - .08, z + .042), (.018, .12, .022), 0x626D70)
                else:
                    for y in (height - .125, height - .067):
                        trim.box((0, y, z + .044), (width * grille_scale * .78, .018, .022), 0x626D70)
        trim.box((0, height - (.205 if sign > 0 else .12), z + sign * .048),
                 (.282 if style == 'bus' else .24, .090 if style == 'bus' else .064, .019), 0xD4D9D3)
    if style == 'bus' and lod < 2:
        # The front boarding door has two lower leaves and a foot step beneath them.
        for z in (4.45, 4.75):
            trim.box((1.269, .97, z), (.039, .84, .272), 0x425759)
        trim.box((1.268, .51, 4.60), (.044, .075, .594), GRAPHITE)


def make_car(spec, lod, style):
    if style in ('sedan', 'suv', 'van'):
        return passenger_shell(spec, style, lod)
    paint, trim, glass, head, tail = (Mesh() for _ in range(5))
    hull(spec, lod, style, paint, trim)
    # Sill, roof and glazing share edges. At distance the glass is painted into the trim mesh.
    greenhouse(spec, lod, style, paint, trim, glass if lod == 0 else trim)
    if lod == 0:
        interiors(spec, style, trim)
    fascia(spec, lod, style, trim, head, tail)
    return paint, trim, glass, head, tail


def circular_face(mesh, x, r, segments, color, side):
    points = [(x, r * cos(tau*i/segments), r * sin(tau*i/segments)) for i in range(segments)]
    if side < 0:
        points.reverse()
    mesh.add(points, [tuple(range(segments))], color)


def tyre(r, w, lod, bus=False, bike=False, style=''):
    m = Mesh()
    n = (24, 22, 20)[lod] if bus else (22, 20, 18)[lod]
    h = w / 2
    if lod < 2:
        shoulder = h * (.62 if bike else .75)
        profile = [(-h, r * .87), (-shoulder, r), (shoulder, r), (h, r * .87)] if lod == 0 or bike else [
            (-h, r), (shoulder, r), (h, r * .87),
        ]
        m.lathe_x(profile, 0x24292B, n)
        circular_face(m, -h, profile[0][1], n, 0x272C2D, -1)
        circular_face(m, h, profile[-1][1], n, 0x272C2D, 1)
    else:
        m.lathe_x([(-h, r), (h, r)], 0x24292B, n)
        for side in (-1, 1):
            circular_face(m, side * h, r, n, 0x272C2D, side)
    # A modular dish is offset from the sidewall. Only the motorcycle shows both faces.
    for side in ((-1, 1) if bike else (1,)):
        outer = h + .021
        s = 14 if lod == 0 else 10 if lod == 1 else 8
        if style in ('sedan', 'suv', 'van'):
            road_rim(m, r, outer, s, style, lod)
            continue
        circular_face(m, side * outer, r * (.62 if bike else .61), s, STEEL, side)
        if lod == 0:
            circular_face(m, side * (outer + .006), r * .43, s, 0x485258, side)
            circular_face(m, side * (outer + .016), r * .19, 8, 0xC0C9C8, side)
            for i in range(5):
                a = tau * i / 5
                # Painted spoke faces hover above the dark recess in the rim.
                points = [(side * (outer + .01), r * (y * cos(a) - z * sin(a)), r * (y * sin(a) + z * cos(a)))
                          for y, z in ((.17, -.047), (.57, -.08), (.57, .065), (.17, .047))]
                m.quad(*(points if side > 0 else points[::-1]), STEEL)
    return m


def road_rim(mesh, r, outer, segments, style, lod):
    scale = {'sedan': .706, 'suv': .667, 'van': .604}[style]
    lip_color = 0x9DA6AA if style == 'van' else 0xA6B0B5
    circular_face(mesh, outer, r*scale, segments, lip_color, 1)
    if lod == 2:
        return
    inner_tint = 0x657075 if style == 'van' else 0x394147
    circular_face(mesh, outer+.014, r*(scale-.068), segments, inner_tint, 1)
    circular_face(mesh, outer+.030, r*(.26 if style == 'van' else .176), segments, 0xAEB9BB, 1)
    if lod == 0:
        for i in range(8 if style in ('van', 'sedan') else 6):
            angle = tau * i / (8 if style in ('van', 'sedan') else 6)
            if style == 'van':
                spoke = ((.34,-.078),(.46,-.093),(.52,-.048),(.52,.048),(.46,.093),(.34,.078))
            elif style == 'suv':
                spoke = ((.17,-.043),(.59,-.10),(.61,-.023),(.20,.062))
            else:
                spoke = ((.17,-.044),(.53,-.093),(.665,-.080),(.666,-.029),(.505,.016),(.17,.029))
            points = [(outer+.024, r*(y*cos(angle)-z*sin(angle)), r*(y*sin(angle)+z*cos(angle)))
                      for y,z in spoke]
            mesh.add(points, [tuple(range(len(points)))], 0x333B3D if style == 'van' else 0xADB7BD)


def oval(mesh, center, radii, segments, bands, color):
    rings = []
    for i in range(1, bands + 1):
        angle = pi * i / (bands + 1)
        rings.extend((sin(angle) * cos(tau * j / segments), cos(angle), sin(angle) * sin(tau * j / segments))
                     for j in range(segments))
    top = len(rings)
    rings.extend(((0, 1, 0), (0, -1, 0)))
    points = [tuple(o + s * r for o, s, r in zip(center, unit, radii)) for unit in rings]
    faces = []
    for i in range(segments):
        j = (i + 1) % segments
        faces.extend(((top, j, i), (top - segments + i, top - segments + j, top + 1)))
        for row in range(0, top - segments, segments):
            faces.append((row+i, row+j, row+j+segments, row+i+segments))
    mesh.add(points, faces, color, smooth=True)


def mudguard(mesh, y, z, lod):
    steps = (8, 5, 4)[lod]
    for side in (-1, 1):
        strips = []
        for i in range(steps + 1):
            a = lerp(-1.13, .99, i / steps)
            strips.append(((0, y + .35*cos(a), z + .35*sin(a)),
                           (side * .081, y + .332*cos(a), z + .332*sin(a))))
        for (a, b), (c, d) in zip(strips, strips[1:]):
            mesh.quad(*( (a, c, d, b) if side == 1 else (a, b, d, c) ), GRAPHITE)


def motorcycle(lod):
    paint, trim, glass, head, tail, fork = (Mesh() for _ in range(6))
    oval(paint, (0, .938, .22), (.233, .215, .408), (12, 10, 8)[lod], 3 if lod == 0 else 2, 0xFFFFFF)
    paint.section((0, .795, -.61), (.34, .224, .68), .067, 0xF5F5F5)
    trim.section((0, .54, .00), (.32, .39, .49), .057, GRAPHITE)
    trim.section((0, .965, -.38), (.35, .14, .65), .048, BLACK)
    for side in (-1, 1):
        trim.cylinder((side * .158, .32, -.74), (side * .15, .59, -.10), .032, STEEL, 7 if lod == 0 else 4)
        fork.cylinder((side * .119, .00, 0), (side * .112, .71, -.29), .034, STEEL, 8 if lod == 0 else 5)
        if lod < 2:
            trim.cylinder((side * .19, .35, -.78), (side * .19, .40, -.26), .049, GRAPHITE, 6)
    fork.section((0, .75, -.275), (.35, .15, .17), .036, GRAPHITE)
    fork.cylinder((-.29, .82, -.31), (.29, .82, -.31), .026, GRAPHITE, 6)
    mudguard(fork, 0, 0, lod)
    mudguard(trim, .30, -.74, lod)
    head.quad((-.14, 1.00, .58), (.14, 1.00, .58), (.116, 1.11, .58), (-.116, 1.11, .58), IVORY)
    tail.quad((.148, .791, -.956), (-.148, .791, -.956), (-.116, .858, -.956), (.116, .858, -.956), 0xBB282F)
    # The rider stays on the seat across all LODs. Clothing and visor use flat colors.
    trim.section((0, 1.216, -.31), (.38, .43, .263), .064, 0x4E5C72)
    oval(trim, (0, 1.54, -.233), (.131, .149, .154), (12, 10, 8)[lod], 3 if lod == 0 else 2, IVORY)
    trim.section((0, 1.555, -.090), (.224, .103, .055), .029, WINDOW)
    for side in (-1, 1):
        seg = (7, 5, 4)[lod]
        trim.cylinder((side * .124, 1.00, -.29), (side * .221, .82, .012), .069, 0x444854, seg)
        trim.cylinder((side * .22, .83, .004), (side * .174, .49, -.29), .059, 0x444854, seg)
        trim.cylinder((side * .157, 1.33, -.294), (side * .253, 1.14, .37), .046, 0x4E5C72, seg)
    return (paint, trim, glass, head, tail), fork


def generate(blend_path, out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    mats = (
        material('Body paint', 0xFFFFFF, .34, .22, vertex_color=True),
        material('Solid finish', 0xFFFFFF, .65, .10, vertex_color=True),
        material('Tinted glazing', 0x354F61, .19, .05, alpha=.49),
        material('Headlamp lens', IVORY, .31, .04, emissive=True),
        material('Tail lamp lens', 0xAA252B, .33, .04, emissive=True),
    )
    road_glass = material('Reflective smoked glass', 0x344A5C, .292, .07, vertex_color=True)
    road_lamp = material('Road headlamp lens', 0xE0E9ED, .33, .08, emissive=True, vertex_color=True)
    road_tail = material('Road tail lamp lens', 0xAA252B, .34, .06, emissive=True, vertex_color=True)
    variants = (('sedan', SEDAN), ('suv', SUV), ('taxi', TAXI), ('van', VAN), ('bus', BUS), ('motorcycle', None))
    spacing = (-6, -3, 0, 3, 6, 9)
    budgets = (3000, 1650, 900)
    for style, spec in variants:
        collection = bpy.data.collections.new(f'City {style}')
        scene.collection.children.link(collection)
        name = f'city-{style}'
        root = pivot(collection, 'vehicle')
        road = style in ('sedan', 'suv', 'van')
        is_bus = style == 'bus'
        is_bike = spec is None
        radius, width = (spec.radius, spec.tyre_width) if spec else (.30, .145)
        axles = spec.axles if spec else (-.74, .74)
        track = spec.track if spec else 0
        template = pivot(collection, 'templates', parent=root)
        wheel_slots = []
        steering = pivot(collection, 'steering', parent=root, at=(0, radius, axles[-1])) if is_bike else None
        for axle, label in zip(axles, ('rear', 'front')):
            xs = (0,) if is_bike else (-track, track)
            if is_bus and label == 'rear':
                xs = (-track, -track + .29, track - .29, track)
            for i, x in enumerate(xs):
                mark = pivot(collection, f'{label}_{i}', parent=root, at=(x, radius, axle))
                wheel_slots.append(mark)

        def make_level(level):
            if is_bike:
                pieces, fork = motorcycle(level)
                fork.build(collection, steering, 'fork', mats[1])
            else:
                pieces = make_car(spec, level, style)
            for part, mesh, mat in zip(('paint', 'trim', 'glass', 'headlight', 'tail'), pieces, mats):
                if mesh.faces:
                    parent = steering if is_bike and part == 'headlight' else root
                    if road:
                        mat = {'glass': road_glass, 'headlight': road_lamp, 'tail': road_tail}.get(part, mat)
                    obj = mesh.build(collection, parent, part, mat, tint=road or part in ('paint', 'trim'))
                    if parent == steering:
                        obj.location = -steering.location
            tyre(radius, width, level, is_bus, is_bike, style).build(collection, template, 'wheel', mats[1])

        def export(level):
            suffix = f'-lod{level}' if level else ''
            path = out / f'{name}{suffix}.glb'
            visible_count = sum(triangles(obj) * (len(wheel_slots) if obj.parent == template else 1)
                                for obj in collection.objects if obj.type == 'MESH')
            print(f'{path.name}: {visible_count} triangles with wheels', flush=True)
            if visible_count > budgets[level]:
                raise RuntimeError(f'{path.name} exceeds {budgets[level]} triangles')
            bpy.ops.export_scene.gltf(filepath=str(path), collection=collection.name, export_format='GLB',
                                      export_yup=True, export_animations=False, export_meshopt_compression_enable=True)

        # Build simplified donor meshes before the editable near model.
        for level in (2, 1):
            make_level(level)
            export(level)
            for obj in list(collection.objects):
                if obj.type == 'MESH':
                    mesh = obj.data
                    bpy.data.objects.remove(obj, do_unlink=True)
                    bpy.data.meshes.remove(mesh)
        make_level(0)
        export(0)

        wheel = template.children[0]
        for slot in wheel_slots:
            clone = wheel.copy()
            collection.objects.link(clone)
            clone.name = f'{slot.name} tyre'
            clone.parent = slot
            if slot.location.x < 0:
                clone.rotation_euler.z = tau / 2
        template.hide_render = True
        wheel.hide_render = True
        wheel.hide_set(True)
        collections = list(scene.collection.children)
        root.location = blender_point((spacing[len(collections) - 1], 0, -1.6 if is_bus else 0))
        base = 0xEFC127 if style == 'taxi' else 0xA65042 if is_bike else spec.paint
        paint = next(obj for obj in root.children if obj.type == 'MESH' and obj.name.split('.')[0] == 'paint')
        painted = mats[0].copy()
        painted.name = f'{style.title()} showroom paint'
        color_node = painted.node_tree.nodes.get('Color Attribute')
        shader = painted.node_tree.nodes.get('Principled BSDF')
        mix_node = painted.node_tree.nodes.new('ShaderNodeMixRGB')
        mix_node.blend_type = 'MULTIPLY'
        mix_node.inputs[0].default_value = 1
        mix_node.inputs[2].default_value = (*rgb(base), 1)
        painted.diffuse_color = (*rgb(base), 1)
        painted.node_tree.links.new(color_node.outputs['Color'], mix_node.inputs[1])
        painted.node_tree.links.new(mix_node.outputs[0], shader.inputs['Base Color'])
        paint.data.materials[0] = painted
        for obj in collection.objects:
            obj.name = f'{style} {obj.name}'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))


if __name__ == '__main__':
    blend, destination = (Path(p).resolve() for p in sys.argv[sys.argv.index('--') + 1:])
    generate(blend, destination)
