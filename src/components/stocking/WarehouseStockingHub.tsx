'use client';

import React, { useState, useMemo, useEffect, useTransition } from 'react';
import { Part, LotRecord } from '@/lib/dal/parts';
import { Partner } from '@/lib/dal/partners';
import { Location, create as createLocation, update as updateLocation } from '@/lib/dal/locations';
import { PurchaseOrder } from '@/lib/dal/purchaseOrders';
import { useFirestoreCollection } from '@/hooks/useFirestoreCollection';
import {
  resolveScanCode,
  extractBinNamesFromLocation,
  formatBinBarcodeString,
  formatBinQRString,
  formatLocationBarcodeString,
  formatLocationQRString,
  formatPartBarcodeString,
  formatPartQRString,
  formatLotBarcodeString,
  formatLotQRString,
  generatePartNumber,
  generateLotNumber,
  generateBinSequence,
} from '@/lib/stocking/barcodeUtils';
import {
  StorageMapDisplaySettings,
  DEFAULT_STORAGE_MAP_SETTINGS,
  MIN_BOX_WIDTH_PX,
  MAX_BOX_WIDTH_PX,
  BOX_WIDTH_STEP_PX,
  STORAGE_MAP_WIDTH_PRESETS,
  clampBoxWidth,
  getBinCornerRadii,
  getBinTileWidthStyle,
  isDefaultStorageMapSettings,
  loadStorageMapSettings,
  saveStorageMapSettings,
} from '@/lib/stocking/storageMapSettings';
import WarehouseScanner from './WarehouseScanner';
import PartPutawayView from './PartPutawayView';
import BinPutawayView from './BinPutawayView';
import BarcodePrintModal from './BarcodePrintModal';
import { LabelData } from './LabelPreview';
import QuickAddPartModal from '@/components/QuickAddPartModal';
import InvoiceIngestionPanel from '@/components/invoices/InvoiceIngestionPanel';

interface WarehouseStockingHubProps {
  tenantId: string;
  currentUserEmail?: string;
  onOpenNonPOLog?: (eventId?: string) => void;
}

type SubTab = 'scan_putaway' | 'non_po_invoice' | 'browse_bins' | 'print_station';

