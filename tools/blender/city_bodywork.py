"""Shared exterior surfaces for the sedan, SUV and panel van at all three LODs."""
from math import cos, pi, sin, sqrt

from vehicle_mesh import Mesh


PAINT = 0xFFFFFF
GRAPHITE = 0x263039
BLACK = 0x1C242A
CLADDING = 0x343A3E
GLASS = 0x354C5D
RUBBER = 0x20262B
RED = 0xBE303F

# Window geometry is defined by the rear-to-front position at the belt and at the roof.
# Black B-pillars divide door glass. The rear quarter has its own rake on each car.
WINDOWS = {
    'sedan': ((.03, .055), (.269, .15), (.304, .218), (.554, .537),
              (.582, .57), (.968, .952)),
    'suv': ((.034, .06), (.213, .249), (.245, .275), (.532, .511),
            (.556, .54), (.976, .965)),
    'van': ((.663, .751), (.686, .774), (.978, .965)),
}


def blend(a, b, t):
    return a + (b - a) * t


def sample(rows, z):
    for a, b in zip(rows, rows[1:]):
        if z <= b[0]:
            return tuple(blend(x, y, (z - a[0]) / (b[0] - a[0])) for x, y in zip(a, b))
    return rows[-1]


def grid(columns, rows, point, finish, flip=False, smooth=True):
    vertices = [point(u, v) for v in rows for u in columns]
    grouped = {}
    n = len(columns)
    for j, (v0, v1) in enumerate(zip(rows, rows[1:])):
        for i, (u0, u1) in enumerate(zip(columns, columns[1:])):
            a = j*n+i
            face = (a, a+1, a+n+1, a+n)
            mesh, tint = finish(i, j, (u0+u1)*.5, (v0+v1)*.5)
            faces, colors = grouped.setdefault(mesh, ([], []))
            faces.append(face[::-1] if flip else face)
            colors.append(tint)
    for mesh, (faces, colors) in grouped.items():
        mesh.add(vertices, faces, colors, smooth=smooth)


