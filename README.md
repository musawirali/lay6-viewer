# LAY6 Viewer

Browser-based viewer for Sprint-Layout 6 `.lay6` PCB files.

Public app: <https://musawirali.github.io/lay6-viewer/>

The app parses the binary file in the browser and renders the board on a canvas with layer toggles, pan/zoom, rotate/flip view controls, hover inspection, component lookup, and KiCad `.kicad_pcb` export. No server is required.

Rendering is split into two phases: each loaded board is rasterized once into one offscreen canvas per layer, then pan/zoom/layer changes composite those cached layers into the visible canvas. Hover and click inspection use a fixed-grid spatial index so pointer moves do not scan every board object.

## KiCad Export

The export button writes a standalone KiCad PCB board file (`.kicad_pcb`) using KiCad's S-expression board format. The conversion maps Sprint-Layout layers to KiCad layers, including `F.Cu`, `B.Cu`, `In1.Cu`, `In2.Cu`, `F.SilkS`, `B.SilkS`, and `Edge.Cuts`.

This is a board-geometry export, not a schematic or library reconstruction. Pads are emitted as board-only KiCad footprints, copper lines are emitted as track segments, and drawings/text/polygons are emitted as KiCad graphic items.

## Local Development

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
npm run preview
```

## GitHub Pages

This repo includes a GitHub Actions workflow at `.github/workflows/deploy.yml`.

1. Push the project to a public GitHub repository.
2. In the repository settings, enable Pages with `GitHub Actions` as the source.
3. Push to `main`.

Vite is configured with a relative asset base, so the build works under the GitHub Pages project path `/lay6-viewer/`.

The HTML entry point includes search metadata for terms such as `lay6 file viewer`,
`Sprint Layout 6 file viewer`, and `Sprint-Layout 6 file viewer`. The Pages build
also publishes `robots.txt` and `.nojekyll` from `public/`.

## Format Notes

The current parser covers the observed Sprint-Layout 6 structure:

- file magic `06 33 aa ff`
- little-endian packed records
- 534-byte board header
- 77-byte fixed object header
- variable text, marker, group, point, component, and pad-connection sections
- trailer with project metadata

Layer IDs used by the Macintosh Classic sample:

```text
1 = top copper
2 = top silkscreen
3 = bottom copper
4 = bottom silkscreen
5 = inner copper 1
6 = inner copper 2
7 = outline
```

The parser is based on local reverse-engineering and cross-checks against generated Gerber exports. The public `sergey-raevskiy/xlay` project documents the same broad record layout and Delphi-style strings.
