import { Part, LotRecord } from '@/lib/dal/parts';
import { Location } from '@/lib/dal/locations';

export type ScanResultType = 'part' | 'bin' | 'location' | 'unknown';

export interface BinReference {
  location: Location;
  binName: string;
}

export interface ScanResolution {
  type: ScanResultType;
  rawInput: string;
  matchedPart?: Part;
  matchedLotNumber?: string;
  matchedLotRecord?: LotRecord;
  matchedLocation?: Location;
  matchedBin?: BinReference;
  partsInBin?: Part[];
  multipleMatches?: {
    parts?: Part[];
    bins?: BinReference[];
    locations?: Location[];
  };
}

/**
 * Auto-Generators for Part Numbers (SKUs), Lot Numbers, and Bin Sequences
 */
export function generatePartNumber(
  categoryOrType?: string,
  existingParts: Part[] = []
): string {
  const cleanPrefix = categoryOrType
    ? categoryOrType
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 3) || 'PRT'
    : 'PRT';

  const existingSkus = new Set(
    existingParts.map((p) => (p.sku || '').toUpperCase())
  );

  // Determine next sequential base or random 4-digit suffix
  const prefixMatches = existingParts.filter((p) =>
    p.sku?.toUpperCase().startsWith(`${cleanPrefix}-`)
  );

  let nextNum = 1001 + prefixMatches.length;
  let candidate = `${cleanPrefix}-${nextNum}`;

  while (existingSkus.has(candidate)) {
    nextNum++;
    candidate = `${cleanPrefix}-${nextNum}`;
  }

  return candidate;
}

export function generateLotNumber(
  sku?: string,
  date: Date = new Date()
): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const dateStr = `${yyyy}${mm}${dd}`;

  const skuFragment = sku
    ? sku
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 4)
    : '';

  const randomSuffix = Math.random()
    .toString(36)
    .substring(2, 5)
    .toUpperCase();

  return skuFragment
    ? `LOT-${dateStr}-${skuFragment}-${randomSuffix}`
    : `LOT-${dateStr}-${randomSuffix}`;
}

export function generateBinSequence(
  aislePrefix: string = 'A',
  level: number = 1,
  count: number = 4
): string[] {
  const cleanAisle = aislePrefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'A';
  const safeLevel = Math.max(1, Math.min(9, level));
  const safeCount = Math.max(1, Math.min(50, count));
  const bins: string[] = [];

  for (let i = 1; i <= safeCount; i++) {
    const slot = String(i).padStart(2, '0');
    bins.push(`${cleanAisle}-${safeLevel}${slot}`);
  }
  return bins;
}

/**
 * Standardized barcode and QR string formatters
 */
export function formatPartBarcodeString(sku: string, lotNumber?: string): string {
  const cleanSku = sku.trim();
  if (lotNumber && lotNumber.trim()) {
    const cleanLot = lotNumber.trim().replace(/[:\/]/g, '-');
    // Keep 1D barcode concise enough for handheld laser scanners
    if (cleanSku.length + cleanLot.length <= 24) {
      return `${cleanSku}-${cleanLot}`;
    }
  }
  return cleanSku;
}

export function formatPartQRString(sku: string, id?: string, lotNumber?: string): string {
  const cleanSku = sku.trim();
  if (lotNumber && lotNumber.trim()) {
    return `PART:${cleanSku}:LOT:${lotNumber.trim()}`;
  }
  return `PART:${cleanSku}`;
}

export function formatLotBarcodeString(lotNumber: string): string {
  const clean = lotNumber.trim().replace(/[:\/]/g, '-');
  return clean.toUpperCase().startsWith('LOT-') ? clean : `LOT-${clean}`;
}

export function formatLotQRString(sku: string, lotNumber: string): string {
  return `LOT:${lotNumber.trim()}:PART:${sku.trim()}`;
}

export function formatBinBarcodeString(binName: string): string {
  // Replace slashes or colons with dashes for clean 1D barcode compatibility
  const clean = binName.trim().replace(/[:\/]/g, '-');
  return `BIN-${clean}`;
}

