import {
  circleMetrics,
  distanceToSegment,
  expandBounds,
  objectBounds,
  toWorldPoint,
  type Bounds,
} from './geometry'
import type { Lay6Board, Lay6Object, Lay6Point } from './parser'

// Two copper features are treated as electrically joined when their conductive
// bodies come within this distance of each other (internal units, 10000 = 1mm).
const TOUCH_EPS = 400
const COPPER_LAYERS = [1, 3, 5, 6]
const GRID_CELL = 50000
const ARC_SEGMENTS = 20

export type NetMap = {
  // objectId -> net id (the id of the representative object for the net)
  objectToNet: Map<number, number>
  // net id -> every object id that belongs to that net
  netToObjects: Map<number, Set<number>>
}

type Disc = { x: number; y: number; r: number }
type Seg = { ax: number; ay: number; bx: number; by: number; r: number }

type Primitive = {
  id: number
  layers: number[]
  discs: Disc[]
  segs: Seg[]
  bounds: Bounds
  reach: number
}

// Copper conductors that can carry a net. Pours (type 4) are intentionally left
// out of the graph: they behave like ground/power fills and would make clicking
// one trace light up the whole board.
function isCopperConductor(object: Lay6Object): boolean {
  if (object.type === 2) return true // THT pad / via
  if (object.type === 8) return COPPER_LAYERS.includes(object.layer) // SMD pad
  if (object.type === 6 || object.type === 5) return COPPER_LAYERS.includes(object.layer)
  return false
}

// A plated through-hole (or via) shorts every copper layer together; everything
// else lives on a single layer.
function conductorLayers(object: Lay6Object): number[] {
  if (object.type === 2 && object.metalisation !== 0) return COPPER_LAYERS
  return [object.layer]
}

function arcPoints(board: Lay6Board, object: Lay6Object): Lay6Point[] {
  const center = toWorldPoint(board, { x: object.x, y: object.y })
  const circle = circleMetrics(object)
  const start = circle.startRadians
  const end = circle.fullCircle ? circle.startRadians + Math.PI * 2 : circle.endRadians
  const points: Lay6Point[] = []
  for (let step = 0; step <= ARC_SEGMENTS; step += 1) {
    const angle = start + ((end - start) * step) / ARC_SEGMENTS
    points.push({
      x: center.x + Math.cos(angle) * circle.radius,
      y: center.y + Math.sin(angle) * circle.radius,
    })
  }
  return points
}

function polylineSegments(points: Lay6Point[], radius: number): Seg[] {
  const segs: Seg[] = []
  for (let index = 1; index < points.length; index += 1) {
    segs.push({
      ax: points[index - 1].x,
      ay: points[index - 1].y,
      bx: points[index].x,
      by: points[index].y,
      r: radius,
    })
  }
  return segs
}

function buildPrimitive(board: Lay6Board, object: Lay6Object): Primitive {
  const discs: Disc[] = []
  const segs: Seg[] = []

  if (object.type === 2) {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    discs.push({ x: center.x, y: center.y, r: Math.max(object.out, 1) })
  } else if (object.type === 8) {
    const points = object.points.map((point) => toWorldPoint(board, point))
    if (points.length >= 2) {
      segs.push(...polylineSegments([...points, points[0]], 1))
      const sum = points.reduce((acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }), {
        x: 0,
        y: 0,
      })
      const bounds = objectBounds(board, object)
      const minDim = Math.min(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY)
      discs.push({
        x: sum.x / points.length,
        y: sum.y / points.length,
        r: Math.max(minDim * 0.4, 1),
      })
    }
  } else if (object.type === 6) {
    const points = object.points.map((point) => toWorldPoint(board, point))
    segs.push(...polylineSegments(points, Math.max(object.lineWidth / 2, 1)))
  } else if (object.type === 5) {
    const circle = circleMetrics(object)
    segs.push(...polylineSegments(arcPoints(board, object), Math.max(circle.strokeWidth / 2, 1)))
  }

  const reach =
    Math.max(
      0,
      ...discs.map((disc) => disc.r),
      ...segs.map((seg) => seg.r),
    ) + TOUCH_EPS

  return {
    id: object.id,
    layers: conductorLayers(object),
    discs,
    segs,
    bounds: expandBounds(objectBounds(board, object), reach),
    reach,
  }
}

function layersIntersect(a: number[], b: number[]): boolean {
  return a.some((layer) => b.includes(layer))
}

function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

