export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type Overlap = {
  unit: "percent" | "pixels";
  value: number;
};

export type SplitSpec = {
  mode: "grid" | "manual";
  rows?: number;
  columns?: number;
  verticalLines: number[];
  horizontalLines: number[];
  overlap: Overlap;
};

export type TileRecord = {
  tileId: string;
  row: number;
  column: number;
  core: Rect;
  expanded: Rect;
  fileName: string;
};

export type SplitManifest = {
  schemaVersion: 1;
  taskId: string;
  source: {
    fileName: string;
    sha256: string;
    width: number;
    height: number;
    colorSpace: string;
  };
  split: SplitSpec;
  tiles: TileRecord[];
  expectedScale: number | "auto";
  createdAt: string;
  toolVersion: string;
};
