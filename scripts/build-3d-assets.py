"""
Builds the landing's 3D assets in Blender, headless:
  blender --background --factory-startup --python scripts/build-3d-assets.py -- <out_dir>

Writes raw GLBs to <out_dir>; scripts/build-3d-assets.mjs then optimises them into public/models/.
  vale-analyst, vale-associate, vale-vp, vale-md-rooftop, vale-md-penthouse  (1 unit = 1 m, feet at y = 0, facing +z)
  vantaris-tower  (the steel exoskeleton and the crown blades; glass, floors and interiors stay procedural)
  elevator-cabin  (origin at the cabin floor's centre)

Everything is authored in three.js coordinates (y up, the figure faces +z) and converted once, in `bl()`.
Surfaces are lofted rings (elliptical, super-elliptical for the chest), then Subdivision Surface and smooth
shading: no raw cylinders. Each figure is joined by material, so the runtime draws ~8 meshes per Vale.
Colours come from src/styles/tokens.css (the runtime re-reads them anyway, by material name).
"""
import math
import os
import re
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else os.path.join(ROOT, "public", "models")
os.makedirs(OUT, exist_ok=True)

# ---------------------------------------------------------------- tokens
TOKENS = {}
with open(os.path.join(ROOT, "src", "styles", "tokens.css")) as f:
    for name, value in re.findall(r"(--[\w-]+):\s*#([0-9A-Fa-f]{6})\b", f.read()):
        TOKENS.setdefault(name, value)


def token(name):
    h = TOKENS[name]
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, 1.0)


# ---------------------------------------------------------------- scene helpers
def bl(p):
    """three.js (x, y up, z toward the viewer) → Blender (x, -z, y)."""
    return Vector((p[0], -p[2], p[1]))


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


MATS = {}


def material(name, color, metallic=0.0, roughness=0.8, clearcoat=0.0, emission=None, strength=0.0):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = color
    b.inputs["Metallic"].default_value = metallic
    b.inputs["Roughness"].default_value = roughness
    b.inputs["Coat Weight"].default_value = clearcoat
    b.inputs["Coat Roughness"].default_value = 0.04
    if emission:
        b.inputs["Emission Color"].default_value = emission
        b.inputs["Emission Strength"].default_value = strength
    MATS[name] = m
    return m


def link(obj, mat_name):
    obj.data.materials.clear()
    obj.data.materials.append(MATS[mat_name])
    obj["mat"] = mat_name
    return obj


def mesh_object(name, bm):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def finish(ob, subsurf=2, smooth=True, bevel=0.0):
    """Bevel and/or subdivide, apply, shade."""
    if bevel:
        m = ob.modifiers.new("bevel", "BEVEL")
        m.width = bevel
        m.segments = 3
        m.limit_method = "ANGLE"
    if subsurf:
        m = ob.modifiers.new("subsurf", "SUBSURF")
        m.levels = subsurf
        m.render_levels = subsurf
    bpy.context.view_layer.objects.active = ob
    for o in bpy.context.selected_objects:
        o.select_set(False)
    ob.select_set(True)
    for mod in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=mod.name)
    for p in ob.data.polygons:
        p.use_smooth = smooth
    return ob


def frame(direction, hint):
    """Two unit vectors perpendicular to `direction`; `u` as close to `hint` as possible."""
    d = direction.normalized()
    u = (hint - d * hint.dot(d))
    if u.length < 1e-4:
        u = Vector((1, 0, 0)) - d * d.x
    u.normalize()
    return u, d.cross(u).normalized()


def loft(name, pts, radii, hint=(1, 0, 0), seg=20, caps=(True, True), power=2.0):
    """
    A tube through `pts` (three coords) with per-point elliptical radii (a along `hint`, b across).
    `power` > 2 squares the section (a super-ellipse), for shoulders and chests.
    """
    P = [bl(p) for p in pts]
    H = bl(hint)
    bm = bmesh.new()
    rings = []
    for i, p in enumerate(P):
        if i == 0:
            d = P[1] - P[0]
        elif i == len(P) - 1:
            d = P[-1] - P[-2]
        else:
            d = (P[i + 1] - P[i]).normalized() + (P[i] - P[i - 1]).normalized()
        u, v = frame(d, H)
        a, b = radii[i] if isinstance(radii[i], (tuple, list)) else (radii[i], radii[i])
        ring = []
        for k in range(seg):
            t = 2 * math.pi * k / seg
            c, s = math.cos(t), math.sin(t)
            e = 2.0 / power
            x = math.copysign(abs(c) ** e, c) * a
            y = math.copysign(abs(s) ** e, s) * b
            ring.append(bm.verts.new(p + u * x + v * y))
        rings.append(ring)
    for r0, r1 in zip(rings, rings[1:]):
        for k in range(seg):
            bm.faces.new((r0[k], r0[(k + 1) % seg], r1[(k + 1) % seg], r1[k]))
    if caps[0]:
        bm.faces.new(list(reversed(rings[0])))
    if caps[1]:
        bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm)