function segmentDistance(a: Seg, b: Seg): number {
  // Distance between the two segment centre-lines. Zero if they cross.
  const d1x = a.bx - a.ax
  const d1y = a.by - a.ay
  const d2x = b.bx - b.ax
  const d2y = b.by - b.ay
  const denominator = d1x * d2y - d1y * d2x
  if (denominator !== 0) {
    const t = ((b.ax - a.ax) * d2y - (b.ay - a.ay) * d2x) / denominator
    const u = ((b.ax - a.ax) * d1y - (b.ay - a.ay) * d1x) / denominator
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0
  }
  return Math.min(
    distanceToSegment({ x: a.ax, y: a.ay }, { x: b.ax, y: b.ay }, { x: b.bx, y: b.by }),
    distanceToSegment({ x: a.bx, y: a.by }, { x: b.ax, y: b.ay }, { x: b.bx, y: b.by }),
    distanceToSegment({ x: b.ax, y: b.ay }, { x: a.ax, y: a.ay }, { x: a.bx, y: a.by }),
    distanceToSegment({ x: b.bx, y: b.by }, { x: a.ax, y: a.ay }, { x: a.bx, y: a.by }),
  )
}

function primitivesTouch(a: Primitive, b: Primitive): boolean {
  if (!layersIntersect(a.layers, b.layers)) return false
  if (!boundsOverlap(a.bounds, b.bounds)) return false

  for (const discA of a.discs) {
    for (const discB of b.discs) {
      if (Math.hypot(discA.x - discB.x, discA.y - discB.y) - discA.r - discB.r <= TOUCH_EPS) {
        return true
      }
    }
    for (const segB of b.segs) {
      if (
        distanceToSegment(discA, { x: segB.ax, y: segB.ay }, { x: segB.bx, y: segB.by }) -
          discA.r -
          segB.r <=
        TOUCH_EPS
      ) {
        return true
      }
    }
  }

  for (const segA of a.segs) {
    for (const discB of b.discs) {
      if (
        distanceToSegment(discB, { x: segA.ax, y: segA.ay }, { x: segA.bx, y: segA.by }) -
          segA.r -
          discB.r <=
        TOUCH_EPS
      ) {
        return true
      }
    }
    for (const segB of b.segs) {
      if (segmentDistance(segA, segB) - segA.r - segB.r <= TOUCH_EPS) return true
    }
  }

  return false
}

class UnionFind {
  private parents = new Map<number, number>()

  add(value: number) {
    if (!this.parents.has(value)) this.parents.set(value, value)
  }

  find(value: number): number {
    let root = value
    while (this.parents.get(root) !== root) {
      root = this.parents.get(root) ?? root
    }
    let current = value
    while (this.parents.get(current) !== root) {
      const next = this.parents.get(current) ?? root
      this.parents.set(current, root)
      current = next
    }
    return root
  }

  union(a: number, b: number) {
    const rootA = this.find(a)
    const rootB = this.find(b)
    if (rootA !== rootB) this.parents.set(rootB, rootA)
  }
}

function cellKey(cellX: number, cellY: number) {
  return `${cellX}:${cellY}`
}

export function buildNetMap(board: Lay6Board): NetMap {
  const primitives = board.objects
    .filter(isCopperConductor)
    .map((object) => buildPrimitive(board, object))

  const unionFind = new UnionFind()
  for (const primitive of primitives) {
    unionFind.add(primitive.id)
  }

  // Bucket primitives into a coarse spatial grid so we only test pairs that
  // share a cell instead of every pair on the board.
  const grid = new Map<string, number[]>()
  primitives.forEach((primitive, index) => {
    const minCellX = Math.floor(primitive.bounds.minX / GRID_CELL)
    const maxCellX = Math.floor(primitive.bounds.maxX / GRID_CELL)
    const minCellY = Math.floor(primitive.bounds.minY / GRID_CELL)
    const maxCellY = Math.floor(primitive.bounds.maxY / GRID_CELL)
    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
        const key = cellKey(cellX, cellY)
        const bucket = grid.get(key)
        if (bucket) bucket.push(index)
        else grid.set(key, [index])
      }
    }
  })

  const testedPairs = new Set<number>()
  for (const bucket of grid.values()) {
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        const indexA = bucket[i]
        const indexB = bucket[j]
        const low = Math.min(indexA, indexB)
        const high = Math.max(indexA, indexB)
        const pairKey = low * primitives.length + high
        if (testedPairs.has(pairKey)) continue
        testedPairs.add(pairKey)
        if (unionFind.find(primitives[low].id) === unionFind.find(primitives[high].id)) continue
        if (primitivesTouch(primitives[low], primitives[high])) {
          unionFind.union(primitives[low].id, primitives[high].id)
        }
      }
    }
  }

  const objectToNet = new Map<number, number>()
  const netToObjects = new Map<number, Set<number>>()
  for (const primitive of primitives) {
    const root = unionFind.find(primitive.id)
    objectToNet.set(primitive.id, root)
    const members = netToObjects.get(root)
    if (members) members.add(primitive.id)
    else netToObjects.set(root, new Set([primitive.id]))
  }

  return { objectToNet, netToObjects }
}