def build_body(spec, style, lod, paint, trim):
    rear, front = spec.body[0][0], spec.body[-1][0]
    # Ends blend back into the fenders. The bumper face, lamps and deck share this wrap.
    wrap = .145 if style == 'van' else .167
    deck_crown = .044 if style == 'sedan' else .031
    arch_r = (spec.radius + .060) / cos(pi / (2*(10, 7, 5)[lod]))
    steps = (10, 7, 5)[lod]
    arch_rows = [a + arch_r*cos(pi*i/steps) for a in spec.axles for i in range(steps+1)]
    rear_sill, front_sill = spec.sills
    door_seams = (-1.79, .48, 1.43) if style == 'van' else (-1.19, -.08, .98)
    seam_rows = [z + offset for z in door_seams for offset in (-.007, .007)] if lod == 0 else []
    stations = sorted({p[0] for p in spec.body} | {rear_sill, front_sill} | set(arch_rows + seam_rows))
    height_rows = (0, .13, .43, .70, .88, 1) if lod == 0 else (0, .17, .80, 1) if lod == 1 else (0, .17, 1)
    deck_columns = (-1, -.90, -.61, 0, .61, .90, 1) if lod < 2 else (-1, -.88, 0, .88, 1)

    def shaped(z, x_ratio):
        if z > front - .38:
            return z - wrap * ((z-front+.38)/.38)**2 * abs(x_ratio)**4
        if z < rear + .38:
            return z + wrap * ((rear+.38-z)/.38)**2 * abs(x_ratio)**4
        return z

    def raw_belt(z):
        _, width, y, _ = sample(spec.body, z)
        return width * (.976 if style == 'van' else .927), y

    # Keep the two cabin sills straight through the extra stations around the wheel wells.
    # That lets the doors and cabin use the very same line with fewer vertices.
    rear_belt, front_belt = raw_belt(rear_sill), raw_belt(front_sill)
    rear_edge, front_edge = shaped(rear_sill, 1), shaped(front_sill, 1)

    def get_belt(z):
        if rear_sill <= z <= front_sill:
            u = (shaped(z, 1)-rear_edge)/(front_edge-rear_edge)
            return tuple(blend(a, b, u) for a, b in zip(rear_belt, front_belt))
        return raw_belt(z)

    def cross(z, v):
        _, w, top, low = sample(spec.body, z)
        d = min(abs(z - a) for a in spec.axles)
        fender = sqrt(max(0, 1 - (d/arch_r)**2))
        sill = blend(low, spec.radius + arch_r, fender)
        belt_w, top = get_belt(z)
        # Flat upright cargo sides, a muscular SUV shoulder, and a lower car belt.
        w_sill = w * (.95 if style == 'van' else .91)
        widths = ((0, w_sill*.91), (.13, blend(w_sill, w, fender)), (.54, w),
                  (.84, w), (1, belt_w))
        width = sample(widths, v)[1]
        return width, blend(sill, top, v)

    for side in (-1, 1):
        def flank(z, v):
            width, y = cross(z, v)
            return (side*width, y, shaped(z, 1))

        def flank_finish(i, _, z, v):
            if v < .11 and style in ('suv', 'van'):
                return trim, CLADDING
            if lod == 0 and .14 < v < .94 and any(abs(z-s) < .006 for s in door_seams):
                return paint, 0x6E777C
            return paint, PAINT

        grid(stations, height_rows, flank, flank_finish, flip=side > 0)

    # Recessed well liners shade the gaps above the tyres when viewed at road level.
    for a in spec.axles:
        for hand in (-1, 1):
            inset = hand*(spec.track-.20)
            points = [(inset, y, z) for z in sorted(a+arch_r*cos(pi*i/steps) for i in range(steps+1))
                      for y in (cross(z, 0)[1] + .015,)]
            points.extend([(inset, .23, points[-1][2]), (inset, .23, points[0][2])])
            indices = tuple(range(len(points)))
            trim.add(points, [indices if hand > 0 else indices[::-1]], BLACK)
    grid((-1, 1), stations, lambda u, z: (cross(z, 0)[0]*u, cross(z, 0)[1], shaped(z, 1)),
         lambda *_: (trim, BLACK), smooth=False)

    def deck(u, z):
        w, y = get_belt(z)
        return (w*u, y+(1-u*u)*deck_crown, shaped(z, u))

    for segment in ([z for z in stations if z <= rear_sill], [z for z in stations if z >= front_sill]):
        grid(deck_columns, segment, deck, lambda *_: (paint, PAINT), flip=True)

    def fascia(u, v, front_end, offset=0):
        sign = 1 if front_end else -1
        z = front if front_end else rear
        width, y = cross(z, v)
        # Both the face and its trim are drawn against the same crowned surface.
        y += (1-u*u) * deck_crown * v
        return (width*u, y, shaped(z, u) + sign*offset)

    for end in (False, True):
        grid(deck_columns, height_rows, lambda u, v: fascia(u, v, end),
             lambda _, j, _u, _v: (trim, CLADDING) if j == 0 and style != 'sedan' else (paint, PAINT),
             flip=not end)

    def cabin_base(u, h):
        return deck(h, blend(rear_sill, front_sill, u))

    for side in (-1, 1):
        if lod < 2:
            handles = (.34, .66) if style == 'van' else (-.79, .23)
            for z in handles:
                w, y = cross(z, .83)
                if style == 'van':
                    trim.section((side*(w+.009), y, z), (.026, .032, .133), .008, GRAPHITE)
                else:
                    trim.box((side*(w+.004), y, z), (.026,.025,.131), GRAPHITE)
                    paint.box((side*(w+.019), y+.004, z), (.018,.021,.112), PAINT)
    return cabin_base, fascia