def ellipsoid(name, c, r, seg=32, rings=20):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector((r[0], r[2], r[1])), verts=bm.verts)
    bmesh.ops.translate(bm, vec=bl(c), verts=bm.verts)
    return mesh_object(name, bm)


def box(name, c, size, rot=(0, 0, 0)):
    """size and rot in three coords (rot: Euler XYZ radians, as three.js)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector((size[0], size[2], size[1])), verts=bm.verts)
    # three Euler (x, y, z) → Blender axes (x, -z, y)
    R = Matrix.Rotation(rot[1], 4, "Z") @ Matrix.Rotation(-rot[2], 4, "Y") @ Matrix.Rotation(rot[0], 4, "X")
    bmesh.ops.transform(bm, matrix=R, verts=bm.verts)
    bmesh.ops.translate(bm, vec=bl(c), verts=bm.verts)
    return mesh_object(name, bm)


def beam(name, a, b, w, d, hint=(0, 0, 1)):
    """A rectangular member from a to b (three coords): w across, d along `hint`."""
    A, B = bl(a), bl(b)
    axis = (B - A)
    u, v = frame(axis, bl(hint))
    bm = bmesh.new()
    corners = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    ra = [bm.verts.new(A + u * (cx * d / 2) + v * (cy * w / 2)) for cx, cy in corners]
    rb = [bm.verts.new(B + u * (cx * d / 2) + v * (cy * w / 2)) for cx, cy in corners]
    for k in range(4):
        bm.faces.new((ra[k], ra[(k + 1) % 4], rb[(k + 1) % 4], rb[k]))
    bm.faces.new(list(reversed(ra)))
    bm.faces.new(rb)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm)


def torus(name, c, axis, R, r, seg=32, ring_seg=12):
    bm = bmesh.new()
    verts = []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        ring = []
        for j in range(ring_seg):
            b = 2 * math.pi * j / ring_seg
            x = (R + r * math.cos(b)) * math.cos(a)
            y = (R + r * math.cos(b)) * math.sin(a)
            z = r * math.sin(b)
            ring.append(bm.verts.new((x, y, z)))
        verts.append(ring)
    for i in range(seg):
        for j in range(ring_seg):
            a0, a1 = verts[i], verts[(i + 1) % seg]
            bm.faces.new((a0[j], a1[j], a1[(j + 1) % ring_seg], a0[(j + 1) % ring_seg]))
    rot = Vector((0, 0, 1)).rotation_difference(bl(axis).normalized()).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=bl(c), verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm)


def cut(ob, cutter):
    m = ob.modifiers.new("cut", "BOOLEAN")
    m.operation = "DIFFERENCE"
    m.solver = "EXACT"
    m.object = cutter
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.data.objects.remove(cutter, do_unlink=True)
    return ob


def wedge(name, y0, y1, half_top, z0, z1):
    """A V-shaped prism (point down at y0, half width half_top at y1) spanning z0..z1: the jacket's opening."""
    bm = bmesh.new()
    pts = [(0, y0 - 0.01), (half_top, y1 + 0.2), (-half_top, y1 + 0.2)]
    front = [bm.verts.new(bl((x, y, z1))) for x, y in pts]
    back = [bm.verts.new(bl((x, y, z0))) for x, y in pts]
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    for k in range(3):
        bm.faces.new((front[k], back[k], back[(k + 1) % 3], front[(k + 1) % 3]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm)


def export(path, join=True):
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if join:
        by_mat = {}
        for o in objs:
            by_mat.setdefault(o.get("mat", "x"), []).append(o)
        for mat, group in by_mat.items():
            for o in bpy.context.selected_objects:
                o.select_set(False)
            for o in group:
                o.select_set(True)
            bpy.context.view_layer.objects.active = group[0]
            if len(group) > 1:
                bpy.ops.object.join()
            group[0].name = mat
            group[0].data.name = mat
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_normals=True,
        export_texcoords=False,
        export_draco_mesh_compression_enable=False,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
    )
    print("wrote", path)


