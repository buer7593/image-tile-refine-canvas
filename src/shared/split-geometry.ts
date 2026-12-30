export const MAX_OVERLAP_PERCENT = 49;

// Keep the full image covered: spare pixels belong to the first columns or rows.
export function gridBoundaries(length: number, count: number): number[] {
  const quotient = Math.floor(length / count);
  const remainder = length % count;
  const boundaries = [0];
  for (let index = 0; index < count; index += 1) {
    boundaries.push(boundaries[index]! + quotient + (index < remainder ? 1 : 0));
  }
  return boundaries;
}
