export const LAY6_MAGIC = '0633aaff'

export const OBJECT_TYPE_LABELS: Record<number, string> = {
  2: 'THT pad',
  4: 'Polygon',
  5: 'Circle',
  6: 'Line',
  7: 'Text',
  8: 'SMD pad',
}

export const LAY6_LAYERS = [
  { id: 1, key: 'c1', shortName: 'Top Cu', name: 'Top copper', color: '#d85a48' },
  {
    id: 2,
    key: 's1',
    shortName: 'Top Silk',
    name: 'Top silkscreen',
    color: '#f3eee4',
  },
  {
    id: 3,
    key: 'c2',
    shortName: 'Bottom Cu',
    name: 'Bottom copper',
    color: '#5793df',
  },
  {
    id: 4,
    key: 's2',
    shortName: 'Bottom Silk',
    name: 'Bottom silkscreen',
    color: '#b8bec4',
  },
  {
    id: 5,
    key: 'i1',
    shortName: 'Inner 1',
    name: 'Inner copper 1',
    color: '#d1a13a',
  },
  {
    id: 6,
    key: 'i2',
    shortName: 'Inner 2',
    name: 'Inner copper 2',
    color: '#2ca58d',
  },
  { id: 7, key: 'o', shortName: 'Outline', name: 'Outline', color: '#93c85b' },
] as const

export type Lay6Point = {
  x: number
  y: number
}

export type Lay6Header = {
  magic: string
  boardCount: number
}

export type Lay6BoardHeader = {
  name: string
  sizeX: number
  sizeY: number
  groundPane: number[]
  activeGridValue: number
  zoom: number
  viewportOffsetX: number
  viewportOffsetY: number
  activeLayer: number
  layerVisible: number[]
  showScannedCopyTop: boolean
  showScannedCopyBottom: boolean
  scannedCopyTopPath: string
  scannedCopyBottomPath: string
  dpiTop: number
  dpiBottom: number
  shiftXTop: number
  shiftYTop: number
  shiftXBottom: number
  shiftYBottom: number
  unknown3: number
  unknown4: number
  centerX: number
  centerY: number
  isMultilayer: boolean
  objectCount: number
}

export type Lay6Component = {
  offsetX: number
  offsetY: number
  centerMode: number
  rotation: number
  packageName: string
  comment: string
  use: number
}

export type Lay6Object = {
  id: number
  offset: number
  endOffset: number
  type: number
  typeName: string
  textChild: boolean
  x: number
  y: number
  out: number
  in: number
  lineWidth: number
  lineWidthRawBytes: number[]
  layer: number
  thtShape: number
  componentId: number
  selected: number
  thStyle: number[]
  startAngle: number
  thStyleCustom: number
  groundDistance: number
  thermobarrier: number
  flipVertical: number
  cutoff: number
  thSizeOrRotation: number
  metalisation: number
  soldermask: number
  text: string
  marker: string
  groups: number[]
  points: Lay6Point[]
  textObjects: Lay6Object[]
  component: Lay6Component | null
}

export type Lay6ConnectionRecord = {
  padObjectId: number
  connections: number[]
}

export type Lay6Board = {
  index: number
  offset: number
  header: Lay6BoardHeader
  objects: Lay6Object[]
  connections: Lay6ConnectionRecord[]
}

export type Lay6Trailer = {
  offset: number
  activeBoardTab: number
  projectName: string
  projectAuthor: string
  projectCompany: string
  comment: string
}

export type ParsedLay6File = {
  header: Lay6Header
  boards: Lay6Board[]
  trailer: Lay6Trailer | null
}

export type BoardSummary = {
  totalObjects: number
  padCount: number
  nonEmptyConnectionCount: number
  objectCounts: Record<string, number>
  layerCounts: Record<number, number>
}

