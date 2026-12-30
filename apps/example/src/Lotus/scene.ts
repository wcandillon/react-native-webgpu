import { rgb, wgslColor } from "./program";
import { tiled } from "./tiled";

// Three flowers: a lotus in the middle, a blossom on the top right corner and a
// dahlia on the bottom left one. Every petal, and every place two petals
// overlap, is a drawing of its own, so that a tile keeps only the few that
// reach it. The scene is in units of a 1080p picture.

const YELLOW = "#ffc200";

/** The kinds of shapes a drawing can be, as the shader numbers them. */
const KINDS = {
  disc: 0,
  petal: 1,
  overlap: 2,
  scallop: 3,
  star: 4,
  heart: 5,
  pupil: 6,
  stamens: 7,
};

/** A petal is a lens, its axis along y. All in units of the flower. */
interface Petal {
  /** How far from the center of the flower it is the widest. */
  middle?: number;
  halfWidth?: number;
  halfLength?: number;
  /** How round its ends are. */
  soft?: number;
  /** How far a narrower tip is drawn out of its end. */
  tip?: number;
}

interface Drawing extends Petal {
  kind: keyof typeof KINDS;
  color: string;
  center: [number, number];
  /** How far the flower reaches from its center, or the radius of a disc. */
  size: number;
  /** Where the shape points: an angle, clockwise from the top. */
  angle?: number;
  /** How many times the shape is repeated around the flower. */
  count?: number;
  /** The radius of the lobes of a scallop, or how far a star is webbed. */
  extra?: number;
}

