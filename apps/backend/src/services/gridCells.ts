// Grid cell values that never refer to a real Zone (or a template slot id) —
// shared between venues.ts (real grid-layout) and grid-templates.ts (reusable
// blueprints), which both need to tell "this cell is a zone id" from "this
// cell is decoration/empty".
const NON_ZONE_CELLS = new Set(['empty', 'blocked', 'stage', 'bar', 'wall']);

export function isNonZoneCell(cell: string): boolean {
  return NON_ZONE_CELLS.has(cell);
}

export interface TableBlob { row: number; col: number; rows: number; cols: number }

// Reserve explicitly sized tables first. Only legacy layouts infer tables by connectivity.
export function findTableBlobs(cells: string[][], rows: number, cols: number, zoneId: string,
  furniture: { row: number; col: number; rows?: number; cols?: number }[] = []): TableBlob[] | null {
  const seen: boolean[][] = Array.from({ length: rows }, () => Array(cols).fill(false));
  const blobs: TableBlob[] = [];
  for (const t of furniture) {
    if (!t.rows || !t.cols || cells[t.row]?.[t.col] !== zoneId) continue;
    if (t.row + t.rows > rows || t.col + t.cols > cols) return null;
    for (let r = t.row; r < t.row + t.rows; r++) {
      for (let c = t.col; c < t.col + t.cols; c++) {
        if (seen[r][c] || cells[r][c] !== zoneId) return null;
        seen[r][c] = true;
      }
    }
    blobs.push({ row: t.row, col: t.col, rows: t.rows, cols: t.cols });
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (seen[r][c] || cells[r][c] !== zoneId) continue;
      let minRow = r, maxRow = r, minCol = c, maxCol = c, cellCount = 0;
      const stack: [number, number][] = [[r, c]];
      seen[r][c] = true;
      while (stack.length > 0) {
        const [cr, cc] = stack.pop()!;
        cellCount++;
        minRow = Math.min(minRow, cr);
        maxRow = Math.max(maxRow, cr);
        minCol = Math.min(minCol, cc);
        maxCol = Math.max(maxCol, cc);
        for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nr = cr + dr, nc = cc + dc;
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !seen[nr][nc] && cells[nr][nc] === zoneId) {
            seen[nr][nc] = true;
            stack.push([nr, nc]);
          }
        }
      }
      const footprintRows = maxRow - minRow + 1;
      const footprintCols = maxCol - minCol + 1;
      if (cellCount !== footprintRows * footprintCols) return null; // not a solid rectangle
      blobs.push({ row: minRow, col: minCol, rows: footprintRows, cols: footprintCols });
    }
  }
  return blobs.sort((a, b) => a.row - b.row || a.col - b.col);
}
