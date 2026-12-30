'use client';

import React, { useState, useMemo, useEffect, useTransition } from 'react';
import { PurchaseOrder } from '@/lib/dal/purchaseOrders';
import { Part } from '@/lib/dal/parts';
import { Partner, create as createPartner } from '@/lib/dal/partners';
import { Location } from '@/lib/dal/locations';
import { useFirestoreCollection } from '@/hooks/useFirestoreCollection';
import { InventoryReceiptEvent } from '@/types/invoiceIngestion';
import PurchaseOrderForm from '@/components/PurchaseOrderForm';
import InvoiceIngestionPanel from './InvoiceIngestionPanel';

export type HubTab = 'purchase_orders' | 'invoice_intake' | 'non_po_log' | 'suppliers';

export interface PurchaseOrdersHubProps {
  tenantId: string;
  currentUserEmail?: string;
  initialTab?: HubTab;
  initialEventId?: string | null;
}

function formatEventDate(val: any): string {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function PurchaseOrdersHub({
  tenantId,
  currentUserEmail,
  initialTab = 'purchase_orders',
  initialEventId = null,
}: PurchaseOrdersHubProps) {
  const [activeTab, setActiveTab] = useState<HubTab>(initialTab);
  const [, startTabTransition] = useTransition();

  const switchTab = (nextTab: HubTab) => {
    startTabTransition(() => {
      setActiveTab(nextTab);
    });
  };

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // PO Form state
  const [showPOForm, setShowPOForm] = useState(false);
  const [editingPO, setEditingPO] = useState<PurchaseOrder | null>(null);
  const [prefillSupplier, setPrefillSupplier] = useState<string>('');
  const [lastSavedPOId, setLastSavedPOId] = useState<string | null>(null);

  // Non-PO Event Log search & modal state
  const [logSearch, setLogSearch] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<InventoryReceiptEvent | null>(null);

  // Suppliers Directory search & quick add state
  const [partnerSearch, setPartnerSearch] = useState('');
  const [showAddPartner, setShowAddPartner] = useState(false);
  const [newPartnerName, setNewPartnerName] = useState('');
  const [newPartnerType, setNewPartnerType] = useState('supplier');
  const [newPartnerEmail, setNewPartnerEmail] = useState('');
  const [newPartnerPhone, setNewPartnerPhone] = useState('');
  const [savingPartner, setSavingPartner] = useState(false);

  // Real-time Firestore subscriptions
  const { data: purchaseOrders } = useFirestoreCollection<PurchaseOrder>({
    collectionName: 'purchaseOrders',
    tenantId,
  });

  const { data: parts } = useFirestoreCollection<Part>({
    collectionName: 'parts',
    tenantId,
  });

  const { data: partners } = useFirestoreCollection<Partner>({
    collectionName: 'partners',
    tenantId,
  });

  const { data: locations } = useFirestoreCollection<Location>({
    collectionName: 'locations',
    tenantId,
  });

  const { data: rawEvents } = useFirestoreCollection<InventoryReceiptEvent>({
    collectionName: 'inventory_events',
    tenantId,
  });

  // Filter & sort Non-PO invoice receipt events newest first
  const nonPOEvents = useMemo(() => {
    return rawEvents
      .filter(
        ev => ev.eventType === 'UNPLANNED_INVOICE_RECEIPT' || (ev.withoutPO && ev.outOfNorm && Array.isArray(ev.items))
      )
      .sort((a, b) =>
        String(b.timestamp || b.createdAt || '').localeCompare(
          String(a.timestamp || a.createdAt || '')
        )
      );
  }, [rawEvents]);

  useEffect(() => {
    if (initialEventId && nonPOEvents.length > 0) {
      const match = nonPOEvents.find(ev => ev.id === initialEventId);
      if (match) {
        setSelectedEvent(match);
      }
    }
  }, [initialEventId, nonPOEvents]);

  const filteredNonPOEvents = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (!q) return nonPOEvents;
    return nonPOEvents.filter(ev => {
      const itemsText = Array.isArray(ev.items)
        ? ev.items.map(i => `${i.sku} ${i.description} ${i.itemCategory}`).join(' ')
        : '';
      const haystack = [
        ev.invoiceNumber,
        ev.supplierName,
        ev.orderedBy,
        ev.receivedBy,
        ev.exceptionReasonLabel,
        ev.notes,
        itemsText,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [nonPOEvents, logSearch]);

  const filteredPartners = useMemo(() => {
    const q = partnerSearch.trim().toLowerCase();
    const sorted = [...partners].sort((a, b) =>
      (a.name || '').localeCompare(b.name || '')
    );
    if (!q) return sorted;
    return sorted.filter(p =>
      `${p.name || ''} ${p.type || ''} ${p.email || ''} ${p.phone || ''} ${p.address || ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [partners, partnerSearch]);

  // Pre-index part and PO counts by supplier in O(parts + POs) instead of O(partners * (parts + POs))
  const { partsBySupplierId, partsBySupplierName, poCountBySupplierName } = useMemo(() => {
    const byId = new Map<string, Set<string>>();
    const byName = new Map<string, Set<string>>();
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.supplierId) {
        let set = byId.get(p.supplierId);
        if (!set) {
          set = new Set();
          byId.set(p.supplierId, set);
        }
        set.add(p.id);
      }
      if (p.supplier) {
        const key = p.supplier.trim().toLowerCase();
        if (key) {
          let set = byName.get(key);
          if (!set) {
            set = new Set();
            byName.set(key, set);
          }
          set.add(p.id);
        }
      }
    }

    const poByName = new Map<string, number>();
    for (let i = 0; i < purchaseOrders.length; i++) {
      const sup = purchaseOrders[i].supplier?.trim().toLowerCase();
      if (sup) {
        poByName.set(sup, (poByName.get(sup) || 0) + 1);
      }
    }

    return {
      partsBySupplierId: byId,
      partsBySupplierName: byName,
      poCountBySupplierName: poByName,
    };
  }, [parts, purchaseOrders]);

  const openNewPO = (supplierName = '') => {
    setEditingPO(null);
    setPrefillSupplier(supplierName);
    setShowPOForm(true);
    setActiveTab('purchase_orders');
  };

  const openEditPO = (po: PurchaseOrder) => {
    setEditingPO(po);
    setPrefillSupplier('');
    setShowPOForm(true);
    setActiveTab('purchase_orders');
  };

  const handlePOSaved = (poId: string) => {
    setLastSavedPOId(poId);
    setShowPOForm(false);
    setEditingPO(null);
    setPrefillSupplier('');
  };

  const handleJumpToEvent = (eventId: string) => {
    setActiveTab('non_po_log');
    const found = nonPOEvents.find(e => e.id === eventId);
    if (found) {
      setSelectedEvent(found);
    }
  };

  const handleCreatePartner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPartnerName.trim()) return;
    try {
      setSavingPartner(true);
      await createPartner(tenantId, {
        name: newPartnerName.trim(),
        type: newPartnerType,
        status: 'active',
        email: newPartnerEmail.trim() || undefined,
        phone: newPartnerPhone.trim() || undefined,
      });
      setNewPartnerName('');
      setNewPartnerEmail('');
      setNewPartnerPhone('');
      setShowAddPartner(false);
    } catch (err) {
      console.error('Failed to create partner:', err);
    } finally {
      setSavingPartner(false);
    }
  };

  return (
    <div style={styles.container}>
      {/* Hub Header */}
      <div style={styles.hubHeader}>
        <div>
          <h2 style={styles.hubTitle}>📦 Purchase Orders, Non-PO Invoice Intake & Suppliers</h2>
          <p style={styles.hubSubtitle}>
            Manage planned Purchase Orders, ingest out-of-norm supplier invoices without a PO,
            review exception receipts, and manage all supplier partners.
          </p>
        </div>

        <div style={styles.topActionRow}>
          <button
            type="button"
            style={styles.ingestHeroBtn}
            onClick={() => {
              setShowPOForm(false);
              setActiveTab('invoice_intake');
            }}
          >
            📸 Open Non-PO Invoice
          </button>
          <button type="button" style={styles.primaryBtn} onClick={() => openNewPO()}>
            ＋ New Purchase Order
          </button>
        </div>
      </div>

      {/* Sub-Navigation Bar */}
      <div style={styles.subTabsBar}>
        <div style={styles.subTabs}>
          <button
            type="button"
            style={{
              ...styles.tabBtn,
              ...(activeTab === 'purchase_orders' ? styles.tabBtnActive : {}),
            }}
            onClick={() => switchTab('purchase_orders')}
          >
            📄 Purchase Orders ({purchaseOrders.length})
          </button>
          <button
            type="button"
            style={{
              ...styles.tabBtn,
              ...(activeTab === 'invoice_intake' ? styles.tabBtnActive : {}),
            }}
            onClick={() => switchTab('invoice_intake')}
          >
            📸 Open Non-PO Invoice
          </button>
          <button
            type="button"
            style={{
              ...styles.tabBtn,
              ...(activeTab === 'non_po_log' ? styles.tabBtnActive : {}),
            }}
            onClick={() => switchTab('non_po_log')}
          >
            ⚠️ Non-PO Event Log ({nonPOEvents.length})
          </button>
          <button
            type="button"
            style={{
              ...styles.tabBtn,
              ...(activeTab === 'suppliers' ? styles.tabBtnActive : {}),
            }}
            onClick={() => switchTab('suppliers')}
          >
            🏢 Suppliers &amp; Partners ({partners.length})
          </button>
        </div>
      </div>

      {/* TAB 1: PURCHASE ORDERS */}
      {activeTab === 'purchase_orders' && (
        <div>
          {showPOForm ? (
            <PurchaseOrderForm
              key={editingPO?.id || `new-${prefillSupplier}`}
              tenantId={tenantId}
              existingPO={editingPO}
              initialSupplier={prefillSupplier}
              initialParts={parts}
              initialPartners={partners}
              onSaved={handlePOSaved}
              onCancel={() => {
                setShowPOForm(false);
                setEditingPO(null);
                setPrefillSupplier('');
              }}
            />
          ) : (
            <div style={styles.sectionCard}>
              {lastSavedPOId && (
                <div style={styles.successBanner}>
                  ✓ Purchase Order saved successfully (ID: <code>{lastSavedPOId}</code>)
                </div>
              )}

              <div style={styles.sectionHeader}>
                <h3 style={styles.sectionTitle}>Active &amp; Historical Purchase Orders</h3>
                <span style={styles.countMeta}>{purchaseOrders.length} total PO(s)</span>
              </div>

              {purchaseOrders.length === 0 ? (
                <div style={styles.emptyState}>
                  <p style={{ margin: '0 0 12px 0', color: '#64748b' }}>
                    No Purchase Orders created yet. Create a standard PO or ingest an invoice for
                    an unplanned (No-PO) receipt.
                  </p>
                  <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
                    <button type="button" style={styles.primaryBtn} onClick={() => openNewPO()}>
                      ＋ Create First Purchase Order
                    </button>
                    <button
                      type="button"
                      style={styles.ingestHeroBtn}
                      onClick={() => setActiveTab('invoice_intake')}
                    >
                      📸 Receive Without PO (Invoice)
                    </button>
                  </div>
                </div>
              ) : (
                <div style={styles.poGrid}>
                  {purchaseOrders.map(po => {
                    const lineCount = Array.isArray(po.items) ? po.items.length : 0;
                    return (
                      <div key={po.id} style={styles.poCard}>
                        <div style={styles.poCardTop}>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <strong style={{ color: '#0f172a', fontSize: '0.95rem' }}>
                                {po.supplier || 'Multi-Supplier / Unspecified'}
                              </strong>
                              <span style={styles.statusPill}>{(po.status || 'draft').toUpperCase()}</span>
                            </div>
                            <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '2px' }}>
                              PO ID: <code>{po.id}</code>
                              {po.expectedDeliveryDate &&
                                ` • Expected: ${String(po.expectedDeliveryDate).slice(0, 10)}`}
                            </div>
                          </div>
                          <button
                            type="button"
                            style={styles.editBtn}
                            onClick={() => openEditPO(po)}
                          >
                            Edit PO →
                          </button>
                        </div>
                        <div style={styles.poCardBottom}>
                          <span style={{ fontSize: '0.8125rem', color: '#475569' }}>
                            {lineCount} line item{lineCount === 1 ? '' : 's'}
                          </span>
                          <strong style={{ color: '#059669', fontSize: '0.95rem' }}>
                            ${Number(po.value || 0).toFixed(2)}
                          </strong>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: INGEST INVOICE (NO PO) */}
      {activeTab === 'invoice_intake' && (
        <InvoiceIngestionPanel
          tenantId={tenantId}
          partners={partners}
          parts={parts}
          locations={locations}
          currentUserEmail={currentUserEmail}
          onViewEventLog={handleJumpToEvent}
        />
      )}

      {/* TAB 3: NON-PO EXCEPTION EVENT LOG */}
      {activeTab === 'non_po_log' && (
        <div style={styles.sectionCard}>
          <div style={styles.sectionHeader}>
            <div>
              <h3 style={styles.sectionTitle}>⚠️ Non-PO / Out-of-Norm Invoice Receipts Log</h3>
              <p style={styles.sectionSub}>
                Permanent audit trail of supplies, parts, materials, and services received via
                invoice outside the normal Purchase Order workflow.
              </p>
            </div>
            <button
              type="button"
              style={styles.ingestHeroBtn}
              onClick={() => setActiveTab('invoice_intake')}
            >
              📸 New Non-PO Receipt
            </button>
          </div>

          <div style={{ marginBottom: '14px' }}>
            <input
              type="text"
              value={logSearch}
              onChange={e => setLogSearch(e.target.value)}
              placeholder="Search by invoice #, supplier, SKU, item, staff member, or reason..."
              style={styles.searchInput}
            />
          </div>

          {filteredNonPOEvents.length === 0 ? (
            <div style={styles.emptyState}>
              <p style={{ margin: '0 0 10px 0', color: '#64748b' }}>
                {nonPOEvents.length === 0
                  ? 'No non-PO invoice receipts logged yet.'
                  : 'No logged non-PO receipts match your search.'}
              </p>
              {nonPOEvents.length === 0 && (
                <button
                  type="button"
                  style={styles.ingestHeroBtn}
                  onClick={() => setActiveTab('invoice_intake')}
                >
                  📸 Ingest Your First Non-PO Invoice
                </button>
              )}
            </div>
          ) : (
            <div style={styles.eventList}>
              {filteredNonPOEvents.map(ev => {
                const itemCount = Array.isArray(ev.items) ? ev.items.length : 0;
                return (
                  <div
                    key={ev.id}
                    style={styles.eventCard}
                    onClick={() => setSelectedEvent(ev)}
                  >
                    <div style={styles.eventCardTop}>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={styles.outOfNormPill}>⚠️ OUTSIDE NORM • NO PO</span>
                        <strong style={{ fontSize: '0.95rem', color: '#0f172a' }}>
                          {ev.supplierName || 'Unknown Supplier'}
                        </strong>
                        <span style={styles.invoiceNumPill}>
                          Inv #{ev.invoiceNumber || ev.id.slice(0, 8)}
                        </span>
                        {ev.supplierWasAutoCreated && (
                          <span style={styles.autoCreatedTag}>✨ Supplier Auto-Created</span>
                        )}
                        {ev.invoiceImageDataUrl && (
                          <span style={styles.photoTag}>🖼️ Photo Archived</span>
                        )}
                      </div>
                      <strong style={{ color: '#059669', fontSize: '1rem' }}>
                        ${Number(ev.invoiceTotal || 0).toFixed(2)} {ev.currency || 'USD'}
                      </strong>
                    </div>

                    <div style={styles.eventCardMeta}>
                      <span>
                        <strong>Reason:</strong> {ev.exceptionReasonLabel || ev.exceptionReason || 'No PO'}
                      </span>
                      <span>
                        <strong>Ordered by:</strong> {ev.orderedBy || '—'}
                      </span>
                      <span>
                        <strong>Received by:</strong> {ev.receivedBy || '—'}
                      </span>
                      <span>
                        <strong>Invoice Date:</strong> {ev.invoiceDate || '—'}
                      </span>
                      <span>
                        <strong>Items:</strong> {itemCount}
                      </span>
                    </div>

                    {ev.notes && <div style={styles.eventNotes}>{ev.notes}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: SUPPLIERS & PARTNERS DIRECTORY */}
      {activeTab === 'suppliers' && (
        <div style={styles.sectionCard}>
          <div style={styles.sectionHeader}>
            <div>
              <h3 style={styles.sectionTitle}>🏢 Suppliers &amp; Partners Directory</h3>
              <p style={styles.sectionSub}>
                All suppliers — including those auto-created from non-PO invoices — are managed
                identically here and immediately available in POs, inventory parts, and repairs.
              </p>
            </div>
            <button
              type="button"
              style={styles.primaryBtn}
              onClick={() => setShowAddPartner(!showAddPartner)}
            >
              {showAddPartner ? '✕ Close' : '＋ Add Partner / Supplier'}
            </button>
          </div>

          {showAddPartner && (
            <form onSubmit={handleCreatePartner} style={styles.addPartnerForm}>
              <input
                style={styles.searchInput}
                type="text"
                required
                placeholder="Partner / Supplier Name *"
                value={newPartnerName}
                onChange={e => setNewPartnerName(e.target.value)}
              />
              <select
                style={styles.selectSmall}
                value={newPartnerType}
                onChange={e => setNewPartnerType(e.target.value)}
              >
                <option value="supplier">Supplier</option>
                <option value="vendor">Vendor</option>
                <option value="client">Client</option>
                <option value="contractor">Contractor</option>
              </select>
              <input
                style={styles.searchInput}
                type="email"
                placeholder="Email (optional)"
                value={newPartnerEmail}
                onChange={e => setNewPartnerEmail(e.target.value)}
              />
              <input
                style={styles.searchInput}
                type="text"
                placeholder="Phone (optional)"
                value={newPartnerPhone}
                onChange={e => setNewPartnerPhone(e.target.value)}
              />
              <button type="submit" disabled={savingPartner} style={styles.primaryBtn}>
                {savingPartner ? 'Saving...' : 'Save Partner'}
              </button>
            </form>
          )}

          <div style={{ marginBottom: '14px' }}>
            <input
              type="text"
              value={partnerSearch}
              onChange={e => setPartnerSearch(e.target.value)}
              placeholder="Search suppliers & partners by name, type, email, phone..."
              style={styles.searchInput}
            />
          </div>

          {filteredPartners.length === 0 ? (
            <div style={styles.emptyState}>
              <p style={{ margin: 0, color: '#64748b' }}>
                No partners or suppliers found. Add one manually or ingest a supplier invoice!
              </p>
            </div>
          ) : (
            <div style={styles.partnersGrid}>
              {filteredPartners.map(partner => {
                const nameKey = (partner.name || '').trim().toLowerCase();
                const byIdSet = partsBySupplierId.get(partner.id);
                const byNameSet = nameKey ? partsBySupplierName.get(nameKey) : undefined;
                let suppliedPartsCount = 0;
                if (byIdSet && byNameSet) {
                  const merged = new Set(byIdSet);
                  byNameSet.forEach(id => merged.add(id));
                  suppliedPartsCount = merged.size;
                } else {
                  suppliedPartsCount = (byIdSet?.size || 0) + (byNameSet?.size || 0);
                }
                const poCount = nameKey ? (poCountBySupplierName.get(nameKey) || 0) : 0;

                return (
                  <div key={partner.id} style={styles.partnerCard}>
                    <div style={styles.partnerTop}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <strong style={{ color: '#0f172a', fontSize: '0.95rem' }}>
                            {partner.name || partner.id}
                          </strong>
                          <span style={styles.partnerTypePill}>
                            {(partner.type || 'supplier').toUpperCase()}
                          </span>
                        </div>
                        {partner.createdWithoutPO && (
                          <div style={styles.originTag}>
                            📸 Added via Non-PO Invoice • Active Standard Partner
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        style={styles.editBtn}
                        onClick={() => openNewPO(partner.name || '')}
                      >
                        ＋ New PO
                      </button>
                    </div>

                    <div style={styles.partnerMeta}>
                      {partner.email && <div>✉️ {partner.email}</div>}
                      {partner.phone && <div>📞 {partner.phone}</div>}
                      {partner.address && <div>📍 {partner.address}</div>}
                    </div>

                    <div style={styles.partnerFooter}>
                      <span>
                        <strong>{suppliedPartsCount}</strong> Catalog Item(s)
                      </span>
                      <span>
                        <strong>{poCount}</strong> PO(s)
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Non-PO Event Detail Reference Modal */}
      {selectedEvent && (
        <div style={styles.modalBackdrop} onClick={() => setSelectedEvent(null)}>
          <div style={styles.modalCard} onClick={e => e.stopPropagation()}>
            <div style={styles.modalHeader}>
              <div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '4px' }}>
                  <span style={styles.outOfNormPill}>⚠️ OUTSIDE NORM • NO PO</span>
                  <span style={styles.invoiceNumPill}>
                    Invoice #{selectedEvent.invoiceNumber || 'N/A'}
                  </span>
                </div>
                <h3 style={{ margin: 0, fontSize: '1.2rem', color: '#0f172a' }}>
                  {selectedEvent.supplierName || 'Unknown Supplier'}
                </h3>
                <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '2px' }}>
                  Logged {formatEventDate(selectedEvent.timestamp || selectedEvent.createdAt)} •
                  Event ID: <code>{selectedEvent.id}</code>
                </div>
              </div>
              <button
                type="button"
                style={styles.closeModalBtn}
                onClick={() => setSelectedEvent(null)}
              >
                ✕
              </button>
            </div>

            <div style={styles.modalBody}>
              {/* Exception Details Summary */}
              <div style={styles.modalExceptionBox}>
                <div>
                  <strong>Exception Reason:</strong>{' '}
                  {selectedEvent.exceptionReasonLabel || selectedEvent.exceptionReason || 'No PO'}
                </div>
                <div>
                  <strong>Ordered By:</strong> {selectedEvent.orderedBy || '—'} •{' '}
                  <strong>Received By:</strong> {selectedEvent.receivedBy || '—'}
                </div>
                <div>
                  <strong>Invoice Date:</strong> {selectedEvent.invoiceDate || '—'} •{' '}
                  <strong>Total:</strong> ${Number(selectedEvent.invoiceTotal || 0).toFixed(2)}{' '}
                  {selectedEvent.currency || 'USD'}
                </div>
                <div>
                  <strong>Supplier Status:</strong>{' '}
                  {selectedEvent.supplierWasAutoCreated
                    ? '✨ Auto-created during this intake (now active as standard supplier)'
                    : 'Matched existing partner'}
                </div>
                {selectedEvent.notes && (
                  <div style={{ marginTop: '4px' }}>
                    <strong>Notes:</strong> {selectedEvent.notes}
                  </div>
                )}
              </div>

              {/* Archived Invoice Photo */}
              {selectedEvent.invoiceImageDataUrl && (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <strong style={{ fontSize: '0.85rem', color: '#0f172a' }}>
                      🖼️ Archived Invoice Image
                    </strong>
                    <a
                      href={selectedEvent.invoiceImageDataUrl}
                      download={selectedEvent.invoiceFileName || `invoice-${selectedEvent.invoiceNumber || selectedEvent.id}.jpg`}
                      style={styles.downloadLink}
                    >
                      ⬇ Download Invoice Image
                    </a>
                  </div>
                  <img
                    src={selectedEvent.invoiceImageDataUrl}
                    alt={`Invoice ${selectedEvent.invoiceNumber}`}
                    style={styles.modalInvoiceImg}
                  />
                </div>
              )}

              {/* Received Items Table */}
              <div>
                <strong style={{ display: 'block', fontSize: '0.85rem', color: '#0f172a', marginBottom: '8px' }}>
                  📦 Received Parts, Materials &amp; Services ({selectedEvent.items?.length || 0})
                </strong>
                <div style={styles.modalItemsList}>
                  {(selectedEvent.items || []).map((it, idx) => (
                    <div key={idx} style={styles.modalItemRow}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <strong style={{ color: '#0f172a' }}>{it.sku}</strong>
                          <span style={styles.partnerTypePill}>
                            {(it.itemCategory || 'part').toUpperCase()}
                          </span>
                          <span
                            style={
                              it.partWasAutoCreated ? styles.autoCreatedTag : styles.restockedTag
                            }
                          >
                            {it.partWasAutoCreated ? '✨ Auto-Created' : '↻ Restocked'}
                          </span>
                          {it.lotNumber && (
                            <span style={styles.lotMono}>Lot: {it.lotNumber}</span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.82rem', color: '#475569', marginTop: '2px' }}>
                          {it.description}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 700, color: '#0f172a' }}>
                          ${Number(it.lineTotal || 0).toFixed(2)}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                          {it.quantity} × ${Number(it.unitPrice || 0).toFixed(2)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div style={styles.modalFooter}>
              {selectedEvent.supplierName && (
                <button
                  type="button"
                  style={styles.primaryBtn}
                  onClick={() => {
                    const sup = selectedEvent.supplierName || '';
                    setSelectedEvent(null);
                    openNewPO(sup);
                  }}
                >
                  ＋ Create Standard PO for {selectedEvent.supplierName}
                </button>
              )}
              <button
                type="button"
                style={styles.editBtn}
                onClick={() => setSelectedEvent(null)}
              >
                Close
              </button>
            </div>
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
    alignItems: 'flex-start',
    gap: '16px',
    flexWrap: 'wrap',
  },
  hubTitle: {
    margin: '0 0 4px 0',
    fontSize: '1.35rem',
    fontWeight: 800,
    color: '#0f172a',
  },
  hubSubtitle: {
    margin: 0,
    fontSize: '0.875rem',
    color: '#64748b',
  },
  topActionRow: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  primaryBtn: {
    padding: '9px 18px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    fontSize: '0.875rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  ingestHeroBtn: {
    padding: '9px 18px',
    borderRadius: '8px',
    border: '1.5px solid #f59e0b',
    backgroundColor: '#fffbeb',
    color: '#92400e',
    fontSize: '0.875rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  subTabsBar: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '10px',
  },
  subTabs: {
    display: 'flex',
    gap: '6px',
    backgroundColor: '#e2e8f0',
    padding: '4px',
    borderRadius: '10px',
    flexWrap: 'wrap',
  },
  tabBtn: {
    padding: '8px 14px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: 'transparent',
    color: '#475569',
    fontSize: '0.825rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  tabBtnActive: {
    backgroundColor: '#ffffff',
    color: '#1d4ed8',
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.08)',
  },
  sectionCard: {
    padding: '20px',
    backgroundColor: '#ffffff',
    borderRadius: '12px',
    border: '1px solid #e2e8f0',
  },
  sectionHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '12px',
    flexWrap: 'wrap',
    marginBottom: '14px',
  },
  sectionTitle: {
    margin: 0,
    fontSize: '1.1rem',
    fontWeight: 700,
    color: '#0f172a',
  },
  sectionSub: {
    margin: '3px 0 0 0',
    fontSize: '0.825rem',
    color: '#64748b',
  },
  countMeta: {
    fontSize: '0.8125rem',
    color: '#64748b',
    fontWeight: 600,
  },
  successBanner: {
    marginBottom: '16px',
    padding: '10px 14px',
    backgroundColor: '#f0fdf4',
    border: '1px solid #bbf7d0',
    borderRadius: '8px',
    color: '#15803d',
    fontSize: '0.875rem',
  },
  emptyState: {
    padding: '32px 16px',
    textAlign: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: '10px',
    border: '1px dashed #cbd5e1',
  },
  poGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
    gap: '12px',
  },
  poCard: {
    padding: '14px 16px',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
    backgroundColor: '#f8fafc',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  poCardTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '8px',
  },
  poCardBottom: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: '8px',
    borderTop: '1px solid #e2e8f0',
  },
  statusPill: {
    padding: '2px 8px',
    borderRadius: '999px',
    backgroundColor: '#e0e7ff',
    color: '#3730a3',
    fontSize: '0.68rem',
    fontWeight: 800,
  },
  editBtn: {
    padding: '6px 12px',
    borderRadius: '6px',
    border: '1px solid #cbd5e1',
    backgroundColor: '#ffffff',
    color: '#1e293b',
    fontSize: '0.78rem',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  searchInput: {
    width: '100%',
    padding: '9px 12px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    fontSize: '0.875rem',
    boxSizing: 'border-box',
  },
  selectSmall: {
    padding: '9px 12px',
    borderRadius: '8px',
    border: '1px solid #cbd5e1',
    fontSize: '0.875rem',
    backgroundColor: '#ffffff',
  },
  eventList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  eventCard: {
    padding: '14px 16px',
    borderRadius: '10px',
    border: '1.5px solid #fcd34d',
    backgroundColor: '#fffbeb',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  eventCardTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  eventCardMeta: {
    display: 'flex',
    gap: '14px',
    flexWrap: 'wrap',
    fontSize: '0.8rem',
    color: '#475569',
  },
  eventNotes: {
    fontSize: '0.8rem',
    color: '#78350f',
    fontStyle: 'italic',
  },
  outOfNormPill: {
    padding: '2px 8px',
    borderRadius: '6px',
    backgroundColor: '#92400e',
    color: '#ffffff',
    fontSize: '0.68rem',
    fontWeight: 800,
  },
  invoiceNumPill: {
    padding: '2px 8px',
    borderRadius: '6px',
    backgroundColor: '#ffffff',
    border: '1px solid #cbd5e1',
    color: '#0f172a',
    fontSize: '0.75rem',
    fontWeight: 700,
    fontFamily: 'monospace',
  },
  autoCreatedTag: {
    padding: '2px 8px',
    borderRadius: '999px',
    backgroundColor: '#eef2ff',
    color: '#3730a3',
    fontSize: '0.7rem',
    fontWeight: 700,
  },
  restockedTag: {
    padding: '2px 8px',
    borderRadius: '999px',
    backgroundColor: '#dcfce7',
    color: '#166534',
    fontSize: '0.7rem',
    fontWeight: 700,
  },
  photoTag: {
    padding: '2px 8px',
    borderRadius: '999px',
    backgroundColor: '#e0f2fe',
    color: '#0369a1',
    fontSize: '0.7rem',
    fontWeight: 700,
  },
  addPartnerForm: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
    gap: '8px',
    padding: '12px',
    marginBottom: '14px',
    backgroundColor: '#f8fafc',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
  },
  partnersGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
    gap: '12px',
  },
  partnerCard: {
    padding: '14px 16px',
    borderRadius: '10px',
    border: '1px solid #e2e8f0',
    backgroundColor: '#f8fafc',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  partnerTop: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '8px',
  },
  partnerTypePill: {
    padding: '2px 7px',
    borderRadius: '6px',
    backgroundColor: '#e2e8f0',
    color: '#334155',
    fontSize: '0.68rem',
    fontWeight: 700,
  },
  originTag: {
    marginTop: '4px',
    fontSize: '0.72rem',
    color: '#92400e',
    fontWeight: 600,
  },
  partnerMeta: {
    fontSize: '0.78rem',
    color: '#475569',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  partnerFooter: {
    display: 'flex',
    justifyContent: 'space-between',
    paddingTop: '8px',
    borderTop: '1px solid #e2e8f0',
    fontSize: '0.78rem',
    color: '#334155',
  },
  modalBackdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    zIndex: 2000,
    overflowY: 'auto',
    padding: 'calc(16px + env(safe-area-inset-top, 0px)) 12px calc(24px + env(safe-area-inset-bottom, 0px)) 12px',
  },
  modalCard: {
    backgroundColor: '#ffffff',
    borderRadius: '14px',
    maxWidth: '760px',
    width: '100%',
    margin: 'auto 0',
    maxHeight: 'calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
    overflowY: 'auto',
    boxShadow: '0 20px 50px rgba(0, 0, 0, 0.25)',
    display: 'flex',
    flexDirection: 'column',
  },
  modalHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    padding: '18px 22px',
    borderBottom: '1px solid #e2e8f0',
  },
  closeModalBtn: {
    background: 'none',
    border: 'none',
    fontSize: '1.25rem',
    color: '#64748b',
    cursor: 'pointer',
  },
  modalBody: {
    padding: '18px 22px',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  modalExceptionBox: {
    padding: '12px 14px',
    borderRadius: '10px',
    backgroundColor: '#fffbeb',
    border: '1px solid #fcd34d',
    color: '#78350f',
    fontSize: '0.84rem',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  modalInvoiceImg: {
    width: '100%',
    maxHeight: '360px',
    objectFit: 'contain',
    borderRadius: '8px',
    border: '1px solid #e2e8f0',
    backgroundColor: '#f8fafc',
  },
  downloadLink: {
    fontSize: '0.78rem',
    fontWeight: 700,
    color: '#2563eb',
    textDecoration: 'none',
  },
  modalItemsList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
  },
  modalItemRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 12px',
    borderRadius: '8px',
    backgroundColor: '#f8fafc',
    border: '1px solid #e2e8f0',
  },
  lotMono: {
    fontSize: '0.7rem',
    fontFamily: 'monospace',
    backgroundColor: '#e2e8f0',
    padding: '2px 6px',
    borderRadius: '4px',
    color: '#334155',
  },
  modalFooter: {
    padding: '14px 22px',
    borderTop: '1px solid #e2e8f0',
    display: 'flex',
    justifyContent: 'flex-end',
    gap: '10px',
    flexWrap: 'wrap',
  },
};