# ---------------------------------------------------------------- Vale
def vale_materials():
    MATS.clear()
    material("chrome", token("--chrome-200"), metallic=1.0, roughness=0.04, clearcoat=1.0)
    material("screen", token("--sky-2"), roughness=0.2, emission=token("--sky-2"), strength=1.5)
    material("shirt", token("--fabric-oxford"), roughness=0.82)
    material("jacket", token("--fabric-md"), roughness=0.86)
    material("vest", token("--fabric-md"), roughness=0.8)
    material("trousers", token("--steel-800"), roughness=0.86)
    material("dark", token("--void-2"), roughness=0.5, metallic=0.2)
    material("light", token("--window-1"), roughness=0.6)


DESKS = {
    #           width  stance  trousers         shirt               jacket            sleeves lapels tie    vest   hem
    "analyst": (1.00, 0.10, "--steel-800", "--window-2", "--fabric-analyst", False, False, False, False, 0.90),
    "associate": (1.06, 0.11, "--fabric-vp", "--fabric-oxford", None, False, False, True, False, 0),
    "vp": (1.13, 0.14, "--steel-800", "--fabric-oxford", "--fabric-vp", True, True, False, False, 0.80),
    "md": (1.20, 0.12, "--fabric-md", "--fabric-oxford", "--fabric-md", True, True, True, True, 0.79),
}

# torso rings (y, half width, half depth, z offset, squareness): hips → waist → V chest → shoulders → neck
TORSO = [
    (0.86, 0.158, 0.104, 0.000, 2.4),
    (0.95, 0.152, 0.100, 0.002, 2.4),
    (1.05, 0.142, 0.097, 0.004, 2.3),
    (1.15, 0.160, 0.106, 0.006, 2.5),
    (1.25, 0.186, 0.116, 0.010, 2.7),
    (1.33, 0.203, 0.118, 0.010, 2.9),
    (1.40, 0.210, 0.110, 0.004, 3.0),
    (1.445, 0.188, 0.094, -0.002, 2.6),
    (1.485, 0.120, 0.072, -0.004, 2.2),
    (1.515, 0.064, 0.058, 0.000, 2.0),
]
SHOULDER_Y = 1.405


def torso_shell(name, w, grow, y0, y1):
    """The torso, or a garment over it (`grow` metres outward), between heights y0 and y1."""
    rings = [r for r in TORSO if y0 - 1e-6 <= r[0] <= y1 + 1e-6]
    pts = [(0, r[0], r[3]) for r in rings]
    radii = [(r[1] * w + grow, r[2] + grow) for r in rings]
    power = sum(r[4] for r in rings) / len(rings)
    return loft(name, pts, radii, hint=(1, 0, 0), seg=28, power=power)


def front_z(y, grow=0.0):
    for (ya, _wa, da, za, _), (yb, _wb, db, zb, _) in zip(TORSO, TORSO[1:]):
        if ya <= y <= yb:
            k = (y - ya) / (yb - ya)
            return (da + (db - da) * k) + (za + (zb - za) * k) + grow
    return 0.1 + grow


def half_width(y, w, grow=0.0):
    for (ya, wa, *_), (yb, wb, *_) in zip(TORSO, TORSO[1:]):
        if ya <= y <= yb:
            return (wa + (wb - wa) * (y - ya) / (yb - ya)) * w + grow
    return 0.15 * w + grow


def arm_pose(desk, pose, w):
    sx = 0.2 * w + 0.018
    if pose == "rooftop":
        # hands joined at the small of the back; elbows out, clear of the jacket
        return {
            "L": ((sx + 0.05, 1.15, -0.10), (0.06, 0.99, -0.205)),
            "R": ((-(sx + 0.05), 1.15, -0.10), (-0.05, 1.005, -0.215)),
        }

    def relaxed(side, out, fwd):
        return ((side * (sx + out), 1.13, 0.01 + fwd * 0.4), (side * (sx + out - 0.01), 0.875, 0.05 + fwd))

    if desk == "analyst":
        # the coffee in the right hand, at the chest
        return {"L": relaxed(1, 0.035, 0.02), "R": ((-(sx + 0.035), 1.15, 0.06), (-(sx - 0.07), 1.2, 0.31))}
    if desk == "associate":
        return {"L": relaxed(1, 0.045, 0.03), "R": relaxed(-1, 0.045, 0.03)}
    if desk == "vp":
        return {"L": relaxed(1, 0.075, 0.02), "R": relaxed(-1, 0.075, 0.02)}
    return {"L": relaxed(1, 0.055, 0.04), "R": relaxed(-1, 0.055, 0.04)}