const CODE = /* wgsl */ `
const GROUND = ${wgslColor(YELLOW)};
const TAU = 2.0 * ${Math.PI};

struct Petal {
  middle: f32,
  halfWidth: f32,
  halfLength: f32,
  soft: f32,
  tip: f32,
}

struct Drawing {
  color: vec3f,
  kind: f32,
  center: vec2f,
  // Where the shape points.
  pointing: vec2f,
  size: f32,
  count: f32,
  extra: f32,
  petal: Petal,
}

fn circle(p: vec2f, center: vec2f, radius: f32) -> f32 {
  return length(p - center) - radius;
}

// Every point within \`radius\` of the segment from the center to \`end\`.
fn stem(p: vec2f, end: vec2f, radius: f32) -> f32 {
  return length(p - end * saturate(dot(p, end) / dot(end, end))) - radius;
}

// min and max, rounded where the two distances are within \`k\` of each other.
fn smoothMin(a: f32, b: f32, k: f32) -> f32 {
  let h = saturate(0.5 + 0.5 * (a - b) / max(k, 1e-4));
  return mix(a, b, h) - k * h * (1.0 - h);
}

fn smoothMax(a: f32, b: f32, k: f32) -> f32 {
  return -smoothMin(-a, -b, k);
}

// A ring of copies is one copy, in a folded plane: y runs along the nearest.
fn fold(p: vec2f, count: f32) -> vec2f {
  let slice = TAU / count;
  let a = atan2(p.x, -p.y) / slice;
  let b = abs(a - round(a)) * slice;
  return length(p) * vec2f(sin(b), cos(b));
}

// From the frame of a copy to the frame of the next one around.
fn nextCopy(p: vec2f, count: f32) -> vec2f {
  let c = cos(TAU / count);
  let s = sin(TAU / count);
  return vec2f(c * p.x - s * p.y, s * p.x + c * p.y);
}

// What two discs share.
fn lens(p: vec2f, middle: f32, halfWidth: f32, halfLength: f32, soft: f32) -> f32 {
  let radius = 0.5 * (halfLength * halfLength / halfWidth + halfWidth);
  let off = vec2f(radius - halfWidth, 0.0);
  let q = p - vec2f(0.0, middle);
  return smoothMax(length(q + off), length(q - off), soft) - radius;
}

fn petalAt(p: vec2f, petal: Petal) -> f32 {
  let body = lens(p, petal.middle, petal.halfWidth, petal.halfLength, petal.soft);
  if (petal.tip == 0.0) {
    return body;
  }
  let tip = lens(p, petal.middle, 0.6 * petal.halfWidth, petal.halfLength + petal.tip, 0.0);
  return smoothMin(body, tip, 0.5 * petal.halfWidth);
}

// A hexagon grown round, each side hollowed by a large disc.
fn heart(p: vec2f) -> f32 {
  let side = fold(p, 6.0);
  let q = side - 0.265 * vec2f(tan(TAU / 12.0), 1.0);
  let hexagon = length(max(q, vec2f(0.0))) + min(q.y, 0.0) - 0.11;
  return smoothMax(hexagon, -circle(side, vec2f(0.0, 1.363), 1.0), 0.03);
}

// The distances of the shapes, in the frame of the flower: it reaches 1 from its
// center, and y runs where the shape points.
fn shape(d: Drawing, p: vec2f) -> f32 {
  switch u32(d.kind) {
    case ${KINDS.petal}u: {
      return petalAt(p, d.petal);
    }
    // Where a petal and the next one around overlap.
    case ${KINDS.overlap}u: {
      return max(petalAt(p, d.petal), petalAt(nextCopy(p, d.count), d.petal));
    }
    // A disc, and a ring of lobes on its edge.
    case ${KINDS.scallop}u: {
      let lobes = circle(fold(p, d.count), vec2f(0.0, d.petal.middle), d.extra);
      return min(length(p) - d.petal.middle, lobes);
    }
    // Thin petals through the center, each webbed to the next.
    case ${KINDS.star}u: {
      let ray = fold(p, d.count);
      return smoothMin(petalAt(ray, d.petal), petalAt(nextCopy(ray, d.count), d.petal), d.extra);
    }
    case ${KINDS.heart}u: {
      return heart(p);
    }
    // Where the eye of the blossom and its rays overlap.
    case ${KINDS.pupil}u: {
      return max(length(p) - d.extra, petalAt(fold(p, d.count), d.petal));
    }
    // Thin stems that swell into a disc at their end.
    case ${KINDS.stamens}u: {
      let own = fold(p, d.count);
      let end = vec2f(0.0, 0.29);
      return smoothMin(stem(own, end, 0.02), circle(own, end, 0.042), 0.06);
    }
    default: {
      return length(p) - 1.0;
    }
  }
}

fn distanceTo(d: Drawing, at: vec2f) -> f32 {
  let p = (at / frame.scale - d.center) / d.size;
  let turned = vec2f(
    d.pointing.y * p.x - d.pointing.x * p.y,
    dot(d.pointing, p),
  );
  return shape(d, turned) * d.size * frame.scale;
}

fn paint(under: vec3f, d: Drawing, cover: f32) -> vec3f {
  return mix(under, d.color, cover);
}

fn finish(color: vec3f) -> vec4f {
  return vec4f(color, 1.0);
}
`;

// --- The flowers, back to front ----------------------------------------------

/** Where a flower is, how far it reaches and how it is turned. */
interface Place {
  center: [number, number];
  size: number;
  angle: number;
}

/** A shape repeated around a flower, one drawing each. */
const ring = (
  place: Place,
  count: number,
  drawing: Omit<Drawing, keyof Place>,
): Drawing[] =>
  Array.from({ length: count }, (_, i) => ({
    ...place,
    ...drawing,
    count,
    angle: place.angle + (i * 2 * Math.PI) / count,
  }));

/** Two rings of long petals, a scalloped disc, and eight stamens. */
const lotus = (place: Place): Drawing[] => {
  const petal: Petal = {
    middle: 0.5,
    halfWidth: 0.24,
    halfLength: 0.42,
    tip: 0.08,
  };
  const inner: Petal = {
    middle: 0.42,
    halfWidth: 0.19,
    halfLength: 0.3,
    soft: 0.05,
    tip: 0.03,
  };
  return [
    ...ring(place, 8, { kind: "petal", color: "#0a5cff", ...petal }),
    ...ring(place, 8, { kind: "overlap", color: "#0d4fdc", ...petal }),
    ...ring(place, 8, { kind: "petal", color: "#3893ff", ...inner }),
    {
      ...place,
      kind: "scallop",
      color: "#72bcfa",
      count: 8,
      middle: 0.31,
      extra: 0.13,
    },
    { ...place, kind: "disc", color: "#0d4fdc", size: 0.13 * place.size },
    { ...place, kind: "stamens", color: "#0a5cff", count: 8 },
  ];
};

