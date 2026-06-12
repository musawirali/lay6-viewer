import {
  boardBounds,
  circleMetrics,
  isValidBounds,
  toWorldPoint,
  type Bounds,
} from './geometry'
import type { Lay6Board, Lay6Object, Lay6Point } from './parser'

const UNITS_PER_MM = 10000
const EXPORT_MARGIN_MM = 5
const DEFAULT_LINE_WIDTH_MM = 0.15
const KICAD_VERSION = 20240108

type KiCadPoint = {
  x: number
  y: number
}

type ExportContext = {
  bounds: Bounds
}

type NetInfo = {
  number: number
  name: string
}

const LAYER_MAP: Record<number, string> = {
  1: 'F.Cu',
  2: 'F.SilkS',
  3: 'B.Cu',
  4: 'B.SilkS',
  5: 'In1.Cu',
  6: 'In2.Cu',
  7: 'Edge.Cuts',
}

const COPPER_LAYER_IDS = new Set([1, 3, 5, 6])

function mm(value: number) {
  if (!Number.isFinite(value)) return '0'
  const rounded = Math.abs(value) < 0.00005 ? 0 : value
  return rounded.toFixed(4).replace(/\.?0+$/, '')
}

function internalToMm(value: number) {
  return value / UNITS_PER_MM
}

function quote(value: string) {
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}"`
}

function layerForObject(object: Lay6Object) {
  return LAYER_MAP[object.layer] ?? 'Dwgs.User'
}

function isCopperObject(object: Lay6Object) {
  return COPPER_LAYER_IDS.has(object.layer)
}

function createExportContext(board: Lay6Board): ExportContext {
  const bounds = boardBounds(board)
  return {
    bounds: isValidBounds(bounds)
      ? bounds
      : {
          minX: -board.header.centerX,
          minY: -board.header.centerY,
          maxX: board.header.sizeX - board.header.centerX,
          maxY: board.header.sizeY - board.header.centerY,
        },
  }
}

function toKiCadPoint(board: Lay6Board, context: ExportContext, point: Lay6Point): KiCadPoint {
  const world = toWorldPoint(board, point)
  return {
    x: internalToMm(world.x - context.bounds.minX) + EXPORT_MARGIN_MM,
    y: internalToMm(world.y - context.bounds.minY) + EXPORT_MARGIN_MM,
  }
}

function pointExpression(point: KiCadPoint) {
  return `${mm(point.x)} ${mm(point.y)}`
}