def lerp(a, b, k):
    return tuple(a[i] + (b[i] - a[i]) * k for i in range(3))


def build_vale(desk, pose):
    reset()
    vale_materials()
    w, stance, trousers, shirt, jacket, sleeves, lapels, tie, vest3, hem = DESKS[desk]
    bpy.data.materials["shirt"].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = token(shirt)
    bpy.data.materials["trousers"].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = token(trousers)
    if jacket:
        bpy.data.materials["jacket"].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = token(jacket)

    # ---- neck only: the head is the app's own Vale (src/vale/valeShape.ts), mounted on it at runtime so the
    # face (pebble, visor band, eyes) is the very same shape and shader as in /app and /start
    link(finish(loft("neck", [(0, 1.47, 0.0), (0, 1.58, 0.008), (0, 1.66, 0.012)], [0.05, 0.047, 0.044], seg=20)), "chrome")

    # ---- torso (the shirt) and hips (trousers)
    link(finish(torso_shell("shirt_torso", w, 0.0, 0.86, 1.515)), "shirt")
    link(finish(torso_shell("hips", w, 0.008, 0.86, 1.05)), "trousers")

    # ---- legs (trousers) and shoes
    for side in (1, -1):
        hip = (side * 0.085, 0.9, 0.0)
        knee = (side * (0.085 + stance) / 2 + side * 0.01, 0.5, 0.012)
        ankle = (side * stance, 0.1, -0.005)
        link(finish(loft(f"leg{side}", [hip, lerp(hip, knee, 0.5), knee, lerp(knee, ankle, 0.45), ankle], [0.094, 0.086, 0.07, 0.068, 0.058], hint=(1, 0, 0), seg=22)), "trousers")
        shoe = loft(f"shoe{side}", [(side * stance, 0.05, -0.07), (side * stance, 0.055, 0.02), (side * stance * 1.02, 0.045, 0.12), (side * stance * 1.04, 0.035, 0.18)],
                    [(0.045, 0.045), (0.05, 0.05), (0.046, 0.037), (0.034, 0.026)], hint=(1, 0, 0), seg=20, power=2.6)
        link(finish(shoe), "dark")

    # ---- arms: chrome limbs, sleeves, hands
    arms = arm_pose(desk, pose, w)
    sx = 0.2 * w + 0.018
    for key, side in (("L", 1), ("R", -1)):
        S = (side * sx, SHOULDER_Y, -0.005)
        E, W = arms[key]
        upper = [S, lerp(S, E, 0.45), E]
        fore = [E, lerp(E, W, 0.35), W]
        link(finish(loft(f"upper{key}", upper, [0.054, 0.058, 0.045], seg=20)), "chrome")
        link(finish(loft(f"fore{key}", fore, [0.045, 0.047, 0.034], seg=20)), "chrome")
        link(finish(ellipsoid(f"elbow{key}", E, (0.046, 0.046, 0.046), seg=20, rings=12), subsurf=1), "chrome")
        # hand: palm then mitten fingers, thumb forward; wide across the forward axis
        d = Vector(W) - Vector(E)
        d.normalize()
        wrist = Vector(W)
        palm_end = wrist + d * 0.085
        tip = wrist + d * 0.165
        link(finish(loft(f"hand{key}", [tuple(wrist), tuple(wrist + d * 0.03), tuple(palm_end)],
                         [(0.024, 0.034), (0.026, 0.044), (0.023, 0.046)], hint=(side, 0, 0), seg=18, power=2.4)), "chrome")
        # four fingers across the palm's width, two phalanges each, curling slightly toward the palm (−side x)
        lat = d.cross(Vector((side, 0, 0)))
        if lat.length < 1e-3:
            lat = Vector((0, 0, 1))
        lat.normalize()
        curl = Vector((-side, 0, 0))
        for o, ln in ((-0.03, 0.062), (-0.01, 0.074), (0.01, 0.078), (0.03, 0.068)):
            f0 = palm_end - d * 0.006 + lat * o
            f1 = f0 + d * ln * 0.55 + curl * 0.006
            f2 = f1 + d * ln * 0.45 + curl * 0.014
            link(finish(loft(f"finger{key}{o}", [tuple(f0), tuple(f1), tuple(f2)], [0.0105, 0.0095, 0.0075], seg=10)), "chrome")
        thumb0 = wrist + d * 0.035 + lat * 0.034
        thumb1 = thumb0 + d * 0.035 + lat * 0.018 + curl * 0.006
        link(finish(loft(f"thumb{key}", [tuple(thumb0), tuple(thumb1), tuple(thumb1 + d * 0.03 + curl * 0.012)], [0.0125, 0.011, 0.0085], seg=12)), "chrome")
        if sleeves:
            cuff_at = lerp(E, W, 0.86)
            fab = "jacket"
            link(finish(loft(f"sleeveU{key}", upper, [0.072, 0.075, 0.066], seg=22, caps=(False, False))), fab)
            link(finish(loft(f"sleeveF{key}", [E, lerp(E, W, 0.4), cuff_at], [0.066, 0.064, 0.058], seg=22, caps=(False, False))), fab)
            link(finish(ellipsoid(f"sleeveE{key}", E, (0.066, 0.066, 0.066), seg=22, rings=14), subsurf=1), fab)
            link(finish(loft(f"cuff{key}", [lerp(E, W, 0.84), lerp(E, W, 0.93)], [0.048, 0.046], seg=20, caps=(False, False))), "shirt")
            link(finish(ellipsoid(f"shoulderpad{key}", (side * (sx - 0.01), SHOULDER_Y + 0.006, -0.005), (0.072, 0.05, 0.074), seg=22, rings=14), subsurf=1), fab)
        else:
            # shirt sleeve rolled above the elbow (associate, analyst): a short sleeve and a soft rolled cuff
            end = lerp(S, E, 0.8)
            link(finish(loft(f"sleeve{key}", [S, lerp(S, E, 0.4), end], [0.064, 0.062, 0.058], seg=22, caps=(False, False))), "shirt")
            link(finish(ellipsoid(f"shoulder{key}", (side * (sx - 0.01), SHOULDER_Y + 0.004, -0.005), (0.066, 0.05, 0.068), seg=22, rings=14), subsurf=1), "shirt")
            link(finish(torus(f"roll{key}", end, tuple(Vector(E) - Vector(S)), 0.058, 0.014)), "shirt")
        if desk == "associate" and key == "L":
            at = lerp(E, W, 0.88)
            link(finish(torus("watch", at, tuple(d), 0.042, 0.008), subsurf=0), "dark")
            face = Vector(at) + Vector((side * 0.0, 0.0, 0.0))
            link(finish(loft("watchface", [tuple(face + Vector((side * 0.036, 0, 0))), tuple(face + Vector((side * 0.05, 0, 0)))], [0.019, 0.019], seg=20), subsurf=0), "chrome")
        if desk == "analyst" and key == "R":
            # a trading tablet resting on the fingers, screen tilted up toward the visor
            a = 2.25
            n = Vector((0, -math.sin(a), math.cos(a)))
            c = Vector(W) + d * 0.075 + Vector((side * -0.06, 0.012, 0.0)) - n * 0.012
            link(finish(box("tablet", tuple(c), (0.24, 0.165, 0.009), rot=(a, 0, 0)), subsurf=0, bevel=0.004), "dark")
            link(finish(box("tabletscreen", tuple(c + n * 0.0048), (0.222, 0.147, 0.001), rot=(a, 0, 0)), subsurf=0), "screen")

    # ---- shirt collar (and tie)
    collar_open = not tie
    link(finish(loft("collarband", [(0, 1.49, -0.004), (0, 1.535, -0.002)], [(0.07, 0.066), (0.066, 0.062)], seg=24, caps=(False, False))), "shirt")
    for side in (1, -1):
        spread = 0.5 if collar_open else 0.3
        link(finish(box(f"collarpt{side}", (side * 0.036, 1.5, front_z(1.5) + 0.004), (0.06, 0.048, 0.008), rot=(-0.55, 0, side * spread)), subsurf=1, bevel=0.003), "shirt")
    if tie:
        zt = front_z(1.4) + 0.004
        link(finish(box("knot", (0, 1.488, front_z(1.488) + 0.012), (0.034, 0.03, 0.02)), subsurf=1, bevel=0.004), "dark")
        pts = [(0, 1.47, front_z(1.47) + 0.006), (0, 1.36, front_z(1.36) + 0.006), (0, 1.22, front_z(1.22) + 0.006), (0, 1.1, front_z(1.1) + 0.006)]
        link(finish(loft("tie", pts, [(0.018, 0.004), (0.024, 0.004), (0.03, 0.004), (0.026, 0.004)], hint=(1, 0, 0), seg=12, power=3.0), subsurf=1), "dark")

    # ---- garments
    if desk == "analyst":
        # sleeveless fleece vest: zip, stand-up collar, lanyard and badge
        vest = torso_shell("fleece", w, 0.02, hem, 1.49)
        link(finish(vest), "jacket")
        link(finish(loft("fleececollar", [(0, 1.47, 0.0), (0, 1.55, 0.0)], [(0.085, 0.078), (0.078, 0.072)], seg=24, caps=(False, False)), subsurf=1), "jacket")
        link(finish(box("zip", (0, 1.19, front_z(1.19, 0.02) + 0.003), (0.006, 0.56, 0.004)), subsurf=0), "chrome")
        bz = front_z(1.25, 0.02) + 0.006
        badge = box("badge", (0.0, 1.24, bz + 0.002), (0.062, 0.088, 0.006))
        link(finish(badge, subsurf=0, bevel=0.003), "light")
        for side in (1, -1):
            pts = [(side * 0.055, 1.52, 0.02), (side * 0.06, 1.44, front_z(1.44, 0.02) + 0.004), (side * 0.028, 1.33, front_z(1.33, 0.02) + 0.005), (side * 0.01, 1.29, bz)]
            link(finish(loft(f"lanyard{side}", pts, [0.004] * 4, seg=8), subsurf=0), "dark")
    if jacket and lapels:
        top = 1.5
        vtop = 0.072 if not vest3 else 0.078
        vbottom = 1.03 if desk == "md" else 1.06
        coat = torso_shell("coat", w, 0.024, hem, top)
        cut(coat, wedge("v", vbottom, top, vtop, 0.0, 0.3))
        link(finish(coat, subsurf=1), "jacket")
        # collar behind the neck
        link(finish(loft("coatcollar", [(0, 1.44, -0.01), (0, 1.53, -0.02)], [(0.092, 0.08), (0.082, 0.07)], seg=24, caps=(False, False)), subsurf=1), "jacket")
        # lapels: folded strips along each side of the V
        for side in (1, -1):
            y_a, y_b = vbottom + 0.02, top - 0.05
            x_a, x_b = 0.0 + side * 0.012, side * (vtop + 0.005)
            pts = [(x_a + (x_b - x_a) * k, y_a + (y_b - y_a) * k, front_z(y_a + (y_b - y_a) * k, 0.03)) for k in (0.0, 0.33, 0.66, 1.0)]
            widths = [(0.012, 0.003), (0.03, 0.003), (0.042, 0.003), (0.03, 0.003)]
            lap = loft(f"lapel{side}", [(p[0] + side * w2[0] * 0.9, p[1], p[2]) for p, w2 in zip(pts, widths)], widths, hint=(side, 0, 0.0), seg=10, power=3.0)
            link(finish(lap, subsurf=1), "jacket")
        # buttons below the V, pocket square on the left breast
        for k, y in enumerate([vbottom - 0.01] + ([vbottom - 0.11] if desk == "vp" else [])):
            link(finish(loft(f"button{k}", [(0, y, front_z(y, 0.024)), (0, y, front_z(y, 0.024) + 0.006)], [0.009, 0.009], seg=14), subsurf=0, bevel=0.002), "dark")
        if desk == "md":
            pz = front_z(1.33, 0.026)
            link(finish(box("pocketsquare", (0.125 * w, 1.335, pz + 0.002), (0.05, 0.026, 0.006), rot=(-0.1, 0, 0.06)), subsurf=0, bevel=0.002), "light")
    if vest3:
        waistcoat = torso_shell("waistcoat", w, 0.014, 0.9, 1.485)
        cut(waistcoat, wedge("vv", 1.27, 1.44, 0.05, 0.0, 0.3))
        link(finish(waistcoat, subsurf=1), "vest")
        for k, y in enumerate((1.25, 1.19, 1.13, 1.07)):
            link(finish(loft(f"vbutton{k}", [(0, y, front_z(y, 0.014)), (0, y, front_z(y, 0.014) + 0.004)], [0.006, 0.006], seg=12), subsurf=0), "dark")

    name = f"vale-{desk}" if desk != "md" else f"vale-md-{pose}"
    export(os.path.join(OUT, name + ".glb"))