def cabin(spec, style, lod, base, paint, trim, glass, tail):
    van = style == 'van'
    frame = WINDOWS[style]
    cargo_border = ((.066,.064), (.081,.08), (.617,.687), (.636,.706)) if van and lod == 0 else ()
    windows = ((0, 0), *cargo_border, *frame, (1, 1))
    if lod == 2:
        windows = ((0, 0), *((frame[0], frame[-1]) if van else (frame[0], frame[3], frame[-1])), (1, 1))
    across = tuple(range(len(windows)))
    span = (-1, -.90, -.61, 0, .61, .90, 1) if lod < 2 else (-1, -.88, 0, .88, 1)
    heights = ((0, .075, .23, .82, .91, 1) if van else (0, .075, .40, .74, .91, 1)
               ) if lod == 0 else (0, .09, .88, 1)
    rear, front = spec.roof
    crown = {'sedan': .063, 'suv': .053, 'van': .083}[style]
    roof_arch = {'sedan': .065, 'suv': .033, 'van': .012}[style]
    sweep = {'sedan': .142, 'suv': .077, 'van': .048}[style]
    side_bow = .020 if van else .040
    glass_surface = glass if lod == 0 else trim

    def lid(u, h):
        w = blend(rear[1], front[1], u)
        arch = roof_arch * sin(pi*u)
        z = blend(rear[0], front[0], u) + (2*u-1)*sweep*(1-h*h)
        return (w*h, blend(rear[2], front[2], u) + arch + crown*(1-h*h), z)

    def side(u, v, h, roof_u=None):
        if roof_u is None:
            roof_u = u
        a = base(u, h)
        b = lid(roof_u, h)
        s = sin(pi*v)
        x, y, z = (blend(p, q, v) for p, q in zip(a, b))
        return (x + h*side_bow*s, y, z + (2*u-1)*sweep*.36*s*(1-h*h))

    def side_finish(i, j, _, v):
        if van and i < len(windows) - 3:
            if cargo_border and i in (1,2,3) and j in (1,2,3):
                return paint, (0xF9FAFA if i == j == 2 else 0xEEF1EF)
            return paint, PAINT
        if j == 0 or j == len(heights)-2 or i in (0, len(windows)-2):
            return paint, PAINT
        if not van and lod < 2 and i in (2, 4):
            return glass_surface, RUBBER
        return glass_surface, GLASS

    for hand in (-1, 1):
        def door_skin(i, v):
            x, y, z = side(windows[i][0], v, hand, windows[i][1])
            if cargo_border and i in (2, 3) and v in (.23, .82):
                x -= hand*.020
            return x, y, z

        grid(across, heights, door_skin, side_finish, flip=hand > 0)
        if lod < 2:
            x, y, z = side(.938, .115, hand)
            trim.box((x+hand*.054, y-.033, z), (.134, .042, .079), BLACK)
            surface = trim if van else paint
            surface.section((x+hand*.138, y-.014, z+.013), (.206,.105,.177), .030, GRAPHITE if van else PAINT)

    def end_finish(i, j, _, v):
        if j == 0 or j == len(heights)-2 or i in (0, len(span)-2):
            return paint, PAINT
        return glass_surface, GLASS

    grid(span, heights, lambda h, v: side(1, v, h), end_finish)
    grid(span, heights, lambda h, v: side(0, v, h),
         (lambda *_: (paint, PAINT)) if van else end_finish, flip=True)
    grid(span, [p[1] for p in windows], lambda h, u: lid(u, h), lambda *_: (paint, PAINT), flip=True)

    if van and lod < 2:
        def cargo_face(h, v):
            x, y, z = side(0, v, h)
            return x, y, z-.025

        grid((-.008,.008), (.03,.11,.52,.86), cargo_face, lambda *_: (trim, 0x6C7477), flip=True)
        grid((-.16,.16), (.895,.919), cargo_face, lambda *_: (tail, RED), flip=True)
        grid((-.14,-.034), (.24,.286), cargo_face, lambda *_: (trim, GRAPHITE), flip=True)

    if style == 'suv' and lod == 0:
        for hand in (-1,1):
            # Low black mouldings keep the wheel openings and roof profile readable.
            points = [lid(u, hand*.83) for u in (.13,.31,.56,.83)]
            for a, b in zip(points, points[1:]):
                trim.cylinder((a[0],a[1]+.032,a[2]), (b[0],b[1]+.032,b[2]), .026, GRAPHITE, 6)

    if lod == 0:
        for h in (-.61, .09):
            x, y, z = side(1, .104, h)
            trim.box((x+.105, y+.006, z+.025), (.270, .018, .024), RUBBER)