export function formatBinQRString(locationId: string, binName: string): string {
  return `BIN:${locationId.trim()}:${binName.trim()}`;
}

export function formatLocationBarcodeString(locationId: string): string {
  const clean = locationId.trim().replace(/[:\/]/g, '-');
  return `LOC-${clean}`;
}

export function formatLocationQRString(locationId: string): string {
  return `LOC:${locationId.trim()}`;
}

/**
 * Extract bin name list safely from a Location object
 */
export function extractBinNamesFromLocation(location: Location): string[] {
  if (!location.bins || !Array.isArray(location.bins)) {
    return [];
  }
  return location.bins.map(bin => {
    if (typeof bin === 'string') return bin.trim();
    if (typeof bin === 'object' && bin !== null && bin.name) return String(bin.name).trim();
    return String(bin).trim();
  }).filter(Boolean);
}

/**
 * Helper to find a part and its matching lot record by lot number
 */
function findPartByLotNumber(
  lotQuery: string,
  parts: Part[]
): { part: Part; lotNumber: string; lotRecord?: LotRecord } | undefined {
  const lowerLot = lotQuery.trim().toLowerCase();
  if (!lowerLot) return undefined;

  for (const p of parts) {
    if (p.lotNumber && p.lotNumber.toLowerCase() === lowerLot) {
      const rec = p.lots?.find(l => l.lotNumber.toLowerCase() === lowerLot);
      return { part: p, lotNumber: p.lotNumber, lotRecord: rec };
    }
    if (p.lots && Array.isArray(p.lots)) {
      const rec = p.lots.find(l => l.lotNumber.toLowerCase() === lowerLot);
      if (rec) {
        return { part: p, lotNumber: rec.lotNumber, lotRecord: rec };
      }
    }
  }

  // Also check if lotQuery was stripped of "LOT-" prefix or vice versa
  const withPrefix = lowerLot.startsWith('lot-') ? lowerLot : `lot-${lowerLot}`;
  const withoutPrefix = lowerLot.startsWith('lot-') ? lowerLot.slice(4) : lowerLot;

  for (const p of parts) {
    if (
      p.lotNumber &&
      (p.lotNumber.toLowerCase() === withPrefix || p.lotNumber.toLowerCase() === withoutPrefix)
    ) {
      const rec = p.lots?.find(
        l =>
          l.lotNumber.toLowerCase() === withPrefix ||
          l.lotNumber.toLowerCase() === withoutPrefix
      );
      return { part: p, lotNumber: p.lotNumber, lotRecord: rec };
    }
    if (p.lots && Array.isArray(p.lots)) {
      const rec = p.lots.find(
        l =>
          l.lotNumber.toLowerCase() === withPrefix ||
          l.lotNumber.toLowerCase() === withoutPrefix
      );
      if (rec) {
        return { part: p, lotNumber: rec.lotNumber, lotRecord: rec };
      }
    }
  }

  return undefined;
}

/**
 * Resolves any raw scanned code or typed query against tenant parts, lots & locations
 */
