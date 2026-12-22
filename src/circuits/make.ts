// A new, empty circuit for a board (shared by the Studio, its starters, tests and the example generator).
import type { BoardId, Circuit } from '../shared/model';

export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
}

export function makeCircuit(name: string, board: BoardId): Circuit {
  return {
    id: newId('c'), name, board, breadboard: board === 'nano' || board === 'pico' ? 'full' : 'half',
    boardAt: board === 'nano' ? { x: 40, y: 260 } : board === 'pico' ? { x: 40, y: 260 } : { x: 0, y: 240 },
    breadboardAt: { x: 0, y: 0 },
    parts: [], wires: [], run: board === 'rpi' ? 'runner' : 'board',
    program: { mode: 'blocks', blocks: { blocks: { languageVersion: 0, blocks: [{ type: 'ex_on_start', x: 30, y: 30 }] } } },
  };
}
