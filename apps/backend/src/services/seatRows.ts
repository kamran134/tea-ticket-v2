// Aisles and price boundaries do not restart numbering within a physical row.
export function seatRows(cells: string[][], seatedZones: Set<string>) {
  let rowNumber = 0;
  return cells.map(row => {
    let numberInRow = 0;
    return row.map(cell => {
      if (!seatedZones.has(cell)) return null;
      if (++numberInRow === 1) rowNumber++;
      return { rowNumber, numberInRow };
    });
  });
}