class Lay6Reader {
  private view: DataView
  private bytes: Uint8Array
  private decoder = new TextDecoder('windows-1252')
  offset = 0

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer)
    this.bytes = new Uint8Array(buffer)
  }

  get length() {
    return this.bytes.length
  }

  get remaining() {
    return this.length - this.offset
  }

  require(byteCount: number) {
    if (this.offset + byteCount > this.length) {
      throw new Error(
        `Unexpected end of file at 0x${this.offset.toString(16)} while reading ${byteCount} bytes`,
      )
    }
  }

  u8() {
    this.require(1)
    return this.bytes[this.offset++]
  }

  u16() {
    this.require(2)
    const value = this.view.getUint16(this.offset, true)
    this.offset += 2
    return value
  }

  u32() {
    this.require(4)
    const value = this.view.getUint32(this.offset, true)
    this.offset += 4
    return value
  }

  i32() {
    this.require(4)
    const value = this.view.getInt32(this.offset, true)
    this.offset += 4
    return value
  }

  f32() {
    this.require(4)
    const value = this.view.getFloat32(this.offset, true)
    this.offset += 4
    return value
  }

  f64() {
    this.require(8)
    const value = this.view.getFloat64(this.offset, true)
    this.offset += 8
    return value
  }

  byteArray(count: number) {
    this.require(count)
    const value = Array.from(this.bytes.subarray(this.offset, this.offset + count))
    this.offset += count
    return value
  }

  peekByteArray(offset: number, count: number) {
    if (offset + count > this.length) {
      throw new Error(
        `Unexpected end of file at 0x${offset.toString(16)} while peeking ${count} bytes`,
      )
    }
    return Array.from(this.bytes.subarray(offset, offset + count))
  }

  fixedString(maxLength: number) {
    const length = this.u8()
    if (length > maxLength) {
      throw new Error(
        `Invalid fixed string length ${length} at 0x${(this.offset - 1).toString(16)}`,
      )
    }
    this.require(maxLength)
    const raw = this.bytes.subarray(this.offset, this.offset + length)
    this.offset += maxLength
    return this.decoder.decode(raw)
  }

  variableString() {
    const length = this.u32()
    if (length > this.remaining) {
      throw new Error(
        `Invalid variable string length ${length} at 0x${(this.offset - 4).toString(16)}`,
      )
    }
    const raw = this.bytes.subarray(this.offset, this.offset + length)
    this.offset += length
    return this.decoder.decode(raw)
  }
}

function assertReasonableCount(label: string, count: number, max: number) {
  if (count > max) {
    throw new Error(`${label} count ${count} is too large`)
  }
}

function readBoardHeader(reader: Lay6Reader): Lay6BoardHeader {
  const name = reader.fixedString(30)
  reader.byteArray(4)
  const sizeX = reader.u32()
  const sizeY = reader.u32()
  const groundPane = reader.byteArray(7)
  const activeGridValue = reader.f64()
  const zoom = reader.f64()
  const viewportOffsetX = reader.u32()
  const viewportOffsetY = reader.u32()
  const activeLayer = reader.u8()
  reader.byteArray(3)
  const layerVisible = reader.byteArray(7)
  const showScannedCopyTop = reader.u8() !== 0
  const showScannedCopyBottom = reader.u8() !== 0
  const scannedCopyTopPath = reader.fixedString(200)
  const scannedCopyBottomPath = reader.fixedString(200)
  const dpiTop = reader.u32()
  const dpiBottom = reader.u32()
  const shiftXTop = reader.u32()
  const shiftYTop = reader.u32()
  const shiftXBottom = reader.u32()
  const shiftYBottom = reader.u32()
  const unknown3 = reader.u32()
  const unknown4 = reader.u32()
  const centerX = reader.i32()
  const centerY = reader.i32()
  const isMultilayer = reader.u8() !== 0
  const objectCount = reader.u32()
  assertReasonableCount('Object', objectCount, 1_000_000)

  return {
    name,
    sizeX,
    sizeY,
    groundPane,
    activeGridValue,
    zoom,
    viewportOffsetX,
    viewportOffsetY,
    activeLayer,
    layerVisible,
    showScannedCopyTop,
    showScannedCopyBottom,
    scannedCopyTopPath,
    scannedCopyBottomPath,
    dpiTop,
    dpiBottom,
    shiftXTop,
    shiftYTop,
    shiftXBottom,
    shiftYBottom,
    unknown3,
    unknown4,
    centerX,
    centerY,
    isMultilayer,
    objectCount,
  }
}

function readComponent(reader: Lay6Reader): Lay6Component {
  return {
    offsetX: reader.f32(),
    offsetY: reader.f32(),
    centerMode: reader.u8(),
    rotation: reader.f64(),
    packageName: reader.variableString(),
    comment: reader.variableString(),
    use: reader.u8(),
  }
}

