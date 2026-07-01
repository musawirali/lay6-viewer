import { Upload } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  boardBounds,
  circleMetrics,
  distanceToSegment,
  expandBounds,
  objectBounds,
  toWorldPoint,
  type Bounds,
} from '../lay6/geometry'
import { LAY6_LAYERS, type Lay6Board, type Lay6Object, type Lay6Point } from '../lay6/parser'
import './BoardCanvas.css'

export type ViewerCommand = {
  type: 'fit' | 'zoom-in' | 'zoom-out' | 'rotate-left' | 'flip-vertical' | 'reset'
  id: number
}

type Camera = {
  scale: number
  offsetX: number
  offsetY: number
  rotation: number
  flipVertical: boolean
}

type BoardCanvasProps = {
  board: Lay6Board | null
  command: ViewerCommand
  selectedObjectId: number | null
  highlightedIds: Set<number> | null
  visibleLayers: Set<number>
  onHoverObject: (object: Lay6Object | null) => void
  onSelectObject: (object: Lay6Object | null) => void
}

const LAYER_COLOR = Object.fromEntries(
  LAY6_LAYERS.map((layer) => [layer.id, layer.color]),
) as Record<number, string>

const LAYER_ORDER = [5, 6, 3, 1, 7, 4, 2]
const CACHE_MAX_SIDE = 2048
const MAX_DEVICE_PIXEL_RATIO = 1.25

type LayerCache = {
  layerId: number
  canvas: HTMLCanvasElement
}

type ObjectEntry = {
  object: Lay6Object
  bounds: Bounds
}

type HitIndex = {
  cellSize: number
  cells: Map<string, Lay6Object[]>
}

type RenderState = {
  board: Lay6Board | null
  bounds: Bounds | null
  layerCaches: LayerCache[]
  objectEntries: ObjectEntry[]
  selectedObject: Lay6Object | null
  highlightedObjects: Lay6Object[]
  size: { width: number; height: number }
  visibleLayers: Set<number>
}

function normalizeRotation(rotation: number) {
  return ((rotation % 4) + 4) % 4
}

function rotationMatrix(rotation: number) {
  switch (normalizeRotation(rotation)) {
    case 1:
      return { a: 0, b: -1, c: 1, d: 0 }
    case 2:
      return { a: -1, b: 0, c: 0, d: -1 }
    case 3:
      return { a: 0, b: 1, c: -1, d: 0 }
    default:
      return { a: 1, b: 0, c: 0, d: 1 }
  }
}

function viewMatrix(rotation: number, flipVertical: boolean) {
  const matrix = rotationMatrix(rotation)
  if (!flipVertical) return matrix
  return {
    a: matrix.a,
    b: -matrix.b,
    c: matrix.c,
    d: -matrix.d,
  }
}

function rotatePoint(point: Lay6Point, rotation: number): Lay6Point {
  const matrix = rotationMatrix(rotation)
  return {
    x: point.x * matrix.a + point.y * matrix.c,
    y: point.x * matrix.b + point.y * matrix.d,
  }
}

function transformPoint(point: Lay6Point, rotation: number, flipVertical: boolean): Lay6Point {
  const rotatedPoint = rotatePoint(point, rotation)
  return {
    x: rotatedPoint.x,
    y: flipVertical ? -rotatedPoint.y : rotatedPoint.y,
  }
}

function screenToWorld(point: Lay6Point, camera: Camera): Lay6Point {
  const rotatedPoint = {
    x: (point.x - camera.offsetX) / camera.scale,
    y: (point.y - camera.offsetY) / camera.scale * (camera.flipVertical ? -1 : 1),
  }
  return rotatePoint(rotatedPoint, -camera.rotation)
}

function setWorldTransform(
  context: CanvasRenderingContext2D,
  camera: Camera,
  pixelRatio: number,
) {
  const matrix = viewMatrix(camera.rotation, camera.flipVertical)
  context.setTransform(
    matrix.a * camera.scale * pixelRatio,
    matrix.b * camera.scale * pixelRatio,
    matrix.c * camera.scale * pixelRatio,
    matrix.d * camera.scale * pixelRatio,
    camera.offsetX * pixelRatio,
    camera.offsetY * pixelRatio,
  )
}

function pointBounds(points: Lay6Point[]): Bounds {
  return points.reduce(
    (bounds, point) => ({
      minX: Math.min(bounds.minX, point.x),
      minY: Math.min(bounds.minY, point.y),
      maxX: Math.max(bounds.maxX, point.x),
      maxY: Math.max(bounds.maxY, point.y),
    }),
    {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    },
  )
}