export default function WarehouseStockingHub({
  tenantId,
  currentUserEmail,
  onOpenNonPOLog,
}: WarehouseStockingHubProps) {
  const [activeTab, setActiveTab] = useState<SubTab>('scan_putaway');
  const [, startTabTransition] = useTransition();
  const [showAllPrintBins, setShowAllPrintBins] = useState(false);

  const switchTab = (nextTab: SubTab) => {
    startTabTransition(() => {
      setActiveTab(nextTab);
    });
  };

  // Real-time Firestore Subscriptions
  const {
    data: parts,
    loading: partsLoading,
  } = useFirestoreCollection<Part>({
    collectionName: 'parts',
    tenantId,
  });

  const {
    data: partners,
  } = useFirestoreCollection<Partner>({
    collectionName: 'partners',
    tenantId,
  });

  const {
    data: locations,
    loading: locationsLoading,
  } = useFirestoreCollection<Location>({
    collectionName: 'locations',
    tenantId,
  });

  const {
    data: purchaseOrders,
    loading: poLoading,
  } = useFirestoreCollection<PurchaseOrder>({
    collectionName: 'purchaseOrders',
    tenantId,
  });

  // Active Scanned Selection State
  const [activeScanQuery, setActiveScanQuery] = useState<string>('');
  const [selectedPart, setSelectedPart] = useState<Part | null>(null);
  const [scannedLotNumber, setScannedLotNumber] = useState<string | undefined>(undefined);
  const [selectedBin, setSelectedBin] = useState<{ location: Location; binName: string } | null>(
    null
  );
  const [selectedLocation, setSelectedLocation] = useState<Location | null>(null);
  const [scanMessage, setScanMessage] = useState<string | null>(null);

  // Label Printing State
  const [printModalData, setPrintModalData] = useState<LabelData | null>(null);

  // Quick Add Part Modal
  const [showAddPartModal, setShowAddPartModal] = useState(false);
  const [unrecognizedCode, setUnrecognizedCode] = useState<string>('');
  const [modalDefaultLocId, setModalDefaultLocId] = useState<string>('');
  const [modalDefaultBinName, setModalDefaultBinName] = useState<string>('');

  // Location / Bin Creation Dialog State
  const [showNewLocModal, setShowNewLocModal] = useState(false);
  const [newLocName, setNewLocName] = useState('');
  const [newLocBins, setNewLocBins] = useState('A-101, A-102, A-103, A-104');
  const [binGenAisle, setBinGenAisle] = useState('A');
  const [binGenLevel, setBinGenLevel] = useState(1);
  const [binGenCount, setBinGenCount] = useState(6);
  const [isInitializingDefaults, setIsInitializingDefaults] = useState(false);

  // Quick Add Bin to Existing Location State
  const [addingBinToLocId, setAddingBinToLocId] = useState<string | null>(null);
  const [quickBinInput, setQuickBinInput] = useState('');

  // Custom Ad-Hoc Label Generator State in Print Station
  const [customLabelType, setCustomLabelType] = useState<'part' | 'lot' | 'bin' | 'location'>('part');
  const [customTitle, setCustomTitle] = useState(() => generatePartNumber('PRT', []));
  const [customLot, setCustomLot] = useState(() => generateLotNumber('PRT'));
  const [customSubtitle, setCustomSubtitle] = useState('Warehouse Material / Batch');
  const [customBin, setCustomBin] = useState('A-101');
  const [customQty, setCustomQty] = useState(1);

  // Storage Map Display Settings (Qty: label toggle, grid box width, corner shape)
  const [mapSettings, setMapSettings] = useState<StorageMapDisplaySettings>(
    DEFAULT_STORAGE_MAP_SETTINGS
  );
  const [widthInputDraft, setWidthInputDraft] = useState<string>(
    String(DEFAULT_STORAGE_MAP_SETTINGS.boxWidthPx)
  );
  const [mapSettingsLoaded, setMapSettingsLoaded] = useState(false);

  useEffect(() => {
    const loaded = loadStorageMapSettings();
    setMapSettings(loaded);
    setWidthInputDraft(String(loaded.boxWidthPx));
    setMapSettingsLoaded(true);
  }, []);

  useEffect(() => {
    if (mapSettingsLoaded) {
      saveStorageMapSettings(mapSettings);
    }
  }, [mapSettings, mapSettingsLoaded]);

  const updateBoxWidth = (nextWidth: number) => {
    const clamped = clampBoxWidth(nextWidth);
    setMapSettings((prev) => ({ ...prev, boxWidthPx: clamped }));
    setWidthInputDraft(String(clamped));
  };

  const binCornerRadii = useMemo(
    () => getBinCornerRadii(mapSettings.cornerShape),
    [mapSettings.cornerShape]
  );

  const binTileWidthStyle = useMemo(
    () => getBinTileWidthStyle(mapSettings.boxWidthPx),
    [mapSettings.boxWidthPx]
  );

  // Handle Barcode or QR Code Scan
  const handleScanResolved = (rawCode: string) => {
    setActiveScanQuery(rawCode);
    setScanMessage(null);

    const resolution = resolveScanCode(rawCode, parts, locations);

    if (resolution.type === 'part' && resolution.matchedPart) {
      setSelectedPart(resolution.matchedPart);
      setScannedLotNumber(resolution.matchedLotNumber);
      setSelectedBin(null);
      setSelectedLocation(null);
      setActiveTab('scan_putaway');
    } else if (resolution.type === 'bin' && resolution.matchedBin) {
      setSelectedBin(resolution.matchedBin);
      setSelectedPart(null);
      setScannedLotNumber(undefined);
      setSelectedLocation(resolution.matchedLocation || null);
      setActiveTab('scan_putaway');
    } else if (resolution.type === 'location' && resolution.matchedLocation) {
      setSelectedLocation(resolution.matchedLocation);
      setSelectedBin(null);
      setSelectedPart(null);
      setScannedLotNumber(undefined);
      setActiveTab('browse_bins');
    } else if (resolution.multipleMatches) {
      setScanMessage(
        `Multiple items matched "${rawCode}". Showing primary match below.`
      );
      if (resolution.multipleMatches.parts?.length) {
        setSelectedPart(resolution.multipleMatches.parts[0]);
      } else if (resolution.multipleMatches.bins?.length) {
        setSelectedBin(resolution.multipleMatches.bins[0]);
      }
    } else {
      setSelectedPart(null);
      setSelectedBin(null);
      setSelectedLocation(null);
      setUnrecognizedCode(rawCode);
      setScanMessage(
        `No part, lot, bin, or location found matching "${rawCode}". Create it now with an auto-generated Part # and Lot #.`
      );
    }
  };

  // Seed default locations if tenant has none
  const handleInitializeDefaultLocations = async () => {
    try {
      setIsInitializingDefaults(true);
      await createLocation(tenantId, {
        name: 'Main Warehouse - Aisle A',
        bins: ['A-101', 'A-102', 'A-103', 'A-104'],
      });
      await createLocation(tenantId, {
        name: 'Main Warehouse - Aisle B',
        bins: ['B-201', 'B-202', 'B-203', 'B-204'],
      });
      await createLocation(tenantId, {
        name: 'Receiving Dock & Staging',
        bins: ['Stage-01', 'Stage-02', 'Quarantine-Bay'],
      });
    } catch (err) {
      console.error('Failed to initialize default locations:', err);
    } finally {
      setIsInitializingDefaults(false);
    }
  };

  // Create new custom location
  const handleCreateNewLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLocName.trim()) return;

    try {
      const binsArray = newLocBins
        .split(',')
        .map((b) => b.trim())
        .filter(Boolean);

      await createLocation(tenantId, {
        name: newLocName.trim(),
        bins: binsArray,
      });

      setNewLocName('');
      setNewLocBins('A-101, A-102, A-103, A-104');
      setShowNewLocModal(false);
    } catch (err) {
      console.error('Failed to create location:', err);
    }
  };

  // Add bin directly to an existing location card on the Storage Map
  const handleAddBinToLocation = async (loc: Location) => {
    const cleanBin = quickBinInput.trim();
    if (!cleanBin) return;

    try {
      const currentBins = extractBinNamesFromLocation(loc);
      if (!currentBins.some((b) => b.toLowerCase() === cleanBin.toLowerCase())) {
        await updateLocation(tenantId, loc.id, {
          bins: [...(loc.bins || []), cleanBin],
        });
      }
      setQuickBinInput('');
      setAddingBinToLocId(null);
    } catch (err) {
      console.error('Failed to add bin to location:', err);
    }
  };

  // Pre-index parts by location and (location, bin) in a single O(N) pass for O(1) Storage Map rendering
  const { partsByLocationMap, partsByLocationBinMap } = useMemo(() => {
    const byLoc = new Map<string, Part[]>();
    const byLocBin = new Map<string, Part[]>();
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!p.locationId) continue;
      let locArr = byLoc.get(p.locationId);
      if (!locArr) {
        locArr = [];
        byLoc.set(p.locationId, locArr);
      }
      locArr.push(p);

      if (p.binName) {
        const binKey = `${p.locationId}::${p.binName.toLowerCase()}`;
        let binArr = byLocBin.get(binKey);
        if (!binArr) {
          binArr = [];
          byLocBin.set(binKey, binArr);
        }
        binArr.push(p);
      }
    }
    return { partsByLocationMap: byLoc, partsByLocationBinMap: byLocBin };
  }, [parts]);

  // Precompute flat bin list for Print Station so we don't recompute on every render
  const allPrintStationBins = useMemo(() => {
    const list: { loc: Location; binName: string }[] = [];
    for (const loc of locations) {
      for (const binName of extractBinNamesFromLocation(loc)) {
        list.push({ loc, binName });
      }
    }
    return list;
  }, [locations]);

  // Parts waiting for putaway (unassigned location)
  const unassignedParts = useMemo(() => {
    return parts.filter((p) => !p.locationId || !p.binName);
  }, [parts]);

  // Flatten all tracked lots across all parts for Print Station & Lot Directory
  const allTrackedLots = useMemo(() => {
    const list: { part: Part; lot: LotRecord }[] = [];
    for (const p of parts) {
      if (p.lots && p.lots.length > 0) {
        for (const l of p.lots) {
          list.push({ part: p, lot: l });
        }
      } else if (p.lotNumber) {
        list.push({
          part: p,
          lot: {
            lotNumber: p.lotNumber,
            quantity: p.quantity ?? 0,
            locationId: p.locationId,
            binName: p.binName,
            expirationDate: p.expirationDate,
            supplier: p.supplier,
          },
        });
      }
    }
    return list;
  }, [parts]);

  const openQuickAddPart = (locId = '', binName = '', initialCode = '') => {
    setModalDefaultLocId(locId);
    setModalDefaultBinName(binName);
    setUnrecognizedCode(initialCode);
    setShowAddPartModal(true);
  };

  return (
    <div style={styles.container}>
      {/* Module Title, Action Toolbar & Sub-Navigation */}
      <div style={styles.hubHeader}>
        <div>
          <h2 style={styles.hubTitle}>📥 Receiving, Stocking &amp; Storage Map</h2>
          <p style={styles.hubSubtitle}>
            Receive items with or without a PO, scan barcodes/QR, auto-generate Part # &amp; Lot #, and manage warehouse bins.
          </p>
        </div>

        {/* Prominent Creation & Receiving Action Bar */}
        <div style={styles.topActionRow}>
          <button
            type="button"
            style={styles.nonPoHeroBtn}
            onClick={() => setActiveTab('non_po_invoice')}
          >
            📸 Open Non-PO Invoice
          </button>
          <button
            type="button"
            style={styles.createPartHeroBtn}
            onClick={() => openQuickAddPart()}
          >
            ⚡ New Part # &amp; Lot #
          </button>
          <button
            type="button"
            style={styles.createLocHeroBtn}
            onClick={() => setShowNewLocModal(true)}
          >
            🗄️ New Location / Bins
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div style={styles.subTabsBar}>
        <div style={styles.subTabs}>
          <button
            type="button"
            style={{
              ...styles.tabBtn,
              ...(activeTab === 'scan_putaway' ? styles.tabBtnActive : {}),
            }}
            onClick={() => switchTab('scan_putaway')}
          >
            🎯 Scan, Receive &amp; Putaway
          </button>
          <button
            type="button"
            style={{
              ...styles.tabBtn,
              ...(activeTab === 'non_po_invoice' ? styles.tabBtnActiveNonPo : {}),
            }}
            onClick={() => switchTab('non_po_invoice')}
          >
            📸 Open Non-PO Invoice
          </button>
          <button
            type="button"
            style={{
              ...styles.tabBtn,
              ...(activeTab === 'browse_bins' ? styles.tabBtnActive : {}),
            }}
            onClick={() => switchTab('browse_bins')}
          >
            🗺️ Storage Map &amp; Bins ({locations.length})
          </button>
          <button
            type="button"
            style={{
              ...styles.tabBtn,
              ...(activeTab === 'print_station' ? styles.tabBtnActive : {}),
            }}
            onClick={() => switchTab('print_station')}
          >
            🏷️ Barcode / QR &amp; Lot Labels
          </button>
        </div>

        {/* Summary Pills */}
        <div style={styles.summaryPills}>
          <span style={styles.summaryPill}>
            📦 <strong>{parts.length}</strong> Parts
          </span>
          <span style={styles.summaryPill}>
            🧬 <strong>{allTrackedLots.length}</strong> Tracked Lots
          </span>
          <span
            style={{
              ...styles.summaryPill,
              ...(unassignedParts.length > 0 ? styles.summaryPillWarn : {}),
            }}
          >
            📥 <strong>{unassignedParts.length}</strong> Awaiting Putaway
          </span>
        </div>
      </div>

      {/* Main Tab Content: NON-PO INVOICE INTAKE DIRECTLY IN RECEIVING */}
      {activeTab === 'non_po_invoice' && (
        <div style={styles.tabContent}>
          <div style={styles.nonPoBackRow}>
            <button
              type="button"
              style={styles.secondaryBtn}
              onClick={() => setActiveTab('scan_putaway')}
            >
              ← Back to Scan &amp; Putaway
            </button>
            {onOpenNonPOLog && (
              <button
                type="button"
                style={styles.secondaryBtn}
                onClick={() => onOpenNonPOLog()}
              >
                ⚠️ View Non-PO Event Log →
              </button>
            )}
          </div>
          <InvoiceIngestionPanel
            tenantId={tenantId}
            partners={partners}
            parts={parts}
            locations={locations}
            currentUserEmail={currentUserEmail}
            onViewEventLog={onOpenNonPOLog}
          />
        </div>
      )}

      {/* Main Tab Content: SCAN & PUTAWAY */}
      {activeTab === 'scan_putaway' && (
        <div style={styles.tabContent}>
          {/* Obvious Receiving Action Banner for Non-PO Invoices */}
          {!selectedPart && !selectedBin && (
            <div style={styles.nonPoReceivingBanner}>
              <div style={{ flex: '1 1 260px' }}>
                <div style={styles.nonPoBannerTag}>NO PURCHASE ORDER?</div>
                <div style={styles.nonPoBannerTitle}>
                  Received supplies, parts, or services without a PO?
                </div>
                <div style={styles.nonPoBannerSub}>
                  Snap or upload the invoice photo to auto-create the supplier partner, add items to inventory, and document the out-of-norm event.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={styles.nonPoBannerCtaBtn}
                  onClick={() => setActiveTab('non_po_invoice')}
                >
                  📸 Open Non-PO Invoice
                </button>
                {onOpenNonPOLog && (
                  <button
                    type="button"
                    style={styles.nonPoBannerLogBtn}
                    onClick={() => onOpenNonPOLog()}
                  >
                    ⚠️ Non-PO Log
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Universal Barcode & QR Scanner Bar */}
          <WarehouseScanner
            onScan={handleScanResolved}
            initialQuery={activeScanQuery}
            placeholder="Scan barcode / QR, or enter Part #, Lot # (LOT-...), or Bin (A-101)..."
          />

          {/* Ambiguous or Unrecognized Messages */}
          {scanMessage && (
            <div style={styles.infoAlert}>
              <div style={{ flex: 1 }}>{scanMessage}</div>
              {unrecognizedCode && (
                <div style={styles.alertActions}>
                  <button
                    type="button"
                    style={styles.quickAddBtn}
                    onClick={() => openQuickAddPart('', '', unrecognizedCode)}
                  >
                    ＋ Create Part / Lot for "{unrecognizedCode}"
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Active Entity Render Area */}
          {selectedPart ? (
            <div>
              <div style={styles.viewBanner}>
                <span>
                  Showing Part: <strong>{selectedPart.sku}</strong>
                  {(scannedLotNumber || selectedPart.lotNumber) && (
                    <span style={styles.bannerLotPill}>
                      🏷️ Lot: {scannedLotNumber || selectedPart.lotNumber}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  style={styles.clearSelectionBtn}
                  onClick={() => {
                    setSelectedPart(null);
                    setScannedLotNumber(undefined);
                    setActiveScanQuery('');
                  }}
                >
                  ✕ Clear Selection
                </button>
              </div>
              <PartPutawayView
                part={selectedPart}
                locations={locations}
                purchaseOrders={purchaseOrders}
                tenantId={tenantId}
                initialLotNumber={scannedLotNumber}
                onPartUpdated={(updated) => setSelectedPart(updated)}
                onPrintLabel={(labelData) => setPrintModalData(labelData)}
                onSelectBin={(loc, binName) => {
                  setSelectedBin({ location: loc, binName });
                  setSelectedPart(null);
                }}
              />
            </div>
          ) : selectedBin ? (
            <div>
              <div style={styles.viewBanner}>
                <span>
                  Showing Scanned Bin: <strong>{selectedBin.binName}</strong> (Location:{' '}
                  {selectedBin.location.name})
                </span>
                <button
                  type="button"
                  style={styles.clearSelectionBtn}
                  onClick={() => {
                    setSelectedBin(null);
                    setActiveScanQuery('');
                  }}
                >
                  ✕ Clear Selection
                </button>
              </div>
              <BinPutawayView
                location={selectedBin.location}
                binName={selectedBin.binName}
                parts={parts}
                purchaseOrders={purchaseOrders}
                tenantId={tenantId}
                onPrintLabel={(labelData) => setPrintModalData(labelData)}
                onSelectPart={(part) => {
                  setSelectedPart(part);
                  setSelectedBin(null);
                }}
              />
            </div>
          ) : (
            /* Idle Screen: Quick Workflow Cards + Unassigned Putaway Queue */
            <div style={styles.idleSection}>
              {/* 3-Step Logical Putaway & Labeling Workflow Banner */}
              <div style={styles.workflowGrid}>
                <div style={styles.workflowStepCard} onClick={() => openQuickAddPart()}>
                  <div style={styles.workflowBadge}>1. Create & Auto-Number</div>
                  <h4 style={styles.workflowCardTitle}>⚡ Auto-Generate Part # & Lot #</h4>
                  <p style={styles.workflowCardText}>
                    Receive new inventory or create a part with automatic sequential SKU (`PRT-1001`) and batch Lot # (`LOT-YYYYMMDD-...`).
                  </p>
                  <span style={styles.workflowActionLink}>Create Part & Lot →</span>
                </div>

                <div style={styles.workflowStepCard} onClick={() => setActiveTab('browse_bins')}>
                  <div style={styles.workflowBadge}>2. Slotting & Storage Map</div>
                  <h4 style={styles.workflowCardTitle}>🗺️ Interactive Storage Map</h4>
                  <p style={styles.workflowCardText}>
                    Inspect every aisle, shelf, and bin. See exact SKUs, quantities, and Lot #s inside each bin or stock directly into a shelf.
                  </p>
                  <span style={styles.workflowActionLink}>Open Storage Map →</span>
                </div>

                <div style={styles.workflowStepCard} onClick={() => setActiveTab('print_station')}>
                  <div style={styles.workflowBadge}>3. Barcode & QR Labels</div>
                  <h4 style={styles.workflowCardTitle}>🖨️ Print Part, Lot & Bin Labels</h4>
                  <p style={styles.workflowCardText}>
                    Generate physical Code128 1D barcodes and 2D QR codes for shelves, bins, parts, and specific batch lot numbers.
                  </p>
                  <span style={styles.workflowActionLink}>Open Print Station →</span>
                </div>
              </div>

              {/* Unassigned Parts Waiting for Putaway */}
              <div style={styles.unassignedListSection}>
                <div style={styles.unassignedHeader}>
                  <div>
                    <h4 style={styles.unassignedTitle}>
                      📥 Inbound Queue: Parts & Lots Awaiting Bin Putaway ({unassignedParts.length})
                    </h4>
                    <span style={styles.unassignedSub}>
                      Materials received in stock that need to be assigned to a warehouse location & shelf bin
                    </span>
                  </div>
                  <button
                    type="button"
                    style={styles.secondaryActionBtn}
                    onClick={() => openQuickAddPart()}
                  >
                    ＋ Receive New Part / Batch
                  </button>
                </div>

                {unassignedParts.length === 0 ? (
                  <div style={styles.allAssignedNotice}>
                    ✓ All inventory parts and lots are currently assigned to warehouse bins!
                  </div>
                ) : (
                  <div style={styles.unassignedGrid}>
                    {unassignedParts.slice(0, 12).map((part) => (
                      <div
                        key={part.id}
                        style={styles.unassignedItemCard}
                        onClick={() => setSelectedPart(part)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                          <div style={styles.unassignedSku}>{part.sku || 'No SKU'}</div>
                          {part.lotNumber && (
                            <span style={styles.miniLotPill}>Lot: {part.lotNumber}</span>
                          )}
                        </div>
                        <div style={styles.unassignedDesc}>{part.description || 'No description'}</div>
                        <div style={styles.unassignedFooter}>
                          <span style={styles.unassignedQty}>Qty: {part.quantity ?? 0}</span>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              style={styles.miniPrintBtn}
                              title="Print Part/Lot Label"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPrintModalData({
                                  type: 'part',
                                  title: part.sku || part.id,
                                  subtitle: part.description,
                                  barcodeValue: formatPartBarcodeString(part.sku || part.id, part.lotNumber),
                                  qrValue: formatPartQRString(part.sku || part.id, part.id, part.lotNumber),
                                  lotNumber: part.lotNumber,
                                  expirationDate: part.expirationDate,
                                  quantity: part.quantity,
                                  parLevel: part.parLevel,
                                  tenantId,
                                });
                              }}
                            >
                              🖨️
                            </button>
                            <button type="button" style={styles.putawayDirectBtn}>
                              Putaway →
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* STORAGE MAP & BINS TAB */}
      {activeTab === 'browse_bins' && (
        <div style={styles.tabContent}>
          <div style={styles.browseHeader}>
            <div>
              <h3 style={styles.browseTitle}>🗺️ Visual Warehouse Storage Map & Bin Directory</h3>
              <p style={styles.browseSubtitle}>
                Every storage location and shelf bin displays its live Part SKUs, Lot Numbers, stock health, and 1-click label printing or putaway.
              </p>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {locations.length === 0 && (
                <button
                  type="button"
                  style={styles.secondaryActionBtn}
                  disabled={isInitializingDefaults}
                  onClick={handleInitializeDefaultLocations}
                >
                  {isInitializingDefaults ? 'Initializing...' : '⚡ Seed Default Warehouse Map'}
                </button>
              )}
              <button
                type="button"
                style={styles.secondaryActionBtn}
                onClick={() => openQuickAddPart()}
              >
                ＋ New Part & Lot #
              </button>
              <button
                type="button"
                style={styles.primaryActionBtn}
                onClick={() => setShowNewLocModal(true)}
              >
                ＋ New Location / Aisle
              </button>
            </div>
          </div>

          {/* Storage Map Display Controls Toolbar */}
          <div style={styles.mapControlsBar} aria-label="Storage Map display controls">
            {/* Qty: Label Visibility Toggle */}
            <div style={styles.mapControlGroup}>
              <span style={styles.mapControlLabel}>Qty: Label</span>
              <div
                style={styles.segmentedControl}
                role="group"
                aria-label="Toggle Qty label visibility"
              >
                <button
                  type="button"
                  aria-pressed={mapSettings.showQtyLabel}
                  style={{
                    ...styles.segmentedBtn,
                    ...(mapSettings.showQtyLabel ? styles.segmentedBtnActive : {}),
                  }}
                  onClick={() =>
                    setMapSettings((prev) => ({ ...prev, showQtyLabel: true }))
                  }
                >
                  Show
                </button>
                <button
                  type="button"
                  aria-pressed={!mapSettings.showQtyLabel}
                  style={{
                    ...styles.segmentedBtn,
                    ...(!mapSettings.showQtyLabel ? styles.segmentedBtnActive : {}),
                  }}
                  onClick={() =>
                    setMapSettings((prev) => ({ ...prev, showQtyLabel: false }))
                  }
                >
                  Hide
                </button>
              </div>
            </div>

            {/* Grid Box Width Control */}
            <div style={styles.mapControlGroup}>
              <label htmlFor="storage-map-box-width-slider" style={styles.mapControlLabel}>
                Box Width
              </label>
              <div style={styles.widthControlRow}>
                <div
                  style={styles.segmentedControl}
                  role="group"
                  aria-label="Grid box width presets"
                >
                  {STORAGE_MAP_WIDTH_PRESETS.map((preset) => {
                    const isActive = mapSettings.boxWidthPx === preset.widthPx;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        title={`Set box width to ${preset.widthPx}px`}
                        aria-pressed={isActive}
                        style={{
                          ...styles.segmentedBtn,
                          ...(isActive ? styles.segmentedBtnActive : {}),
                        }}
                        onClick={() => updateBoxWidth(preset.widthPx)}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
                <input
                  id="storage-map-box-width-slider"
                  type="range"
                  min={MIN_BOX_WIDTH_PX}
                  max={MAX_BOX_WIDTH_PX}
                  step={BOX_WIDTH_STEP_PX}
                  value={mapSettings.boxWidthPx}
                  aria-label="Grid box width in pixels"
                  onChange={(e) => updateBoxWidth(Number(e.target.value))}
                  style={styles.widthSlider}
                />
                <div style={styles.widthNumberWrap}>
                  <input
                    type="number"
                    min={MIN_BOX_WIDTH_PX}
                    max={MAX_BOX_WIDTH_PX}
                    step={BOX_WIDTH_STEP_PX}
                    value={widthInputDraft}
                    aria-label="Grid box width exact pixels"
                    onChange={(e) => {
                      const raw = e.target.value;
                      setWidthInputDraft(raw);
                      const parsed = Number(raw);
                      if (
                        raw.trim() !== '' &&
                        Number.isFinite(parsed) &&
                        parsed >= MIN_BOX_WIDTH_PX &&
                        parsed <= MAX_BOX_WIDTH_PX
                      ) {
                        setMapSettings((prev) => ({
                          ...prev,
                          boxWidthPx: clampBoxWidth(parsed),
                        }));
                      }
                    }}
                    onBlur={() => {
                      const parsed = Number(widthInputDraft);
                      updateBoxWidth(
                        widthInputDraft.trim() === '' || !Number.isFinite(parsed)
                          ? mapSettings.boxWidthPx
                          : parsed
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const parsed = Number(widthInputDraft);
                        updateBoxWidth(
                          widthInputDraft.trim() === '' || !Number.isFinite(parsed)
                            ? mapSettings.boxWidthPx
                            : parsed
                        );
                      }
                    }}
                    style={styles.widthNumberInput}
                  />
                  <span style={styles.widthUnitSuffix}>px</span>
                </div>
              </div>
            </div>

            {/* Grid Box Corner Shape Toggle */}
            <div style={styles.mapControlGroup}>
              <span style={styles.mapControlLabel}>Box Corners</span>
              <div
                style={styles.segmentedControl}
                role="group"
                aria-label="Grid box corner shape"
              >
                <button
                  type="button"
                  aria-pressed={mapSettings.cornerShape === 'square'}
                  style={{
                    ...styles.segmentedBtn,
                    ...(mapSettings.cornerShape === 'square' ? styles.segmentedBtnActive : {}),
                  }}
                  onClick={() =>
                    setMapSettings((prev) => ({ ...prev, cornerShape: 'square' }))
                  }
                >
                  <span style={styles.cornerIconSquare} aria-hidden="true" />
                  Square
                </button>
                <button
                  type="button"
                  aria-pressed={mapSettings.cornerShape === 'rounded'}
                  style={{
                    ...styles.segmentedBtn,
                    ...(mapSettings.cornerShape === 'rounded' ? styles.segmentedBtnActive : {}),
                  }}
                  onClick={() =>
                    setMapSettings((prev) => ({ ...prev, cornerShape: 'rounded' }))
                  }
                >
                  <span style={styles.cornerIconRounded} aria-hidden="true" />
                  Rounded
                </button>
              </div>
            </div>

            {!isDefaultStorageMapSettings(mapSettings) && (
              <button
                type="button"
                style={styles.resetMapControlsBtn}
                onClick={() => {
                  setMapSettings({ ...DEFAULT_STORAGE_MAP_SETTINGS });
                  setWidthInputDraft(String(DEFAULT_STORAGE_MAP_SETTINGS.boxWidthPx));
                }}
              >
                ↺ Reset
              </button>
            )}
          </div>

          {locations.length === 0 ? (
            <div style={styles.noLocationsCard}>
              <h4>No storage locations set up yet</h4>
              <p>Initialize default warehouse aisles (Aisle A, Aisle B, Receiving Dock) or create your own custom locations and bin sequences.</p>
              <button
                type="button"
                style={styles.primaryActionBtn}
                onClick={handleInitializeDefaultLocations}
              >
                ⚡ Initialize Default Warehouse Locations
              </button>
            </div>
          ) : (
            <div style={styles.locationsList}>
              {locations.map((loc) => {
                const binList = extractBinNamesFromLocation(loc);
                const partsInLoc = partsByLocationMap.get(loc.id) || [];
                return (
                  <div key={loc.id} style={styles.locationCard}>
                    <div style={styles.locCardTop}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <h4 style={styles.locationName}>🏢 {loc.name || loc.id}</h4>
                          <span style={styles.locStatPill}>{binList.length} Bins</span>
                          <span style={styles.locStatPill}>{partsInLoc.length} Parts Stored</span>
                        </div>
                        <span style={styles.binsCountText}>
                          Location Code: <code>LOC:{loc.id}</code>
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          style={styles.printLocBtn}
                          onClick={() => {
                            setAddingBinToLocId(addingBinToLocId === loc.id ? null : loc.id);
                            setQuickBinInput('');
                          }}
                        >
                          ＋ Add Bin to Location
                        </button>
                        <button
                          type="button"
                          style={styles.printLocBtn}
                          onClick={() =>
                            setPrintModalData({
                              type: 'location',
                              title: `LOC: ${loc.name || loc.id}`,
                              subtitle: `${binList.length} Storage Bins`,
                              barcodeValue: formatLocationBarcodeString(loc.id),
                              qrValue: formatLocationQRString(loc.id),
                              tenantId,
                            })
                          }
                        >
                          🏷️ Print Location Label
                        </button>
                      </div>
                    </div>

                    {/* Inline Add Bin Form if active for this Location */}
                    {addingBinToLocId === loc.id && (
                      <div style={styles.inlineAddBinRow}>
                        <input
                          type="text"
                          value={quickBinInput}
                          onChange={(e) => setQuickBinInput(e.target.value)}
                          placeholder="Enter new Bin Name (e.g. A-105)..."
                          style={styles.inlineBinInput}
                          autoFocus
                        />
                        <button
                          type="button"
                          style={styles.primaryActionBtn}
                          onClick={() => handleAddBinToLocation(loc)}
                        >
                          Save Bin
                        </button>
                        <button
                          type="button"
                          style={styles.secondaryBtn}
                          onClick={() => setAddingBinToLocId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    {/* Visual Storage Map Bins Grid */}
                    <div style={styles.binsGrid}>
                      {binList.map((binName, bIdx) => {
                        const partsInBin =
                          partsByLocationBinMap.get(`${loc.id}::${binName.toLowerCase()}`) || [];
                        const totalUnits = partsInBin.reduce(
                          (acc, p) => acc + (p.quantity || 0),
                          0
                        );
                        const hasLowStock = partsInBin.some(
                          (p) => (p.quantity ?? 0) < (p.parLevel ?? 0)
                        );

                        return (
                          <div
                            key={bIdx}
                            style={{
                              ...styles.binTile,
                              ...binTileWidthStyle,
                              borderRadius: binCornerRadii.tileBorderRadius,
                              ...(partsInBin.length > 0 ? styles.binTileOccupied : {}),
                              ...(hasLowStock ? styles.binTileLowStock : {}),
                            }}
                            onClick={() => {
                              setSelectedBin({ location: loc, binName });
                              setSelectedPart(null);
                              setActiveTab('scan_putaway');
                            }}
                          >
                            <div style={styles.binTileTop}>
                              <span style={styles.binTileName}>🗄️ {binName}</span>
                              <div style={{ display: 'flex', gap: '4px', flexShrink: 0 }}>
                                <button
                                  type="button"
                                  style={{
                                    ...styles.binTileActionBtn,
                                    borderRadius: binCornerRadii.controlBorderRadius,
                                  }}
                                  title="Create & stock a new Part + Lot directly in this bin"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openQuickAddPart(loc.id, binName);
                                  }}
                                >
                                  ＋Part
                                </button>
                                <button
                                  type="button"
                                  style={styles.binTilePrint}
                                  title="Print this bin barcode/QR label"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setPrintModalData({
                                      type: 'bin',
                                      title: `BIN: ${binName}`,
                                      subtitle: `Location: ${loc.name || loc.id}`,
                                      barcodeValue: formatBinBarcodeString(binName),
                                      qrValue: formatBinQRString(loc.id, binName),
                                      locationName: loc.name || loc.id,
                                      binName,
                                      tenantId,
                                    });
                                  }}
                                >
                                  🖨️
                                </button>
                              </div>
                            </div>

                            <div style={styles.binTileStats}>
                              <span>
                                <strong>{partsInBin.length}</strong> {partsInBin.length === 1 ? 'SKU' : 'SKUs'}
                              </span>
                              {mapSettings.showQtyLabel && (
                                <span>
                                  Qty: <strong>{totalUnits}</strong>
                                </span>
                              )}
                            </div>

                            {/* Obvious Part # and Lot # Preview Pills inside the Storage Map Tile */}
                            {partsInBin.length > 0 ? (
                              <div style={styles.binContentsPreview}>
                                {partsInBin.slice(0, 3).map((p) => (
                                  <div
                                    key={p.id}
                                    style={{
                                      ...styles.binPartChip,
                                      borderRadius: binCornerRadii.chipBorderRadius,
                                    }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedPart(p);
                                      setSelectedBin(null);
                                      setActiveTab('scan_putaway');
                                    }}
                                    title={`${p.sku} — ${p.description || ''} ${p.lotNumber ? `(Lot: ${p.lotNumber})` : ''}`}
                                  >
                                    <div style={styles.binPartChipHeader}>
                                      <span style={styles.binPartChipSku}>{p.sku}</span>
                                      {mapSettings.showQtyLabel && (
                                        <span style={styles.binPartChipQty}>
                                          Qty: {p.quantity ?? 0}
                                        </span>
                                      )}
                                    </div>
                                    {p.lotNumber && (
                                      <div style={styles.binPartChipLot}>
                                        Lot: {p.lotNumber}
                                      </div>
                                    )}
                                  </div>
                                ))}
                                {partsInBin.length > 3 && (
                                  <div style={styles.morePartsHint}>
                                    +{partsInBin.length - 3} more in bin...
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div style={styles.emptyBinTileHint}>Empty — Click to Putaway</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* PRINT STATION TAB */}
      {activeTab === 'print_station' && (
        <div style={styles.tabContent}>
          {/* Custom / On-Demand Barcode, QR, Part # & Lot # Label Generator */}
          <div style={styles.customGeneratorCard}>
            <div style={styles.customGenHeader}>
              <div>
                <h3 style={styles.printStationTitle}>⚡ Custom Part #, Lot # & Bin Label Generator</h3>
                <p style={styles.printStationSubtitle}>
                  Auto-generate a fresh Part Number, Batch Lot Number, or Bin Code on the fly and immediately print a 1D Barcode + 2D QR label.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={styles.secondaryActionBtn}
                  onClick={() => {
                    const nextPart = generatePartNumber('PRT', parts);
                    const nextLot = generateLotNumber(nextPart);
                    setCustomTitle(nextPart);
                    setCustomLot(nextLot);
                    setCustomLabelType('part');
                  }}
                >
                  🎲 Generate Next Part # & Lot #
                </button>
                <button
                  type="button"
                  style={styles.primaryActionBtn}
                  onClick={() => {
                    const isBin = customLabelType === 'bin';
                    const isLoc = customLabelType === 'location';
                    const isLotOnly = customLabelType === 'lot';

                    const barcodeVal = isBin
                      ? formatBinBarcodeString(customBin || customTitle)
                      : isLoc
                      ? formatLocationBarcodeString(customTitle)
                      : isLotOnly
                      ? formatLotBarcodeString(customLot || customTitle)
                      : formatPartBarcodeString(customTitle, customLot);

                    const qrVal = isBin
                      ? formatBinQRString('warehouse', customBin || customTitle)
                      : isLoc
                      ? formatLocationQRString(customTitle)
                      : isLotOnly
                      ? formatLotQRString(customTitle, customLot)
                      : formatPartQRString(customTitle, undefined, customLot);

                    setPrintModalData({
                      type: customLabelType,
                      title: isBin
                        ? `BIN: ${customBin || customTitle}`
                        : isLoc
                        ? `LOC: ${customTitle}`
                        : isLotOnly
                        ? `LOT: ${customLot}`
                        : customTitle,
                      subtitle: customSubtitle,
                      barcodeValue: barcodeVal,
                      qrValue: qrVal,
                      lotNumber: !isBin && !isLoc ? customLot || undefined : undefined,
                      binName: customBin || undefined,
                      quantity: !isBin && !isLoc ? customQty : undefined,
                      tenantId,
                    });
                  }}
                >
                  🖨️ Preview & Print Custom Label
                </button>
              </div>
            </div>

            <div style={styles.customGenGrid}>
              <div>
                <label style={styles.modalLabel}>Label Type</label>
                <select
                  value={customLabelType}
                  onChange={(e) => setCustomLabelType(e.target.value as any)}
                  style={styles.modalInput}
                >
                  <option value="part">Part + Lot Label</option>
                  <option value="lot">Dedicated Batch / Lot Label</option>
                  <option value="bin">Warehouse Shelf / Bin Label</option>
                  <option value="location">Storage Location Label</option>
                </select>
              </div>

              <div>
                <label style={styles.modalLabel}>Part Number (SKU) / Code</label>
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  style={{ ...styles.modalInput, fontWeight: 700 }}
                  placeholder="e.g. PRT-1005"
                />
              </div>

              <div>
                <label style={styles.modalLabel}>Batch / Lot Number</label>
                <input
                  type="text"
                  value={customLot}
                  onChange={(e) => setCustomLot(e.target.value)}
                  style={{ ...styles.modalInput, fontFamily: 'monospace' }}
                  placeholder="e.g. LOT-20261020-..."
                />
              </div>

              <div>
                <label style={styles.modalLabel}>Description / Subtitle</label>
                <input
                  type="text"
                  value={customSubtitle}
                  onChange={(e) => setCustomSubtitle(e.target.value)}
                  style={styles.modalInput}
                  placeholder="Description on label"
                />
              </div>

              <div>
                <label style={styles.modalLabel}>Bin / Shelf Assignment</label>
                <input
                  type="text"
                  value={customBin}
                  onChange={(e) => setCustomBin(e.target.value)}
                  style={styles.modalInput}
                  placeholder="e.g. A-101"
                />
              </div>

              <div>
                <label style={styles.modalLabel}>Batch Qty</label>
                <input
                  type="number"
                  min={1}
                  value={customQty}
                  onChange={(e) => setCustomQty(Math.max(1, parseInt(e.target.value) || 1))}
                  style={styles.modalInput}
                />
              </div>
            </div>
          </div>

          {/* Catalog Print Station Directory */}
          <div style={styles.printStationCard}>
            <h3 style={styles.printStationTitle}>🖨️ Catalog Label Printing Station</h3>
            <p style={styles.printStationSubtitle}>
              Select any existing inventory part, tracked batch lot number, or warehouse bin to print Code128 barcodes and 2D QR labels.
            </p>

            <div style={styles.stationGrid}>
              {/* Print Part Label Section */}
              <div style={styles.stationCol}>
                <h4 style={styles.stationColTitle}>📦 Part / Material Labels ({parts.length})</h4>
                <div style={styles.quickItemList}>
                  {parts.slice(0, 20).map((part) => (
                    <div key={part.id} style={styles.quickItemRow}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <strong>{part.sku}</strong>
                          {part.lotNumber && (
                            <span style={styles.miniLotPill}>Lot: {part.lotNumber}</span>
                          )}
                        </div>
                        <div style={styles.quickItemSub}>{part.description}</div>
                      </div>
                      <button
                        type="button"
                        style={styles.quickPrintBtn}
                        onClick={() =>
                          setPrintModalData({
                            type: 'part',
                            title: part.sku || part.id,
                            subtitle: part.description,
                            barcodeValue: formatPartBarcodeString(part.sku || part.id, part.lotNumber),
                            qrValue: formatPartQRString(part.sku || part.id, part.id, part.lotNumber),
                            lotNumber: part.lotNumber,
                            expirationDate: part.expirationDate,
                            locationName: part.locationId,
                            binName: part.binName,
                            quantity: part.quantity,
                            parLevel: part.parLevel,
                            tenantId,
                          })
                        }
                      >
                        Print Label
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Print Lot / Batch Labels Section */}
              <div style={styles.stationCol}>
                <h4 style={styles.stationColTitle}>
                  🧬 Batch / Lot Number Labels ({allTrackedLots.length})
                </h4>
                <div style={styles.quickItemList}>
                  {allTrackedLots.length === 0 ? (
                    <div style={{ fontSize: '0.8125rem', color: '#64748b', padding: '12px' }}>
                      No lots recorded yet. Create a part or receive a batch to generate Lot #s.
                    </div>
                  ) : (
                    allTrackedLots.slice(0, 20).map(({ part, lot }, idx) => (
                      <div key={`${part.id}-${lot.lotNumber}-${idx}`} style={styles.quickItemRow}>
                        <div>
                          <strong style={{ fontFamily: 'monospace', color: '#1e40af' }}>
                            {lot.lotNumber}
                          </strong>
                          <div style={styles.quickItemSub}>
                            Part: <strong>{part.sku}</strong> • Qty: {lot.quantity}
                            {(lot.binName || part.binName) && ` • Bin: ${lot.binName || part.binName}`}
                          </div>
                        </div>
                        <button
                          type="button"
                          style={styles.quickPrintBtn}
                          onClick={() =>
                            setPrintModalData({
                              type: 'lot',
                              title: `LOT: ${lot.lotNumber}`,
                              subtitle: `${part.sku} — ${part.description || ''}`,
                              barcodeValue: formatLotBarcodeString(lot.lotNumber),
                              qrValue: formatLotQRString(part.sku || part.id, lot.lotNumber),
                              lotNumber: lot.lotNumber,
                              expirationDate: lot.expirationDate,
                              locationName: lot.locationId || part.locationId,
                              binName: lot.binName || part.binName,
                              quantity: lot.quantity,
                              tenantId,
                            })
                          }
                        >
                          Print Lot
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Print Bin Label Section */}
              <div style={styles.stationCol}>
                <h4 style={styles.stationColTitle}>
                  🏷️ Shelf / Bin Labels ({allPrintStationBins.length})
                </h4>
                <div style={styles.quickItemList}>
                  {(showAllPrintBins
                    ? allPrintStationBins
                    : allPrintStationBins.slice(0, 40)
                  ).map(({ loc, binName }, idx) => (
                    <div key={`${loc.id}-${binName}-${idx}`} style={styles.quickItemRow}>
                      <div>
                        <strong>{binName}</strong>
                        <div style={styles.quickItemSub}>Location: {loc.name || loc.id}</div>
                      </div>
                      <button
                        type="button"
                        style={styles.quickPrintBtn}
                        onClick={() =>
                          setPrintModalData({
                            type: 'bin',
                            title: `BIN: ${binName}`,
                            subtitle: `Location: ${loc.name || loc.id}`,
                            barcodeValue: formatBinBarcodeString(binName),
                            qrValue: formatBinQRString(loc.id, binName),
                            locationName: loc.name || loc.id,
                            binName,
                            tenantId,
                          })
                        }
                      >
                        Print Bin
                      </button>
                    </div>
                  ))}
                  {!showAllPrintBins && allPrintStationBins.length > 40 && (
                    <button
                      type="button"
                      style={styles.quickPrintBtn}
                      onClick={() => setShowAllPrintBins(true)}
                    >
                      Show all {allPrintStationBins.length} bins...
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Global Barcode Print Modal */}
      {printModalData && (
        <BarcodePrintModal
          isOpen={Boolean(printModalData)}
          data={printModalData}
          onClose={() => setPrintModalData(null)}
        />
      )}

      {/* Quick Add Part Modal */}
      {showAddPartModal && (
        <QuickAddPartModal
          tenantId={tenantId}
          initialSku={unrecognizedCode}
          existingParts={parts}
          partners={partners}
          locations={locations}
          defaultLocationId={modalDefaultLocId}
          defaultBinName={modalDefaultBinName}
          onPartCreated={(newPart: Part) => {
            setSelectedPart(newPart);
            setScannedLotNumber(newPart.lotNumber);
            setSelectedBin(null);
            setShowAddPartModal(false);
            setScanMessage(null);
          }}
          onClose={() => setShowAddPartModal(false)}
        />
      )}

      {/* New Location & Auto-Generate Bin Sequence Modal */}
      {showNewLocModal && (
        <div style={styles.modalBackdrop} onClick={() => setShowNewLocModal(false)}>
          <div style={styles.newLocModal} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 6px 0' }}>🗄️ Create Storage Location & Bin Sequence</h3>
            <p style={{ margin: '0 0 14px 0', fontSize: '0.8125rem', color: '#64748b' }}>
              Create a warehouse zone/aisle and auto-generate standardized shelf bin numbers.
            </p>
            <form onSubmit={handleCreateNewLocation}>
              <div style={{ marginBottom: '12px' }}>
                <label style={styles.modalLabel}>Location / Zone Name</label>
                <input
                  type="text"
                  value={newLocName}
                  onChange={(e) => setNewLocName(e.target.value)}
                  placeholder="e.g. Zone C - Cold Storage / Aisle C"
                  style={styles.modalInput}
                  required
                />
              </div>

              {/* Bin Sequence Auto-Generator Helper */}
              <div style={styles.binGenBox}>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#1e40af', marginBottom: '8px' }}>
                  ⚡ Auto-Generate Bin Sequence
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: '70px' }}>
                    <label style={styles.modalLabel}>Aisle</label>
                    <input
                      type="text"
                      value={binGenAisle}
                      onChange={(e) => setBinGenAisle(e.target.value)}
                      style={styles.modalInput}
                      placeholder="C"
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: '70px' }}>
                    <label style={styles.modalLabel}>Shelf Level</label>
                    <input
                      type="number"
                      min={1}
                      max={9}
                      value={binGenLevel}
                      onChange={(e) => setBinGenLevel(Number(e.target.value) || 1)}
                      style={styles.modalInput}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: '70px' }}>
                    <label style={styles.modalLabel}># of Bins</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={binGenCount}
                      onChange={(e) => setBinGenCount(Number(e.target.value) || 4)}
                      style={styles.modalInput}
                    />
                  </div>
                  <button
                    type="button"
                    style={styles.primaryActionBtn}
                    onClick={() => {
                      const generated = generateBinSequence(binGenAisle, binGenLevel, binGenCount);
                      setNewLocBins(generated.join(', '));
                    }}
                  >
                    Generate Bins
                  </button>
                </div>
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={styles.modalLabel}>Bins List (Comma-separated)</label>
                <input
                  type="text"
                  value={newLocBins}
                  onChange={(e) => setNewLocBins(e.target.value)}
                  placeholder="e.g. C-101, C-102, C-103"
                  style={styles.modalInput}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button
                  type="button"
                  style={styles.secondaryBtn}
                  onClick={() => setShowNewLocModal(false)}
                >
                  Cancel
                </button>
                <button type="submit" style={styles.primaryActionBtn}>
                  Save Location & Bins
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  hubHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '16px',
    backgroundColor: '#ffffff',
    padding: '20px',
    borderRadius: '12px',
    border: '1px solid #e2e8f0',
  },
  hubTitle: {
    margin: '0 0 4px 0',
    fontSize: '1.45rem',
    fontWeight: 800,
    color: '#0f172a',
    letterSpacing: '-0.02em',
  },
  hubSubtitle: {
    margin: 0,
    fontSize: '0.875rem',
    color: '#64748b',
  },
  topActionRow: {
    display: 'flex',
    gap: '10px',
    flexWrap: 'wrap',
  },
  createPartHeroBtn: {
    padding: '10px 16px',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    border: 'none',
    borderRadius: '8px',
    fontSize: '0.875rem',
    fontWeight: 700,
    cursor: 'pointer',
    boxShadow: '0 2px 4px rgba(37, 99, 235, 0.2)',
  },
  createLocHeroBtn: {
    padding: '10px 16px',
    backgroundColor: '#0f172a',
    color: '#ffffff',
    border: 'none',
    borderRadius: '8px',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  subTabsBar: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '12px',
  },
  subTabs: {
    display: 'flex',
    gap: '6px',
    backgroundColor: '#e2e8f0',
    padding: '4px',
    borderRadius: '8px',
    flexWrap: 'wrap',
  },
  tabBtn: {
    padding: '8px 14px',
    borderRadius: '6px',
    border: 'none',
    backgroundColor: 'transparent',
    color: '#475569',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.15s ease',
  },
  tabBtnActive: {
    backgroundColor: '#ffffff',
    color: '#1d4ed8',
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.08)',
  },
  summaryPills: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  summaryPill: {
    padding: '6px 12px',
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
    borderRadius: '999px',
    fontSize: '0.75rem',
    color: '#334155',
  },
  summaryPillWarn: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
    color: '#92400e',
  },
  tabContent: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  infoAlert: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#fffbeb',
    border: '1px solid #fde68a',
    borderRadius: '8px',
    padding: '12px 16px',
    color: '#92400e',
    fontSize: '0.875rem',
    flexWrap: 'wrap',
    gap: '8px',
  },
  alertActions: {
    display: 'flex',
    gap: '8px',
  },
  quickAddBtn: {
    padding: '6px 12px',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    border: 'none',
    borderRadius: '6px',
    fontSize: '0.8125rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  viewBanner: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    border: '1px solid #bfdbfe',
    borderRadius: '8px',
    padding: '10px 16px',
    color: '#1e40af',
    fontSize: '0.875rem',
    marginBottom: '12px',
    flexWrap: 'wrap',
    gap: '8px',
  },
  bannerLotPill: {
    marginLeft: '10px',
    padding: '2px 8px',
    backgroundColor: '#dbeafe',
    borderRadius: '6px',
    fontFamily: 'monospace',
    fontWeight: 700,
    fontSize: '0.8125rem',
  },
  clearSelectionBtn: {
    background: 'none',
    border: 'none',
    color: '#1e40af',
    cursor: 'pointer',
    fontWeight: 600,
    fontSize: '0.8125rem',
  },
  idleSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '20px',
  },
  workflowGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
    gap: '14px',
  },
  workflowStepCard: {
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    padding: '18px',
    border: '1px solid #e2e8f0',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.03)',
  },
  workflowBadge: {
    display: 'inline-block',
    width: 'fit-content',
    fontSize: '0.6875rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    backgroundColor: '#eff6ff',
    color: '#1d4ed8',
    padding: '3px 8px',
    borderRadius: '6px',
    marginBottom: '8px',
  },
  workflowCardTitle: {
    margin: '0 0 6px 0',
    fontSize: '1.05rem',
    fontWeight: 700,
    color: '#0f172a',
  },
  workflowCardText: {
    margin: '0 0 12px 0',
    fontSize: '0.8125rem',
    color: '#64748b',
    lineHeight: 1.4,
  },
  workflowActionLink: {
    fontSize: '0.8125rem',
    fontWeight: 700,
    color: '#2563eb',
  },
  unassignedListSection: {
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    padding: '20px',
    border: '1px solid #e2e8f0',
  },
  unassignedHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '10px',
    marginBottom: '14px',
  },
  unassignedTitle: {
    margin: 0,
    fontSize: '1.125rem',
    color: '#0f172a',
  },
  unassignedSub: {
    fontSize: '0.8125rem',
    color: '#64748b',
  },
  allAssignedNotice: {
    padding: '16px',
    backgroundColor: '#f0fdf4',
    border: '1px solid #bbf7d0',
    borderRadius: '8px',
    color: '#15803d',
    fontSize: '0.875rem',
    textAlign: 'center',
  },
  unassignedGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
    gap: '12px',
  },
  unassignedItemCard: {
    backgroundColor: '#f8fafc',
    border: '1px solid #e2e8f0',
    borderRadius: '8px',
    padding: '12px',
    cursor: 'pointer',
    transition: 'all 0.15s ease',
  },
  unassignedSku: {
    fontWeight: 700,
    color: '#0f172a',
    fontSize: '0.9375rem',
  },
  miniLotPill: {
    backgroundColor: '#eff6ff',
    color: '#1e40af',
    border: '1px solid #bfdbfe',
    fontSize: '0.6875rem',
    fontFamily: 'monospace',
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: '4px',
  },
  unassignedDesc: {
    fontSize: '0.8125rem',
    color: '#64748b',
    marginTop: '4px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  unassignedFooter: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: '10px',
    paddingTop: '8px',
    borderTop: '1px solid #f1f5f9',
  },
  unassignedQty: {
    fontSize: '0.75rem',
    color: '#475569',
    fontWeight: 600,
  },
  miniPrintBtn: {
    padding: '4px 7px',
    backgroundColor: '#ffffff',
    border: '1px solid #cbd5e1',
    borderRadius: '4px',
    fontSize: '0.75rem',
    cursor: 'pointer',
  },
  putawayDirectBtn: {
    padding: '4px 8px',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    border: 'none',
    borderRadius: '4px',
    fontSize: '0.75rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  browseHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '12px',
    backgroundColor: '#ffffff',
    padding: '16px 20px',
    borderRadius: '12px',
    border: '1px solid #e2e8f0',
  },
  browseTitle: {
    margin: 0,
    fontSize: '1.25rem',
    fontWeight: 700,
    color: '#0f172a',
  },
  browseSubtitle: {
    margin: '2px 0 0 0',
    fontSize: '0.8125rem',
    color: '#64748b',
  },
  primaryActionBtn: {
    padding: '8px 16px',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    border: 'none',
    borderRadius: '8px',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  secondaryActionBtn: {
    padding: '8px 14px',
    backgroundColor: '#f1f5f9',
    color: '#334155',
    border: '1px solid #cbd5e1',
    borderRadius: '8px',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  noLocationsCard: {
    backgroundColor: '#ffffff',
    padding: '40px 20px',
    textAlign: 'center',
    borderRadius: '12px',
    border: '1px dashed #cbd5e1',
  },
  locationsList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  locationCard: {
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    padding: '18px',
    border: '1px solid #e2e8f0',
  },
  locCardTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: '14px',
    paddingBottom: '10px',
    borderBottom: '1px solid #f1f5f9',
    flexWrap: 'wrap',
    gap: '10px',
  },
  locationName: {
    margin: 0,
    fontSize: '1.15rem',
    color: '#0f172a',
    fontWeight: 800,
  },
  locStatPill: {
    backgroundColor: '#f1f5f9',
    color: '#334155',
    padding: '2px 8px',
    borderRadius: '999px',
    fontSize: '0.75rem',
    fontWeight: 600,
  },
  binsCountText: {
    fontSize: '0.75rem',
    color: '#64748b',
  },
  printLocBtn: {
    padding: '5px 10px',
    backgroundColor: '#ffffff',
    border: '1px solid #cbd5e1',
    borderRadius: '6px',
    fontSize: '0.75rem',
    fontWeight: 600,
    cursor: 'pointer',
    color: '#334155',
  },
  inlineAddBinRow: {
    display: 'flex',
    gap: '8px',
    marginBottom: '14px',
    padding: '10px',
    backgroundColor: '#f8fafc',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    flexWrap: 'wrap',
  },
  inlineBinInput: {
    flex: 1,
    minWidth: '180px',
    padding: '8px 12px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    fontSize: '0.875rem',
  },
  mapControlsBar: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '14px 20px',
    backgroundColor: '#ffffff',
    padding: '12px 16px',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
  },
  mapControlGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  mapControlLabel: {
    fontSize: '0.75rem',
    fontWeight: 700,
    color: '#475569',
    textTransform: 'uppercase',
    letterSpacing: '0.03em',
    whiteSpace: 'nowrap',
  },
  segmentedControl: {
    display: 'inline-flex',
    gap: '2px',
    backgroundColor: '#e2e8f0',
    padding: '3px',
    borderRadius: '7px',
  },
  segmentedBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '5px 10px',
    border: 'none',
    borderRadius: '5px',
    backgroundColor: 'transparent',
    color: '#475569',
    fontSize: '0.78rem',
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.12s ease',
    whiteSpace: 'nowrap',
  },
  segmentedBtnActive: {
    backgroundColor: '#ffffff',
    color: '#1d4ed8',
    boxShadow: '0 1px 2px rgba(15, 23, 42, 0.1)',
  },
  widthControlRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  widthSlider: {
    width: '120px',
    accentColor: '#2563eb',
    cursor: 'pointer',
  },
  widthNumberWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    backgroundColor: '#f8fafc',
    border: '1px solid #cbd5e1',
    borderRadius: '6px',
    padding: '2px 7px',
  },
  widthNumberInput: {
    width: '50px',
    border: 'none',
    backgroundColor: 'transparent',
    fontSize: '0.8rem',
    fontWeight: 700,
    color: '#0f172a',
    textAlign: 'right',
    outline: 'none',
  },
  widthUnitSuffix: {
    fontSize: '0.72rem',
    color: '#64748b',
    fontWeight: 600,
  },
  cornerIconSquare: {
    display: 'inline-block',
    width: '10px',
    height: '10px',
    border: '2px solid currentColor',
    borderRadius: '0px',
  },
  cornerIconRounded: {
    display: 'inline-block',
    width: '10px',
    height: '10px',
    border: '2px solid currentColor',
    borderRadius: '3px',
  },
  resetMapControlsBtn: {
    marginLeft: 'auto',
    padding: '5px 10px',
    backgroundColor: '#f8fafc',
    border: '1px solid #cbd5e1',
    borderRadius: '6px',
    fontSize: '0.75rem',
    fontWeight: 600,
    color: '#475569',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  binsGrid: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '12px',
    alignItems: 'stretch',
  },
  binTile: {
    backgroundColor: '#f8fafc',
    border: '1.5px solid #e2e8f0',
    borderRadius: '10px',
    padding: '12px',
    cursor: 'pointer',
    transition: 'all 0.15s ease',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    boxSizing: 'border-box',
    minWidth: 0,
  },
  binTileOccupied: {
    backgroundColor: '#ffffff',
    borderColor: '#93c5fd',
    boxShadow: '0 1px 3px rgba(37, 99, 235, 0.07)',
  },
  binTileLowStock: {
    borderColor: '#fcd34d',
  },
  binTileTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '4px',
  },
  binTileName: {
    fontWeight: 800,
    fontSize: '0.95rem',
    color: '#0f172a',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  binTileActionBtn: {
    padding: '2px 6px',
    backgroundColor: '#eff6ff',
    color: '#1d4ed8',
    border: '1px solid #bfdbfe',
    borderRadius: '4px',
    fontSize: '0.6875rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  binTilePrint: {
    background: 'none',
    border: 'none',
    cursor: 'pointer',
    padding: '2px',
    fontSize: '0.85rem',
  },
  binTileStats: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: '6px',
    flexWrap: 'wrap',
    fontSize: '0.75rem',
    color: '#475569',
    paddingBottom: '4px',
    borderBottom: '1px dashed #e2e8f0',
  },
  binContentsPreview: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    marginTop: '2px',
  },
  binPartChip: {
    backgroundColor: '#f8fafc',
    border: '1px solid #e2e8f0',
    borderRadius: '6px',
    padding: '4px 6px',
    fontSize: '0.75rem',
    minWidth: 0,
  },
  binPartChipHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '4px',
    flexWrap: 'wrap',
  },
  binPartChipSku: {
    fontWeight: 700,
    color: '#0f172a',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  binPartChipQty: {
    fontWeight: 700,
    color: '#1d4ed8',
    whiteSpace: 'nowrap',
  },
  binPartChipLot: {
    fontFamily: 'monospace',
    fontSize: '0.6875rem',
    color: '#475569',
    marginTop: '1px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  morePartsHint: {
    fontSize: '0.6875rem',
    color: '#2563eb',
    fontWeight: 600,
    textAlign: 'center',
    marginTop: '2px',
  },
  emptyBinTileHint: {
    fontSize: '0.75rem',
    color: '#94a3b8',
    fontStyle: 'italic',
    padding: '6px 0',
    textAlign: 'center',
  },
  customGeneratorCard: {
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    padding: '22px',
    border: '2px solid #bfdbfe',
    boxShadow: '0 2px 8px rgba(37, 99, 235, 0.06)',
  },
  customGenHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    flexWrap: 'wrap',
    gap: '12px',
    marginBottom: '16px',
  },
  customGenGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
    gap: '12px',
  },
  printStationCard: {
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    padding: '24px',
    border: '1px solid #e2e8f0',
  },
  printStationTitle: {
    margin: 0,
    fontSize: '1.25rem',
    fontWeight: 800,
    color: '#0f172a',
  },
  printStationSubtitle: {
    margin: '4px 0 0 0',
    fontSize: '0.85rem',
    color: '#64748b',
  },
  stationGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
    gap: '20px',
    marginTop: '18px',
  },
  stationCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  stationColTitle: {
    margin: '0 0 6px 0',
    fontSize: '0.95rem',
    fontWeight: 700,
    color: '#0f172a',
    borderBottom: '1px solid #e2e8f0',
    paddingBottom: '8px',
  },
  quickItemList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    maxHeight: '420px',
    overflowY: 'auto',
  },
  quickItemRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '10px 12px',
    backgroundColor: '#f8fafc',
    borderRadius: '8px',
    border: '1px solid #e2e8f0',
    gap: '8px',
  },
  quickItemSub: {
    fontSize: '0.75rem',
    color: '#64748b',
    marginTop: '2px',
  },
  quickPrintBtn: {
    padding: '6px 12px',
    backgroundColor: '#ffffff',
    border: '1px solid #cbd5e1',
    borderRadius: '6px',
    fontSize: '0.75rem',
    fontWeight: 600,
    cursor: 'pointer',
    color: '#0f172a',
    whiteSpace: 'nowrap',
  },
  modalBackdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    zIndex: 9999,
    overflowY: 'auto',
    padding: 'calc(16px + env(safe-area-inset-top, 0px)) 12px calc(24px + env(safe-area-inset-bottom, 0px)) 12px',
  },
  newLocModal: {
    backgroundColor: '#ffffff',
    borderRadius: '14px',
    padding: '20px',
    maxWidth: '500px',
    width: '100%',
    margin: 'auto 0',
    maxHeight: 'calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
    overflowY: 'auto',
    boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.2)',
  },
  nonPoHeroBtn: {
    padding: '9px 16px',
    borderRadius: '8px',
    border: '1.5px solid #d97706',
    backgroundColor: '#fef3c7',
    color: '#92400e',
    fontSize: '0.85rem',
    fontWeight: 800,
    cursor: 'pointer',
    boxShadow: '0 1px 3px rgba(217, 119, 6, 0.2)',
  },
  tabBtnActiveNonPo: {
    backgroundColor: '#fef3c7',
    color: '#92400e',
    boxShadow: '0 1px 3px rgba(217, 119, 6, 0.18)',
  },
  nonPoBackRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px',
  },
  nonPoReceivingBanner: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '14px',
    padding: '16px 18px',
    borderRadius: '12px',
    backgroundColor: '#fffbeb',
    border: '2px solid #f59e0b',
    boxShadow: '0 2px 8px rgba(245, 158, 11, 0.12)',
  },
  nonPoBannerTag: {
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: '6px',
    backgroundColor: '#92400e',
    color: '#ffffff',
    fontSize: '0.68rem',
    fontWeight: 800,
    letterSpacing: '0.04em',
    marginBottom: '6px',
  },
  nonPoBannerTitle: {
    fontSize: '1.05rem',
    fontWeight: 800,
    color: '#78350f',
    marginBottom: '2px',
  },
  nonPoBannerSub: {
    fontSize: '0.8125rem',
    color: '#92400e',
    lineHeight: 1.4,
  },
  nonPoBannerCtaBtn: {
    padding: '11px 18px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#d97706',
    color: '#ffffff',
    fontSize: '0.9rem',
    fontWeight: 800,
    cursor: 'pointer',
    boxShadow: '0 2px 6px rgba(217, 119, 6, 0.3)',
    whiteSpace: 'nowrap',
  },
  nonPoBannerLogBtn: {
    padding: '11px 14px',
    borderRadius: '8px',
    border: '1.5px solid #d97706',
    backgroundColor: '#ffffff',
    color: '#92400e',
    fontSize: '0.85rem',
    fontWeight: 700,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  binGenBox: {
    backgroundColor: '#eff6ff',
    border: '1px solid #bfdbfe',
    borderRadius: '8px',
    padding: '12px',
    marginBottom: '12px',
  },
  modalLabel: {
    display: 'block',
    fontSize: '0.75rem',
    fontWeight: 600,
    color: '#475569',
    marginBottom: '4px',
    textTransform: 'uppercase',
  },
  modalInput: {
    width: '100%',
    padding: '9px 12px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    fontSize: '0.875rem',
    boxSizing: 'border-box',
  },
  secondaryBtn: {
    padding: '8px 16px',
    backgroundColor: '#ffffff',
    border: '1px solid #cbd5e1',
    borderRadius: '8px',
    cursor: 'pointer',
    fontSize: '0.875rem',
  },
};
