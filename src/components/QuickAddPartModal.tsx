'use client';

import React, { useState } from 'react';
import { Part, LotRecord, create as createPart } from '@/lib/dal/parts';
import { Partner } from '@/lib/dal/partners';
import { Location, update as updateLocation } from '@/lib/dal/locations';
import {
  generatePartNumber,
  generateLotNumber,
  extractBinNamesFromLocation,
} from '@/lib/stocking/barcodeUtils';
import {
  findDuplicatePartMatches,
  stripUndefinedDeep,
} from '@/lib/purchaseOrders/poLineItemUtils';

export interface QuickAddPartModalProps {
  tenantId: string;
  onPartCreated: (part: Part) => void;
  onClose: () => void;
  /** Optional: pre-fill the supplier field (e.g. from the PO's supplier) */
  defaultSupplier?: string;
  /** Optional: pre-fill the SKU field */
  initialSku?: string;
  /** Optional: pre-fill the Lot Number field */
  initialLotNumber?: string;
  /** Optional: existing parts list for smart sequential SKU generation */
  existingParts?: Part[];
  /** Optional: known suppliers/partners for autocomplete suggestions */
  partners?: Partner[];
  /** Optional: available locations for immediate putaway assignment */
  locations?: Location[];
  /** Optional: default location ID when creating directly from a bin/location */
  defaultLocationId?: string;
  /** Optional: default bin name when creating directly from a bin */
  defaultBinName?: string;
}

interface FormState {
  sku: string;
  lotNumber: string;
  expirationDate: string;
  description: string;
  supplier: string;
  type: string;
  quantity: string;
  parLevel: string;
  value: string;
  locationId: string;
  binName: string;
}

const initialForm: FormState = {
  sku: '',
  lotNumber: '',
  expirationDate: '',
  description: '',
  supplier: '',
  type: '',
  quantity: '1',
  parLevel: '5',
  value: '0',
  locationId: '',
  binName: '',
};