function transformedBounds(bounds: Bounds, rotation: number, flipVertical: boolean): Bounds {
  return pointBounds([
    transformPoint({ x: bounds.minX, y: bounds.minY }, rotation, flipVertical),
    transformPoint({ x: bounds.maxX, y: bounds.minY }, rotation, flipVertical),
    transformPoint({ x: bounds.maxX, y: bounds.maxY }, rotation, flipVertical),
    transformPoint({ x: bounds.minX, y: bounds.maxY }, rotation, flipVertical),
  ])
}

function viewportWorldBounds(width: number, height: number, camera: Camera): Bounds {
  return pointBounds([
    screenToWorld({ x: 0, y: 0 }, camera),
    screenToWorld({ x: width, y: 0 }, camera),
    screenToWorld({ x: width, y: height }, camera),
    screenToWorld({ x: 0, y: height }, camera),
  ])
}

function screenOffsetForWorldPoint(point: Lay6Point, camera: Camera, scale = camera.scale) {
  const rotatedPoint = transformPoint(point, camera.rotation, camera.flipVertical)
  return {
    x: rotatedPoint.x * scale,
    y: rotatedPoint.y * scale,
  }
}

function cellKey(cellX: number, cellY: number) {
  return `${cellX}:${cellY}`
}

function drawPolyline(
  context: CanvasRenderingContext2D,
  points: Lay6Point[],
  close = false,
) {
  if (points.length === 0) return
  context.beginPath()
  context.moveTo(points[0].x, points[0].y)
  for (let index = 1; index < points.length; index += 1) {
    context.lineTo(points[index].x, points[index].y)
  }
  if (close) context.closePath()
}

function hitPadding(object: Lay6Object) {
  if (object.type === 2) return Math.max(object.out, object.in, 6000)
  if (object.type === 6) return Math.max(object.lineWidth / 2, 6000)
  if (object.type === 7) return Math.max(object.out / 2, 6000)
  if (object.type === 8) return Math.max(object.out, object.in, 6000)
  if (object.type === 5) {
    const circle = circleMetrics(object)
    return Math.max(circle.strokeWidth / 2, 6000)
  }
  return 6000
}

function buildHitIndex(board: Lay6Board): HitIndex {
  const cellSize = 75000
  const cells = new Map<string, Lay6Object[]>()

  for (const object of board.objects) {
    const bounds = expandBounds(objectBounds(board, object), hitPadding(object))
    const minCellX = Math.floor(bounds.minX / cellSize)
    const maxCellX = Math.floor(bounds.maxX / cellSize)
    const minCellY = Math.floor(bounds.minY / cellSize)
    const maxCellY = Math.floor(bounds.maxY / cellSize)

    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
        const key = cellKey(cellX, cellY)
        const bucket = cells.get(key)
        if (bucket) {
          bucket.push(object)
        } else {
          cells.set(key, [object])
        }
      }
    }
  }

  return { cellSize, cells }
}

function buildObjectEntries(board: Lay6Board): ObjectEntry[] {
  return board.objects.map((object) => ({
    object,
    bounds: expandBounds(objectBounds(board, object), hitPadding(object)),
  }))
}

function intersects(a: Bounds, b: Bounds) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

function drawPadShape(
  context: CanvasRenderingContext2D,
  center: Lay6Point,
  radius: number,
  shape: number,
) {
  const outerRadius = Math.max(radius, 1000)
  if (shape === 3) {
    context.rect(
      center.x - outerRadius,
      center.y - outerRadius,
      outerRadius * 2,
      outerRadius * 2,
    )
    return
  }

  if (shape === 2) {
    context.moveTo(center.x + outerRadius, center.y)
    for (let side = 1; side < 8; side += 1) {
      const angle = (Math.PI * 2 * side) / 8
      context.lineTo(
        center.x + Math.cos(angle) * outerRadius,
        center.y + Math.sin(angle) * outerRadius,
      )
    }
    context.closePath()
    return
  }

  context.arc(center.x, center.y, outerRadius, 0, Math.PI * 2)
}

