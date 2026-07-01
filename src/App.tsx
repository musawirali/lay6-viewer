import {
  Cpu,
  Download,
  FileUp,
  FlipVertical2,
  Layers,
  Maximize2,
  Minus,
  Plus,
  RefreshCcw,
  RotateCcw,
  Search,
  Upload,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import './App.css'
import BoardCanvas, { type ViewerCommand } from './components/BoardCanvas'
import { buildNetMap } from './lay6/connectivity'
import { exportBoardToKiCadPcb } from './lay6/kicadExport'
import {
  LAY6_LAYERS,
  OBJECT_TYPE_LABELS,
  parseLay6,
  summarizeBoard,
  type Lay6Board,
  type Lay6Object,
  type ParsedLay6File,
} from './lay6/parser'

const DEFAULT_VISIBLE_LAYERS = new Set([1, 2, 3, 4, 5, 6, 7])

function formatUnits(value: number) {
  return `${(value / 10000).toFixed(2)} mm`
}

function objectLabel(object: Lay6Object) {
  return (
    OBJECT_TYPE_LABELS[object.type] ??
    `type ${object.type}`
  )
}

function buildCommand(type: ViewerCommand['type']): ViewerCommand {
  return { type, id: Date.now() + Math.random() }
}

function exportFileName(fileName: string, boardName: string) {
  const baseName = (fileName || boardName || 'lay6-board')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
  return `${baseName || 'lay6-board'}.kicad_pcb`
}

function downloadTextFile(fileName: string, contents: string) {
  const blob = new Blob([contents], { type: 'application/x-kicad-pcb;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

function App() {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [parsedFile, setParsedFile] = useState<ParsedLay6File | null>(null)
  const [fileName, setFileName] = useState('')
  const [error, setError] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [visibleLayers, setVisibleLayers] = useState(DEFAULT_VISIBLE_LAYERS)
  const [selectedObjectId, setSelectedObjectId] = useState<number | null>(null)
  const [hoverObject, setHoverObject] = useState<Lay6Object | null>(null)
  const [componentFilter, setComponentFilter] = useState('')
  const [viewerCommand, setViewerCommand] = useState<ViewerCommand>(
    buildCommand('fit'),
  )

  const board: Lay6Board | null = parsedFile?.boards[0] ?? null
  const summary = useMemo(() => (board ? summarizeBoard(board) : null), [board])
  const netMap = useMemo(() => (board ? buildNetMap(board) : null), [board])

  const highlightedIds = useMemo(() => {
    if (!netMap || selectedObjectId == null) return null
    const netId = netMap.objectToNet.get(selectedObjectId)
    if (netId == null) return null
    return netMap.netToObjects.get(netId) ?? null
  }, [netMap, selectedObjectId])

  const components = useMemo(() => {
    if (!board) return []
    const filter = componentFilter.trim().toLowerCase()
    return board.objects
      .filter((object) => object.component)
      .filter((object) => {
        if (!filter) return true
        return [
          object.text,
          object.component?.packageName,
          object.component?.comment,
        ].some((value) => value?.toLowerCase().includes(filter))
      })
  }, [board, componentFilter])

  async function openFile(file: File) {
    setError('')
    setSelectedObjectId(null)
    try {
      const buffer = await file.arrayBuffer()
      const parsed = parseLay6(buffer)
      setParsedFile(parsed)
      setFileName(file.name)
      setVisibleLayers(new Set(DEFAULT_VISIBLE_LAYERS))
      setViewerCommand(buildCommand('fit'))
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : 'Unable to parse file'
      setError(message)
      setParsedFile(null)
      setFileName('')
    }
  }

  function chooseFile() {
    inputRef.current?.click()
  }

  function updateLayer(layerId: number, enabled: boolean) {
    setVisibleLayers((current) => {
      const next = new Set(current)
      if (enabled) {
        next.add(layerId)
      } else {
        next.delete(layerId)
      }
      return next
    })
  }

  function showCopperOnly() {
    setVisibleLayers(new Set([1, 3, 5, 6, 7]))
  }

  function showAllLayers() {
    setVisibleLayers(new Set(DEFAULT_VISIBLE_LAYERS))
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    setIsDragging(false)
    const file = event.dataTransfer.files[0]
    if (file) void openFile(file)
  }

  function exportKiCadBoard() {
    if (!board) return
    try {
      downloadTextFile(
        exportFileName(fileName, board.header.name),
        exportBoardToKiCadPcb(board),
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to export KiCad board')
    }
  }

  return (
    <div
      className={`app-shell ${isDragging ? 'is-dragging' : ''}`}
      onDragOver={(event) => {
        event.preventDefault()
        setIsDragging(true)
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setIsDragging(false)
      }}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        className="visually-hidden"
        type="file"
        accept=".lay6,application/octet-stream"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void openFile(file)
          event.currentTarget.value = ''
        }}
      />

      <aside className="sidebar">
        <div className="brand">
          <Cpu size={22} aria-hidden="true" />
          <div>
            <h1>LAY6 Viewer</h1>
            <span>Sprint-Layout 6 board inspector</span>
          </div>
        </div>

        <button className="file-button" type="button" onClick={chooseFile}>
          <FileUp size={18} aria-hidden="true" />
          <span>{fileName || 'Open .lay6'}</span>
        </button>

        {error ? <div className="error-line">{error}</div> : null}

        <section className="sidebar-section">
          <h2>Board</h2>
          {board && summary ? (
            <div className="stats-grid">
              <span>Name</span>
              <strong>{board.header.name}</strong>
              <span>Size</span>
              <strong>
                {formatUnits(board.header.sizeX)} x{' '}
                {formatUnits(board.header.sizeY)}
              </strong>
              <span>Objects</span>
              <strong>{summary.totalObjects.toLocaleString()}</strong>
              <span>Pads</span>
              <strong>{summary.padCount.toLocaleString()}</strong>
              <span>Connections</span>
              <strong>{summary.nonEmptyConnectionCount.toLocaleString()}</strong>
            </div>
          ) : (
            <div className="empty-state">No board loaded</div>
          )}
        </section>

        <section className="sidebar-section">
          <div className="section-heading">
            <h2>Layers</h2>
            <Layers size={16} aria-hidden="true" />
          </div>
          <div className="layer-actions">
            <button type="button" onClick={showAllLayers}>
              All
            </button>
            <button type="button" onClick={showCopperOnly}>
              Copper
            </button>
          </div>
          <div className="layer-list">
            {LAY6_LAYERS.map((layer) => {
              const count = summary?.layerCounts[layer.id] ?? 0
              return (
                <label className="layer-row" key={layer.id}>
                  <input
                    type="checkbox"
                    checked={visibleLayers.has(layer.id)}
                    onChange={(event) =>
                      updateLayer(layer.id, event.currentTarget.checked)
                    }
                  />
                  <span
                    className="layer-swatch"
                    style={{ backgroundColor: layer.color }}
                    aria-hidden="true"
                  />
                  <span>{layer.shortName}</span>
                  <strong>{count.toLocaleString()}</strong>
                </label>
              )
            })}
          </div>
        </section>

        <section className="sidebar-section components-section">
          <div className="section-heading">
            <h2>Components</h2>
            <span>{components.length}</span>
          </div>
          <label className="search-field">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={componentFilter}
              placeholder="Reference or package"
              onChange={(event) => setComponentFilter(event.target.value)}
            />
          </label>
          <div className="component-list">
            {components.map((object) => (
              <button
                className={
                  object.id === selectedObjectId
                    ? 'component-row is-selected'
                    : 'component-row'
                }
                key={object.id}
                type="button"
                onClick={() => setSelectedObjectId(object.id)}
              >
                <span>{object.text || `Object ${object.id}`}</span>
                <strong>{object.component?.packageName || 'unlabeled'}</strong>
              </button>
            ))}
          </div>
        </section>
      </aside>

      <main className="viewer-pane">
        <div className="toolbar">
          <div className="toolbar-group">
            <button type="button" onClick={chooseFile} title="Open file">
              <Upload size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={exportKiCadBoard}
              title="Export KiCad .kicad_pcb"
              disabled={!board}
            >
              <Download size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewerCommand(buildCommand('fit'))}
              title="Fit board"
              disabled={!board}
            >
              <Maximize2 size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewerCommand(buildCommand('zoom-in'))}
              title="Zoom in"
              disabled={!board}
            >
              <Plus size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewerCommand(buildCommand('zoom-out'))}
              title="Zoom out"
              disabled={!board}
            >
              <Minus size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewerCommand(buildCommand('rotate-left'))}
              title="Rotate left"
              disabled={!board}
            >
              <RotateCcw size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewerCommand(buildCommand('flip-vertical'))}
              title="Flip vertical"
              disabled={!board}
            >
              <FlipVertical2 size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedObjectId(null)
                setViewerCommand(buildCommand('reset'))
              }}
              title="Reset view"
              disabled={!board}
            >
              <RefreshCcw size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="toolbar-status">
            {hoverObject
              ? `${objectLabel(hoverObject)} #${hoverObject.id} · L${hoverObject.layer}`
              : highlightedIds && highlightedIds.size > 0
                ? `Net highlighted · ${highlightedIds.size.toLocaleString()} features`
                : board
                  ? `${board.header.name} · ${summary?.totalObjects.toLocaleString()} objects`
                  : 'Ready'}
          </div>
        </div>

        <BoardCanvas
          board={board}
          command={viewerCommand}
          selectedObjectId={selectedObjectId}
          highlightedIds={highlightedIds}
          visibleLayers={visibleLayers}
          onHoverObject={setHoverObject}
          onSelectObject={(object) => setSelectedObjectId(object?.id ?? null)}
        />
      </main>
    </div>
  )
}

export default App