def fascia_details(style, lod, surface, trim, head, tail):
    # Coordinates are normalised on the sculpted end cap. The trim and lenses sit
    # just outside the chamfered corners of each bumper.
    if style == 'sedan':
        grille = ((-.70,.48),(-.54,.16),(.54,.16),(.70,.48))
        light = ((.29,.78),(.66,.66),(.97,.78),(.98,.93),(.68,.83),(.31,.87))
        beam = ((.36,.80),(.67,.737),(.94,.836),(.94,.869),(.67,.79),(.36,.828))
        rear_lamp = ((.37,.70),(.73,.68),(.97,.77),(.96,.91),(.70,.89),(.37,.85))
        bumper = ((-.83,.16),(-.68,.03),(.68,.03),(.83,.16),(.62,.11),(-.62,.11))
    elif style == 'suv':
        grille = ((-.44,.82),(-.53,.56),(.53,.56),(.44,.82))
        light = ((.45,.75),(.77,.69),(.98,.78),(.96,.95),(.73,.86),(.48,.87))
        beam = ((.50,.804),(.76,.758),(.95,.835),(.94,.881),(.76,.811),(.52,.841))
        rear_lamp = ((.37,.66),(.76,.61),(.97,.70),(.98,.93),(.76,.89),(.37,.83))
        bumper = ((-.96,.43),(-.83,.085),(-.55,.04),(.55,.04),(.83,.085),(.96,.43),(.53,.32),(-.53,.32))
    else:
        grille = ((-.68,.79),(-.51,.38),(.51,.38),(.68,.79))
        light = ((.55,.74),(.84,.68),(.98,.79),(.94,.97),(.74,.90),(.56,.84))
        beam = ((.60,.79),(.83,.75),(.96,.835),(.94,.88),(.83,.807),(.60,.82))
        rear_lamp = ((.80,.31),(.94,.31),(.98,.94),(.85,.98))
        bumper = ((-.96,.27),(-.79,.055),(.79,.055),(.96,.27),(.74,.22),(-.74,.22))

    def applique(mesh, front, shape, color, offset=.038, housing=False):
        points = [surface(u, v, front, offset) for u, v in shape]
        area = sum(a[0]*b[1]-b[0]*a[1] for a,b in zip(shape, shape[1:]+shape[:1]))
        order = tuple(range(len(points)))
        if (area > 0) != front:
            order = order[::-1]
        mesh.add(points, [order], color)
        if housing and lod == 0:
            n = len(order)
            seated = [surface(u, v, front, -.032) for u, v in shape]
            wall = [(b,a,a+n,b+n) for a,b in zip(order, order[1:]+order[:1])]
            trim.add(points+seated, wall, GRAPHITE)

    applique(trim, True, bumper, CLADDING, .033, housing=True)
    applique(trim, True, grille, BLACK, .037, housing=True)
    for sign in (-1, 1):
        light_shape = tuple((sign*u,v) for u,v in light)
        applique(head, True, light_shape, 0xBACAD2 if lod == 2 else 0x53636C, .044, housing=True)
        applique(tail, False, tuple((sign*u,v) for u,v in rear_lamp), RED, .049, housing=True)
        if lod < 2:
            applique(head, True, tuple((sign*u,v) for u,v in beam), 0xE3EFF2, .070)
            u = .89 if style == 'van' else .67
            v = .36 if style == 'van' else .744
            insert = ((u-.049,v),(u+.055,v),(u+.055,v+.052),(u-.049,v+.052))
            applique(trim, False, tuple((sign*x,y) for x,y in insert), 0xB8C4C6, .078)
    if lod < 2:
        rails, w = {'sedan': ((.256,.348,.437),.495),
                    'suv': ((.618,.741),.419), 'van': ((.487,.617,.735),.50)}[style]
        for v in rails:
            applique(trim, True, ((-w,v),(w,v),(w,v+.038),(-w,v+.038)), 0x677177, .067)
        plate_height = {'sedan': .058, 'suv': .255, 'van': .243}[style]
        for front, v in ((True, plate_height), (False, .428)):
            applique(trim, front, ((-.16,v),(.16,v),(.16,v+.102),(-.16,v+.102)), 0xCDD3CB, .055)
        if style == 'suv':
            applique(trim, True, ((-.50,.09),(.50,.09),(.42,.172),(-.42,.172)), 0x7D8990, .065)


def passenger_shell(spec, style, lod):
    paint, trim, glass, head, tail = (Mesh() for _ in range(5))
    base, face = build_body(spec, style, lod, paint, trim)
    cabin(spec, style, lod, base, paint, trim, glass, tail)
    fascia_details(style, lod, face, trim, head, tail)
    return paint, trim, glass, head, tail