function renderObject(
  context: CanvasRenderingContext2D,
  board: Lay6Board,
  object: Lay6Object,
  scale: number,
  selected: boolean,
  padHoleMode: 'erase' | 'background' = 'erase',
) {
  const color = LAYER_COLOR[object.layer] ?? '#f6f1e7'
  const minVisibleWidth = 1 / scale
  context.save()
  context.strokeStyle = color
  context.fillStyle = color
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.globalAlpha = selected ? 1 : object.type === 4 ? 0.58 : 0.9

  if (object.type === 6 && object.points.length >= 2) {
    const points = object.points.map((point) => toWorldPoint(board, point))
    context.lineWidth = Math.max(object.lineWidth, minVisibleWidth)
    drawPolyline(context, points)
    context.stroke()
  } else if ((object.type === 4 || object.type === 8) && object.points.length >= 3) {
    const points = object.points.map((point) => toWorldPoint(board, point))
    drawPolyline(context, points, true)
    context.fill()
    if (object.type === 4) {
      context.lineWidth = Math.max(1200, minVisibleWidth)
      context.stroke()
    }
  } else if (object.type === 2) {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    context.beginPath()
    drawPadShape(context, center, object.out, object.thtShape)
    context.fill()
    if (object.in > 0) {
      if (padHoleMode === 'erase') {
        context.globalCompositeOperation = 'destination-out'
      } else {
        context.fillStyle = '#0d0e0e'
      }
      context.beginPath()
      context.arc(center.x, center.y, object.in, 0, Math.PI * 2)
      context.fill()
      if (padHoleMode === 'erase') {
        context.globalCompositeOperation = 'source-over'
      } else {
        context.fillStyle = color
      }
    }
  } else if (object.type === 5) {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    const circle = circleMetrics(object)
    context.beginPath()
    context.lineWidth = Math.max(circle.strokeWidth, minVisibleWidth)
    if (circle.fullCircle) {
      context.arc(center.x, center.y, circle.radius, 0, Math.PI * 2)
    } else {
      context.arc(
        center.x,
        center.y,
        circle.radius,
        circle.startRadians,
        circle.endRadians,
      )
    }
    context.stroke()
  } else if (object.type === 7 && object.text) {
    const point = toWorldPoint(board, { x: object.x, y: object.y })
    const fontSize = Math.max(object.out || 28000, 18000)
    context.globalAlpha = selected ? 1 : 0.72
    context.font = `${fontSize}px Inter, system-ui, sans-serif`
    context.fillText(object.text, point.x, point.y)
  }

  if (selected) {
    const bounds = expandBounds(objectBounds(board, object), 12000)
    context.globalAlpha = 1
    context.strokeStyle = '#fff2a6'
    context.lineWidth = Math.max(2500, minVisibleWidth * 2)
    context.setLineDash([16000, 10000])
    context.strokeRect(
      bounds.minX,
      bounds.minY,
      bounds.maxX - bounds.minX,
      bounds.maxY - bounds.minY,
    )
  }

  context.restore()
}

const HIGHLIGHT_COLOR = '#ffd54a'

// Draws a copper object as a bright overlay so the whole connected net stands
// out from the rest of the board. Traces get a soft halo plus a solid core so
// they stay legible at any zoom.
function renderNetHighlight(
  context: CanvasRenderingContext2D,
  board: Lay6Board,
  object: Lay6Object,
  scale: number,
) {
  const minVisibleWidth = 1 / scale
  context.save()
  context.strokeStyle = HIGHLIGHT_COLOR
  context.fillStyle = HIGHLIGHT_COLOR
  context.lineCap = 'round'
  context.lineJoin = 'round'

  if (object.type === 6 && object.points.length >= 2) {
    const points = object.points.map((point) => toWorldPoint(board, point))
    const coreWidth = Math.max(object.lineWidth, minVisibleWidth * 2)
    context.globalAlpha = 0.28
    context.lineWidth = coreWidth + Math.max(coreWidth * 0.9, minVisibleWidth * 4)
    drawPolyline(context, points)
    context.stroke()
    context.globalAlpha = 1
    context.lineWidth = coreWidth
    drawPolyline(context, points)
    context.stroke()
  } else if (object.type === 5) {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    const circle = circleMetrics(object)
    context.globalAlpha = 1
    context.lineWidth = Math.max(circle.strokeWidth, minVisibleWidth * 2)
    context.beginPath()
    if (circle.fullCircle) {
      context.arc(center.x, center.y, circle.radius, 0, Math.PI * 2)
    } else {
      context.arc(center.x, center.y, circle.radius, circle.startRadians, circle.endRadians)
    }
    context.stroke()
  } else if (object.type === 2) {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    context.globalAlpha = 1
    context.beginPath()
    drawPadShape(context, center, object.out, object.thtShape)
    context.fill()
    if (object.in > 0) {
      context.fillStyle = '#0d0e0e'
      context.beginPath()
      context.arc(center.x, center.y, object.in, 0, Math.PI * 2)
      context.fill()
    }
  } else if (object.type === 8 && object.points.length >= 3) {
    const points = object.points.map((point) => toWorldPoint(board, point))
    context.globalAlpha = 1
    drawPolyline(context, points, true)
    context.fill()
  }

  context.restore()
}

