export type StorageMapCornerShape = 'rounded' | 'square';

export interface StorageMapDisplaySettings {
  showQtyLabel: boolean;
  boxWidthPx: number;
  cornerShape: StorageMapCornerShape;
}

export interface StorageMapWidthPreset {
  id: string;
  label: string;
  widthPx: number;
}

export const STORAGE_MAP_SETTINGS_STORAGE_KEY = 'ai_voice_inventory_storage_map_settings_v1';

export const MIN_BOX_WIDTH_PX = 120;
export const MAX_BOX_WIDTH_PX = 420;
export const DEFAULT_BOX_WIDTH_PX = 210;
export const BOX_WIDTH_STEP_PX = 10;

export const STORAGE_MAP_WIDTH_PRESETS: readonly StorageMapWidthPreset[] = [
  { id: 'compact', label: 'S', widthPx: 150 },
  { id: 'standard', label: 'M', widthPx: 210 },
  { id: 'wide', label: 'L', widthPx: 280 },
  { id: 'xlarge', label: 'XL', widthPx: 340 },
];

export const DEFAULT_STORAGE_MAP_SETTINGS: StorageMapDisplaySettings = {
  showQtyLabel: true,
  boxWidthPx: DEFAULT_BOX_WIDTH_PX,
  cornerShape: 'rounded',
};

/**
 * Clamp a requested grid box width (px) to the supported range.
 * Non-finite inputs fall back to DEFAULT_BOX_WIDTH_PX.
 */
export function clampBoxWidth(width: number): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) {
    return DEFAULT_BOX_WIDTH_PX;
  }
  const rounded = Math.round(width);
  return Math.min(MAX_BOX_WIDTH_PX, Math.max(MIN_BOX_WIDTH_PX, rounded));
}

/**
 * Normalize raw/partial settings (e.g. from localStorage) into valid StorageMapDisplaySettings.
 */
export function normalizeStorageMapSettings(raw: unknown): StorageMapDisplaySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_STORAGE_MAP_SETTINGS };
  }

  const candidate = raw as Record<string, unknown>;
  const showQtyLabel =
    typeof candidate.showQtyLabel === 'boolean'
      ? candidate.showQtyLabel
      : DEFAULT_STORAGE_MAP_SETTINGS.showQtyLabel;

  const boxWidthPx =
    typeof candidate.boxWidthPx === 'number'
      ? clampBoxWidth(candidate.boxWidthPx)
      : DEFAULT_STORAGE_MAP_SETTINGS.boxWidthPx;

  const cornerShape: StorageMapCornerShape =
    candidate.cornerShape === 'square' || candidate.cornerShape === 'rounded'
      ? candidate.cornerShape
      : DEFAULT_STORAGE_MAP_SETTINGS.cornerShape;

  return {
    showQtyLabel,
    boxWidthPx,
    cornerShape,
  };
}

/**
 * Returns consistent border-radius values for Storage Map bin tiles and inner elements.
 */
export function getBinCornerRadii(cornerShape: StorageMapCornerShape): {
  tileBorderRadius: string;
  chipBorderRadius: string;
  controlBorderRadius: string;
} {
  if (cornerShape === 'square') {
    return {
      tileBorderRadius: '0px',
      chipBorderRadius: '0px',
      controlBorderRadius: '0px',
    };
  }
  return {
    tileBorderRadius: '10px',
    chipBorderRadius: '6px',
    controlBorderRadius: '4px',
  };
}

/**
 * Returns the inline box width style for each Storage Map bin tile.
 */
export function getBinTileWidthStyle(boxWidthPx: number): {
  width: string;
  maxWidth: string;
  flex: string;
} {
  const clamped = clampBoxWidth(boxWidthPx);
  return {
    width: `${clamped}px`,
    maxWidth: '100%',
    flex: '0 0 auto',
  };
}

/**
 * Checks whether current settings match the defaults.
 */
export function isDefaultStorageMapSettings(settings: StorageMapDisplaySettings): boolean {
  return (
    settings.showQtyLabel === DEFAULT_STORAGE_MAP_SETTINGS.showQtyLabel &&
    settings.boxWidthPx === DEFAULT_STORAGE_MAP_SETTINGS.boxWidthPx &&
    settings.cornerShape === DEFAULT_STORAGE_MAP_SETTINGS.cornerShape
  );
}

/**
 * Safely load Storage Map display settings from browser localStorage.
 */
export function loadStorageMapSettings(): StorageMapDisplaySettings {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_STORAGE_MAP_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_MAP_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STORAGE_MAP_SETTINGS };
    return normalizeStorageMapSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_STORAGE_MAP_SETTINGS };
  }
}

/**
 * Safely persist Storage Map display settings to browser localStorage.
 */
export function saveStorageMapSettings(settings: StorageMapDisplaySettings): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    const normalized = normalizeStorageMapSettings(settings);
    window.localStorage.setItem(STORAGE_MAP_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}
