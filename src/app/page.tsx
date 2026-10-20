'use client';

import React, { useState } from 'react';
import SyncStatusIndicator from '@/components/SyncStatusIndicator';
import PurchaseOrderForm from '@/components/PurchaseOrderForm';
import RepairExecutionHub from '@/components/repair/RepairExecutionHub';
import WarehouseStockingHub from '@/components/stocking/WarehouseStockingHub';
import AuthModal, { useAuthSession } from '@/components/AuthModal';
import { APP_VERSION } from '@/version';

const DEFAULT_TENANT_ID = process.env.NEXT_PUBLIC_TENANT_ID || 'demo-tenant';

type AppSection = 'repairs' | 'purchase_orders' | 'stocking_putaway';

export default function Home() {
  const [activeSection, setActiveSection] = useState<AppSection>('stocking_putaway');
  const [showPOForm, setShowPOForm] = useState(false);
  const [lastSavedPOId, setLastSavedPOId] = useState<string | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);

  const {
    user,
    isDemoMode,
    setIsDemoMode,
    tenantId,
    setTenantId,
    role,
  } = useAuthSession(DEFAULT_TENANT_ID);

  function handlePOSaved(poId: string) {
    setLastSavedPOId(poId);
    setShowPOForm(false);
  }

  return (
    <main style={styles.main}>
      {/* App Header & Navigation */}
      <header style={styles.header}>
        <div>
          <div style={styles.titleRow}>
            <h1 style={styles.title}>AI Voice Inventory & Service Suite</h1>
            <span style={styles.versionBadge} title={`App Version ${APP_VERSION}`}>
              v{APP_VERSION}
            </span>
          </div>
          <p style={styles.subtitle}>
            Offline-first inventory management, lot/batch traceability, storage map & repair execution
          </p>
        </div>

        {/* Account / Sign In & Tenant Status Bar */}
        <div style={styles.headerRight}>
          <div style={styles.tenantPill} onClick={() => setShowAuthModal(true)}>
            <span style={{ color: '#64748b' }}>Tenant:</span>{' '}
            <strong>{tenantId}</strong>
          </div>

          <button
            type="button"
            onClick={() => setShowAuthModal(true)}
            style={user ? styles.accountBtnSignedIn : styles.accountBtnSignIn}
          >
            {user ? (
              <>
                <span style={styles.onlineDot} />
                <span>{user.email || 'Account'}</span>
              </>
            ) : (
              <>🔐 Sign In / Account</>
            )}
          </button>

          <SyncStatusIndicator />
        </div>
      </header>

      {/* Top Primary Navigation */}
      <nav style={styles.navBar}>
        <button
          type="button"
          onClick={() => setActiveSection('stocking_putaway')}
          style={{
            ...styles.navBtn,
            ...(activeSection === 'stocking_putaway' ? styles.navBtnActive : {}),
          }}
        >
          📥 Warehouse Stocking, Map & Lot Labels
        </button>
        <button
          type="button"
          onClick={() => setActiveSection('repairs')}
          style={{
            ...styles.navBtn,
            ...(activeSection === 'repairs' ? styles.navBtnActive : {}),
          }}
        >
          🛠️ Service & Repair Execution
        </button>
        <button
          type="button"
          onClick={() => setActiveSection('purchase_orders')}
          style={{
            ...styles.navBtn,
            ...(activeSection === 'purchase_orders' ? styles.navBtnActive : {}),
          }}
        >
          📦 Purchase Orders & Inbound
        </button>
      </nav>

      {/* Main Content Area */}
      {activeSection === 'stocking_putaway' ? (
        <WarehouseStockingHub tenantId={tenantId} />
      ) : activeSection === 'repairs' ? (
        <RepairExecutionHub tenantId={tenantId} />
      ) : (
        <div style={{ marginTop: '24px' }}>
          {!showPOForm ? (
            <>
              <button
                onClick={() => setShowPOForm(true)}
                style={styles.primaryBtn}
              >
                ＋ New Purchase Order
              </button>

              {lastSavedPOId && (
                <div style={styles.successBanner}>
                  ✓ Purchase Order saved successfully (ID: {lastSavedPOId})
                </div>
              )}
            </>
          ) : (
            <PurchaseOrderForm
              tenantId={tenantId}
              onSaved={handlePOSaved}
              onCancel={() => setShowPOForm(false)}
            />
          )}
        </div>
      )}

      {/* Authentication & Workspace Modal */}
      <AuthModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        session={{ user, isDemoMode, tenantId, role }}
        onSwitchTenant={(newTenant) => setTenantId(newTenant)}
        onToggleDemoMode={(demo) => setIsDemoMode(demo)}
      />
    </main>
  );
}

