'use client';

import React, { useState, useRef, useMemo, useEffect } from 'react';
import { Part } from '@/lib/dal/parts';
import { Partner } from '@/lib/dal/partners';
import { Location } from '@/lib/dal/locations';
import { ingestNonPOInvoice } from '@/lib/dal/inventoryEvents';
import {
  extractBinNamesFromLocation,
  generateLotNumber,
  generatePartNumber,
} from '@/lib/stocking/barcodeUtils';
import {
  findMatchingPartner,
  findMatchingSupplierPart,
  getSampleInvoiceData,
  normalizeParsedInvoiceData,
  parseInvoiceTextHeuristic,
} from '@/lib/invoices/invoiceParser';
import {
  ExtractedInvoiceLineItem,
  ExtractedSupplierInfo,
  InvoiceIngestionResult,
  InvoiceItemCategory,
  InvoiceParseApiResponse,
  NON_PO_EXCEPTION_LABELS,
  NonPOExceptionReason,
  ParsedInvoiceData,
} from '@/types/invoiceIngestion';

export interface InvoiceIngestionPanelProps {
  tenantId: string;
  partners: Partner[];
  parts: Part[];
  locations: Location[];
  currentUserEmail?: string;
  onIngested?: (result: InvoiceIngestionResult) => void;
  onViewEventLog?: (eventId: string) => void;
}

/**
 * Decodes an uploaded/captured image file ONCE and produces compressed JPEG variants
 * while explicitly releasing offscreen canvas bitmap memory to avoid mobile/tab OOM crashes.
 */
async function compressImageVariants(
  file: File
): Promise<{ analysisDataUrl: string; archiveDataUrl: string }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode_failed'));
      el.src = objectUrl;
    });

    const renderVariant = (maxDimension: number, quality: number): string => {
      let { naturalWidth: width, naturalHeight: height } = img;
      if (width > maxDimension || height > maxDimension) {
        if (width >= height) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, width);
      canvas.height = Math.max(1, height);
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) return '';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', quality);
      } finally {
        // Release GPU/bitmap backing store immediately
        canvas.width = 0;
        canvas.height = 0;
      }
    };

    const analysisDataUrl = renderVariant(1600, 0.82);
    let archiveDataUrl = renderVariant(900, 0.65);
    if (archiveDataUrl.length > 260_000) {
      archiveDataUrl = renderVariant(680, 0.52);
    }

    return { analysisDataUrl, archiveDataUrl };
  } catch {
    // Fallback to raw DataURL if browser cannot decode image (e.g. HEIC)
    const fallbackUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(file);
    });
    return { analysisDataUrl: fallbackUrl, archiveDataUrl: fallbackUrl };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function createBlankExtractedLine(existingParts: Part[]): ExtractedInvoiceLineItem {
  const sku = generatePartNumber('PRT', existingParts);
  return {
    tempId: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    sku,
    description: '',
    itemCategory: 'part',
    quantity: 1,
    unitPrice: 0,
    lineTotal: 0,
    lotNumber: generateLotNumber(sku),
    expirationDate: '',
    locationId: '',
    binName: '',
    parLevel: 5,
    matchedPartId: null,
    action: 'create_new',
  };
}