function distance(a: KiCadPoint, b: KiCadPoint) {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

function pointBounds(points: KiCadPoint[]) {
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

function pointAverage(points: KiCadPoint[]): KiCadPoint {
  const total = points.reduce(
    (sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }),
    { x: 0, y: 0 },
  )
  return {
    x: total.x / points.length,
    y: total.y / points.length,
  }
}

function lineWidth(object: Lay6Object) {
  return Math.max(internalToMm(object.lineWidth), DEFAULT_LINE_WIDTH_MM)
}

function polygonWidth(object: Lay6Object) {
  return Math.max(internalToMm(object.lineWidth), 0)
}

function textAngle(object: Lay6Object) {
  return Number.isFinite(object.thSizeOrRotation) ? object.thSizeOrRotation : 0
}

function fnv1a(text: string, seed = 0x811c9dc5) {
  let hash = seed
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function hex32(value: number) {
  return value.toString(16).padStart(8, '0')
}

function uuid(...parts: Array<string | number>) {
  const text = parts.join(':')
  const raw = [
    fnv1a(text, 0x811c9dc5),
    fnv1a(text, 0x12345678),
    fnv1a(text, 0x89abcdef),
    fnv1a(text, 0xfedcba98),
  ].map(hex32).join('')

  const versioned = `${raw.slice(0, 12)}4${raw.slice(13)}`
  const variantNibble = ((Number.parseInt(versioned[16], 16) & 0x3) | 0x8).toString(16)
  const finalRaw = `${versioned.slice(0, 16)}${variantNibble}${versioned.slice(17)}`
  return [
    finalRaw.slice(0, 8),
    finalRaw.slice(8, 12),
    finalRaw.slice(12, 16),
    finalRaw.slice(16, 20),
    finalRaw.slice(20, 32),
  ].join('-')
}

function uuidAtom(...parts: Array<string | number>) {
  return quote(uuid(...parts))
}

class UnionFind {
  private parents = new Map<number, number>()

  add(value: number) {
    if (!this.parents.has(value)) this.parents.set(value, value)
  }

  find(value: number): number {
    const parent = this.parents.get(value)
    if (parent === undefined) {
      this.parents.set(value, value)
      return value
    }
    if (parent === value) return value
    const root = this.find(parent)
    this.parents.set(value, root)
    return root
  }

  union(a: number, b: number) {
    const rootA = this.find(a)
    const rootB = this.find(b)
    if (rootA !== rootB) this.parents.set(rootB, rootA)
  }
}

function buildPadNetMap(board: Lay6Board) {
  const padIds = new Set(
    board.objects
      .filter((object) => object.type === 2 || object.type === 8)
      .map((object) => object.id),
  )
  const unionFind = new UnionFind()

  for (const padId of padIds) {
    unionFind.add(padId)
  }

  for (const record of board.connections) {
    if (!padIds.has(record.padObjectId)) continue
    for (const connectedPadId of record.connections) {
      if (padIds.has(connectedPadId)) {
        unionFind.union(record.padObjectId, connectedPadId)
      }
    }
  }

  const connectedRoots = new Set<number>()
  for (const record of board.connections) {
    if (record.connections.length > 0 && padIds.has(record.padObjectId)) {
      connectedRoots.add(unionFind.find(record.padObjectId))
      for (const connectedPadId of record.connections) {
        if (padIds.has(connectedPadId)) connectedRoots.add(unionFind.find(connectedPadId))
      }
    }
  }

  const rootToNet = new Map<number, NetInfo>()
  const padToNet = new Map<number, NetInfo>()

  for (const root of Array.from(connectedRoots).sort((a, b) => a - b)) {
    rootToNet.set(root, {
      number: rootToNet.size + 1,
      name: `LAY6_NET_${rootToNet.size + 1}`,
    })
  }

  for (const padId of padIds) {
    const net = rootToNet.get(unionFind.find(padId))
    if (net) padToNet.set(padId, net)
  }

  return {
    nets: Array.from(rootToNet.values()),
    padToNet,
  }
}

function netExpression(net: NetInfo | undefined) {
  if (!net) return '(net 0 "")'
  return `(net ${net.number} ${quote(net.name)})`
}

function renderLayers(lines: string[]) {
  lines.push('  (layers')
  lines.push('    (0 "F.Cu" signal)')
  lines.push('    (1 "In1.Cu" signal)')
  lines.push('    (2 "In2.Cu" signal)')
  lines.push('    (31 "B.Cu" signal)')
  lines.push('    (32 "B.Adhes" user)')
  lines.push('    (33 "F.Adhes" user)')
  lines.push('    (34 "B.Paste" user)')
  lines.push('    (35 "F.Paste" user)')
  lines.push('    (36 "B.SilkS" user)')
  lines.push('    (37 "F.SilkS" user)')
  lines.push('    (38 "B.Mask" user)')
  lines.push('    (39 "F.Mask" user)')
  lines.push('    (40 "Dwgs.User" user)')
  lines.push('    (41 "Cmts.User" user)')
  lines.push('    (42 "Eco1.User" user)')
  lines.push('    (43 "Eco2.User" user)')
  lines.push('    (44 "Edge.Cuts" user)')
  lines.push('    (45 "Margin" user)')
  lines.push('    (46 "B.CrtYd" user)')
  lines.push('    (47 "F.CrtYd" user)')
  lines.push('    (48 "B.Fab" user)')
  lines.push('    (49 "F.Fab" user)')
  lines.push('  )')
}

function renderLineObject(
  lines: string[],
  board: Lay6Board,
  context: ExportContext,
  object: Lay6Object,
) {
  if (object.points.length < 2) return

  const layer = layerForObject(object)
  const points = object.points.map((point) => toKiCadPoint(board, context, point))
  const width = lineWidth(object)

  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]
    const end = points[index]
    if (isCopperObject(object)) {
      lines.push(
          `  (segment (start ${pointExpression(start)}) (end ${pointExpression(end)}) ` +
          `(width ${mm(width)}) (layer ${quote(layer)}) (net 0) ` +
          `(tstamp ${uuidAtom('segment', object.id, index)}))`,
      )
    } else {
      lines.push(
        `  (gr_line (start ${pointExpression(start)}) (end ${pointExpression(end)}) ` +
          `(layer ${quote(layer)}) (width ${mm(width)}) (uuid ${uuidAtom('line', object.id, index)}))`,
      )
    }
  }
}

function renderPolygonObject(
  lines: string[],
  board: Lay6Board,
  context: ExportContext,
  object: Lay6Object,
) {
  if (object.points.length < 3) return
  const points = object.points
    .map((point) => toKiCadPoint(board, context, point))
    .map((point) => `(xy ${pointExpression(point)})`)
    .join(' ')
  const layer = layerForObject(object)
  const width = polygonWidth(object)

  lines.push(
    `  (gr_poly (pts ${points}) (layer ${quote(layer)}) ` +
      `(width ${mm(width)}) (fill yes) (uuid ${uuidAtom('poly', object.id)}))`,
  )
}

