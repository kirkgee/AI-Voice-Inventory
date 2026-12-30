'use client';

import React, { useState, useTransition } from 'react';
import SyncStatusIndicator from '@/components/SyncStatusIndicator';
import PurchaseOrdersHub from '@/components/invoices/PurchaseOrdersHub';
import RepairExecutionHub from '@/components/repair/RepairExecutionHub';
import WarehouseStockingHub from '@/components/stocking/WarehouseStockingHub';
import AuthModal, { useAuthSession } from '@/components/AuthModal';
import AppErrorBoundary from '@/components/AppErrorBoundary';
import { APP_VERSION } from '@/version';

const DEFAULT_TENANT_ID = process.env.NEXT_PUBLIC_TENANT_ID || 'demo-tenant';

type AppSection = 'repairs' | 'purchase_orders' | 'stocking_putaway';

export default function Home() {
  const [activeSection, setActiveSection] = useState<AppSection>('stocking_putaway');
  const [, startSectionTransition] = useTransition();
  const [poInitialTab, setPoInitialTab] = useState<'purchase_orders' | 'invoice_intake' | 'non_po_log' | 'suppliers'>('purchase_orders');
  const [poFocusEventId, setPoFocusEventId] = useState<string | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);

  const {
    user,
    isDemoMode,
    setIsDemoMode,
    tenantId,
    setTenantId,
    role,
  } = useAuthSession(DEFAULT_TENANT_ID);

  const handleSwitchSection = (nextSection: AppSection) => {
    startSectionTransition(() => {
      setActiveSection(nextSection);
    });
  };

  const handleOpenNonPOLog = (eventId?: string) => {
    startSectionTransition(() => {
      setPoInitialTab('non_po_log');
      setPoFocusEventId(eventId || null);
      setActiveSection('purchase_orders');
    });
  };

  return (
    <main style={styles.main}>
      {/* App Header & Navigation */}
      <header style={styles.header}>
        <div>
          <div style={styles.titleRow}>
            <h1 style={styles.title}>AI Voice Inventory &amp; Service Suite</h1>
            <span style={styles.versionBadge} title={`App Version ${APP_VERSION}`}>
              v{APP_VERSION}
            </span>
          </div>
          <p style={styles.subtitle}>
            Offline-first receiving, inventory management, lot/batch traceability, storage map &amp; repair execution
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

          <SyncStatusIndicator compact />
        </div>
      </header>

      {/* Top Primary Navigation */}
      <nav style={styles.navBar}>
        <button
          type="button"
          onClick={() => handleSwitchSection('stocking_putaway')}
          style={{
            ...styles.navBtn,
            ...(activeSection === 'stocking_putaway' ? styles.navBtnActive : {}),
          }}
        >
          📥 Receiving &amp; Stocking
        </button>
        <button
          type="button"
          onClick={() => {
            startSectionTransition(() => {
              setPoInitialTab('purchase_orders');
              setPoFocusEventId(null);
              setActiveSection('purchase_orders');
            });
          }}
          style={{
            ...styles.navBtn,
            ...(activeSection === 'purchase_orders' ? styles.navBtnActive : {}),
          }}
        >
          📦 Purchase Orders &amp; Suppliers
        </button>
        <button
          type="button"
          onClick={() => handleSwitchSection('repairs')}
          style={{
            ...styles.navBtn,
            ...(activeSection === 'repairs' ? styles.navBtnActive : {}),
          }}
        >
          🛠️ Service &amp; Repair
        </button>
      </nav>

      {/* Main Content Area (wrapped in section-keyed Error Boundary for crash isolation) */}
      <AppErrorBoundary
        key={activeSection}
        sectionName={
          activeSection === 'stocking_putaway'
            ? 'Receiving & Stocking'
            : activeSection === 'repairs'
            ? 'Service & Repair'
            : 'Purchase Orders & Suppliers'
        }
      >
        {activeSection === 'stocking_putaway' ? (
          <WarehouseStockingHub
            tenantId={tenantId}
            currentUserEmail={user?.email ?? undefined}
            onOpenNonPOLog={handleOpenNonPOLog}
          />
        ) : activeSection === 'repairs' ? (
          <RepairExecutionHub tenantId={tenantId} />
        ) : (
          <PurchaseOrdersHub
            tenantId={tenantId}
            currentUserEmail={user?.email ?? undefined}
            initialTab={poInitialTab}
            initialEventId={poFocusEventId}
          />
        )}
      </AppErrorBoundary>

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
    paddingTop: 'calc(16px + env(safe-area-inset-top, 0px))',
    paddingBottom: 'calc(56px + env(safe-area-inset-bottom, 0px))',
    paddingLeft: 'max(14px, env(safe-area-inset-left, 0px))',
    paddingRight: 'max(14px, env(safe-area-inset-right, 0px))',
    maxWidth: '1360px',
    margin: '0 auto',
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    color: '#0f172a',
    backgroundColor: '#f8fafc',
    minHeight: '100dvh',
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
    flexWrap: 'wrap',
    gap: '6px',
    backgroundColor: '#e2e8f0',
    padding: '4px',
    borderRadius: '10px',
    width: '100%',
    maxWidth: '100%',
    marginBottom: '16px',
  },
  navBtn: {
    flex: '1 1 160px',
    padding: '10px 14px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: 'transparent',
    color: '#475569',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.15s ease',
    textAlign: 'center',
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