/** Six discs that touch, a star in the gaps they leave, and a heart. */
const blossom = (place: Place): Drawing[] => {
  const { center, size, angle } = place;
  const ray: Petal = { halfWidth: 0.05, halfLength: 0.33, soft: 0.03 };
  const discs = ring(place, 6, { kind: "disc", color: "#ff68d9" }).map(
    (disc) => ({
      ...disc,
      center: [
        center[0] + (2 / 3) * size * Math.sin(disc.angle!),
        center[1] - (2 / 3) * size * Math.cos(disc.angle!),
      ] as [number, number],
      size: size / 3,
    }),
  );
  return [
    ...discs,
    // Turned half a step: its points end where two discs touch.
    {
      ...place,
      kind: "star",
      color: "#ff3399",
      angle: angle + Math.PI / 6,
      count: 6,
      halfWidth: 0.12,
      halfLength: 0.5774,
    },
    { ...place, kind: "heart", color: YELLOW },
    // An eye and six rays in orange: what they share takes the orange twice.
    { ...place, kind: "disc", color: "#ff9300", size: 0.18 * size },
    { ...place, kind: "star", color: "#ff9300", count: 6, ...ray },
    {
      ...place,
      kind: "pupil",
      color: "#ff5500",
      count: 6,
      extra: 0.18,
      ...ray,
    },
  ];
};

/** Two rings of pointed petals around a scalloped disc and a star. */
const dahlia = (place: Place): Drawing[] => {
  const outer: Petal = {
    middle: 0.64,
    halfWidth: 0.3,
    halfLength: 0.33,
    tip: 0.03,
  };
  const inner: Petal = {
    middle: 0.5,
    halfWidth: 0.2,
    halfLength: 0.2,
    tip: 0.03,
  };
  return [
    ...ring(place, 8, { kind: "petal", color: "#f01f25", ...outer }),
    ...ring(place, 8, { kind: "overlap", color: "#b40709", ...outer }),
    ...ring(place, 8, { kind: "petal", color: "#ff9300", ...inner }),
    {
      ...place,
      kind: "scallop",
      color: YELLOW,
      count: 8,
      middle: 0.315,
      extra: 0.135,
    },
    {
      ...place,
      kind: "star",
      color: "#f01f25",
      count: 8,
      halfWidth: 0.032,
      halfLength: 0.265,
      extra: 0.05,
    },
    { ...place, kind: "disc", color: "#b40709", size: 0.06 * place.size },
  ];
};

/** In radians per second. */
const SPIN = 0.04 * Math.PI;

/** How big the flowers on the corners are, next to the one in the middle. */
const CORNER = 1.3;

const flowers = (width: number, time: number) => {
  const size = (440 * Math.min(width, 1080)) / 1080;
  const angle = SPIN * time;
  return [
    ...blossom({ center: [width, 0], size: CORNER * size, angle: -angle }),
    ...dahlia({ center: [0, 1080], size: CORNER * size, angle: -angle }),
    ...lotus({ center: [width / 2, 540], size, angle }),
  ];
};

/** The floats of a `Drawing` in the shader, with its padding. */
const FLOATS = 16;

export const program = tiled({
  code: CODE,
  floats: FLOATS,
  count: flowers(1080, 0).length,
  write: (data, { width, scale, time }) => {
    flowers(width / scale, time).forEach((drawing, i) => {
      const {
        kind,
        color,
        center,
        size,
        angle = 0,
        count = 0,
        extra = 0,
      } = drawing;
      const {
        middle = 0,
        halfWidth = 0,
        halfLength = 0,
        soft = 0,
        tip = 0,
      } = drawing;
      data.set(
        [
          ...rgb(color),
          KINDS[kind],
          ...center,
          Math.sin(angle),
          -Math.cos(angle),
          size,
          count,
          extra,
          middle,
          halfWidth,
          halfLength,
          soft,
          tip,
        ],
        i * FLOATS,
      );
    });
  },
});