# ---------------------------------------------------------------- tower exoskeleton + crown blades
VOLUMES = [(0, 200, 50, 150), (200, 400, 48, 300), (400, 570, 46, 450)]
CROWN = dict(y0=570, y1=600, size=46, portal=8)


def build_tower():
    reset()
    MATS.clear()
    material("exo", token("--steel-800"), metallic=0.85, roughness=0.32)
    material("platinum", token("--chrome-200"), metallic=1.0, roughness=0.12)
    vista = [(f - 6, f + 12) for _y0, _y1, _s, f in VOLUMES]  # south: open bands at each trading floor

    def clear_of_vista(y):
        return all(not (a <= y <= b) for a, b in vista)

    for y0, y1, size, floor in VOLUMES:
        half = size / 2 + 0.55
        ystart = max(y0, 12)
        # corner mega-columns
        for cx in (-1, 1):
            for cz in (-1, 1):
                link(finish(beam(f"col{y0}{cx}{cz}", (cx * half, ystart, cz * half), (cx * half, y1, cz * half), 1.4, 1.4), subsurf=0, bevel=0.08), "exo")
        # belt trusses at each setback
        for face in range(4):
            ang = face * math.pi / 2
            ca, sa = math.cos(ang), math.sin(ang)

            def P(a, y):
                return (a * ca + half * sa, y, -a * sa + half * ca)

            link(finish(beam(f"belt{y0}{face}", P(-half, y1 - 1.2), P(half, y1 - 1.2), 2.4, 0.9, hint=(sa, 0, ca)), subsurf=0, bevel=0.06), "exo")
            # diagonals: X-bracing per 25 m module; the south face (face 0) skips modules that cross a floor's view
            module = 25.0
            y = ystart
            while y + 4 < y1 - 2.4:
                ya, yb = y, min(y + module, y1 - 2.4)
                if face != 0 or (clear_of_vista(ya) and clear_of_vista(yb) and clear_of_vista((ya + yb) / 2)):
                    for s in (-1, 1):
                        link(finish(beam(f"d{y0}{face}{int(y)}{s}", P(-half * s, ya), P(0, (ya + yb) / 2), 0.9, 0.7, hint=(sa, 0, ca)), subsurf=0), "exo")
                        link(finish(beam(f"e{y0}{face}{int(y)}{s}", P(0, (ya + yb) / 2), P(half * s, yb), 0.9, 0.7, hint=(sa, 0, ca)), subsurf=0), "exo")
                y += module
    # crown: platinum blades every 2 m (none across the south portal), and a top ring
    half = CROWN["size"] / 2
    h = CROWN["y1"] - CROWN["y0"]
    a = -half + 1
    while a < half:
        for face in range(4):
            if face == 0 and abs(a) < CROWN["portal"]:
                continue
            ang = face * math.pi / 2
            ca, sa = math.cos(ang), math.sin(ang)
            c = (a * ca + (half + 0.4) * sa, CROWN["y0"] + h / 2, -a * sa + (half + 0.4) * ca)
            blade = box(f"blade{face}{a}", c, (0.3, h, 0.8), rot=(0, ang, 0))
            link(finish(blade, subsurf=0, bevel=0.05), "platinum")
        a += 2
    for face in range(4):
        ang = face * math.pi / 2
        c = ((half + 0.4) * math.sin(ang), CROWN["y1"] - 0.2, (half + 0.4) * math.cos(ang))
        link(finish(box(f"ring{face}", c, (CROWN["size"] + 1.6, 0.4, 0.8), rot=(0, ang, 0)), subsurf=0, bevel=0.05), "platinum")
    export(os.path.join(OUT, "vantaris-tower.glb"))