const styles: Record<string, React.CSSProperties> = {
  main: {
    padding: '16px',
    maxWidth: '1360px',
    margin: '0 auto',
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    color: '#0f172a',
    backgroundColor: '#f8fafc',
    minHeight: '100vh',
    boxSizing: 'border-box',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '20px',
    flexWrap: 'wrap',
    gap: '16px',
    paddingBottom: '16px',
    borderBottom: '1px solid #e2e8f0',
  },
  headerRight: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  tenantPill: {
    padding: '7px 12px',
    backgroundColor: '#ffffff',
    border: '1px solid #cbd5e1',
    borderRadius: '8px',
    fontSize: '0.8125rem',
    color: '#0f172a',
    cursor: 'pointer',
  },
  accountBtnSignIn: {
    padding: '8px 16px',
    backgroundColor: '#0f172a',
    color: '#ffffff',
    border: 'none',
    borderRadius: '8px',
    fontSize: '0.85rem',
    fontWeight: 700,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
  },
  accountBtnSignedIn: {
    padding: '8px 14px',
    backgroundColor: '#ffffff',
    color: '#0f172a',
    border: '1.5px solid #cbd5e1',
    borderRadius: '8px',
    fontSize: '0.85rem',
    fontWeight: 600,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
  },
  onlineDot: {
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    backgroundColor: '#22c55e',
    display: 'inline-block',
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
    marginBottom: '4px',
  },
  title: {
    margin: 0,
    fontSize: '1.625rem',
    fontWeight: 800,
    color: '#0f172a',
    letterSpacing: '-0.02em',
  },
  versionBadge: {
    padding: '3px 9px',
    borderRadius: '12px',
    fontSize: '0.75rem',
    fontWeight: 700,
    backgroundColor: '#eff6ff',
    color: '#1d4ed8',
    border: '1px solid #bfdbfe',
    letterSpacing: '0.02em',
    display: 'inline-flex',
    alignItems: 'center',
  },
  subtitle: {
    margin: 0,
    fontSize: '0.875rem',
    color: '#64748b',
  },
  navBar: {
    display: 'flex',
    gap: '6px',
    backgroundColor: '#e2e8f0',
    padding: '4px',
    borderRadius: '10px',
    width: 'fit-content',
    maxWidth: '100%',
    overflowX: 'auto',
    marginBottom: '16px',
    WebkitOverflowScrolling: 'touch',
  },
  navBtn: {
    padding: '10px 16px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: 'transparent',
    color: '#475569',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.15s ease',
    whiteSpace: 'nowrap',
  },
  navBtnActive: {
    backgroundColor: '#ffffff',
    color: '#1d4ed8',
    boxShadow: '0 1px 3px rgba(0, 0, 0, 0.08)',
  },
  primaryBtn: {
    padding: '10px 22px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    fontSize: '0.9375rem',
    fontWeight: 500,
    cursor: 'pointer',
  },
  successBanner: {
    marginTop: '16px',
    padding: '10px 14px',
    backgroundColor: '#f0fdf4',
    border: '1px solid #bbf7d0',
    borderRadius: '8px',
    color: '#15803d',
    fontSize: '0.875rem',
  },
};