function renderCircleObject(
  lines: string[],
  board: Lay6Board,
  context: ExportContext,
  object: Lay6Object,
) {
  const center = toKiCadPoint(board, context, { x: object.x, y: object.y })
  const circle = circleMetrics(object)
  const layer = layerForObject(object)
  const width = Math.max(internalToMm(circle.strokeWidth), DEFAULT_LINE_WIDTH_MM)
  const radius = internalToMm(circle.radius)

  if (circle.fullCircle) {
    lines.push(
      `  (gr_circle (center ${pointExpression(center)}) ` +
        `(end ${pointExpression({ x: center.x + radius, y: center.y })}) ` +
        `(layer ${quote(layer)}) (width ${mm(width)}) (fill no) ` +
        `(uuid ${uuidAtom('circle', object.id)}))`,
    )
    return
  }

  const start = {
    x: center.x + Math.cos(circle.startRadians) * radius,
    y: center.y + Math.sin(circle.startRadians) * radius,
  }
  const midRadians = circle.startRadians + (circle.endRadians - circle.startRadians) / 2
  const mid = {
    x: center.x + Math.cos(midRadians) * radius,
    y: center.y + Math.sin(midRadians) * radius,
  }
  const end = {
    x: center.x + Math.cos(circle.endRadians) * radius,
    y: center.y + Math.sin(circle.endRadians) * radius,
  }

  lines.push(
    `  (gr_arc (start ${pointExpression(start)}) (mid ${pointExpression(mid)}) ` +
      `(end ${pointExpression(end)}) (layer ${quote(layer)}) (width ${mm(width)}) ` +
      `(uuid ${uuidAtom('arc', object.id)}))`,
  )
}

function renderTextObject(
  lines: string[],
  board: Lay6Board,
  context: ExportContext,
  object: Lay6Object,
) {
  if (!object.text.trim()) return
  const point = toKiCadPoint(board, context, { x: object.x, y: object.y })
  const height = Math.max(internalToMm(object.out || 18000), 0.8)
  const thickness = Math.max(height * 0.12, 0.1)
  const layer = layerForObject(object)

  lines.push(
    `  (gr_text ${quote(object.text)} (at ${pointExpression(point)} ${mm(textAngle(object))}) ` +
      `(layer ${quote(layer)}) (uuid ${uuidAtom('text', object.id)}) ` +
      `(effects (font (size ${mm(height)} ${mm(height)}) (thickness ${mm(thickness)}))))`,
  )
}

function padFootprintLayer(object: Lay6Object) {
  if (object.type === 8 && object.layer === 3) return 'B.Cu'
  return 'F.Cu'
}

function padSilkLayer(object: Lay6Object) {
  return padFootprintLayer(object) === 'B.Cu' ? 'B.SilkS' : 'F.SilkS'
}

function smdPadLayers(object: Lay6Object) {
  if (object.layer === 1) return ['F.Cu', 'F.Paste', 'F.Mask']
  if (object.layer === 3) return ['B.Cu', 'B.Paste', 'B.Mask']
  return [layerForObject(object)]
}

function renderPadText(lines: string[], object: Lay6Object, kind: 'reference' | 'value') {
  const label = kind === 'reference' ? `P${object.id}` : object.type === 2 ? 'LAY6_THT' : 'LAY6_SMD'
  const y = kind === 'reference' ? -1.5 : 1.5
  const layer = kind === 'reference' ? padSilkLayer(object) : 'F.Fab'
  lines.push(
    `    (fp_text ${kind} ${quote(label)} (at 0 ${mm(y)}) (layer ${quote(layer)}) hide ` +
      `(effects (font (size 1 1) (thickness 0.15))) ` +
      `(uuid ${uuidAtom('pad-text', object.id, kind)}))`,
  )
}

function renderThruHolePad(
  lines: string[],
  board: Lay6Board,
  context: ExportContext,
  object: Lay6Object,
  net: NetInfo | undefined,
) {
  const center = toKiCadPoint(board, context, { x: object.x, y: object.y })
  const size = Math.max(internalToMm(object.out * 2), 0.1)
  const drill = Math.max(internalToMm(object.in * 2), 0.1)
  const shape = object.thtShape === 3 ? 'rect' : 'circle'
  const padType = object.metalisation === 0 ? 'np_thru_hole' : 'thru_hole'

  lines.push(`  (footprint ${quote(`lay6:pad_${object.id}`)}`)
  lines.push(`    (layer ${quote(padFootprintLayer(object))})`)
  lines.push(`    (uuid ${uuidAtom('footprint', object.id)})`)
  lines.push(`    (at ${pointExpression(center)})`)
  lines.push(`    (descr ${quote(`Imported Sprint-Layout THT pad ${object.id}`)})`)
  lines.push('    (attr through_hole board_only exclude_from_pos_files exclude_from_bom)')
  renderPadText(lines, object, 'reference')
  renderPadText(lines, object, 'value')
  lines.push(
    `    (pad ${quote(String(object.id))} ${padType} ${shape} (at 0 0) ` +
      `(size ${mm(size)} ${mm(size)}) (drill ${mm(drill)}) ` +
      `(layers "*.Cu" "*.Mask") ${netExpression(net)} ` +
      `(uuid ${uuidAtom('pad', object.id)}))`,
  )
  lines.push('  )')
}