function readObject(
  reader: Lay6Reader,
  id: number,
  textChild = false,
): Lay6Object {
  const offset = reader.offset
  const type = reader.u8()
  const x = reader.f32()
  const y = reader.f32()
  const out = reader.f32()
  const inner = reader.f32()
  const lineWidthOffset = reader.offset
  const lineWidth = reader.u32()
  const lineWidthRawBytes = reader.peekByteArray(lineWidthOffset, 4)
  reader.u8()
  const layer = reader.u8()
  const thtShape = reader.u8()
  reader.byteArray(4)
  const componentId = reader.u16()
  const selected = reader.u8()
  const thStyleOffset = reader.offset
  const startAngle = reader.u32()
  const thStyle = reader.peekByteArray(thStyleOffset, 4)
  reader.byteArray(5)
  const thStyleCustom = reader.u8()
  const groundDistance = reader.u32()
  reader.byteArray(5)
  const thermobarrier = reader.u8()
  const flipVertical = reader.u8()
  const cutoff = reader.u8()
  const thSizeOrRotation = reader.u32()
  const metalisation = reader.u8()
  const soldermask = reader.u8()
  reader.byteArray(18)

  let text = ''
  let marker = ''
  let groups: number[] = []

  if (!textChild) {
    text = reader.variableString()
    marker = reader.variableString()
    const groupCount = reader.u32()
    assertReasonableCount('Group', groupCount, 100_000)
    groups = Array.from({ length: groupCount }, () => reader.u32())
  }

  const points: Lay6Point[] = []
  const textObjects: Lay6Object[] = []
  let component: Lay6Component | null = null

  if (type !== 5) {
    if (type === 7) {
      const childCount = reader.u32()
      assertReasonableCount('Text child', childCount, 100_000)
      for (let childIndex = 0; childIndex < childCount; childIndex += 1) {
        textObjects.push(readObject(reader, -1, true))
      }
      if (thtShape === 1) {
        component = readComponent(reader)
      }
    } else {
      const pointCount = reader.u32()
      assertReasonableCount('Point', pointCount, 1_000_000)
      for (let pointIndex = 0; pointIndex < pointCount; pointIndex += 1) {
        points.push({ x: reader.f32(), y: reader.f32() })
      }
    }
  }

  return {
    id,
    offset,
    endOffset: reader.offset,
    type,
    typeName: OBJECT_TYPE_LABELS[type] ?? `Unknown ${type}`,
    textChild,
    x,
    y,
    out,
    in: inner,
    lineWidth,
    lineWidthRawBytes,
    layer,
    thtShape,
    componentId,
    selected,
    thStyle,
    startAngle,
    thStyleCustom,
    groundDistance,
    thermobarrier,
    flipVertical,
    cutoff,
    thSizeOrRotation,
    metalisation,
    soldermask,
    text,
    marker,
    groups,
    points,
    textObjects,
    component,
  }
}

function readConnections(
  reader: Lay6Reader,
  objects: Lay6Object[],
): Lay6ConnectionRecord[] {
  const padObjects = objects.filter((object) => object.type === 2 || object.type === 8)

  return padObjects.map((object) => {
    const connectionCount = reader.u32()
    assertReasonableCount('Connection', connectionCount, 1_000_000)
    return {
      padObjectId: object.id,
      connections: Array.from({ length: connectionCount }, () => reader.u32()),
    }
  })
}

function readTrailer(reader: Lay6Reader): Lay6Trailer | null {
  if (reader.remaining === 0) return null
  const offset = reader.offset
  const activeBoardTab = reader.u32()
  const projectName = reader.fixedString(100)
  const projectAuthor = reader.fixedString(100)
  const projectCompany = reader.fixedString(100)
  const comment = reader.variableString()
  return {
    offset,
    activeBoardTab,
    projectName,
    projectAuthor,
    projectCompany,
    comment,
  }
}

export function parseLay6(buffer: ArrayBuffer): ParsedLay6File {
  const reader = new Lay6Reader(buffer)
  const magic = reader.byteArray(4).map((byte) => byte.toString(16).padStart(2, '0')).join('')
  if (magic !== LAY6_MAGIC) {
    throw new Error(`Unsupported file signature: ${magic}`)
  }

  const boardCount = reader.u32()
  assertReasonableCount('Board', boardCount, 64)

  const boards: Lay6Board[] = []
  for (let boardIndex = 0; boardIndex < boardCount; boardIndex += 1) {
    const offset = reader.offset
    const header = readBoardHeader(reader)
    const objects: Lay6Object[] = []
    for (let objectIndex = 0; objectIndex < header.objectCount; objectIndex += 1) {
      objects.push(readObject(reader, objectIndex))
    }
    const connections = readConnections(reader, objects)
    boards.push({
      index: boardIndex,
      offset,
      header,
      objects,
      connections,
    })
  }

  const trailer = readTrailer(reader)
  if (reader.remaining !== 0) {
    throw new Error(`Trailing unread data at 0x${reader.offset.toString(16)}`)
  }

  return {
    header: { magic, boardCount },
    boards,
    trailer,
  }
}

export function summarizeBoard(board: Lay6Board): BoardSummary {
  const objectCounts: Record<string, number> = {}
  const layerCounts: Record<number, number> = {}

  for (const object of board.objects) {
    objectCounts[object.typeName] = (objectCounts[object.typeName] ?? 0) + 1
    layerCounts[object.layer] = (layerCounts[object.layer] ?? 0) + 1
  }

  return {
    totalObjects: board.objects.length,
    padCount: board.objects.filter((object) => object.type === 2 || object.type === 8)
      .length,
    nonEmptyConnectionCount: board.connections.filter(
      (record) => record.connections.length > 0,
    ).length,
    objectCounts,
    layerCounts,
  }
}