export default function InvoiceIngestionPanel({
  tenantId,
  partners,
  parts,
  locations,
  currentUserEmail,
  onIngested,
  onViewEventLog,
}: InvoiceIngestionPanelProps) {
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Capture / upload state
  const [invoiceFileName, setInvoiceFileName] = useState<string>('');
  const [invoiceArchiveDataUrl, setInvoiceArchiveDataUrl] = useState<string>('');
  const [isPdfPreview, setIsPdfPreview] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [parsing, setParsing] = useState<boolean>(false);
  const [parseNotice, setParseNotice] = useState<{
    type: 'info' | 'warning' | 'error';
    text: string;
  } | null>(null);
  const [showTextPaste, setShowTextPaste] = useState<boolean>(false);
  const [pastedText, setPastedText] = useState<string>('');

  // Extracted / editable form state
  const [hasLoadedDraft, setHasLoadedDraft] = useState<boolean>(false);
  const [supplier, setSupplier] = useState<ExtractedSupplierInfo>({
    name: '',
    email: '',
    phone: '',
    address: '',
    website: '',
  });
  const [partnerMode, setPartnerMode] = useState<'auto' | 'existing' | 'new'>('auto');
  const [selectedPartnerId, setSelectedPartnerId] = useState<string>('');

  const [invoiceNumber, setInvoiceNumber] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>(
    () => new Date().toISOString().slice(0, 10)
  );
  const [currency, setCurrency] = useState<string>('USD');
  const [exceptionReason, setExceptionReason] = useState<NonPOExceptionReason>(
    'unlisted_vendor_purchase'
  );
  const [orderedBy, setOrderedBy] = useState<string>('');
  const [receivedBy, setReceivedBy] = useState<string>(currentUserEmail || '');
  const [notes, setNotes] = useState<string>('');
  const [items, setItems] = useState<ExtractedInvoiceLineItem[]>([]);

  // Commit state
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<InvoiceIngestionResult | null>(null);

  // Resolve partner match dynamically
  const autoMatchedPartner = useMemo(
    () => findMatchingPartner(partners, supplier.name),
    [partners, supplier.name]
  );

  const effectiveMatchedPartner: Partner | null = useMemo(() => {
    if (partnerMode === 'new') return null;
    if (partnerMode === 'existing') {
      return partners.find(p => p.id === selectedPartnerId) || null;
    }
    return autoMatchedPartner;
  }, [partnerMode, selectedPartnerId, partners, autoMatchedPartner]);

  const effectiveSupplierName = effectiveMatchedPartner?.name || supplier.name.trim();

  // Helper to apply ParsedInvoiceData to form state
  const applyParsedData = (parsed: ParsedInvoiceData) => {
    setSupplier({
      name: parsed.supplier.name || '',
      email: parsed.supplier.email || '',
      phone: parsed.supplier.phone || '',
      address: parsed.supplier.address || '',
      website: parsed.supplier.website || '',
      taxId: parsed.supplier.taxId || '',
    });

    const matched = findMatchingPartner(partners, parsed.supplier.name);
    if (matched) {
      setPartnerMode('auto');
      setSelectedPartnerId(matched.id);
    } else {
      setPartnerMode('auto');
      setSelectedPartnerId('');
    }

    setInvoiceNumber(parsed.invoiceNumber || '');
    setInvoiceDate(parsed.invoiceDate || new Date().toISOString().slice(0, 10));
    setCurrency(parsed.currency || 'USD');
    if (parsed.notes) setNotes(parsed.notes);

    const normalizedItems =
      parsed.items.length > 0
        ? parsed.items.map(it => {
            const existing = findMatchingSupplierPart(
              parts,
              it.sku,
              matched?.name || parsed.supplier.name
            );
            return {
              ...it,
              matchedPartId: existing?.id ?? null,
              action: existing ? ('restock_existing' as const) : ('create_new' as const),
              locationId: it.locationId || existing?.locationId || '',
              binName: it.binName || existing?.binName || '',
            };
          })
        : [createBlankExtractedLine(parts)];

    setItems(normalizedItems);
    setHasLoadedDraft(true);
    setLastResult(null);
    setSubmitError(null);
  };

  // Re-evaluate item-to-part matches whenever supplier name changes
  const refreshItemMatchesForSupplier = (nextSupplierName: string) => {
    setItems(prev =>
      prev.map(it => {
        const existing = findMatchingSupplierPart(parts, it.sku, nextSupplierName);
        return {
          ...it,
          matchedPartId: existing?.id ?? null,
          action: existing ? 'restock_existing' : 'create_new',
        };
      })
    );
  };

  // Process an uploaded or camera-captured file
  const handleFileSelected = async (file: File) => {
    setParsing(true);
    setParseNotice(null);
    setSubmitError(null);
    setLastResult(null);
    setInvoiceFileName(file.name);

    try {
      const isPdf = file.type === 'application/pdf';
      setIsPdfPreview(isPdf);

      let analysisDataUrl = '';
      if (isPdf) {
        analysisDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error('Failed to read PDF file.'));
          reader.onload = () => resolve(String(reader.result || ''));
          reader.readAsDataURL(file);
        });
        // PDFs aren't stored inline as JPEG thumbnails; keep filename reference
        setInvoiceArchiveDataUrl('');
      } else {
        // Produce high-clarity version for OCR + compact archival JPEG (<220KB) from a single decode
        const variants = await compressImageVariants(file);
        if (!isMountedRef.current) return;
        analysisDataUrl = variants.analysisDataUrl;
        setInvoiceArchiveDataUrl(variants.archiveDataUrl);
      }

      const res = await fetch('/api/invoices/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: analysisDataUrl,
          mimeType: file.type || 'image/jpeg',
          fileName: file.name,
        }),
      });

      const json: InvoiceParseApiResponse = await res.json();
      if (!isMountedRef.current) return;

      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to parse invoice.');
      }

      const normalized = normalizeParsedInvoiceData(json.data || {}, parts);
      applyParsedData(normalized);

      if (json.warning) {
        setParseNotice({ type: 'warning', text: json.warning });
      } else {
        setParseNotice({
          type: 'info',
          text: `✓ Extracted ${normalized.items.length} item(s) using ${json.provider.toUpperCase()} Vision. Review supplier, items, and exception details before saving.`,
        });
      }
    } catch (err: any) {
      console.error('Invoice upload/parse failed:', err);
      if (!isMountedRef.current) return;
      setParseNotice({
        type: 'warning',
        text: `${err?.message || 'Could not auto-extract invoice.'} Photo attached — you can fill in or paste the invoice details below.`,
      });
      if (!hasLoadedDraft) {
        applyParsedData(normalizeParsedInvoiceData({}, parts));
      }
    } finally {
      if (isMountedRef.current) {
        setParsing(false);
      }
    }
  };

  const handleParsePastedText = () => {
    if (!pastedText.trim()) return;
    const parsed = parseInvoiceTextHeuristic(pastedText, parts);
    applyParsedData(parsed);
    setParseNotice({
      type: 'info',
      text: `✓ Parsed ${parsed.items.length} line item(s) from invoice text. Verify details below before committing.`,
    });
  };

  const handleLoadSample = () => {
    setInvoiceFileName('sample-summit-invoice-4892.jpg');
    setInvoiceArchiveDataUrl('');
    setIsPdfPreview(false);
    const sample = getSampleInvoiceData(parts);
    applyParsedData(sample);
    setOrderedBy('Alex Morgan (Field Tech)');
    setExceptionReason('unlisted_vendor_purchase');
    setParseNotice({
      type: 'info',
      text: '✓ Loaded sample non-PO invoice (1 new supplier, 1 part, 1 material, 1 service). Review and click ingest to test the complete workflow.',
    });
  };

  const handleItemChange = <K extends keyof ExtractedInvoiceLineItem>(
    index: number,
    field: K,
    value: ExtractedInvoiceLineItem[K]
  ) => {
    setItems(prev => {
      const next = [...prev];
      const updated = { ...next[index], [field]: value };

      if (field === 'quantity' || field === 'unitPrice') {
        const qty = Math.max(1, Number(updated.quantity) || 1);
        const price = Math.max(0, Number(updated.unitPrice) || 0);
        updated.lineTotal = Math.round(qty * price * 100) / 100;
      }

      if (field === 'sku') {
        const existing = findMatchingSupplierPart(
          parts,
          String(value),
          effectiveSupplierName
        );
        updated.matchedPartId = existing?.id ?? null;
        updated.action = existing ? 'restock_existing' : 'create_new';
      }

      if (field === 'itemCategory' && value === 'service') {
        updated.lotNumber = '';
        updated.parLevel = 0;
      } else if (field === 'itemCategory' && !updated.lotNumber) {
        updated.lotNumber = generateLotNumber(updated.sku);
      }

      next[index] = updated;
      return next;
    });
  };

  const handleAddItem = () => {
    const tempExisting = [
      ...parts,
      ...items.map(i => ({ id: i.tempId, tenantId, sku: i.sku })),
    ];
    setItems(prev => [...prev, createBlankExtractedLine(tempExisting)]);
  };

  const handleRemoveItem = (index: number) => {
    setItems(prev => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  };

  const computedTotal = useMemo(
    () =>
      Math.round(
        items.reduce((sum, it) => sum + (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0), 0) *
          100
      ) / 100,
    [items]
  );

  const summaryCounts = useMemo(() => {
    const valid = items.filter(i => i.sku.trim() || i.description.trim());
    const newItems = valid.filter(i => i.action !== 'restock_existing' || !i.matchedPartId).length;
    const restockItems = valid.length - newItems;
    return {
      totalItems: valid.length,
      newItems,
      restockItems,
      willCreatePartner: !effectiveMatchedPartner && Boolean(supplier.name.trim()),
    };
  }, [items, effectiveMatchedPartner, supplier.name]);

  const handleCommitIngestion = async () => {
    setSubmitError(null);

    if (!effectiveSupplierName) {
      setSubmitError('Please provide a Supplier / Partner name (or select an existing partner).');
      return;
    }

    const validItems = items.filter(i => i.sku.trim() || i.description.trim());
    if (validItems.length === 0) {
      setSubmitError('Please add at least one line item with a SKU or description.');
      return;
    }

    for (const it of validItems) {
      if (!it.sku.trim()) {
        setSubmitError('Every line item requires a Part Number (SKU). Use ⚡ Auto-Gen if the invoice has none.');
        return;
      }
      if (!it.description.trim()) {
        setSubmitError(`Please enter a description for SKU "${it.sku}".`);
        return;
      }
    }

    try {
      setSubmitting(true);
      const result = await ingestNonPOInvoice(
        tenantId,
        {
          supplier: {
            ...supplier,
            name: effectiveSupplierName,
          },
          matchedPartnerId: effectiveMatchedPartner?.id ?? null,
          invoiceNumber: invoiceNumber.trim() || `NO-PO-${Date.now().toString().slice(-6)}`,
          invoiceDate: invoiceDate || new Date().toISOString().slice(0, 10),
          currency: currency || 'USD',
          invoiceTotal: computedTotal,
          exceptionReason,
          orderedBy: orderedBy.trim() || 'Unspecified staff',
          receivedBy: receivedBy.trim() || currentUserEmail || 'Operator',
          notes: notes.trim(),
          invoiceFileName: invoiceFileName || undefined,
          invoiceImageDataUrl: invoiceArchiveDataUrl || undefined,
          items: validItems,
        },
        partners,
        parts
      );

      setLastResult(result);
      onIngested?.(result);
    } catch (err: any) {
      console.error('Failed to ingest non-PO invoice:', err);
      setSubmitError(err?.message || 'Failed to ingest invoice. Check authentication and permissions.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = () => {
    setHasLoadedDraft(false);
    setInvoiceFileName('');
    setInvoiceArchiveDataUrl('');
    setIsPdfPreview(false);
    setParseNotice(null);
    setPastedText('');
    setSupplier({ name: '', email: '', phone: '', address: '', website: '' });
    setPartnerMode('auto');
    setSelectedPartnerId('');
    setInvoiceNumber('');
    setInvoiceDate(new Date().toISOString().slice(0, 10));
    setOrderedBy('');
    setNotes('');
    setItems([]);
    setLastResult(null);
    setSubmitError(null);
  };

  return (
    <div style={styles.container}>
      {/* Top Explanation Header */}
      <div style={styles.heroCard}>
        <div style={{ flex: 1 }}>
          <div style={styles.heroBadgeRow}>
            <span style={styles.noPoHeroBadge}>⚠️ NON-PO / OUT-OF-NORM RECEIPT INTAKE</span>
            <span style={styles.autoCreateBadge}>✨ Auto-Creates Supplier & Catalog Items</span>
          </div>
          <h2 style={styles.heroTitle}>📸 Ingest Invoice Without a Purchase Order</h2>
          <p style={styles.heroSubtitle}>
            Snap or upload a photo of a supplier invoice or receipt when items were ordered outside
            the normal PO process. We automatically create the new supplier partner, stock the
            parts/materials/services into inventory, and log a permanent, referenceable exception event.
          </p>
        </div>
        <div style={styles.heroQuickActions}>
          <button type="button" onClick={handleLoadSample} style={styles.sampleBtn}>
            ⚡ Load Sample Invoice
          </button>
          {hasLoadedDraft && (
            <button type="button" onClick={handleReset} style={styles.resetBtn}>
              ↺ Start Over
            </button>
          )}
        </div>
      </div>

      {/* Success Confirmation Card */}
      {lastResult && (
        <div style={styles.successCard}>
          <div style={styles.successTop}>
            <div>
              <h3 style={styles.successTitle}>
                ✓ Non-PO Invoice Ingested & Documented Successfully
              </h3>
              <p style={styles.successSub}>
                Supplier <strong>{lastResult.supplierName}</strong>{' '}
                {lastResult.supplierWasAutoCreated
                  ? '(✨ auto-created as a standard supplier partner)'
                  : '(linked to existing partner)'}{' '}
                • <strong>{lastResult.createdPartsCount}</strong> new catalog item(s) created •{' '}
                <strong>{lastResult.restockedPartsCount}</strong> existing item(s) restocked • Event
                ID: <code>{lastResult.receiptEventId}</code>
              </p>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {onViewEventLog && (
                <button
                  type="button"
                  style={styles.viewEventBtn}
                  onClick={() => onViewEventLog(lastResult.receiptEventId)}
                >
                  📋 Inspect Logged Event →
                </button>
              )}
              <button type="button" style={styles.anotherBtn} onClick={handleReset}>
                ＋ Ingest Another Invoice
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step 1: Capture / Upload Invoice Photo */}
      <div
        style={{
          ...styles.dropZone,
          ...(isDragging ? styles.dropZoneDragging : {}),
        }}
        onDragOver={e => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={e => {
          e.preventDefault();
          setIsDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file) handleFileSelected(file);
        }}
      >
        {/* Hidden File Inputs */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={e => {
            const file = e.target.files?.[0];
            if (file) handleFileSelected(file);
            e.target.value = '';
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,application/pdf"
          style={{ display: 'none' }}
          onChange={e => {
            const file = e.target.files?.[0];
            if (file) handleFileSelected(file);
            e.target.value = '';
          }}
        />

        <div style={styles.dropZoneContent}>
          <div style={styles.dropZoneIcon}>{parsing ? '⏳' : '🧾'}</div>
          <div>
            <div style={styles.dropZoneTitle}>
              {parsing
                ? 'Analyzing invoice & extracting supplier and line items...'
                : invoiceFileName
                  ? `Attached Invoice: ${invoiceFileName}`
                  : 'Take a Photo or Upload Supplier Invoice / Receipt'}
            </div>
            <div style={styles.dropZoneHint}>
              Supports mobile camera photos (JPG/PNG/WebP), PDFs, drag-and-drop, or pasted invoice text
            </div>
          </div>

          <div style={styles.captureBtnRow}>
            <button
              type="button"
              disabled={parsing}
              style={styles.cameraBtn}
              onClick={() => cameraInputRef.current?.click()}
            >
              📷 Take Photo
            </button>
            <button
              type="button"
              disabled={parsing}
              style={styles.uploadBtn}
              onClick={() => fileInputRef.current?.click()}
            >
              📁 Upload Photo / PDF
            </button>
            <button
              type="button"
              disabled={parsing}
              style={styles.secondaryBtn}
              onClick={() => setShowTextPaste(!showTextPaste)}
            >
              📋 {showTextPaste ? 'Hide Text Parser' : 'Paste Invoice Text'}
            </button>
            {!hasLoadedDraft && (
              <button
                type="button"
                disabled={parsing}
                style={styles.secondaryBtn}
                onClick={() => applyParsedData(normalizeParsedInvoiceData({}, parts))}
              >
                ✏️ Enter Manually
              </button>
            )}
          </div>
        </div>

        {/* Optional Paste Text Extraction Box */}
        {showTextPaste && (
          <div style={styles.pasteBox}>
            <label style={styles.fieldLabel}>
              Paste Invoice / Receipt Text (Vendor, Invoice #, Lines like &quot;SKU-101 Widget 4 $12.50&quot;)
            </label>
            <textarea
              style={styles.pasteTextarea}
              rows={5}
              value={pastedText}
              onChange={e => setPastedText(e.target.value)}
              placeholder={`Apex Hydraulics LLC\nInvoice #: INV-2026-881\nDate: 2026-12-12\nHYD-440 | High-Pressure Seal Kit | 4 | $18.50\nSRV-RUSH | Same-Day Bench Assembly Service | 1 | $45.00\nTotal: $119.00`}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '8px' }}>
              <button
                type="button"
                style={styles.uploadBtn}
                onClick={handleParsePastedText}
                disabled={!pastedText.trim()}
              >
                ⚡ Extract Fields from Text
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Parse feedback banner */}
      {parseNotice && (
        <div
          style={
            parseNotice.type === 'error'
              ? styles.errorBanner
              : parseNotice.type === 'warning'
                ? styles.warningBanner
                : styles.infoBanner
          }
        >
          {parseNotice.text}
        </div>
      )}

      {/* Step 2: Review & Edit Extracted Invoice Data */}
      {hasLoadedDraft && (
        <div style={styles.reviewStack}>
          {/* Top 2-Column Layout: Invoice Preview + Supplier & Exception Metadata */}
          <div style={styles.topReviewGrid}>
            {/* Attached Invoice Photo Preview (if image attached) */}
            {(invoiceArchiveDataUrl || isPdfPreview) && (
              <div style={styles.previewCard}>
                <div style={styles.cardHeaderRow}>
                  <h3 style={styles.cardTitle}>🖼️ Attached Invoice Reference</h3>
                  <span style={styles.savedWithEventPill}>Saved with Event</span>
                </div>
                {invoiceArchiveDataUrl ? (
                  <img
                    src={invoiceArchiveDataUrl}
                    alt="Uploaded supplier invoice"
                    style={styles.invoiceThumb}
                  />
                ) : (
                  <div style={styles.pdfStub}>
                    <div style={{ fontSize: '2rem' }}>📄</div>
                    <div style={{ fontWeight: 600, color: '#334155' }}>{invoiceFileName}</div>
                    <div style={{ fontSize: '0.75rem', color: '#64748b' }}>PDF attached for reference</div>
                  </div>
                )}
              </div>
            )}

            {/* Right Column: Supplier Partner + Non-PO Exception Documentation */}
            <div style={styles.metaColumn}>
              {/* Supplier / Partner Card */}
              <div style={styles.card}>
                <div style={styles.cardHeaderRow}>
                  <h3 style={styles.cardTitle}>🏢 Supplier / Partner Resolution</h3>
                  {effectiveMatchedPartner ? (
                    <span style={styles.matchedBadge}>
                      ✓ Existing Partner: {effectiveMatchedPartner.name}
                    </span>
                  ) : supplier.name.trim() ? (
                    <span style={styles.autoCreatePill}>
                      ✨ New Supplier Partner Will Be Auto-Created
                    </span>
                  ) : (
                    <span style={styles.pendingPill}>Enter Supplier Name</span>
                  )}
                </div>

                {/* Partner Link Toggle */}
                <div style={styles.partnerModeRow}>
                  <button
                    type="button"
                    style={{
                      ...styles.modeChip,
                      ...(partnerMode === 'auto' ? styles.modeChipActive : {}),
                    }}
                    onClick={() => setPartnerMode('auto')}
                  >
                    Auto-Match ({autoMatchedPartner ? 'Found' : 'Create New'})
                  </button>
                  <button
                    type="button"
                    style={{
                      ...styles.modeChip,
                      ...(partnerMode === 'new' ? styles.modeChipActive : {}),
                    }}
                    onClick={() => setPartnerMode('new')}
                  >
                    ＋ Force Create New Supplier
                  </button>
                  {partners.length > 0 && (
                    <button
                      type="button"
                      style={{
                        ...styles.modeChip,
                        ...(partnerMode === 'existing' ? styles.modeChipActive : {}),
                      }}
                      onClick={() => {
                        setPartnerMode('existing');
                        if (!selectedPartnerId && partners[0]) {
                          setSelectedPartnerId(partners[0].id);
                          refreshItemMatchesForSupplier(partners[0].name || '');
                        }
                      }}
                    >
                      🔗 Link Existing Partner
                    </button>
                  )}
                </div>

                {partnerMode === 'existing' ? (
                  <div style={styles.fieldFull}>
                    <label style={styles.fieldLabel}>Select Existing Partner / Supplier</label>
                    <select
                      style={styles.input}
                      value={selectedPartnerId}
                      onChange={e => {
                        const pId = e.target.value;
                        setSelectedPartnerId(pId);
                        const chosen = partners.find(p => p.id === pId);
                        if (chosen?.name) {
                          refreshItemMatchesForSupplier(chosen.name);
                        }
                      }}
                    >
                      <option value="">-- Choose Partner --</option>
                      {partners.map(p => (
                        <option key={p.id} value={p.id}>
                          {p.name || p.id} {p.type ? `(${p.type})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div style={styles.formGrid}>
                    <div style={{ gridColumn: '1 / -1' }}>
                      <label style={styles.fieldLabel}>
                        Supplier / Partner Name <span style={styles.required}>*</span>
                      </label>
                      <input
                        style={styles.input}
                        type="text"
                        value={supplier.name}
                        onChange={e => {
                          const val = e.target.value;
                          setSupplier(prev => ({ ...prev, name: val }));
                          refreshItemMatchesForSupplier(val);
                        }}
                        placeholder="e.g. Summit Industrial Fasteners Co."
                      />
                    </div>
                    <div>
                      <label style={styles.fieldLabel}>Supplier Email</label>
                      <input
                        style={styles.input}
                        type="email"
                        value={supplier.email || ''}
                        onChange={e => setSupplier(prev => ({ ...prev, email: e.target.value }))}
                        placeholder="orders@supplier.com"
                      />
                    </div>
                    <div>
                      <label style={styles.fieldLabel}>Supplier Phone</label>
                      <input
                        style={styles.input}
                        type="text"
                        value={supplier.phone || ''}
                        onChange={e => setSupplier(prev => ({ ...prev, phone: e.target.value }))}
                        placeholder="(555) 000-0000"
                      />
                    </div>
                    <div style={{ gridColumn: '1 / -1' }}>
                      <label style={styles.fieldLabel}>Supplier Address</label>
                      <input
                        style={styles.input}
                        type="text"
                        value={supplier.address || ''}
                        onChange={e => setSupplier(prev => ({ ...prev, address: e.target.value }))}
                        placeholder="Street, City, State, Postal Code"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Non-PO Exception Documentation Card */}
              <div style={styles.exceptionCard}>
                <div style={styles.cardHeaderRow}>
                  <h3 style={{ ...styles.cardTitle, color: '#92400e' }}>
                    ⚠️ Outside-Norm (No-PO) Event Record
                  </h3>
                  <span style={styles.exceptionFlagBadge}>FLAG: NO_PO_EXCEPTION</span>
                </div>
                <p style={styles.exceptionSub}>
                  This receipt is permanently flagged as received without a Purchase Order so
                  procurement and accounting can audit or reference it later.
                </p>

                <div style={styles.formGrid}>
                  <div>
                    <label style={styles.fieldLabel}>Invoice / Receipt #</label>
                    <input
                      style={styles.input}
                      type="text"
                      value={invoiceNumber}
                      onChange={e => setInvoiceNumber(e.target.value)}
                      placeholder="e.g. INV-2026-4892"
                    />
                  </div>
                  <div>
                    <label style={styles.fieldLabel}>Invoice Date</label>
                    <input
                      style={styles.input}
                      type="date"
                      value={invoiceDate}
                      onChange={e => setInvoiceDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <label style={styles.fieldLabel}>Ordered By (Staff Member)</label>
                    <input
                      style={styles.input}
                      type="text"
                      value={orderedBy}
                      onChange={e => setOrderedBy(e.target.value)}
                      placeholder="Name or email of staff who ordered"
                    />
                  </div>
                  <div>
                    <label style={styles.fieldLabel}>Received / Logged By</label>
                    <input
                      style={styles.input}
                      type="text"
                      value={receivedBy}
                      onChange={e => setReceivedBy(e.target.value)}
                      placeholder="Warehouse receiver name or email"
                    />
                  </div>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={styles.fieldLabel}>Reason Outside Normal PO Workflow</label>
                    <select
                      style={styles.input}
                      value={exceptionReason}
                      onChange={e => setExceptionReason(e.target.value as NonPOExceptionReason)}
                    >
                      {Object.entries(NON_PO_EXCEPTION_LABELS).map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={styles.fieldLabel}>Reference Notes / Context</label>
                    <textarea
                      style={styles.textarea}
                      rows={2}
                      value={notes}
                      onChange={e => setNotes(e.target.value)}
                      placeholder="Why was this ordered outside the normal PO workflow? (e.g. urgent job #WO-104, counter pickup, credit card receipt)"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Extracted Line Items Card */}
          <div style={styles.card}>
            <div style={styles.cardHeaderRow}>
              <div>
                <h3 style={styles.cardTitle}>
                  📦 Received Parts, Materials & Services ({items.length})
                </h3>
                <p style={styles.cardSub}>
                  New items are added directly to the standard inventory catalog under{' '}
                  <strong>{effectiveSupplierName || 'this supplier'}</strong>. Existing parts with
                  the same SKU &amp; supplier can be restocked with a new batch/lot.
                </p>
              </div>
              <button type="button" style={styles.addItemBtn} onClick={handleAddItem}>
                ＋ Add Line Item
              </button>
            </div>

            <div style={styles.itemsList}>
              {items.map((item, idx) => {
                const matchedPart = item.matchedPartId
                  ? parts.find(p => p.id === item.matchedPartId)
                  : null;
                const selectedLoc = locations.find(l => l.id === item.locationId);
                const locBins = selectedLoc ? extractBinNamesFromLocation(selectedLoc) : [];

                return (
                  <div key={item.tempId} style={styles.itemRowCard}>
                    <div style={styles.itemRowTop}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={styles.lineNumBadge}>Line #{idx + 1}</span>
                        <select
                          style={styles.categorySelect}
                          value={item.itemCategory}
                          onChange={e =>
                            handleItemChange(
                              idx,
                              'itemCategory',
                              e.target.value as InvoiceItemCategory
                            )
                          }
                        >
                          <option value="part">🔩 Part</option>
                          <option value="material">🧱 Material</option>
                          <option value="service">🛠️ Service</option>
                        </select>

                        {matchedPart ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span
                              style={
                                item.action === 'restock_existing'
                                  ? styles.restockBadge
                                  : styles.newItemBadge
                              }
                            >
                              {item.action === 'restock_existing'
                                ? `➕ Restock Existing (On hand: ${matchedPart.quantity ?? 0})`
                                : '✨ Create Separate Catalog Item'}
                            </span>
                            <button
                              type="button"
                              style={styles.toggleActionBtn}
                              onClick={() =>
                                handleItemChange(
                                  idx,
                                  'action',
                                  item.action === 'restock_existing'
                                    ? 'create_new'
                                    : 'restock_existing'
                                )
                              }
                            >
                              Switch
                            </button>
                          </div>
                        ) : (
                          <span style={styles.newItemBadge}>✨ New Inventory Item</span>
                        )}
                      </div>

                      {items.length > 1 && (
                        <button
                          type="button"
                          style={styles.removeLineBtn}
                          onClick={() => handleRemoveItem(idx)}
                          title="Remove line item"
                        >
                          ✕ Remove
                        </button>
                      )}
                    </div>

                    <div style={styles.itemFieldsGrid}>
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <label style={styles.fieldLabel}>Part # (SKU) *</label>
                          <button
                            type="button"
                            style={styles.miniAutoBtn}
                            onClick={() => {
                              const prefix =
                                item.itemCategory === 'service'
                                  ? 'SRV'
                                  : item.itemCategory === 'material'
                                    ? 'MAT'
                                    : 'PRT';
                              const gen = generatePartNumber(prefix, parts);
                              handleItemChange(idx, 'sku', gen);
                            }}
                          >
                            ⚡ Auto
                          </button>
                        </div>
                        <input
                          style={{ ...styles.input, fontWeight: 700 }}
                          type="text"
                          value={item.sku}
                          onChange={e => handleItemChange(idx, 'sku', e.target.value)}
                          placeholder="e.g. HYD-CPL-38"
                        />
                      </div>

                      <div style={{ gridColumn: 'span 2' }}>
                        <label style={styles.fieldLabel}>Description *</label>
                        <input
                          style={styles.input}
                          type="text"
                          value={item.description}
                          onChange={e => handleItemChange(idx, 'description', e.target.value)}
                          placeholder="Part, material, or service description"
                        />
                      </div>

                      <div>
                        <label style={styles.fieldLabel}>Qty</label>
                        <input
                          style={styles.input}
                          type="number"
                          min="1"
                          value={item.quantity}
                          onChange={e =>
                            handleItemChange(idx, 'quantity', Math.max(1, Number(e.target.value) || 1))
                          }
                        />
                      </div>

                      <div>
                        <label style={styles.fieldLabel}>Unit Cost ($)</label>
                        <input
                          style={styles.input}
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.unitPrice}
                          onChange={e =>
                            handleItemChange(idx, 'unitPrice', Math.max(0, Number(e.target.value) || 0))
                          }
                        />
                      </div>

                      <div>
                        <label style={styles.fieldLabel}>Line Total</label>
                        <div style={styles.lineTotalDisplay}>
                          ${(item.quantity * item.unitPrice).toFixed(2)}
                        </div>
                      </div>
                    </div>

                    {/* Optional Lot & Immediate Putaway Row (for parts & materials) */}
                    {item.itemCategory !== 'service' && (
                      <div style={styles.putawayRow}>
                        <div style={{ flex: 1, minWidth: '170px' }}>
                          <label style={styles.fieldLabel}>Batch / Lot #</label>
                          <input
                            style={{ ...styles.input, fontFamily: 'monospace', fontSize: '0.8rem' }}
                            type="text"
                            value={item.lotNumber || ''}
                            onChange={e => handleItemChange(idx, 'lotNumber', e.target.value)}
                            placeholder="Auto-generated lot #"
                          />
                        </div>
                        {locations.length > 0 && (
                          <>
                            <div style={{ flex: 1, minWidth: '160px' }}>
                              <label style={styles.fieldLabel}>Putaway Location (Optional)</label>
                              <select
                                style={styles.input}
                                value={item.locationId || ''}
                                onChange={e => {
                                  handleItemChange(idx, 'locationId', e.target.value);
                                  handleItemChange(idx, 'binName', '');
                                }}
                              >
                                <option value="">-- Putaway Later (Queue) --</option>
                                {locations.map(loc => (
                                  <option key={loc.id} value={loc.id}>
                                    {loc.name || loc.id}
                                  </option>
                                ))}
                              </select>
                            </div>
                            {item.locationId && (
                              <div style={{ flex: 1, minWidth: '140px' }}>
                                <label style={styles.fieldLabel}>Shelf / Bin</label>
                                <select
                                  style={styles.input}
                                  value={item.binName || ''}
                                  onChange={e => handleItemChange(idx, 'binName', e.target.value)}
                                >
                                  <option value="">-- Select Bin --</option>
                                  {locBins.map((b, bIdx) => (
                                    <option key={bIdx} value={b}>
                                      {b}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Footer Total & Impact Summary */}
            <div style={styles.commitFooter}>
              <div style={styles.impactPills}>
                {summaryCounts.willCreatePartner ? (
                  <span style={styles.impactPillNew}>＋1 New Supplier Partner</span>
                ) : (
                  <span style={styles.impactPillNeutral}>1 Existing Partner</span>
                )}
                {summaryCounts.newItems > 0 && (
                  <span style={styles.impactPillNew}>
                    ＋{summaryCounts.newItems} New Catalog Item(s)
                  </span>
                )}
                {summaryCounts.restockItems > 0 && (
                  <span style={styles.impactPillRestock}>
                    ↻ {summaryCounts.restockItems} Restocked Item(s)
                  </span>
                )}
                <span style={styles.impactPillWarn}>⚠️ 1 No-PO Exception Event</span>
              </div>

              <div style={styles.totalAndSubmit}>
                <div style={styles.grandTotalWrap}>
                  <span style={{ fontSize: '0.85rem', color: '#64748b' }}>Invoice Total:</span>
                  <strong style={styles.grandTotalValue}>
                    ${computedTotal.toFixed(2)} {currency}
                  </strong>
                </div>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleCommitIngestion}
                  style={{
                    ...styles.commitBtn,
                    ...(submitting ? styles.commitBtnDisabled : {}),
                  }}
                >
                  {submitting
                    ? 'Creating Supplier, Stocking Items & Logging Event...'
                    : '✓ Ingest Invoice & Log Non-PO Event'}
                </button>
              </div>
            </div>

            {submitError && <div style={{ ...styles.errorBanner, marginTop: '12px' }}>⚠️ {submitError}</div>}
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
  heroCard: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '16px',
    flexWrap: 'wrap',
    padding: '20px',
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    border: '1px solid #e2e8f0',
  },
  heroBadgeRow: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
    marginBottom: '8px',
  },
  noPoHeroBadge: {
    padding: '3px 10px',
    borderRadius: '999px',
    backgroundColor: '#fef3c7',
    color: '#92400e',
    border: '1px solid #fcd34d',
    fontSize: '0.7rem',
    fontWeight: 800,
    letterSpacing: '0.03em',
  },
  autoCreateBadge: {
    padding: '3px 10px',
    borderRadius: '999px',
    backgroundColor: '#eff6ff',
    color: '#1d4ed8',
    border: '1px solid #bfdbfe',
    fontSize: '0.7rem',
    fontWeight: 700,
  },
  heroTitle: {
    margin: '0 0 6px 0',
    fontSize: '1.3rem',
    fontWeight: 800,
    color: '#0f172a',
  },
  heroSubtitle: {
    margin: 0,
    fontSize: '0.875rem',
    color: '#475569',
    maxWidth: '760px',
    lineHeight: 1.5,
  },
  heroQuickActions: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  sampleBtn: {
    padding: '8px 14px',
    borderRadius: '8px',
    border: '1px solid #c7d2fe',
    backgroundColor: '#eef2ff',
    color: '#3730a3',
    fontSize: '0.8125rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  resetBtn: {
    padding: '8px 14px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    color: '#475569',
    fontSize: '0.8125rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  successCard: {
    padding: '16px 20px',
    backgroundColor: '#f0fdf4',
    border: '1.5px solid #86efac',
    borderRadius: '12px',
  },
  successTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    flexWrap: 'wrap',
  },
  successTitle: {
    margin: '0 0 4px 0',
    color: '#166534',
    fontSize: '1rem',
    fontWeight: 700,
  },
  successSub: {
    margin: 0,
    color: '#15803d',
    fontSize: '0.85rem',
  },
  viewEventBtn: {
    padding: '8px 14px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#15803d',
    color: '#ffffff',
    fontSize: '0.8125rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  anotherBtn: {
    padding: '8px 14px',
    borderRadius: '8px',
    border: '1px solid #86efac',
    backgroundColor: '#ffffff',
    color: '#166534',
    fontSize: '0.8125rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  dropZone: {
    padding: '24px',
    backgroundColor: '#ffffff',
    border: '2px dashed #93c5fd',
    borderRadius: '12px',
    transition: 'all 0.15s ease',
  },
  dropZoneDragging: {
    backgroundColor: '#eff6ff',
    borderColor: '#2563eb',
  },
  dropZoneContent: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    gap: '10px',
  },
  dropZoneIcon: {
    fontSize: '2.25rem',
  },
  dropZoneTitle: {
    fontSize: '1rem',
    fontWeight: 700,
    color: '#0f172a',
  },
  dropZoneHint: {
    fontSize: '0.8125rem',
    color: '#64748b',
  },
  captureBtnRow: {
    display: 'flex',
    gap: '10px',
    flexWrap: 'wrap',
    justifyContent: 'center',
    marginTop: '6px',
  },
  cameraBtn: {
    padding: '10px 18px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    fontSize: '0.875rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  uploadBtn: {
    padding: '10px 18px',
    borderRadius: '8px',
    border: '1px solid #2563eb',
    backgroundColor: '#eff6ff',
    color: '#1d4ed8',
    fontSize: '0.875rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  secondaryBtn: {
    padding: '10px 16px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    color: '#334155',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  pasteBox: {
    marginTop: '16px',
    paddingTop: '16px',
    borderTop: '1px solid #e2e8f0',
  },
  pasteTextarea: {
    width: '100%',
    padding: '10px 12px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    fontFamily: 'monospace',
    fontSize: '0.8125rem',
    boxSizing: 'border-box',
  },
  infoBanner: {
    padding: '10px 14px',
    backgroundColor: '#eff6ff',
    border: '1px solid #bfdbfe',
    borderRadius: '8px',
    color: '#1e40af',
    fontSize: '0.85rem',
  },
  warningBanner: {
    padding: '10px 14px',
    backgroundColor: '#fffbeb',
    border: '1px solid #fcd34d',
    borderRadius: '8px',
    color: '#92400e',
    fontSize: '0.85rem',
  },
  errorBanner: {
    padding: '10px 14px',
    backgroundColor: '#fef2f2',
    border: '1px solid #fecaca',
    borderRadius: '8px',
    color: '#b91c1c',
    fontSize: '0.85rem',
  },
  reviewStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  topReviewGrid: {
    display: 'flex',
    gap: '16px',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
  },
  previewCard: {
    flex: '1 1 280px',
    maxWidth: '400px',
    padding: '16px',
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    border: '1px solid #e2e8f0',
  },
  invoiceThumb: {
    width: '100%',
    maxHeight: '460px',
    objectFit: 'contain',
    borderRadius: '8px',
    border: '1px solid #e2e8f0',
    backgroundColor: '#f8fafc',
  },
  pdfStub: {
    padding: '32px 16px',
    textAlign: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: '8px',
    border: '1px dashed #cbd5e1',
  },
  savedWithEventPill: {
    padding: '2px 8px',
    borderRadius: '999px',
    backgroundColor: '#dcfce7',
    color: '#166534',
    fontSize: '0.7rem',
    fontWeight: 700,
  },
  metaColumn: {
    flex: '2 1 460px',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  card: {
    padding: '18px 20px',
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    border: '1px solid #e2e8f0',
  },
  exceptionCard: {
    padding: '18px 20px',
    backgroundColor: '#fffbeb',
    borderRadius: '12px',
    border: '1.5px solid #f59e0b',
  },
  cardHeaderRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
    marginBottom: '12px',
  },
  cardTitle: {
    margin: 0,
    fontSize: '1.05rem',
    fontWeight: 700,
    color: '#0f172a',
  },
  cardSub: {
    margin: '3px 0 0 0',
    fontSize: '0.8125rem',
    color: '#64748b',
  },
  exceptionSub: {
    margin: '0 0 12px 0',
    fontSize: '0.8125rem',
    color: '#92400e',
  },
  matchedBadge: {
    padding: '3px 10px',
    borderRadius: '999px',
    backgroundColor: '#dcfce7',
    color: '#166534',
    fontSize: '0.75rem',
    fontWeight: 700,
  },
  autoCreatePill: {
    padding: '3px 10px',
    borderRadius: '999px',
    backgroundColor: '#eef2ff',
    color: '#3730a3',
    border: '1px solid #c7d2fe',
    fontSize: '0.75rem',
    fontWeight: 700,
  },
  pendingPill: {
    padding: '3px 10px',
    borderRadius: '999px',
    backgroundColor: '#f1f5f9',
    color: '#475569',
    fontSize: '0.75rem',
    fontWeight: 600,
  },
  exceptionFlagBadge: {
    padding: '3px 10px',
    borderRadius: '6px',
    backgroundColor: '#92400e',
    color: '#ffffff',
    fontSize: '0.7rem',
    fontWeight: 800,
    fontFamily: 'monospace',
  },
  partnerModeRow: {
    display: 'flex',
    gap: '6px',
    flexWrap: 'wrap',
    marginBottom: '12px',
  },
  modeChip: {
    padding: '5px 10px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#f8fafc',
    color: '#475569',
    fontSize: '0.75rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  modeChipActive: {
    backgroundColor: '#0f172a',
    color: '#ffffff',
    borderColor: '#0f172a',
  },
  formGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    gap: '10px',
  },
  fieldFull: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  fieldLabel: {
    display: 'block',
    fontSize: '0.75rem',
    fontWeight: 600,
    color: '#334155',
    marginBottom: '4px',
  },
  required: {
    color: '#dc2626',
  },
  input: {
    width: '100%',
    padding: '8px 10px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    fontSize: '0.85rem',
    color: '#0f172a',
    boxSizing: 'border-box',
  },
  textarea: {
    width: '100%',
    padding: '8px 10px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    fontSize: '0.85rem',
    color: '#0f172a',
    resize: 'vertical',
    boxSizing: 'border-box',
  },
  addItemBtn: {
    padding: '7px 14px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    color: '#2563eb',
    fontSize: '0.8125rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  itemsList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  itemRowCard: {
    padding: '14px',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
    backgroundColor: '#f8fafc',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  itemRowTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  lineNumBadge: {
    fontSize: '0.75rem',
    fontWeight: 700,
    color: '#475569',
    backgroundColor: '#e2e8f0',
    padding: '2px 8px',
    borderRadius: '6px',
  },
  categorySelect: {
    padding: '4px 8px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    fontSize: '0.75rem',
    fontWeight: 700,
    color: '#0f172a',
  },
  newItemBadge: {
    padding: '3px 8px',
    borderRadius: '999px',
    backgroundColor: '#eef2ff',
    color: '#3730a3',
    fontSize: '0.72rem',
    fontWeight: 700,
  },
  restockBadge: {
    padding: '3px 8px',
    borderRadius: '999px',
    backgroundColor: '#dcfce7',
    color: '#166534',
    fontSize: '0.72rem',
    fontWeight: 700,
  },
  toggleActionBtn: {
    background: 'none',
    border: 'none',
    color: '#2563eb',
    fontSize: '0.72rem',
    fontWeight: 700,
    cursor: 'pointer',
    textDecoration: 'underline',
    padding: 0,
  },
  removeLineBtn: {
    background: 'none',
    border: 'none',
    color: '#dc2626',
    fontSize: '0.75rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  itemFieldsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
    gap: '10px',
    alignItems: 'end',
  },
  miniAutoBtn: {
    background: 'none',
    border: 'none',
    color: '#2563eb',
    fontSize: '0.7rem',
    fontWeight: 700,
    cursor: 'pointer',
    padding: 0,
  },
  lineTotalDisplay: {
    padding: '8px 10px',
    borderRadius: '6px',
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
    fontWeight: 700,
    fontSize: '0.875rem',
    color: '#0f172a',
    textAlign: 'right',
  },
  putawayRow: {
    display: 'flex',
    gap: '10px',
    flexWrap: 'wrap',
    paddingTop: '8px',
    borderTop: '1px dashed #cbd5e1',
  },
  commitFooter: {
    marginTop: '16px',
    paddingTop: '16px',
    borderTop: '1px solid #e2e8f0',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '14px',
    flexWrap: 'wrap',
  },
  impactPills: {
    display: 'flex',
    gap: '6px',
    flexWrap: 'wrap',
  },
  impactPillNew: {
    padding: '4px 10px',
    borderRadius: '999px',
    backgroundColor: '#eef2ff',
    color: '#3730a3',
    fontSize: '0.75rem',
    fontWeight: 700,
  },
  impactPillRestock: {
    padding: '4px 10px',
    borderRadius: '999px',
    backgroundColor: '#dcfce7',
    color: '#166534',
    fontSize: '0.75rem',
    fontWeight: 700,
  },
  impactPillNeutral: {
    padding: '4px 10px',
    borderRadius: '999px',
    backgroundColor: '#f1f5f9',
    color: '#334155',
    fontSize: '0.75rem',
    fontWeight: 600,
  },
  impactPillWarn: {
    padding: '4px 10px',
    borderRadius: '999px',
    backgroundColor: '#fef3c7',
    color: '#92400e',
    fontSize: '0.75rem',
    fontWeight: 700,
  },
  totalAndSubmit: {
    display: 'flex',
    alignItems: 'center',
    gap: '16px',
    flexWrap: 'wrap',
  },
  grandTotalWrap: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
  },
  grandTotalValue: {
    fontSize: '1.2rem',
    color: '#059669',
  },
  commitBtn: {
    padding: '11px 22px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#059669',
    color: '#ffffff',
    fontSize: '0.9rem',
    fontWeight: 700,
    cursor: 'pointer',
    boxShadow: '0 2px 6px rgba(5, 150, 105, 0.25)',
  },
  commitBtnDisabled: {
    opacity: 0.6,
    cursor: 'not-allowed',
  },
};