# ---------------------------------------------------------------- panoramic cabin
def build_cabin():
    reset()
    MATS.clear()
    material("glass", token("--window-1"), roughness=0.02, metallic=0.1)
    material("chrome", token("--chrome-300"), metallic=1.0, roughness=0.22)
    material("ceiling", token("--window-1"), emission=token("--window-1"), strength=1.0)
    material("panel", token("--void-2"), metallic=0.3, roughness=0.15, clearcoat=1.0)
    material("floor", token("--void-2"), metallic=0.3, roughness=0.1)
    material("led", token("--window-1"), emission=token("--window-1"), strength=3.0)
    W, H, D = 3.0, 3.2, 3.0
    # glass: front and both sides (thin slabs), rounded front corners
    link(finish(box("gF", (0, H / 2, D / 2), (W - 0.12, H - 0.2, 0.02)), subsurf=0), "glass")
    for s in (-1, 1):
        link(finish(box(f"gS{s}", (s * W / 2, H / 2, 0), (0.02, H - 0.2, D - 0.12)), subsurf=0), "glass")
    # brushed posts, sills and a handrail
    for x in (-W / 2, W / 2):
        for z in (-D / 2, D / 2):
            link(finish(box(f"post{x}{z}", (x, H / 2, z), (0.06, H, 0.06)), subsurf=0, bevel=0.012), "chrome")
    link(finish(box("roof", (0, H - 0.05, 0), (W + 0.08, 0.1, D + 0.08)), subsurf=0, bevel=0.02), "chrome")
    link(finish(box("sill", (0, 0.06, 0), (W + 0.08, 0.12, D + 0.08)), subsurf=0, bevel=0.02), "chrome")
    link(finish(box("deck", (0, 0.125, 0), (W - 0.04, 0.01, D - 0.04)), subsurf=0), "floor")
    link(finish(loft("rail", [(-W / 2 + 0.1, 1.0, D / 2 - 0.1), (W / 2 - 0.1, 1.0, D / 2 - 0.1)], [0.02, 0.02], seg=12), subsurf=0), "chrome")
    for s in (-1, 1):
        link(finish(loft(f"railS{s}", [(s * (W / 2 - 0.1), 1.0, D / 2 - 0.1), (s * (W / 2 - 0.1), 1.0, -D / 2 + 0.3)], [0.02, 0.02], seg=12), subsurf=0), "chrome")
    # light ceiling: a lit panel inside a recessed frame
    link(finish(box("ceil", (0, H - 0.11, 0), (W - 0.4, 0.02, D - 0.4)), subsurf=0), "ceiling")
    # cold-white LED band around the ceiling, and thin brushed mullions halving each glass side
    for z in (-D / 2 + 0.12, D / 2 - 0.12):
        link(finish(box(f"ledX{z}", (0, H - 0.13, z), (W - 0.2, 0.025, 0.03)), subsurf=0), "led")
    for x in (-W / 2 + 0.12, W / 2 - 0.12):
        link(finish(box(f"ledZ{x}", (x, H - 0.13, 0), (0.03, 0.025, D - 0.2)), subsurf=0), "led")
    for s in (-1, 1):
        link(finish(box(f"mullS{s}", (s * W / 2, H / 2, 0.2), (0.035, H - 0.1, 0.035)), subsurf=0, bevel=0.006), "chrome")
    link(finish(box("transom", (0, 0.42, D / 2), (W, 0.035, 0.035)), subsurf=0, bevel=0.006), "chrome")
    # back wall (toward the rail): dark glass with a control panel
    link(finish(box("back", (0, H / 2, -D / 2 + 0.03), (W, H, 0.06)), subsurf=0, bevel=0.01), "panel")
    link(finish(box("controls", (W / 2 - 0.45, 1.25, -D / 2 + 0.08), (0.3, 0.46, 0.03)), subsurf=0, bevel=0.008), "chrome")
    # the floor indicator above the controls (lit strip) and the call buttons
    link(finish(box("indicator", (W / 2 - 0.45, 1.62, -D / 2 + 0.09), (0.24, 0.05, 0.01)), subsurf=0), "led")
    for k in range(4):
        link(finish(loft(f"btn{k}", [(W / 2 - 0.45, 1.13 + k * 0.08, -D / 2 + 0.095), (W / 2 - 0.45, 1.13 + k * 0.08, -D / 2 + 0.105)], [0.017, 0.017], seg=14), subsurf=0), "panel")
    link(finish(box("arm", (0, H / 2, -D / 2 - 0.45), (0.3, H * 0.7, 0.9)), subsurf=0, bevel=0.02), "chrome")
    export(os.path.join(OUT, "elevator-cabin.glb"))


for desk in ("analyst", "associate", "vp"):
    build_vale(desk, "stand")
build_vale("md", "rooftop")
build_vale("md", "penthouse")
build_tower()
build_cabin()
