import type { Lay6Board, Lay6Object, Lay6Point } from './parser'

export type Bounds = {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export type CircleMetrics = {
  radius: number
  strokeWidth: number
  startRadians: number
  endRadians: number
  fullCircle: boolean
}

export function emptyBounds(): Bounds {
  return {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  }
}

export function isValidBounds(bounds: Bounds) {
  return (
    Number.isFinite(bounds.minX) &&
    Number.isFinite(bounds.minY) &&
    Number.isFinite(bounds.maxX) &&
    Number.isFinite(bounds.maxY) &&
    bounds.maxX > bounds.minX &&
    bounds.maxY > bounds.minY
  )
}

export function addPoint(bounds: Bounds, point: Lay6Point) {
  bounds.minX = Math.min(bounds.minX, point.x)
  bounds.minY = Math.min(bounds.minY, point.y)
  bounds.maxX = Math.max(bounds.maxX, point.x)
  bounds.maxY = Math.max(bounds.maxY, point.y)
}

export function addCircle(bounds: Bounds, center: Lay6Point, radius: number) {
  addPoint(bounds, { x: center.x - radius, y: center.y - radius })
  addPoint(bounds, { x: center.x + radius, y: center.y + radius })
}

export function circleMetrics(object: Lay6Object): CircleMetrics {
  const innerRadius = Math.max(0, Math.min(object.out, object.in))
  const outerRadius = Math.max(object.out, object.in)
  const strokeWidth = Math.max(outerRadius - innerRadius, 1)
  const radius = innerRadius + strokeWidth / 2
  const startRadians = (object.startAngle / 1000) * (Math.PI / 180)
  const sweepDegrees = object.lineWidth / 1000
  const endRadians = ((object.startAngle + object.lineWidth) / 1000) * (Math.PI / 180)

  return {
    radius,
    strokeWidth,
    startRadians,
    endRadians,
    fullCircle: Math.abs(sweepDegrees) >= 359.9 || object.lineWidth === 0,
  }
}

export function toWorldPoint(board: Lay6Board, point: Lay6Point): Lay6Point {
  return {
    x: point.x - board.header.centerX,
    y: point.y - board.header.centerY,
  }
}

export function objectBounds(board: Lay6Board, object: Lay6Object): Bounds {
  const bounds = emptyBounds()

  if (object.type === 2) {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    addCircle(bounds, center, Math.max(object.out, object.in, 1000))
  } else if (object.type === 5) {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    const circle = circleMetrics(object)
    addCircle(bounds, center, circle.radius + circle.strokeWidth / 2)
  } else if (object.points.length > 0) {
    for (const point of object.points) {
      addPoint(bounds, toWorldPoint(board, point))
    }
  } else {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    if (object.type === 7) {
      const height = Math.max(object.out || 0, 25000)
      const width = Math.max(object.text.length, 1) * height * 0.62
      addPoint(bounds, center)
      addPoint(bounds, { x: center.x + width, y: center.y + height })
    } else {
      addPoint(bounds, center)
    }
  }

  return bounds
}

export function boardBounds(board: Lay6Board): Bounds {
  const bounds = emptyBounds()

  for (const object of board.objects) {
    const next = objectBounds(board, object)
    if (isValidBounds(next)) {
      addPoint(bounds, { x: next.minX, y: next.minY })
      addPoint(bounds, { x: next.maxX, y: next.maxY })
    }
  }

  if (!isValidBounds(bounds)) {
    addPoint(bounds, { x: 0, y: 0 })
    addPoint(bounds, { x: board.header.sizeX, y: board.header.sizeY })
  }

  return bounds
}

export function expandBounds(bounds: Bounds, padding: number): Bounds {
  return {
    minX: bounds.minX - padding,
    minY: bounds.minY - padding,
    maxX: bounds.maxX + padding,
    maxY: bounds.maxY + padding,
  }
}

export function boundsCenter(bounds: Bounds): Lay6Point {
  return {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
  }
}

export function distanceToSegment(point: Lay6Point, a: Lay6Point, b: Lay6Point) {
  const vx = b.x - a.x
  const vy = b.y - a.y
  const wx = point.x - a.x
  const wy = point.y - a.y
  const lengthSquared = vx * vx + vy * vy
  if (lengthSquared === 0) return Math.hypot(point.x - a.x, point.y - a.y)
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lengthSquared))
  const projection = { x: a.x + t * vx, y: a.y + t * vy }
  return Math.hypot(point.x - projection.x, point.y - projection.y)
}
