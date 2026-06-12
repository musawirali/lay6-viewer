import { readFile } from 'node:fs/promises'
import { parseLay6, summarizeBoard } from '../src/lay6/parser'

const filePath = process.argv[2]

if (!filePath) {
  console.error('Usage: npm run inspect -- path/to/file.lay6')
  process.exit(1)
}

const data = await readFile(filePath)
const parsed = parseLay6(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))

console.log(`magic=${parsed.header.magic}`)
console.log(`boards=${parsed.boards.length}`)

for (const board of parsed.boards) {
  const summary = summarizeBoard(board)
  console.log(`board[${board.index}].name=${board.header.name}`)
  console.log(`board[${board.index}].size=${board.header.sizeX}x${board.header.sizeY}`)
  console.log(`board[${board.index}].objects=${summary.totalObjects}`)
  console.log(`board[${board.index}].pads=${summary.padCount}`)
  console.log(`board[${board.index}].nonEmptyConnections=${summary.nonEmptyConnectionCount}`)
  console.log(`board[${board.index}].layers=${JSON.stringify(summary.layerCounts)}`)
  console.log(`board[${board.index}].types=${JSON.stringify(summary.objectCounts)}`)
}

if (parsed.trailer) {
  console.log(`trailer.offset=0x${parsed.trailer.offset.toString(16)}`)
  console.log(`trailer.projectName=${parsed.trailer.projectName}`)
}