export function resolveScanCode(
  rawInput: string,
  parts: Part[],
  locations: Location[]
): ScanResolution {
  const cleaned = rawInput.trim();
  if (!cleaned) {
    return { type: 'unknown', rawInput: cleaned };
  }

  // Check if payload is a JSON string (e.g. from custom QR code)
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (parsed.type === 'part' && (parsed.sku || parsed.id || parsed.lotNumber)) {
        const found = parts.find(p => 
          (parsed.id && p.id === parsed.id) ||
          (parsed.sku && p.sku?.toLowerCase() === String(parsed.sku).toLowerCase()) ||
          (parsed.lotNumber && p.lotNumber?.toLowerCase() === String(parsed.lotNumber).toLowerCase())
        );
        if (found) {
          const lotRec = parsed.lotNumber
            ? found.lots?.find(l => l.lotNumber.toLowerCase() === String(parsed.lotNumber).toLowerCase())
            : undefined;
          return {
            type: 'part',
            rawInput: cleaned,
            matchedPart: found,
            matchedLotNumber: parsed.lotNumber || found.lotNumber,
            matchedLotRecord: lotRec,
          };
        }
      }
      if (parsed.type === 'bin' && parsed.binName) {
        const loc = locations.find(l => l.id === parsed.locationId) || locations[0];
        if (loc) {
          const partsInBin = parts.filter(p => 
            p.locationId === loc.id && 
            p.binName?.toLowerCase() === String(parsed.binName).toLowerCase()
          );
          return {
            type: 'bin',
            rawInput: cleaned,
            matchedLocation: loc,
            matchedBin: { location: loc, binName: String(parsed.binName) },
            partsInBin,
          };
        }
      }
      if (parsed.type === 'location' && (parsed.id || parsed.name)) {
        const loc = locations.find(l => 
          (parsed.id && l.id === parsed.id) ||
          (parsed.name && l.name?.toLowerCase() === String(parsed.name).toLowerCase())
        );
        if (loc) {
          return { type: 'location', rawInput: cleaned, matchedLocation: loc };
        }
      }
    } catch {
      // not valid JSON, proceed to standard parsing
    }
  }

  const upper = cleaned.toUpperCase();

  // 1. Check for explicit prefix "BIN:" or "BIN-"
  if (upper.startsWith('BIN:') || upper.startsWith('BIN-')) {
    const payload = cleaned.slice(4).trim();
    const partsOfBin = payload.split(':');
    let targetLocId: string | null = null;
    let targetBinName = payload;

    if (partsOfBin.length >= 2) {
      targetLocId = partsOfBin[0].trim();
      targetBinName = partsOfBin.slice(1).join(':').trim();
    }

    let matchedLoc: Location | undefined;
    if (targetLocId) {
      matchedLoc = locations.find(l => 
        l.id === targetLocId || 
        l.name?.toLowerCase() === targetLocId?.toLowerCase()
      );
    }

    const candidateBins: BinReference[] = [];
    for (const loc of locations) {
      const binNames = extractBinNamesFromLocation(loc);
      const matched = binNames.find(b => 
        b.toLowerCase() === targetBinName.toLowerCase() ||
        b.toLowerCase().replace(/[\s-_]/g, '') === targetBinName.toLowerCase().replace(/[\s-_]/g, '')
      );
      if (matched) {
        candidateBins.push({ location: loc, binName: matched });
      }
    }

    if (matchedLoc) {
      const partsInBin = parts.filter(p => 
        p.locationId === matchedLoc!.id && 
        p.binName?.toLowerCase() === targetBinName.toLowerCase()
      );
      return {
        type: 'bin',
        rawInput: cleaned,
        matchedLocation: matchedLoc,
        matchedBin: { location: matchedLoc, binName: targetBinName },
        partsInBin,
      };
    }

    if (candidateBins.length === 1) {
      const ref = candidateBins[0];
      const partsInBin = parts.filter(p => 
        p.locationId === ref.location.id && 
        p.binName?.toLowerCase() === ref.binName.toLowerCase()
      );
      return {
        type: 'bin',
        rawInput: cleaned,
        matchedLocation: ref.location,
        matchedBin: ref,
        partsInBin,
      };
    }

    if (candidateBins.length > 1) {
      return {
        type: 'bin',
        rawInput: cleaned,
        multipleMatches: { bins: candidateBins },
      };
    }

    if (locations.length > 0) {
      const fallbackLoc = locations[0];
      const partsInBin = parts.filter(p => 
        p.locationId === fallbackLoc.id && 
        p.binName?.toLowerCase() === targetBinName.toLowerCase()
      );
      return {
        type: 'bin',
        rawInput: cleaned,
        matchedLocation: fallbackLoc,
        matchedBin: { location: fallbackLoc, binName: targetBinName },
        partsInBin,
      };
    }
  }

  // 2. Check for explicit prefix "LOC:" or "LOC-"
  if (upper.startsWith('LOC:') || upper.startsWith('LOC-')) {
    const locIdent = cleaned.slice(4).trim();
    const loc = locations.find(l => 
      l.id === locIdent || 
      l.name?.toLowerCase() === locIdent.toLowerCase()
    );
    if (loc) {
      return {
        type: 'location',
        rawInput: cleaned,
        matchedLocation: loc,
      };
    }
  }

  // 3. Check for explicit prefix "PART:" or "PART-" (supports PART:<SKU>:LOT:<LOT>)
  if (upper.startsWith('PART:') || upper.startsWith('PART-')) {
    const rest = cleaned.slice(5).trim();
    let partIdent = rest;
    let lotIdent: string | undefined;

    const lotMarkerIdx = rest.toUpperCase().indexOf(':LOT:');
    if (lotMarkerIdx !== -1) {
      partIdent = rest.slice(0, lotMarkerIdx).trim();
      lotIdent = rest.slice(lotMarkerIdx + 5).trim();
    }

    const part = parts.find(p => 
      p.id === partIdent || 
      p.sku?.toLowerCase() === partIdent.toLowerCase() ||
      p.barcode?.toLowerCase() === partIdent.toLowerCase()
    );
    if (part) {
      const matchedLotRecord = lotIdent
        ? part.lots?.find(l => l.lotNumber.toLowerCase() === lotIdent!.toLowerCase())
        : undefined;
      return {
        type: 'part',
        rawInput: cleaned,
        matchedPart: part,
        matchedLotNumber: lotIdent || part.lotNumber,
        matchedLotRecord,
      };
    }
  }

  // 3b. Check for explicit prefix "LOT:" or "LOT-" (supports LOT:<LOT>:PART:<SKU> or LOT-<LOT>)
  if (upper.startsWith('LOT:') || upper.startsWith('LOT-')) {
    let lotIdent = cleaned.startsWith('LOT:') ? cleaned.slice(4).trim() : cleaned;
    let skuIdent: string | undefined;

    const partMarkerIdx = lotIdent.toUpperCase().indexOf(':PART:');
    if (partMarkerIdx !== -1) {
      skuIdent = lotIdent.slice(partMarkerIdx + 6).trim();
      lotIdent = lotIdent.slice(0, partMarkerIdx).trim();
    }

    if (skuIdent) {
      const partBySku = parts.find(
        p => p.sku?.toLowerCase() === skuIdent!.toLowerCase() || p.id === skuIdent
      );
      if (partBySku) {
        const matchedLotRecord = partBySku.lots?.find(
          l => l.lotNumber.toLowerCase() === lotIdent.toLowerCase()
        );
        return {
          type: 'part',
          rawInput: cleaned,
          matchedPart: partBySku,
          matchedLotNumber: lotIdent,
          matchedLotRecord,
        };
      }
    }

    const lotMatch = findPartByLotNumber(lotIdent, parts);
    if (lotMatch) {
      return {
        type: 'part',
        rawInput: cleaned,
        matchedPart: lotMatch.part,
        matchedLotNumber: lotMatch.lotNumber,
        matchedLotRecord: lotMatch.lotRecord,
      };
    }
  }

  // 4. No prefix: Check exact match against Parts (ID first, then SKU/barcode/QR, or Lot Number)
  const exactById = parts.find(p => p.id === cleaned);
  const exactPartMatches = exactById
    ? [exactById]
    : parts.filter(p =>
        p.sku?.toLowerCase() === cleaned.toLowerCase() ||
        p.barcode?.toLowerCase() === cleaned.toLowerCase() ||
        p.qrCode?.toLowerCase() === cleaned.toLowerCase()
      );
  const exactPart = exactPartMatches[0];

  // Also check if cleaned matches a combined "<SKU>-<LOT>" 1D barcode
  const combinedPartLotMatch = !exactPart
    ? parts.find(p => {
        if (!p.sku) return false;
        const primaryLot = p.lotNumber
          ? formatPartBarcodeString(p.sku, p.lotNumber).toLowerCase() === cleaned.toLowerCase()
          : false;
        if (primaryLot) return true;
        return Boolean(
          p.lots?.some(
            l =>
              formatPartBarcodeString(p.sku!, l.lotNumber).toLowerCase() ===
              cleaned.toLowerCase()
          )
        );
      })
    : undefined;

  const lotDirectMatch = !exactPart && !combinedPartLotMatch
    ? findPartByLotNumber(cleaned, parts)
    : undefined;

  const resolvedPart = exactPart || combinedPartLotMatch || lotDirectMatch?.part;

  // Check exact match against Bins in all locations
  const binMatches: BinReference[] = [];
  for (const loc of locations) {
    const bins = extractBinNamesFromLocation(loc);
    const matched = bins.find(b => 
      b.toLowerCase() === cleaned.toLowerCase() ||
      b.toLowerCase().replace(/[\s-_]/g, '') === cleaned.toLowerCase().replace(/[\s-_]/g, '')
    );
    if (matched) {
      binMatches.push({ location: loc, binName: matched });
    }
  }

  // Check exact match against Location names/IDs
  const locMatch = locations.find(l => 
    l.id === cleaned || 
    l.name?.toLowerCase() === cleaned.toLowerCase()
  );

  // If exact part/lot found and NO bin match:
  if (resolvedPart && binMatches.length === 0 && !locMatch) {
    return {
      type: 'part',
      rawInput: cleaned,
      matchedPart: resolvedPart,
      matchedLotNumber: lotDirectMatch?.lotNumber || resolvedPart.lotNumber,
      matchedLotRecord: lotDirectMatch?.lotRecord,
      ...(exactPartMatches.length > 1 ? { multipleMatches: { parts: exactPartMatches } } : {}),
    };
  }

  // If exact bin found and NO part match:
  if (!resolvedPart && binMatches.length === 1 && !locMatch) {
    const ref = binMatches[0];
    const partsInBin = parts.filter(p => 
      p.locationId === ref.location.id && 
      p.binName?.toLowerCase() === ref.binName.toLowerCase()
    );
    return {
      type: 'bin',
      rawInput: cleaned,
      matchedLocation: ref.location,
      matchedBin: ref,
      partsInBin,
    };
  }

  // If exact location found and no part or bin match:
  if (!resolvedPart && binMatches.length === 0 && locMatch) {
    return {
      type: 'location',
      rawInput: cleaned,
      matchedLocation: locMatch,
    };
  }

  // If both part and bin/location match or multiple bins match:
  if (resolvedPart && (binMatches.length > 0 || locMatch)) {
    return {
      type: 'part',
      rawInput: cleaned,
      matchedPart: resolvedPart,
      matchedLotNumber: lotDirectMatch?.lotNumber || resolvedPart.lotNumber,
      matchedLotRecord: lotDirectMatch?.lotRecord,
      multipleMatches: {
        parts: [resolvedPart],
        bins: binMatches,
        locations: locMatch ? [locMatch] : [],
      },
    };
  }

  if (binMatches.length > 1) {
    return {
      type: 'bin',
      rawInput: cleaned,
      multipleMatches: {
        bins: binMatches,
      },
    };
  }

  // 5. Partial / fuzzy search: Check if input matches part of a SKU, Lot Number, or Description
  const lowerClean = cleaned.toLowerCase();
  const partialParts = parts.filter(p => 
    p.sku?.toLowerCase().includes(lowerClean) ||
    p.lotNumber?.toLowerCase().includes(lowerClean) ||
    p.lots?.some(l => l.lotNumber?.toLowerCase().includes(lowerClean)) ||
    p.description?.toLowerCase().includes(lowerClean)
  );

  if (partialParts.length === 1) {
    return {
      type: 'part',
      rawInput: cleaned,
      matchedPart: partialParts[0],
      matchedLotNumber: partialParts[0].lotNumber,
    };
  } else if (partialParts.length > 1) {
    return {
      type: 'part',
      rawInput: cleaned,
      multipleMatches: {
        parts: partialParts,
      },
    };
  }

  return {
    type: 'unknown',
    rawInput: cleaned,
  };
}