export default function QuickAddPartModal({
  tenantId,
  onPartCreated,
  onClose,
  defaultSupplier = '',
  initialSku = '',
  initialLotNumber = '',
  existingParts = [],
  partners = [],
  locations = [],
  defaultLocationId = '',
  defaultBinName = '',
}: QuickAddPartModalProps) {
  const [form, setForm] = useState<FormState>(() => {
    const startSku =
      initialSku && !initialSku.toUpperCase().startsWith('LOT')
        ? initialSku
        : generatePartNumber('PRT', existingParts);
    const startLot =
      initialLotNumber ||
      (initialSku && initialSku.toUpperCase().startsWith('LOT')
        ? initialSku
        : generateLotNumber(startSku));

    return {
      ...initialForm,
      sku: startSku,
      lotNumber: startLot,
      supplier: defaultSupplier,
      locationId: defaultLocationId || (locations[0]?.id ?? ''),
      binName: defaultBinName,
    };
  });

  const [isCustomBin, setIsCustomBin] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const selectedLocation = locations.find(l => l.id === form.locationId);
  const availableBins = selectedLocation ? extractBinNamesFromLocation(selectedLocation) : [];

  const duplicateMatches = findDuplicatePartMatches(
    existingParts,
    form.sku,
    form.supplier
  );
  const otherSuppliersForSku = Array.from(
    new Set(
      duplicateMatches.sameSkuDifferentSupplier
        .map(p => (p.supplier || 'Unspecified supplier').trim())
        .filter(Boolean)
    )
  );

  function handleChange(field: keyof FormState, value: string) {
    setForm(prev => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors(prev => ({ ...prev, [field]: undefined }));
    }
  }

  function handleAutoGenerateSku() {
    const nextSku = generatePartNumber(form.type || 'PRT', existingParts);
    handleChange('sku', nextSku);
    if (!form.lotNumber) {
      handleChange('lotNumber', generateLotNumber(nextSku));
    }
  }

  function handleAutoGenerateLot() {
    const nextLot = generateLotNumber(form.sku || form.type || 'PRT');
    handleChange('lotNumber', nextLot);
  }

  function validate(): boolean {
    const newErrors: Partial<Record<keyof FormState, string>> = {};

    if (!form.sku.trim()) {
      newErrors.sku = 'Part Number (SKU) is required';
    }
    if (!form.description.trim()) {
      newErrors.description = 'Description is required';
    }

    const qty = Number(form.quantity);
    if (isNaN(qty) || qty < 0) {
      newErrors.quantity = 'Quantity must be a non-negative number';
    }

    const par = Number(form.parLevel);
    if (isNaN(par) || par < 0) {
      newErrors.parLevel = 'Par level must be a non-negative number';
    }

    const val = Number(form.value);
    if (isNaN(val) || val < 0) {
      newErrors.value = 'Value must be a non-negative number';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }

  async function handleSave() {
    if (!validate()) return;

    setSaving(true);
    setSaveError(null);

    try {
      const cleanSku = form.sku.trim();
      const cleanLot = form.lotNumber.trim();
      const cleanLocId = form.locationId.trim() || undefined;
      const cleanBin = form.binName.trim() || undefined;
      const numQty = Number(form.quantity);

      // Register custom bin on location if needed
      if (isCustomBin && selectedLocation && cleanBin) {
        const existingBins = extractBinNamesFromLocation(selectedLocation);
        if (!existingBins.some(b => b.toLowerCase() === cleanBin.toLowerCase())) {
          await updateLocation(tenantId, selectedLocation.id, {
            bins: [...(selectedLocation.bins || []), cleanBin],
          });
        }
      }

      const initialLots: LotRecord[] = cleanLot
        ? [
            stripUndefinedDeep({
              lotNumber: cleanLot,
              quantity: numQty,
              locationId: cleanLocId,
              binName: cleanBin,
              receivedDate: new Date().toISOString().slice(0, 10),
              expirationDate: form.expirationDate || undefined,
              supplier: form.supplier.trim() || undefined,
            }),
          ]
        : [];

      const partData: Omit<Part, 'id' | 'tenantId'> = stripUndefinedDeep({
        sku: cleanSku,
        lotNumber: cleanLot || undefined,
        expirationDate: form.expirationDate || undefined,
        lots: initialLots,
        description: form.description.trim(),
        supplier: form.supplier.trim() || undefined,
        type: form.type.trim() || undefined,
        quantity: numQty,
        parLevel: Number(form.parLevel),
        value: Number(form.value),
        locationId: cleanLocId,
        binName: cleanBin,
      });

      const newId = await createPart(tenantId, partData);

      const newPart: Part = {
        id: newId,
        tenantId,
        ...partData,
      };

      onPartCreated(newPart);
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to create part. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  function handleOverlayClick(e: React.MouseEvent) {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }

  return (
    <div style={styles.overlay} onClick={handleOverlayClick}>
      <div style={styles.modal}>
        <div style={styles.header}>
          <div>
            <h3 style={styles.title}>📦 Create Part & Batch / Lot Number</h3>
            <p style={styles.subtitle}>
              Auto-generate standardized Part # (SKU), Lot #, and optionally assign a warehouse bin
            </p>
          </div>
          <button
            style={styles.closeBtn}
            onClick={onClose}
            aria-label="Close"
            disabled={saving}
          >
            ✕
          </button>
        </div>

        {saveError && (
          <div style={styles.errorBanner}>
            {saveError}
          </div>
        )}

        <div style={styles.form}>
          {/* Category/Type & Part Number Row */}
          <div style={styles.row}>
            <div style={styles.fieldHalf}>
              <div style={styles.labelRow}>
                <label style={styles.label}>
                  Part Number (SKU) <span style={styles.required}>*</span>
                </label>
                <button
                  type="button"
                  onClick={handleAutoGenerateSku}
                  style={styles.autoGenBtn}
                  disabled={saving}
                  title="Generate sequential Part Number based on Category/Type"
                >
                  ⚡ Auto-Gen Part #
                </button>
              </div>
              <input
                style={{
                  ...styles.input,
                  fontWeight: 700,
                  ...(errors.sku ? styles.inputError : {}),
                }}
                type="text"
                value={form.sku}
                onChange={e => handleChange('sku', e.target.value)}
                placeholder="e.g. PRT-1001"
                disabled={saving}
              />
              {errors.sku && <span style={styles.fieldError}>{errors.sku}</span>}
            </div>

            <div style={styles.fieldHalf}>
              <label style={styles.label}>Category / Prefix Type</label>
              <input
                style={styles.input}
                type="text"
                value={form.type}
                onChange={e => {
                  const newType = e.target.value;
                  handleChange('type', newType);
                }}
                placeholder="e.g. ELEC, FAST, HYD, MOT"
                disabled={saving}
              />
            </div>
          </div>

          {/* Lot Number & Expiration Date Row */}
          <div style={styles.lotSectionBox}>
            <div style={styles.row}>
              <div style={{ flex: 2, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <div style={styles.labelRow}>
                  <label style={styles.label}>Batch / Lot Number</label>
                  <button
                    type="button"
                    onClick={handleAutoGenerateLot}
                    style={styles.autoGenBtn}
                    disabled={saving}
                  >
                    ⚡ Auto-Gen Lot #
                  </button>
                </div>
                <input
                  style={{ ...styles.input, fontFamily: 'monospace', fontWeight: 600 }}
                  type="text"
                  value={form.lotNumber}
                  onChange={e => handleChange('lotNumber', e.target.value)}
                  placeholder="e.g. LOT-20261020-PRT1-X8A"
                  disabled={saving}
                />
              </div>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label style={styles.label}>Exp / Retest Date</label>
                <input
                  style={styles.input}
                  type="date"
                  value={form.expirationDate}
                  onChange={e => handleChange('expirationDate', e.target.value)}
                  disabled={saving}
                />
              </div>
            </div>
          </div>

          {/* Description */}
          <div style={styles.fieldFull}>
            <label style={styles.label}>
              Part Description <span style={styles.required}>*</span>
            </label>
            <input
              style={{
                ...styles.input,
                ...(errors.description ? styles.inputError : {}),
              }}
              type="text"
              value={form.description}
              onChange={e => handleChange('description', e.target.value)}
              placeholder="Enter clear material or component description..."
              disabled={saving}
              autoFocus
            />
            {errors.description && (
              <span style={styles.fieldError}>{errors.description}</span>
            )}
          </div>

          {/* Supplier & Immediate Bin Putaway Assignment */}
          <div style={styles.row}>
            <div style={styles.fieldHalf}>
              <label style={styles.label}>Supplier / Manufacturer</label>
              <input
                style={styles.input}
                type="text"
                list="quick-add-part-suppliers"
                value={form.supplier}
                onChange={e => handleChange('supplier', e.target.value)}
                placeholder="Supplier name"
                disabled={saving}
              />
              <datalist id="quick-add-part-suppliers">
                {Array.from(
                  new Set([
                    ...partners.map(p => (p.name || '').trim()).filter(Boolean),
                    ...existingParts.map(p => (p.supplier || '').trim()).filter(Boolean),
                  ])
                ).map(name => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>

            {locations.length > 0 && (
              <div style={styles.fieldHalf}>
                <label style={styles.label}>Initial Storage Location</label>
                <select
                  style={styles.input}
                  value={form.locationId}
                  onChange={e => {
                    handleChange('locationId', e.target.value);
                    handleChange('binName', '');
                  }}
                  disabled={saving}
                >
                  <option value="">-- Unassigned (Putaway Later) --</option>
                  {locations.map(loc => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name || loc.id}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {duplicateMatches.sameSkuDifferentSupplier.length > 0 && (
            <div style={styles.infoBanner}>
              ℹ️ Part number <strong>{form.sku.trim()}</strong> also exists from{' '}
              <strong>{otherSuppliersForSku.join(', ')}</strong>. Saving will create a separate
              entry for {form.supplier.trim() || 'this supplier'}.
            </div>
          )}

          {duplicateMatches.sameSkuAndSupplier.length > 0 && (
            <div style={styles.warnBanner}>
              ⚠️ A part with SKU <strong>{form.sku.trim()}</strong> and{' '}
              {form.supplier.trim()
                ? `supplier "${form.supplier.trim()}"`
                : 'no supplier'}{' '}
              already exists in the catalog.
            </div>
          )}

          {/* Bin Assignment if location selected */}
          {locations.length > 0 && form.locationId && (
            <div style={styles.fieldFull}>
              <div style={styles.labelRow}>
                <label style={styles.label}>Assign to Shelf / Bin</label>
                <button
                  type="button"
                  onClick={() => setIsCustomBin(!isCustomBin)}
                  style={styles.autoGenBtn}
                >
                  {isCustomBin ? 'Select Existing Bin' : '＋ Create New Bin'}
                </button>
              </div>
              {isCustomBin ? (
                <input
                  style={styles.input}
                  type="text"
                  value={form.binName}
                  onChange={e => handleChange('binName', e.target.value)}
                  placeholder="e.g. A-105"
                  disabled={saving}
                />
              ) : (
                <select
                  style={styles.input}
                  value={form.binName}
                  onChange={e => handleChange('binName', e.target.value)}
                  disabled={saving}
                >
                  <option value="">-- Select Bin in {selectedLocation?.name || 'Location'} --</option>
                  {availableBins.map((b, i) => (
                    <option key={i} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {/* Quantities & Value */}
          <div style={styles.row}>
            <div style={styles.fieldThird}>
              <label style={styles.label}>Initial Quantity</label>
              <input
                style={{
                  ...styles.input,
                  ...(errors.quantity ? styles.inputError : {}),
                }}
                type="number"
                min="0"
                value={form.quantity}
                onChange={e => handleChange('quantity', e.target.value)}
                disabled={saving}
              />
              {errors.quantity && (
                <span style={styles.fieldError}>{errors.quantity}</span>
              )}
            </div>
            <div style={styles.fieldThird}>
              <label style={styles.label}>Par Level (Min)</label>
              <input
                style={{
                  ...styles.input,
                  ...(errors.parLevel ? styles.inputError : {}),
                }}
                type="number"
                min="0"
                value={form.parLevel}
                onChange={e => handleChange('parLevel', e.target.value)}
                disabled={saving}
              />
              {errors.parLevel && (
                <span style={styles.fieldError}>{errors.parLevel}</span>
              )}
            </div>
            <div style={styles.fieldThird}>
              <label style={styles.label}>Unit Value ($)</label>
              <input
                style={{
                  ...styles.input,
                  ...(errors.value ? styles.inputError : {}),
                }}
                type="number"
                min="0"
                step="0.01"
                value={form.value}
                onChange={e => handleChange('value', e.target.value)}
                disabled={saving}
              />
              {errors.value && (
                <span style={styles.fieldError}>{errors.value}</span>
              )}
            </div>
          </div>
        </div>

        <div style={styles.footer}>
          <button
            style={styles.cancelBtn}
            onClick={onClose}
            disabled={saving}
            type="button"
          >
            Cancel
          </button>
          <button
            style={{
              ...styles.saveBtn,
              ...(saving ? styles.saveBtnDisabled : {}),
            }}
            onClick={handleSave}
            disabled={saving}
            type="button"
          >
            {saving ? 'Creating Part & Lot...' : '✓ Save Part & Lot'}
          </button>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    backdropFilter: 'blur(2px)',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    zIndex: 1000,
    overflowY: 'auto',
    padding: 'calc(16px + env(safe-area-inset-top, 0px)) 12px calc(24px + env(safe-area-inset-bottom, 0px)) 12px',
  },
  modal: {
    backgroundColor: '#ffffff',
    borderRadius: '14px',
    boxShadow: '0 20px 60px rgba(0, 0, 0, 0.3)',
    width: '100%',
    maxWidth: '620px',
    margin: 'auto 0',
    maxHeight: 'calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    padding: '20px 24px 14px',
    borderBottom: '1px solid #e5e7eb',
  },
  title: {
    margin: 0,
    fontSize: '1.2rem',
    fontWeight: 700,
    color: '#0f172a',
  },
  subtitle: {
    margin: '4px 0 0 0',
    fontSize: '0.8125rem',
    color: '#64748b',
  },
  closeBtn: {
    background: 'none',
    border: 'none',
    fontSize: '1.25rem',
    cursor: 'pointer',
    color: '#6b7280',
    padding: '4px 8px',
    borderRadius: '4px',
    lineHeight: 1,
  },
  errorBanner: {
    margin: '12px 24px 0',
    padding: '10px 14px',
    backgroundColor: '#fef2f2',
    border: '1px solid #fecaca',
    borderRadius: '8px',
    color: '#dc2626',
    fontSize: '0.875rem',
  },
  infoBanner: {
    padding: '8px 12px',
    backgroundColor: '#eff6ff',
    border: '1px solid #bfdbfe',
    borderRadius: '8px',
    color: '#1e40af',
    fontSize: '0.8125rem',
  },
  warnBanner: {
    padding: '8px 12px',
    backgroundColor: '#fffbeb',
    border: '1px solid #fde68a',
    borderRadius: '8px',
    color: '#92400e',
    fontSize: '0.8125rem',
  },
  form: {
    padding: '18px 24px',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  lotSectionBox: {
    backgroundColor: '#f8fafc',
    border: '1px solid #e2e8f0',
    borderRadius: '10px',
    padding: '12px',
  },
  row: {
    display: 'flex',
    gap: '12px',
    flexWrap: 'wrap',
  },
  fieldHalf: {
    flex: '1 1 220px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  fieldThird: {
    flex: '1 1 140px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  fieldFull: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  labelRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  label: {
    fontSize: '0.8125rem',
    fontWeight: 600,
    color: '#334155',
  },
  autoGenBtn: {
    background: 'none',
    border: 'none',
    color: '#2563eb',
    fontSize: '0.75rem',
    fontWeight: 700,
    cursor: 'pointer',
    padding: 0,
  },
  required: {
    color: '#ef4444',
  },
  input: {
    padding: '8px 12px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    fontSize: '0.875rem',
    color: '#0f1727',
    backgroundColor: '#ffffff',
    outline: 'none',
    transition: 'border-color 0.15s',
    width: '100%',
    boxSizing: 'border-box' as const,
  },
  inputError: {
    borderColor: '#ef4444',
  },
  fieldError: {
    fontSize: '0.75rem',
    color: '#ef4444',
    marginTop: '2px',
  },
  footer: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: '10px',
    padding: '14px 24px 20px',
    borderTop: '1px solid #e5e7eb',
  },
  cancelBtn: {
    padding: '9px 18px',
    borderRadius: '8px',
    border: '1px solid #d1d5db',
    backgroundColor: '#ffffff',
    color: '#374151',
    fontSize: '0.875rem',
    fontWeight: 500,
    cursor: 'pointer',
  },
  saveBtn: {
    padding: '9px 20px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  saveBtnDisabled: {
    opacity: 0.6,
    cursor: 'not-allowed',
  },
};