// Overlay drawn on top of the board. When the pick belongs to a copper net the
// whole net is highlighted so it can be followed; otherwise a single object is
// marked with the dashed selection box.
function drawSelection(
  context: CanvasRenderingContext2D,
  board: Lay6Board,
  selectedObject: Lay6Object | null,
  highlightedObjects: Lay6Object[],
  visibleLayers: Set<number>,
  scale: number,
  padHoleMode: 'erase' | 'background' = 'erase',
) {
  if (highlightedObjects.length > 0) {
    for (const object of highlightedObjects) {
      if (!visibleLayers.has(object.layer)) continue
      renderNetHighlight(context, board, object, scale)
    }
    return
  }
  if (selectedObject && visibleLayers.has(selectedObject.layer)) {
    renderObject(context, board, selectedObject, scale, true, padHoleMode)
  }
}

function buildLayerCaches(
  board: Lay6Board,
  bounds: Bounds,
): LayerCache[] {
  if (typeof document === 'undefined') return []

  const worldWidth = bounds.maxX - bounds.minX
  const worldHeight = bounds.maxY - bounds.minY
  const cacheScale = Math.min(CACHE_MAX_SIDE / worldWidth, CACHE_MAX_SIDE / worldHeight)
  const cacheWidth = Math.max(1, Math.ceil(worldWidth * cacheScale))
  const cacheHeight = Math.max(1, Math.ceil(worldHeight * cacheScale))

  return LAYER_ORDER.flatMap((layerId) => {
    const objects = board.objects.filter((object) => object.layer === layerId)
    if (objects.length === 0) return []

    const canvas = document.createElement('canvas')
    canvas.width = cacheWidth
    canvas.height = cacheHeight
    const context = canvas.getContext('2d')
    if (!context) return []

    context.setTransform(
      cacheScale,
      0,
      0,
      cacheScale,
      -bounds.minX * cacheScale,
      -bounds.minY * cacheScale,
    )

    for (const object of objects) {
      renderObject(context, board, object, cacheScale, false)
    }

    return [{ layerId, canvas }]
  })
}

function drawGrid(
  context: CanvasRenderingContext2D,
  bounds: Bounds,
  scale: number,
) {
  const grid = scale > 0.002 ? 10000 : scale > 0.0007 ? 50000 : 100000
  const startX = Math.floor(bounds.minX / grid) * grid
  const startY = Math.floor(bounds.minY / grid) * grid
  context.save()
  context.strokeStyle = '#232521'
  context.lineWidth = Math.max(1 / scale, 1200)
  context.beginPath()
  for (let x = startX; x <= bounds.maxX; x += grid) {
    context.moveTo(x, bounds.minY)
    context.lineTo(x, bounds.maxY)
  }
  for (let y = startY; y <= bounds.maxY; y += grid) {
    context.moveTo(bounds.minX, y)
    context.lineTo(bounds.maxX, y)
  }
  context.stroke()
  context.restore()
}

function pointInPolygon(point: Lay6Point, polygon: Lay6Point[]) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const intersects =
      polygon[i].y > point.y !== polygon[j].y > point.y &&
      point.x <
        ((polygon[j].x - polygon[i].x) * (point.y - polygon[i].y)) /
          (polygon[j].y - polygon[i].y) +
          polygon[i].x
    if (intersects) inside = !inside
  }
  return inside
}

function distanceToBounds(point: Lay6Point, bounds: Bounds) {
  const dx = Math.max(bounds.minX - point.x, 0, point.x - bounds.maxX)
  const dy = Math.max(bounds.minY - point.y, 0, point.y - bounds.maxY)
  return Math.hypot(dx, dy)
}

