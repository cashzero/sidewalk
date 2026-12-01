"""Shared linked crawler-shoe previews and low-detail ground-contact profile."""
from math import cos, pi, sin, tau

import bpy

from vehicle_mesh import FRAME, Mesh, blender_point


def linked_track_shoes(scene, root, shoe, axle, track, centre_y, ground, pitch):
    layer = bpy.data.collections.new('Linked track shoes')
    scene.collection.children.link(layer)
    radius, straight = centre_y - ground, 2 * axle
    perimeter = 2 * straight + tau * radius
    n = round(perimeter / pitch)
    for side in (-1, 1):
        for i in range(n):
            d = perimeter * i / n
            if d < straight:
                y, z, angle = ground, -axle + d, 0
            elif d < straight + pi * radius:
                angle = (d - straight) / radius
                y, z = centre_y - cos(angle) * radius, axle + sin(angle) * radius
            elif d < 2 * straight + pi * radius:
                y, z, angle = centre_y + radius, axle - (d - straight - pi * radius), pi
            else:
                angle = (d - 2 * straight) / radius
                y, z = centre_y - cos(angle) * radius, -axle + sin(angle) * radius
            obj = shoe.copy()
            layer.objects.link(obj)
            obj.parent = root
            obj.location = blender_point((side * track, y, z))
            obj.rotation_euler.x = -angle


def simple_shoe(width):
    shoe = Mesh()
    profile = [(0.026, -0.102), (0.026, 0.102), (-0.020, 0.102),
               (-0.043, 0.052), (-0.043, -0.052), (-0.020, -0.102)]
    vertices = [(x, y, z) for x in (-width / 2, width / 2) for y, z in profile]
    sides = [(i, (i + 1) % 6, (i + 1) % 6 + 6, i + 6) for i in range(6)]
    shoe.add(vertices, [tuple(reversed(range(6))), tuple(range(6, 12)), *sides], FRAME)
    return shoe