function renderSmdPad(
  lines: string[],
  board: Lay6Board,
  context: ExportContext,
  object: Lay6Object,
  net: NetInfo | undefined,
) {
  if (object.points.length < 3) return

  const points = object.points.map((point) => toKiCadPoint(board, context, point))
  const center = pointAverage(points)
  const bounds = pointBounds(points)
  const width = points.length >= 2 ? distance(points[0], points[1]) : bounds.maxX - bounds.minX
  const height = points.length >= 3 ? distance(points[1], points[2]) : bounds.maxY - bounds.minY
  const angle = points.length >= 2
    ? (Math.atan2(points[1].y - points[0].y, points[1].x - points[0].x) * 180) / Math.PI
    : 0

  lines.push(`  (footprint ${quote(`lay6:smd_${object.id}`)}`)
  lines.push(`    (layer ${quote(padFootprintLayer(object))})`)
  lines.push(`    (uuid ${uuidAtom('footprint', object.id)})`)
  lines.push(`    (at ${pointExpression(center)})`)
  lines.push(`    (descr ${quote(`Imported Sprint-Layout SMD pad ${object.id}`)})`)
  lines.push('    (attr smd board_only exclude_from_pos_files exclude_from_bom)')
  renderPadText(lines, object, 'reference')
  renderPadText(lines, object, 'value')
  lines.push(
    `    (pad ${quote(String(object.id))} smd rect (at 0 0 ${mm(angle)}) ` +
      `(size ${mm(Math.max(width, 0.1))} ${mm(Math.max(height, 0.1))}) ` +
      `(layers ${smdPadLayers(object).map(quote).join(' ')}) ${netExpression(net)} ` +
      `(uuid ${uuidAtom('pad', object.id)}))`,
  )
  lines.push('  )')
}

function renderPadObject(
  lines: string[],
  board: Lay6Board,
  context: ExportContext,
  object: Lay6Object,
  net: NetInfo | undefined,
) {
  if (object.type === 2) {
    renderThruHolePad(lines, board, context, object, net)
  } else if (object.type === 8) {
    renderSmdPad(lines, board, context, object, net)
  }
}

function renderObjects(
  lines: string[],
  board: Lay6Board,
  context: ExportContext,
  padToNet: Map<number, NetInfo>,
) {
  for (const object of board.objects) {
    if (object.type === 2 || object.type === 8) {
      renderPadObject(lines, board, context, object, padToNet.get(object.id))
    }
  }

  for (const object of board.objects) {
    if (object.type === 2 || object.type === 8) continue
    if (object.type === 6) {
      renderLineObject(lines, board, context, object)
    } else if (object.type === 4) {
      renderPolygonObject(lines, board, context, object)
    } else if (object.type === 5) {
      renderCircleObject(lines, board, context, object)
    } else if (object.type === 7) {
      renderTextObject(lines, board, context, object)
    }
  }
}

export function exportBoardToKiCadPcb(board: Lay6Board) {
  const context = createExportContext(board)
  const { nets, padToNet } = buildPadNetMap(board)
  const lines: string[] = []

  lines.push('(kicad_pcb')
  lines.push(`  (version ${KICAD_VERSION})`)
  lines.push('  (generator "lay6-viewer")')
  lines.push('  (general')
  lines.push('    (thickness 1.6)')
  lines.push('  )')
  lines.push('  (paper "A4")')
  lines.push('  (title_block')
  lines.push(`    (title ${quote(board.header.name || 'Imported LAY6 board')})`)
  lines.push('    (comment 1 "Imported from Sprint-Layout 6 .lay6")')
  lines.push('    (comment 2 "Generated by lay6-viewer")')
  lines.push('  )')
  renderLayers(lines)
  lines.push('  (setup')
  lines.push('    (pad_to_mask_clearance 0)')
  lines.push('  )')
  lines.push('  (net 0 "")')
  for (const net of nets) {
    lines.push(`  (net ${net.number} ${quote(net.name)})`)
  }
  renderObjects(lines, board, context, padToNet)
  lines.push(')')

  return `${lines.join('\n')}\n`
}