// Distance from the cursor to the object's surface (0 when the cursor is on or
// inside it), or Infinity when it is out of clicking range. Used to rank
// overlapping candidates so the feature you point at wins over its neighbours.
function hitDistance(
  board: Lay6Board,
  object: Lay6Object,
  point: Lay6Point,
  tolerance: number,
) {
  if (object.type === 6 && object.points.length >= 2) {
    const points = object.points.map((candidate) => toWorldPoint(board, candidate))
    let nearest = Number.POSITIVE_INFINITY
    for (let index = 1; index < points.length; index += 1) {
      nearest = Math.min(nearest, distanceToSegment(point, points[index - 1], points[index]))
    }
    const surface = Math.max(0, nearest - object.lineWidth / 2)
    return surface <= tolerance ? surface : Number.POSITIVE_INFINITY
  }

  if (object.type === 4 && object.points.length >= 3) {
    const points = object.points.map((candidate) => toWorldPoint(board, candidate))
    if (pointInPolygon(point, points)) return 0
    let nearest = Number.POSITIVE_INFINITY
    for (let index = 0; index < points.length; index += 1) {
      const previous = points[index === 0 ? points.length - 1 : index - 1]
      nearest = Math.min(nearest, distanceToSegment(point, previous, points[index]))
    }
    return nearest <= tolerance ? nearest : Number.POSITIVE_INFINITY
  }

  if (object.type === 2) {
    const center = toWorldPoint(board, { x: object.x, y: object.y })
    const surface = Math.max(0, Math.hypot(point.x - center.x, point.y - center.y) - object.out)
    return surface <= tolerance ? surface : Number.POSITIVE_INFINITY
  }

  const distance = distanceToBounds(point, objectBounds(board, object))
  return distance <= tolerance ? distance : Number.POSITIVE_INFINITY
}

// Traces, pads and vias are what you click to follow a net, so they win over
// large area fills (copper pours) and text that happen to sit under the cursor.
function hitTier(object: Lay6Object) {
  return object.type === 4 || object.type === 7 ? 1 : 0
}

function findObjectAt(
  board: Lay6Board,
  point: Lay6Point,
  visibleLayers: Set<number>,
  scale: number,
  hitIndex: HitIndex | null,
) {
  const tolerance = Math.max(8 / scale, 3000)
  const candidates = hitIndex
    ? hitCandidates(hitIndex, point, tolerance)
    : board.objects

  let best: Lay6Object | null = null
  let bestTier = Number.POSITIVE_INFINITY
  let bestDistance = Number.POSITIVE_INFINITY
  let bestArea = Number.POSITIVE_INFINITY

  for (const object of candidates) {
    if (!visibleLayers.has(object.layer)) continue
    const distance = hitDistance(board, object, point, tolerance)
    if (!Number.isFinite(distance)) continue

    const tier = hitTier(object)
    const bounds = objectBounds(board, object)
    const area = (bounds.maxX - bounds.minX) * (bounds.maxY - bounds.minY)
    const better =
      tier < bestTier ||
      (tier === bestTier &&
        (distance < bestDistance || (distance === bestDistance && area < bestArea)))
    if (better) {
      best = object
      bestTier = tier
      bestDistance = distance
      bestArea = area
    }
  }

  return best
}

function hitCandidates(hitIndex: HitIndex, point: Lay6Point, tolerance: number) {
  const minCellX = Math.floor((point.x - tolerance) / hitIndex.cellSize)
  const maxCellX = Math.floor((point.x + tolerance) / hitIndex.cellSize)
  const minCellY = Math.floor((point.y - tolerance) / hitIndex.cellSize)
  const maxCellY = Math.floor((point.y + tolerance) / hitIndex.cellSize)
  const seen = new Set<number>()
  const candidates: Lay6Object[] = []

  for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
    for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
      const bucket = hitIndex.cells.get(cellKey(cellX, cellY))
      if (!bucket) continue
      for (const object of bucket) {
        if (seen.has(object.id)) continue
        seen.add(object.id)
        candidates.push(object)
      }
    }
  }

  return candidates.sort((a, b) => b.id - a.id)
}

function fitCamera(
  bounds: Bounds,
  width: number,
  height: number,
  rotation = 0,
  flipVertical = false,
): Camera {
  const padding = 42
  const viewBounds = transformedBounds(bounds, rotation, flipVertical)
  const boardWidth = viewBounds.maxX - viewBounds.minX
  const boardHeight = viewBounds.maxY - viewBounds.minY
  const scale = Math.min(
    (width - padding * 2) / boardWidth,
    (height - padding * 2) / boardHeight,
  )
  return {
    scale: Number.isFinite(scale) && scale > 0 ? scale : 0.00035,
    offsetX: padding - viewBounds.minX * scale,
    offsetY: padding - viewBounds.minY * scale,
    rotation: normalizeRotation(rotation),
    flipVertical,
  }
}

export default function BoardCanvas({
  board,
  command,
  selectedObjectId,
  highlightedIds,
  visibleLayers,
  onHoverObject,
  onSelectObject,
}: BoardCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ x: number; y: number; camera: Camera } | null>(null)
  const cameraRef = useRef<Camera>({
    scale: 0.00035,
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    flipVertical: false,
  })
  const frameRef = useRef<number | null>(null)
  const idleDetailTimerRef = useRef<number | null>(null)
  const lastHoverIdRef = useRef<number | null>(null)
  const canvasSizeRef = useRef({ width: 0, height: 0, pixelRatio: 0 })
  const fittedBoardRef = useRef<Lay6Board | null>(null)
  const renderStateRef = useRef<RenderState>({
    board: null,
    bounds: null,
    layerCaches: [],
    objectEntries: [],
    selectedObject: null,
    highlightedObjects: [],
    size: { width: 0, height: 0 },
    visibleLayers,
  })
  const [size, setSize] = useState({ width: 0, height: 0 })

  const bounds = useMemo(() => (board ? expandBounds(boardBounds(board), 70000) : null), [board])
  const layerCaches = useMemo(
    () => (board && bounds ? buildLayerCaches(board, bounds) : []),
    [board, bounds],
  )
  const objectEntries = useMemo(() => (board ? buildObjectEntries(board) : []), [board])
  const hitIndex = useMemo(() => (board ? buildHitIndex(board) : null), [board])
  const selectedObject = useMemo(
    () => board?.objects.find((object) => object.id === selectedObjectId) ?? null,
    [board, selectedObjectId],
  )
  const highlightedObjects = useMemo(() => {
    if (!board || !highlightedIds || highlightedIds.size === 0) return []
    return board.objects.filter((object) => highlightedIds.has(object.id))
  }, [board, highlightedIds])

  renderStateRef.current = {
    board,
    bounds,
    layerCaches,
    objectEntries,
    selectedObject,
    highlightedObjects,
    size,
    visibleLayers,
  }

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const {
      board: currentBoard,
      bounds: currentBounds,
      layerCaches: currentLayerCaches,
      selectedObject: currentSelectedObject,
      highlightedObjects: currentHighlightedObjects,
      visibleLayers: currentVisibleLayers,
    } = renderStateRef.current
    const measuredRect = canvas.getBoundingClientRect()
    const currentSize = {
      width: measuredRect.width || renderStateRef.current.size.width,
      height: measuredRect.height || renderStateRef.current.size.height,
    }

    if (
      !currentBoard ||
      !currentBounds ||
      currentSize.width <= 0 ||
      currentSize.height <= 0
    ) {
      return
    }

    const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO)
    const nextCanvasWidth = Math.round(currentSize.width * pixelRatio)
    const nextCanvasHeight = Math.round(currentSize.height * pixelRatio)
    const previousCanvasSize = canvasSizeRef.current

    if (
      previousCanvasSize.width !== nextCanvasWidth ||
      previousCanvasSize.height !== nextCanvasHeight ||
      previousCanvasSize.pixelRatio !== pixelRatio
    ) {
      canvas.width = nextCanvasWidth
      canvas.height = nextCanvasHeight
      canvas.style.width = `${currentSize.width}px`
      canvas.style.height = `${currentSize.height}px`
      canvasSizeRef.current = {
        width: nextCanvasWidth,
        height: nextCanvasHeight,
        pixelRatio,
      }
    }

    const context = canvas.getContext('2d')
    if (!context) return

    const camera = cameraRef.current
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    context.clearRect(0, 0, currentSize.width, currentSize.height)
    context.fillStyle = '#0d0e0e'
    context.fillRect(0, 0, currentSize.width, currentSize.height)

    setWorldTransform(context, camera, pixelRatio)
    drawGrid(context, currentBounds, camera.scale)

    context.imageSmoothingEnabled = false
    const worldWidth = currentBounds.maxX - currentBounds.minX
    const worldHeight = currentBounds.maxY - currentBounds.minY

    for (const cache of currentLayerCaches) {
      if (!currentVisibleLayers.has(cache.layerId)) continue
      context.drawImage(cache.canvas, currentBounds.minX, currentBounds.minY, worldWidth, worldHeight)
    }

    drawSelection(
      context,
      currentBoard,
      currentSelectedObject,
      currentHighlightedObjects,
      currentVisibleLayers,
      camera.scale,
    )
  }, [])

  const drawDetailedFrame = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const {
      board: currentBoard,
      bounds: currentBounds,
      objectEntries: currentObjectEntries,
      selectedObject: currentSelectedObject,
      highlightedObjects: currentHighlightedObjects,
      visibleLayers: currentVisibleLayers,
    } = renderStateRef.current
    const measuredRect = canvas.getBoundingClientRect()
    const currentSize = {
      width: measuredRect.width || renderStateRef.current.size.width,
      height: measuredRect.height || renderStateRef.current.size.height,
    }

    if (
      !currentBoard ||
      !currentBounds ||
      currentSize.width <= 0 ||
      currentSize.height <= 0
    ) {
      return
    }

    const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO)
    const nextCanvasWidth = Math.round(currentSize.width * pixelRatio)
    const nextCanvasHeight = Math.round(currentSize.height * pixelRatio)
    const previousCanvasSize = canvasSizeRef.current

    if (
      previousCanvasSize.width !== nextCanvasWidth ||
      previousCanvasSize.height !== nextCanvasHeight ||
      previousCanvasSize.pixelRatio !== pixelRatio
    ) {
      canvas.width = nextCanvasWidth
      canvas.height = nextCanvasHeight
      canvas.style.width = `${currentSize.width}px`
      canvas.style.height = `${currentSize.height}px`
      canvasSizeRef.current = {
        width: nextCanvasWidth,
        height: nextCanvasHeight,
        pixelRatio,
      }
    }

    const context = canvas.getContext('2d')
    if (!context) return

    const camera = cameraRef.current
    const viewportBounds = expandBounds(
      viewportWorldBounds(currentSize.width, currentSize.height, camera),
      Math.max(20000, 16 / camera.scale),
    )

    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    context.clearRect(0, 0, currentSize.width, currentSize.height)
    context.fillStyle = '#0d0e0e'
    context.fillRect(0, 0, currentSize.width, currentSize.height)

    setWorldTransform(context, camera, pixelRatio)
    drawGrid(context, currentBounds, camera.scale)

    for (const layerId of LAYER_ORDER) {
      if (!currentVisibleLayers.has(layerId)) continue
      for (const entry of currentObjectEntries) {
        if (entry.object.layer !== layerId || !intersects(entry.bounds, viewportBounds)) {
          continue
        }
        renderObject(context, currentBoard, entry.object, camera.scale, false, 'background')
      }
    }

    drawSelection(
      context,
      currentBoard,
      currentSelectedObject,
      currentHighlightedObjects,
      currentVisibleLayers,
      camera.scale,
      'background',
    )
  }, [])

  const scheduleDraw = useCallback(() => {
    if (frameRef.current !== null) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      drawFrame()
    })
  }, [drawFrame])

  const scheduleDetailedDraw = useCallback(() => {
    if (idleDetailTimerRef.current !== null) {
      window.clearTimeout(idleDetailTimerRef.current)
    }
    idleDetailTimerRef.current = window.setTimeout(() => {
      idleDetailTimerRef.current = null
      drawDetailedFrame()
    }, 160)
  }, [drawDetailedFrame])

  const applyZoom = useCallback((factor: number, center: Lay6Point) => {
    const current = cameraRef.current
    const world = screenToWorld(center, current)
    const nextScale = Math.max(0.00005, Math.min(0.02, current.scale * factor))
    const screenOffset = screenOffsetForWorldPoint(world, current, nextScale)
    cameraRef.current = {
      scale: nextScale,
      offsetX: center.x - screenOffset.x,
      offsetY: center.y - screenOffset.y,
      rotation: current.rotation,
      flipVertical: current.flipVertical,
    }
    scheduleDraw()
    scheduleDetailedDraw()
  }, [scheduleDetailedDraw, scheduleDraw])

  const zoomToPoint = useCallback((point: Lay6Point) => {
    const current = cameraRef.current
    const world = screenToWorld(point, current)
    const nextScale = Math.max(0.00005, Math.min(0.02, current.scale * 2))
    const screenOffset = screenOffsetForWorldPoint(world, current, nextScale)
    cameraRef.current = {
      scale: nextScale,
      offsetX: size.width / 2 - screenOffset.x,
      offsetY: size.height / 2 - screenOffset.y,
      rotation: current.rotation,
      flipVertical: current.flipVertical,
    }
    scheduleDraw()
    scheduleDetailedDraw()
  }, [scheduleDetailedDraw, scheduleDraw, size.height, size.width])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const observer = new ResizeObserver(([entry]) => {
      const rect = entry.contentRect
      setSize({ width: rect.width, height: rect.height })
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!bounds || size.width <= 0 || size.height <= 0) return
    if (board && fittedBoardRef.current !== board) {
      fittedBoardRef.current = board
      cameraRef.current = fitCamera(bounds, size.width, size.height)
      drawFrame()
      scheduleDetailedDraw()
      return
    }
    if (command.type === 'fit') {
      cameraRef.current = fitCamera(
        bounds,
        size.width,
        size.height,
        cameraRef.current.rotation,
        cameraRef.current.flipVertical,
      )
      drawFrame()
      scheduleDetailedDraw()
    } else if (command.type === 'zoom-in') {
      applyZoom(1.22, { x: size.width / 2, y: size.height / 2 })
    } else if (command.type === 'zoom-out') {
      applyZoom(1 / 1.22, { x: size.width / 2, y: size.height / 2 })
    } else if (command.type === 'rotate-left') {
      cameraRef.current = fitCamera(
        bounds,
        size.width,
        size.height,
        cameraRef.current.rotation + 1,
        cameraRef.current.flipVertical,
      )
      drawFrame()
      scheduleDetailedDraw()
    } else if (command.type === 'flip-vertical') {
      cameraRef.current = fitCamera(
        bounds,
        size.width,
        size.height,
        cameraRef.current.rotation,
        !cameraRef.current.flipVertical,
      )
      drawFrame()
      scheduleDetailedDraw()
    } else if (command.type === 'reset') {
      cameraRef.current = fitCamera(bounds, size.width, size.height)
      drawFrame()
      scheduleDetailedDraw()
    }
  }, [applyZoom, board, bounds, command, drawFrame, scheduleDetailedDraw, size.height, size.width])

  useEffect(() => {
    drawFrame()
    scheduleDetailedDraw()
  }, [
    board,
    bounds,
    drawFrame,
    highlightedObjects,
    layerCaches,
    objectEntries,
    scheduleDetailedDraw,
    selectedObject,
    size,
    visibleLayers,
  ])

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
      }
      if (idleDetailTimerRef.current !== null) {
        window.clearTimeout(idleDetailTimerRef.current)
      }
    }
  }, [])

  return (
    <div className="canvas-wrap" ref={containerRef}>
      <canvas
        ref={canvasRef}
        onDoubleClick={(event) => {
          if (!board) return
          const rect = event.currentTarget.getBoundingClientRect()
          zoomToPoint({
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
          })
        }}
        onPointerDown={(event) => {
          if (!board) return
          event.currentTarget.setPointerCapture(event.pointerId)
          dragRef.current = {
            x: event.clientX,
            y: event.clientY,
            camera: cameraRef.current,
          }
        }}
        onPointerMove={(event) => {
          if (!board) return
          const drag = dragRef.current
          if (drag) {
            cameraRef.current = {
              ...drag.camera,
              offsetX: drag.camera.offsetX + event.clientX - drag.x,
              offsetY: drag.camera.offsetY + event.clientY - drag.y,
            }
            scheduleDraw()
            scheduleDetailedDraw()
            return
          }
          const rect = event.currentTarget.getBoundingClientRect()
          const world = screenToWorld(
            { x: event.clientX - rect.left, y: event.clientY - rect.top },
            cameraRef.current,
          )
          const hoverObject = findObjectAt(
            board,
            world,
            visibleLayers,
            cameraRef.current.scale,
            hitIndex,
          )
          const nextHoverId = hoverObject?.id ?? null
          if (nextHoverId !== lastHoverIdRef.current) {
            lastHoverIdRef.current = nextHoverId
            onHoverObject(hoverObject)
          }
        }}
        onPointerUp={(event) => {
          if (!board) return
          const wasDragging = dragRef.current
          dragRef.current = null
          event.currentTarget.releasePointerCapture(event.pointerId)
          if (wasDragging) {
            const moved = Math.hypot(event.clientX - wasDragging.x, event.clientY - wasDragging.y)
            if (moved > 4) return
          }
          const rect = event.currentTarget.getBoundingClientRect()
          const world = screenToWorld(
            { x: event.clientX - rect.left, y: event.clientY - rect.top },
            cameraRef.current,
          )
          onSelectObject(
            findObjectAt(
              board,
              world,
              visibleLayers,
              cameraRef.current.scale,
              hitIndex,
            ),
          )
        }}
        onPointerLeave={() => {
          dragRef.current = null
          if (lastHoverIdRef.current !== null) {
            lastHoverIdRef.current = null
            onHoverObject(null)
          }
        }}
        onWheel={(event) => {
          if (!board) return
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          applyZoom(event.deltaY < 0 ? 1.12 : 1 / 1.12, {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
          })
        }}
      />
      {!board ? (
        <div className="canvas-empty">
          <Upload size={24} aria-hidden="true" />
          <span>Open or drop a .lay6 file</span>
        </div>
      ) : null}
    </div>
  )
}
