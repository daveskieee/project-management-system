/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import {
  LandParcel, Slot, Client, QALog, Contractor, PayrollRecord,
  CompanyBudget, UserSession, PunchListDefect, CivilWorksMilestone, ProcessAuditLog, DailyManpowerAudit,
  LaborAllocation, AIManpowerRecommendation, ProjectTask, DailySiteLog, ProjectDocument, ProjectRisk,
  ChangeOrder, CADParsedLot, TaskStatus, GovernmentPermit, ScheduleEvent,
  ProjectProfile, ExtendedPayrollItem, ProjectRFI, FitoutQuotationItem
} from './types';
import LandingPage from './components/LandingPage';
import LoginPortal from './components/LoginPortal';
import AdminPortal from './components/AdminPortal';
import LoadingScreen from './components/LoadingScreen';
import { ERPShellSkeleton } from './components/skeletons';
import {
  getStoredSession,
  saveStoredSession,
  updateStoredSession,
  clearStoredSession,
  clearExpiredAuthSession,
  isDemoSession,
  isSessionValid,
  SESSION_INACTIVITY_LIMIT_MS
} from './utils/session';
import { useInactivityTimeout } from './hooks/useInactivityTimeout';
import { setupSecureFetch, secureFetch, getCsrfToken, suppressSessionExpiredDuringLogout } from './utils/apiClient';
import { getStoredAuditLogs, AUDIT_LOGS_UPDATED_EVENT } from './utils/auditLogger';

export default function App() {
  // --- DATABASE STATE MODULES ---
  const [parcels, setParcels] = useState<LandParcel[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [contractors, setContractors] = useState<Contractor[]>([]);
  const [qaLogs, setQaLogs] = useState<QALog[]>([]);
  const [payroll, setPayroll] = useState<PayrollRecord[]>([]);
  const [budget, setBudget] = useState<CompanyBudget | null>(null);

  // Real Estate Operational Workflow Modules
  const [punchListDefects, setPunchListDefects] = useState<PunchListDefect[]>([]);
  const [civilWorksMilestones, setCivilWorksMilestones] = useState<CivilWorksMilestone[]>([]);
  const [auditLogs, setAuditLogs] = useState<ProcessAuditLog[]>(() => getStoredAuditLogs());
  const [manpowerAudits, setManpowerAudits] = useState<DailyManpowerAudit[]>([]);
  const [laborAllocations, setLaborAllocations] = useState<LaborAllocation[]>([]);
  const [aiRecommendations, setAiRecommendations] = useState<AIManpowerRecommendation[]>([]);

  // Project Management System (PMS) Modules
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [siteLogs, setSiteLogs] = useState<DailySiteLog[]>([]);
  const [documents, setDocuments] = useState<ProjectDocument[]>([]);
  const [risks, setRisks] = useState<ProjectRisk[]>([]);
  const [changeOrders, setChangeOrders] = useState<ChangeOrder[]>([]);
  const [rfis, setRfis] = useState<ProjectRFI[]>([]);
  const [quotations, setQuotations] = useState<FitoutQuotationItem[]>([]);
  const [permits, setPermits] = useState<GovernmentPermit[]>([]);
  const [scheduleEvents, setScheduleEvents] = useState<ScheduleEvent[]>([]);
  const [projects, setProjects] = useState<ProjectProfile[]>([]);
  const [extendedPayroll, setExtendedPayroll] = useState<ExtendedPayrollItem[]>([]);

  // Synchronously compute initial route state from URL to guarantee ZERO skeleton flashing on '/' and '/login'
  const initialPath = typeof window !== 'undefined' ? window.location.pathname.toLowerCase().trim() : '/';
  const initialHash = typeof window !== 'undefined' ? window.location.hash.replace(/^#\/?/, '').toLowerCase().trim() : '';

  const initialViewMode: 'landing' | 'login' | 'dashboard' = (() => {
    if (initialPath === '/login' || initialHash === 'login' || initialHash === 'signin') {
      return 'login';
    }
    const isDashboardRoute = initialPath === '/dashboard' || initialPath.startsWith('/dashboard') || (Boolean(initialHash) && initialHash !== 'landing' && initialHash !== 'home');
    if (isDashboardRoute) {
      const stored = getStoredSession();
      if (stored && isSessionValid(stored)) {
        return 'dashboard';
      }
      return 'login';
    }
    return 'landing';
  })();

  const initialStored = getStoredSession();
  const initialSessionValid = initialStored && isSessionValid(initialStored);

  type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated';
  const [authStatus, setAuthStatus] = useState<AuthStatus>(() => {
    // NEVER enter 'checking' if initial view is 'landing' or 'login'
    if (initialViewMode === 'landing') {
      return initialSessionValid ? 'authenticated' : 'unauthenticated';
    }
    if (initialViewMode === 'login') {
      return 'unauthenticated';
    }
    // Only 'dashboard' route verifies session with checking state
    return initialSessionValid ? 'authenticated' : 'checking';
  });

  const [session, setSession] = useState<UserSession | null>(() => (initialSessionValid ? initialStored : null));
  const [activeView, setActiveView] = useState<'landing' | 'login' | 'dashboard'>(initialViewMode);
  const [unauthView, setUnauthView] = useState<'landing' | 'login'>(initialViewMode === 'login' ? 'login' : 'landing');
  const [urlInviteToken, setUrlInviteToken] = useState<string | null>(null);
  const [sessionExpiryNotice, setSessionExpiryNotice] = useState<string | null>(null);
  const [dataReloadTrigger, setDataReloadTrigger] = useState<number>(0);
  const authCheckStartedRef = useRef<boolean>(false);

  // Loading & Animation transition state
  const [loadingState, setLoadingState] = useState<{
    active: boolean;
    mode: 'login' | 'logout';
    pendingSession?: UserSession | null;
  }>({
    active: false,
    mode: 'login',
    pendingSession: null,
  });

  // Global Initial Loading State for Skeleton Loaders
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(true);

  // SSE reconnect ref
  const sseRef = useRef<EventSource | null>(null);
  const sseReconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Enterprise Inactivity Auto-Logout (30 min idle threshold)
  useInactivityTimeout({
    isLoggedIn: authStatus === 'authenticated' && session !== null,
    timeoutMs: SESSION_INACTIVITY_LIMIT_MS,
    onTimeout: () => {
      fetch('/api/auth/logout', { method: 'POST' }).catch(() => { });
      clearExpiredAuthSession();
      setSession(null);
      setAuthStatus('unauthenticated');
      setActiveView('login');
      setUnauthView('login');
      setSessionExpiryNotice('Your session has ended after 30 minutes of inactivity for security compliance. Please sign in again.');
    },
  });

  // --- URL TOKEN INSPECTOR & SERVER-VERIFIED SESSION RESTORER ---
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (authCheckStartedRef.current) return;
    authCheckStartedRef.current = true;

    // Configure global secure fetch interceptor with automatic 401 handling
    setupSecureFetch(() => {
      clearExpiredAuthSession();
      setSession(null);
      setAuthStatus('unauthenticated');
      setActiveView('login');
      setUnauthView('login');
      setSessionExpiryNotice('Your session has expired or is invalid. Please sign in again.');
      try {
        if (window.location.pathname !== '/login') {
          window.history.pushState({}, '', '/login');
        }
      } catch { /* silent */ }
    });

    const params = new URLSearchParams(window.location.search);
    const token = params.get('activateToken') || params.get('token');
    const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase().trim();
    const pathname = window.location.pathname.toLowerCase().trim();
    const isLoginHash = hash === 'login' || hash === 'signin' || pathname === '/login';
    const isProtectedHash = Boolean(hash && !isLoginHash && hash !== 'forbidden-403') || pathname === '/dashboard' || pathname.startsWith('/dashboard');

    if (token) {
      setUrlInviteToken(token);
      setSession(null);
      setAuthStatus('unauthenticated');
      setActiveView('login');
      setUnauthView('login');
      return;
    }

    // Step 1: Validate session in background without resetting user to null/guest
    const verifySession = async () => {
      const stored = getStoredSession();
      if (stored && isDemoSession(stored)) {
        setSession(stored);
        setAuthStatus('authenticated');
        setSessionExpiryNotice(null);
        if (pathname.startsWith('/dashboard/')) {
          window.history.replaceState({}, '', '/dashboard');
        }
        return;
      }

      const currentPath = typeof window !== 'undefined' ? window.location.pathname.toLowerCase().trim() : '';
      const isDashboardRoute = currentPath === '/dashboard' || currentPath.startsWith('/dashboard');

      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          const freshUser = data?.session || data?.user || data;
          if (freshUser && isSessionValid(freshUser)) {
            setSession(freshUser);
            saveStoredSession(freshUser);
            setAuthStatus('authenticated');
            setSessionExpiryNotice(null);
            setDataReloadTrigger(prev => prev + 1);
          }
        } else if (res.status === 401) {
          // If local demo session is in use, preserve it
          const current = getStoredSession();
          if (current && isDemoSession(current)) {
            return;
          }

          // Clear invalid session atomically
          clearExpiredAuthSession();
          setSession(null);
          setAuthStatus('unauthenticated');

          // If actively on dashboard route, transition to login with notice
          if (isDashboardRoute || isProtectedHash || isLoginHash) {
            setActiveView('login');
            setUnauthView('login');
            if (isDashboardRoute || isProtectedHash) {
              setSessionExpiryNotice('Your session has expired or is invalid. Please sign in again.');
            }
            window.history.pushState({}, '', '/login');
          } else {
            // Root landing page: silently clear expired state and stay on landing page
            setActiveView('landing');
            setUnauthView('landing');
            setSessionExpiryNotice(null);
          }
        }
      } catch (err) {
        // Offline / network hitch: keep cached user so sidebar doesn't collapse
        console.warn('Network issue during session revalidation, preserving cached session', err);
        if (stored && isSessionValid(stored)) {
          setSession(stored);
          setAuthStatus('authenticated');
        } else {
          setAuthStatus('unauthenticated');
        }
      }
    };

    verifySession();
  }, []);

  // Synchronize browser history, URL changes, and multi-tab storage events
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleHashOrUrlChange = () => {
      const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase().trim();
      const pathname = window.location.pathname.toLowerCase().trim();

      if (hash === 'login' || hash === 'signin' || pathname === '/login') {
        setActiveView('login');
        setUnauthView('login');
        return;
      }

      if (hash === 'landing' || hash === 'home' || (pathname === '/' && !hash)) {
        setActiveView('landing');
        return;
      }

      if (hash || pathname === '/dashboard' || pathname.startsWith('/dashboard')) {
        const stored = getStoredSession();
        if (stored && isSessionValid(stored)) {
          setActiveView('dashboard');
          if (pathname.startsWith('/dashboard/')) {
            window.history.replaceState({}, '', '/dashboard');
          }
        } else {
          setActiveView('login');
          setUnauthView('login');
          setSessionExpiryNotice('Please sign in to access this workspace module.');
        }
      }
    };

    const handleStorageChange = (e: StorageEvent) => {
      // Ignore storage events when user is on '/' or '/login' so background tabs don't hijack the screen
      const pathname = window.location.pathname.toLowerCase().trim();
      if (pathname === '/' || pathname === '/login' || pathname === '') {
        return;
      }
      if (e.key === 'xyz_pm_user_session' || e.key === 'ctwll_user_session') {
        const stored = getStoredSession();
        if (!stored) {
          setSession(null);
          setAuthStatus('unauthenticated');
          setActiveView('login');
          setUnauthView('login');
        }
      }
    };

    window.addEventListener('hashchange', handleHashOrUrlChange);
    window.addEventListener('popstate', handleHashOrUrlChange);
    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('hashchange', handleHashOrUrlChange);
      window.removeEventListener('popstate', handleHashOrUrlChange);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  // ============================================================================
  // UNIFIED CLIENT-SIDE DELETION TOMBSTONE REGISTRY
  // Prevents deleted items from flickering or reappearing due to in-flight queries,
  // SSE broadcasts, or backend cache race conditions.
  // ============================================================================
  const recentlyDeletedIdsRef = useRef<Map<string, number>>(new Map());

  const tombstoneId = useCallback((id: string, ttlMs = 15000) => {
    if (!id) return;
    recentlyDeletedIdsRef.current.set(String(id), Date.now() + ttlMs);
  }, []);

  const isTombstoned = useCallback((id: string) => {
    if (!id) return false;
    const exp = recentlyDeletedIdsRef.current.get(String(id));
    if (!exp) return false;
    if (Date.now() > exp) {
      recentlyDeletedIdsRef.current.delete(String(id));
      return false;
    }
    return true;
  }, []);

  // ============================================================================
  // GRANULAR FETCH HELPERS — fetch only the changed entity slice
  // Much faster than reloadAllData() which queries every table.
  // ============================================================================

  const fetchClients = useCallback(async () => {
    try {
      const res = await fetch('/api/clients');
      if (res.ok) {
        const data = await res.json();
        setClients(Array.isArray(data) ? data.filter((c: any) => !isTombstoned(c.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchSlots = useCallback(async () => {
    try {
      const res = await fetch('/api/slots');
      if (res.ok) {
        const data = await res.json();
        setSlots(Array.isArray(data) ? data.filter((s: any) => !isTombstoned(s.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchPunchLists = useCallback(async () => {
    try {
      const res = await fetch('/api/punch-lists');
      if (res.ok) {
        const data = await res.json();
        setPunchListDefects(Array.isArray(data) ? data.filter((d: any) => !isTombstoned(d.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchCivilMilestones = useCallback(async () => {
    try {
      const res = await fetch('/api/civil-milestones');
      if (res.ok) {
        const data = await res.json();
        setCivilWorksMilestones(Array.isArray(data) ? data.filter((m: any) => !isTombstoned(m.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchAuditLogs = useCallback(async () => {
    try {
      const res = await fetch('/api/audit-logs');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          setAuditLogs(data);
          return;
        }
      }
    } catch { /* silent */ }
    setAuditLogs(getStoredAuditLogs());
  }, []);

  const fetchPayroll = useCallback(async () => {
    try {
      const res = await fetch('/api/payroll-records');
      if (res.ok) {
        const data = await res.json();
        setPayroll(Array.isArray(data) ? data.filter((p: any) => !isTombstoned(p.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchTasks = useCallback(async () => {
    try {
      const res = await fetch('/api/tasks-list');
      if (res.ok) {
        const data = await res.json();
        setTasks(Array.isArray(data) ? data.filter((t: any) => !isTombstoned(t.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchContractors = useCallback(async () => {
    try {
      const res = await fetch('/api/contractors-list');
      if (res.ok) {
        const data = await res.json();
        setContractors(Array.isArray(data) ? data.filter((c: any) => !isTombstoned(c.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchDocuments = useCallback(async () => {
    try {
      const res = await fetch('/api/documents', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setDocuments(Array.isArray(data) ? data.filter((d: any) => !isTombstoned(d.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchSiteLogs = useCallback(async () => {
    try {
      const res = await fetch('/api/site-logs');
      if (res.ok) {
        const data = await res.json();
        setSiteLogs(Array.isArray(data) ? data.filter((l: any) => !isTombstoned(l.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchPermits = useCallback(async () => {
    try {
      const res = await fetch('/api/permits');
      if (res.ok) {
        const data = await res.json();
        setPermits(Array.isArray(data) ? data.filter((p: any) => !isTombstoned(p.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchSchedule = useCallback(async () => {
    try {
      const res = await fetch('/api/calendar/events');
      if (res.ok) {
        const data = await res.json();
        setScheduleEvents(Array.isArray(data) ? data.filter((e: any) => !isTombstoned(e.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const mergeWithCachedProjects = useCallback((incoming: ProjectProfile[]): ProjectProfile[] => {
    const cleanIncoming = Array.isArray(incoming) ? incoming.filter((p: any) => p && p.id && !isTombstoned(p.id)) : [];
    try {
      // Authoritative sync: overwrite localStorage with the live database project list
      // so deleted/purged projects are never resurrected from stale browser cache.
      localStorage.setItem('ctvill_cached_projects', JSON.stringify(cleanIncoming));
      localStorage.setItem('ctvill_projects', JSON.stringify(cleanIncoming));
      return cleanIncoming;
    } catch {
      return cleanIncoming;
    }
  }, [isTombstoned]);

  const fetchProjects = useCallback(async () => {
    try {
      const res = await fetch('/api/projects', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setProjects(mergeWithCachedProjects(Array.isArray(data) ? data : []));
      }
    } catch { /* silent */ }
  }, [mergeWithCachedProjects]);

  const fetchExtendedPayroll = useCallback(async () => {
    try {
      const res = await fetch('/api/extended-payroll');
      if (res.ok) {
        const data = await res.json();
        setExtendedPayroll(Array.isArray(data) ? data.filter((ep: any) => !isTombstoned(ep.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchChangeOrders = useCallback(async () => {
    try {
      const res = await fetch('/api/change-orders', {
        credentials: 'include',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        setChangeOrders(Array.isArray(data) ? data.filter((co: any) => !isTombstoned(co.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchRfis = useCallback(async () => {
    try {
      const res = await fetch('/api/rfis');
      if (res.ok) {
        const data = await res.json();
        setRfis(Array.isArray(data) ? data.filter((r: any) => !isTombstoned(r.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  const fetchQuotations = useCallback(async () => {
    try {
      const res = await fetch('/api/quotations');
      if (res.ok) {
        const data = await res.json();
        setQuotations(Array.isArray(data) ? data.filter((q: any) => !isTombstoned(q.id)) : []);
      }
    } catch { /* silent */ }
  }, [isTombstoned]);

  // --- PERSISTENCE STATE SYNCHRONIZER (FETCH FROM DB) ---
  // Used for initial page load and manual refreshes.
  const reloadAllData = async (isManualRefresh = false) => {
    if (isManualRefresh) setIsInitialLoading(true);
    try {
      const url = isManualRefresh ? '/api/all-data?nocache=true' : '/api/all-data';
      const res = await fetch(url);
      if (!res.ok) throw new Error('API fetch failed');
      const data = await res.json();
      setParcels((data.parcels || []).filter((p: any) => !isTombstoned(p.id)));
      setSlots((data.slots || []).filter((s: any) => !isTombstoned(s.id)));
      setClients((data.clients || []).filter((c: any) => !isTombstoned(c.id)));
      setContractors((data.contractors || []).filter((c: any) => !isTombstoned(c.id)));
      setQaLogs(data.qaLogs || []);
      setPunchListDefects((data.punchListDefects || []).filter((d: any) => !isTombstoned(d.id)));
      setCivilWorksMilestones((data.civilWorksMilestones || []).filter((m: any) => !isTombstoned(m.id)));
      setAuditLogs(data.auditLogs && data.auditLogs.length > 0 ? data.auditLogs : getStoredAuditLogs());
      setPayroll((data.payroll || []).filter((p: any) => !isTombstoned(p.id)));
      setBudget(data.budget || null);
      setManpowerAudits(data.manpowerAudits || []);
      setLaborAllocations(data.laborAllocations || []);
      setAiRecommendations(data.aiRecommendations || []);
      setTasks((data.tasks || []).filter((t: any) => !isTombstoned(t.id)));
      setSiteLogs((data.siteLogs || []).filter((l: any) => !isTombstoned(l.id)));
      setDocuments((data.documents || []).filter((d: any) => !isTombstoned(d.id)));
      setRisks((data.risks || []).filter((r: any) => !isTombstoned(r.id)));
      setChangeOrders((data.changeOrders || []).filter((co: any) => !isTombstoned(co.id)));
      setRfis((data.rfis || []).filter((r: any) => !isTombstoned(r.id)));
      setQuotations((data.quotations || []).filter((q: any) => !isTombstoned(q.id)));
      setPermits((data.permits || []).filter((p: any) => !isTombstoned(p.id)));
      setScheduleEvents((data.scheduleEvents || []).filter((e: any) => !isTombstoned(e.id)));
      setProjects(mergeWithCachedProjects(data.projects || []));
      setExtendedPayroll((data.extendedPayroll || []).filter((ep: any) => !isTombstoned(ep.id)));
    } catch (err) {
      console.error('Failed to load data from database, executing resilient multi-endpoint fallback:', err);
      try {
        await Promise.allSettled([
          fetchProjects(),
          fetchContractors(),
          fetchTasks(),
          fetchSiteLogs(),
          fetchDocuments(),
          fetchClients(),
          fetchSlots(),
          fetchPayroll(),
          fetchAuditLogs(),
          fetchPermits(),
          fetchSchedule(),
          fetchExtendedPayroll()
        ]);
      } catch (fallbackErr) {
        console.error('Fallback endpoint fetch error:', fallbackErr);
      }
    } finally {
      setIsInitialLoading(false);
    }
  };

  // Persist live projects array to localStorage so Timekeeper DTR and cross-role sessions always have full site access
  useEffect(() => {
    if (projects.length > 0) {
      try {
        const activeList = projects.filter(p => p && p.id && !isTombstoned(p.id));
        if (activeList.length > 0) {
          localStorage.setItem('ctvill_cached_projects', JSON.stringify(activeList));
          localStorage.setItem('ctvill_projects', JSON.stringify(activeList));
        }
      } catch { /* silent */ }
    }
  }, [projects, isTombstoned]);

  // Load operational ERP data ONLY when session is confirmed authenticated
  useEffect(() => {
    if (authStatus === 'authenticated') {
      reloadAllData();
    }
  }, [authStatus, dataReloadTrigger]);

  // ============================================================================
  // SSE REAL-TIME SYNC ENGINE
  // Connects to /api/events and listens for data_changed push events from server.
  // On each push, only the affected entity slice is re-fetched (not everything).
  // Auto-reconnects if the connection drops.
  // ============================================================================

  const connectSSE = useCallback(() => {
    if (sseRef.current) {
      sseRef.current.close();
    }

    const es = new EventSource('/api/events');
    sseRef.current = es;

    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type !== 'data_changed') return;

        // Route to the correct granular fetch based on the entity that changed
        switch (msg.entity) {
          case 'clients': fetchClients(); break;
          case 'slots': fetchSlots(); break;
          case 'punchLists': fetchPunchLists(); break;
          case 'civilMilestones': fetchCivilMilestones(); break;
          case 'auditLogs': fetchAuditLogs(); break;
          case 'payroll': fetchPayroll(); break;
          case 'tasks': fetchTasks(); break;
          case 'contractors': fetchContractors(); break;
          case 'siteLogs': fetchSiteLogs(); break;
          case 'documents': fetchDocuments(); break;
          case 'permits': fetchPermits(); break;
          case 'schedule': fetchSchedule(); break;
          case 'projects': fetchProjects(); break;
          case 'extendedPayroll': fetchExtendedPayroll(); break;
          case 'changeOrders': fetchChangeOrders(); break;
          case 'rfis': fetchRfis(); break;
          case 'quotations': fetchQuotations(); break;
          case 'aiRecommendations': reloadAllData(); break;
          case 'manpowerAudits': reloadAllData(); break;
          case 'risks':
            // Risks not on a granular endpoint — skip
            break;
          case 'qaLogs':
            // QA logs not on a granular endpoint — skip
            break;
          default: break;
        }
      } catch { /* malformed message */ }
    };

    es.onerror = () => {
      es.close();
      sseRef.current = null;
      // Auto-reconnect after 3 seconds
      if (sseReconnectTimer.current) clearTimeout(sseReconnectTimer.current);
      sseReconnectTimer.current = setTimeout(connectSSE, 3000);
    };
  }, [fetchClients, fetchSlots, fetchPunchLists, fetchCivilMilestones, fetchAuditLogs, fetchPayroll, fetchTasks, fetchContractors, fetchSiteLogs, fetchDocuments, fetchPermits, fetchSchedule, fetchProjects, fetchExtendedPayroll, fetchChangeOrders, fetchRfis, fetchQuotations]);

  // Connect real-time SSE stream ONLY when session is confirmed authenticated
  useEffect(() => {
    if (authStatus === 'authenticated') {
      connectSSE();
    }
    return () => {
      if (sseRef.current) {
        sseRef.current.close();
        sseRef.current = null;
      }
      if (sseReconnectTimer.current) {
        clearTimeout(sseReconnectTimer.current);
        sseReconnectTimer.current = null;
      }
    };
  }, [authStatus, connectSSE]);

  // Synchronize client-side audit logs
  useEffect(() => {
    const handleLogsUpdate = (e: any) => {
      if (e?.detail && Array.isArray(e.detail)) setAuditLogs(e.detail);
      else setAuditLogs(getStoredAuditLogs());
    };
    window.addEventListener(AUDIT_LOGS_UPDATED_EVENT, handleLogsUpdate);
    return () => window.removeEventListener(AUDIT_LOGS_UPDATED_EVENT, handleLogsUpdate);
  }, []);

  // --- SESSION AUTH TRANSITIONS WITH ANIMATION ---
  const handleInitiateLogin = (targetSession: UserSession) => {
    saveStoredSession(targetSession);
    setSessionExpiryNotice(null);
    setActiveView('dashboard');
    try {
      window.history.pushState({}, '', '/dashboard');
    } catch { /* silent */ }
    setLoadingState({
      active: true,
      mode: 'login',
      pendingSession: targetSession,
    });
  };

  const handleInitiateLogout = () => {
    // Suppress any in-flight 401 responses from triggering a false "Session Expired" banner on intentional sign-out
    suppressSessionExpiredDuringLogout(5000);
    fetch('/api/auth/logout', { method: 'POST' }).catch(() => { });
    clearExpiredAuthSession();
    try {
      sessionStorage.removeItem('ctvill_active_tab');
      window.history.pushState({}, '', '/');
    } catch { /* silent */ }
    setSessionExpiryNotice(null);
    setActiveView('landing');
    setUnauthView('landing');
    const currentSession = session;
    setLoadingState({
      active: true,
      mode: 'logout',
      pendingSession: currentSession,
    });
  };

  const handleUpdateSession = useCallback((updated: Partial<UserSession>) => {
    setSession(prev => {
      if (typeof prev === 'object' && prev !== null) {
        const merged = { ...prev, ...updated };
        updateStoredSession(merged);
        return merged;
      }
      return prev;
    });
  }, []);

  // --- CHRONOLOGICAL DATA MUTATORS (with Optimistic UI Updates) ---
  // Pattern: update state instantly → call API → reconcile with server data
  // If API fails, rollback to previous state.

  // 1. Add Land Parcel
  const handleAddParcel = async (parcel: LandParcel) => {
    // Optimistic: add immediately
    setParcels(prev => [...prev, parcel]);
    try {
      const res = await fetch('/api/parcels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parcel)
      });
      if (!res.ok) {
        // Rollback
        setParcels(prev => prev.filter(p => p.id !== parcel.id));
      }
      // Server broadcasts → SSE handles the granular refetch
    } catch (err) {
      setParcels(prev => prev.filter(p => p.id !== parcel.id));
      console.error('Error adding parcel:', err);
    }
  };

  // 2. Subdivide Lots
  const handleSubdivideParcel = async (parcelId: string, areaSqm: number, price: number, isReady: boolean) => {
    const startLotNumber = slots.length + 1;
    try {
      const res = await fetch('/api/slots/subdivide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parcelId, areaSqm, price, startLotNumber })
      });
      if (res.ok) {
        const newSlots = await res.json();
        // Reconcile: merge new slots from server response (already have optimistic data)
        setSlots(prev => [...prev, ...newSlots.map((s: any) => ({
          id: s.id, parcelId: s.parcelId, slotNumber: s.slotNumber, areaSqm: s.sizeSqm,
          basePrice: Number(s.price), status: 'Available', row: s.row, col: s.col,
          polygonPoints: s.polygonPoints, blockName: s.blockName, assignedClientId: null,
        }))]);
      }
    } catch (err) {
      console.error('Error subdividing parcel:', err);
    }
  };

  // 3. Register Buyer Profile
  const handleRegisterClient = async (client: Client) => {
    // Optimistic: add immediately
    setClients(prev => [...prev, client]);
    try {
      const res = await fetch('/api/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(client)
      });
      if (res.ok) {
        const serverClient = await res.json();
        // Reconcile: replace optimistic entry with server's canonical version
        setClients(prev => prev.map(c => c.id === client.id ? serverClient : c));
      } else {
        setClients(prev => prev.filter(c => c.id !== client.id));
      }
    } catch (err) {
      setClients(prev => prev.filter(c => c.id !== client.id));
      console.error('Error registering client:', err);
    }
  };

  // 3.5. Delete Buyer Account
  const handleDeleteClient = async (clientId: string) => {
    tombstoneId(clientId);
    // Optimistic: remove immediately
    const removedClient = clients.find(c => c.id === clientId);
    setClients(prev => prev.filter(c => c.id !== clientId));
    // Release slot optimistically
    if (removedClient?.slotId) {
      setSlots(prev => prev.map(s => s.id === removedClient.slotId ? { ...s, status: 'Available', assignedClientId: null } : s));
    }
    try {
      const res = await fetch(`/api/clients/${clientId}`, { method: 'DELETE' });
      if (!res.ok && removedClient) {
        // Rollback
        setClients(prev => [...prev, removedClient]);
        if (removedClient.slotId) {
          setSlots(prev => prev.map(s => s.id === removedClient.slotId ? { ...s, status: 'Reserved', assignedClientId: clientId } : s));
        }
      }
    } catch (err) {
      if (removedClient) {
        setClients(prev => [...prev, removedClient]);
      }
      console.error('Error deleting client:', err);
    }
  };

  // 4. Assign Client to Lot
  const handleAssignClient = async (slotId: string, clientId: string) => {
    // Optimistic: update slot and client linkage
    setSlots(prev => prev.map(s => s.id === slotId ? { ...s, assignedClientId: clientId, status: 'Reserved' } : s));
    setClients(prev => prev.map(c => c.id === clientId ? { ...c, slotId } : c));
    try {
      const res = await fetch('/api/clients/assign-slot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, slotId })
      });
      if (!res.ok) {
        // Rollback
        setSlots(prev => prev.map(s => s.id === slotId ? { ...s, assignedClientId: null } : s));
        setClients(prev => prev.map(c => c.id === clientId ? { ...c, slotId: undefined } : c));
      }
    } catch (err) {
      console.error('Error assigning client to slot:', err);
    }
  };

  // 5. Lot Lifecycle State Machine Transitions
  const handleTransitionSlotStatus = async (slotId: string, newStatus: string, notes?: string, clientId?: string | null) => {
    // Optimistic: update slot status immediately
    const prevSlot = slots.find(s => s.id === slotId);
    setSlots(prev => prev.map(s => s.id === slotId ? { ...s, status: newStatus as import('./types').SlotStatus } : s));
    try {
      const res = await fetch('/api/slots/transition-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slotId,
          newStatus,
          notes,
          clientId,
          actorName: session && typeof session === 'object' ? session.name : 'Operations Head',
          actorRole: session && typeof session === 'object' ? session.role : 'Admin'
        })
      });
      if (!res.ok && prevSlot) {
        setSlots(prev => prev.map(s => s.id === slotId ? prevSlot : s));
      }
    } catch (err) {
      if (prevSlot) setSlots(prev => prev.map(s => s.id === slotId ? prevSlot : s));
      console.error('Error transitioning slot status:', err);
    }
  };

  // 6. Government Titling & Permitting Pipeline Step Manager
  const handleUpdateTitlePipeline = async (clientId: string, stepKey?: string, value?: boolean, tctNumber?: string, taxDecNumber?: string) => {
    // Optimistic: update client title milestones
    if (stepKey) {
      setClients(prev => prev.map(c => c.id === clientId ? {
        ...c,
        titleMilestones: c.titleMilestones ? { ...c.titleMilestones, [stepKey]: value } : c.titleMilestones
      } : c));
    }
    try {
      const res = await fetch('/api/clients/update-title-pipeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId,
          stepKey,
          value,
          tctNumber,
          taxDecNumber,
          actorName: session && typeof session === 'object' ? session.name : 'Legal Officer'
        })
      });
      if (res.ok) {
        // Reconcile from server (currentPhase may have changed)
        fetchClients();
      } else {
        fetchClients(); // Revert by fetching real state
      }
    } catch (err) {
      fetchClients();
      console.error('Error updating titling pipeline:', err);
    }
  };

  // 7. Buyer KYC Document Verification
  const handleVerifyKyc = async (clientId: string, docKey: string, verified: boolean, notes?: string) => {
    // Optimistic: flip the KYC field immediately
    setClients(prev => prev.map(c => c.id === clientId ? {
      ...c,
      buyerKyc: c.buyerKyc ? { ...c.buyerKyc, [docKey]: verified } : c.buyerKyc
    } : c));
    try {
      const res = await fetch('/api/clients/verify-kyc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId,
          docKey,
          verified,
          notes,
          actorName: session && typeof session === 'object' ? session.name : 'Compliance Officer'
        })
      });
      if (res.ok) {
        const updatedKyc = await res.json();
        // Reconcile kycStatus from server (server computes allVerified)
        setClients(prev => prev.map(c => c.id === clientId ? {
          ...c,
          buyerKyc: updatedKyc
        } : c));
      } else {
        fetchClients(); // Revert
      }
    } catch (err) {
      fetchClients();
      console.error('Error verifying buyer KYC:', err);
    }
  };

  // 8. Client Certificate of Lot Acceptance & Handover Sign-Off
  const handleSignAcceptance = async (clientId: string, clientName: string) => {
    // Optimistic: advance slot to Handed Over
    const client = clients.find(c => c.id === clientId);
    if (client?.slotId) {
      setSlots(prev => prev.map(s => s.id === client.slotId ? { ...s, status: 'Handed Over' } : s));
    }
    try {
      const res = await fetch('/api/clients/sign-acceptance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, clientName })
      });
      if (!res.ok) {
        fetchSlots(); // Revert
      }
    } catch (err) {
      fetchSlots();
      console.error('Error signing acceptance:', err);
    }
  };

  // 9. Punch-List Defect Management
  const handleCreateDefect = async (defectData: {
    slotId: string;
    title: string;
    description: string;
    severity: string;
    category: string;
    contractorId?: string | null;
    targetDate?: string | null;
  }) => {
    const optimisticDefect: PunchListDefect = {
      id: `DEFECT-OPT-${Date.now()}`,
      inspectorId: '',
      inspectorName: 'Site Monitor',
      contractorId: defectData.contractorId || null,
      contractorName: 'Unassigned Contractor',
      status: 'OPEN' as const,
      resolutionNotes: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      slotId: defectData.slotId,
      title: defectData.title,
      description: defectData.description,
      severity: defectData.severity as PunchListDefect['severity'],
      category: defectData.category as PunchListDefect['category'],
      targetDate: defectData.targetDate || null,
    };
    setPunchListDefects(prev => [optimisticDefect, ...prev]);
    try {
      const res = await fetch('/api/punch-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...defectData,
          inspectorId: session && typeof session === 'object' ? session.email : undefined,
        })
      });
      if (res.ok) {
        const serverDefect = await res.json();
        // Reconcile: replace optimistic with server version
        setPunchListDefects(prev => prev.map(d => d.id === optimisticDefect.id ? serverDefect : d));
      } else {
        setPunchListDefects(prev => prev.filter(d => d.id !== optimisticDefect.id));
      }
    } catch (err) {
      setPunchListDefects(prev => prev.filter(d => d.id !== optimisticDefect.id));
      console.error('Error creating defect ticket:', err);
    }
  };

  const handleUpdateDefect = async (id: string, updateData: {
    status?: string;
    resolutionNotes?: string;
    contractorId?: string | null;
  }) => {
    // Optimistic: update immediately
    const prevDefect = punchListDefects.find(d => d.id === id);
    setPunchListDefects(prev => prev.map(d => d.id === id ? {
      ...d,
      ...(updateData.status ? { status: updateData.status as PunchListDefect['status'] } : {}),
      ...(updateData.resolutionNotes !== undefined ? { resolutionNotes: updateData.resolutionNotes } : {}),
      ...(updateData.contractorId !== undefined ? { contractorId: updateData.contractorId } : {}),
    } : d));
    try {
      const res = await fetch(`/api/punch-lists/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...updateData,
          actorName: session && typeof session === 'object' ? session.name : 'Inspector',
          actorRole: session && typeof session === 'object' ? session.role : 'Inspector',
        })
      });
      if (res.ok) {
        const serverDefect = await res.json();
        setPunchListDefects(prev => prev.map(d => d.id === id ? serverDefect : d));
      } else if (prevDefect) {
        setPunchListDefects(prev => prev.map(d => d.id === id ? prevDefect : d));
      }
    } catch (err) {
      if (prevDefect) setPunchListDefects(prev => prev.map(d => d.id === id ? prevDefect : d));
      console.error('Error updating defect ticket:', err);
    }
  };

  // 10. Civil Works Engineering Milestone Sign-Off
  const handleUpdateCivilMilestone = async (milestoneId: string, currentPercentage: number, status: string, inspectorSignOff: boolean, remarks?: string) => {
    // Optimistic
    const prev = civilWorksMilestones.find(m => m.id === milestoneId);
    setCivilWorksMilestones(p => p.map(m => m.id === milestoneId ? {
      ...m,
      currentPercentage,
      status: status as CivilWorksMilestone['status'],
      inspectorSignOff,
      remarks: remarks || m.remarks,
    } : m));
    try {
      const res = await fetch('/api/civil-works/update-milestone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          milestoneId,
          currentPercentage,
          status,
          inspectorSignOff,
          remarks,
          actorName: session && typeof session === 'object' ? session.name : 'Site Engineer'
        })
      });
      if (res.ok) {
        const updated = await res.json();
        setCivilWorksMilestones(p => p.map(m => m.id === milestoneId ? updated : m));
      } else if (prev) {
        setCivilWorksMilestones(p => p.map(m => m.id === milestoneId ? prev : m));
      }
    } catch (err) {
      if (prev) setCivilWorksMilestones(p => p.map(m => m.id === milestoneId ? prev : m));
      console.error('Error updating civil works milestone:', err);
    }
  };

  const handleSyncSchedule = async (tasks: any[]) => {
    try {
      const res = await fetch('/api/civil-works/sync-schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tasks }),
      });
      if (res.ok) {
        const updated = await res.json();
        setCivilWorksMilestones(updated);
      }
    } catch (e) {
      console.error('Error syncing schedule:', e);
    }
  };

  // 11. Contractor & Workforce Roster
  const handleRegisterContractor = async (contractor: Contractor) => {
    setContractors(prev => [...prev, contractor]);
    try {
      const res = await fetch('/api/contractors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(contractor)
      });
      if (res.ok) {
        const saved = await res.json();
        setContractors(prev => prev.map(c => c.id === contractor.id ? saved : c));
      } else {
        setContractors(prev => prev.filter(c => c.id !== contractor.id));
      }
    } catch (err) {
      setContractors(prev => prev.filter(c => c.id !== contractor.id));
      console.error('Error registering contractor:', err);
    }
  };

  const handleDeleteContractor = useCallback(async (contractorId: string) => {
    tombstoneId(contractorId);
    // Optimistic: remove immediately
    setContractors(prev => prev.filter(c => c.id !== contractorId));
    try {
      const res = await fetch(`/api/contractors/${contractorId}`, {
        method: 'DELETE'
      });
      if (!res.ok) {
        // Rollback: re-fetch real DB state
        fetchContractors();
      }
      // On success, SSE broadcast triggers fetchContractors() automatically
    } catch (err) {
      fetchContractors();
      console.error('Error deleting contractor/worker:', err);
    }
  }, [fetchContractors, tombstoneId]);

  const handleUpdateContractors = useCallback(async (updated: Contractor[]) => {
    // Optimistic: apply all changes immediately
    setContractors(updated);
    try {
      const res = await fetch('/api/contractors/update-progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contractors: updated })
      });
      if (!res.ok) {
        fetchContractors();
      }
    } catch (err) {
      fetchContractors();
      console.error('Error syncing contractors:', err);
    }
  }, [fetchContractors]);

  const handleUpdateContractor = useCallback(async (contractor: Contractor) => {
    // Optimistic: apply status/field change immediately
    setContractors(prev => prev.map(c => c.id === contractor.id ? contractor : c));
    try {
      const res = await fetch(`/api/contractors/${contractor.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(contractor)
      });
      if (!res.ok) {
        // Rollback: fetch real DB state on failure
        fetchContractors();
      }
      // On success, SSE broadcast triggers fetchContractors() automatically
    } catch (err) {
      fetchContractors();
      console.error('Error updating worker status:', err);
    }
  }, [fetchContractors]);


  // 12. Weekly Progress QA Log
  const handleAddQALog = async (log: Omit<QALog, 'id' | 'date'>) => {
    try {
      const res = await fetch('/api/qa-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(log)
      });
      if (res.ok) {
        const newLog = await res.json();
        setQaLogs(prev => [newLog, ...prev]);
      }
    } catch (err) {
      console.error('Error adding QA log:', err);
    }
  };

  // 13. Payroll Records
  const handleAddPayroll = async (record: PayrollRecord) => {
    setPayroll(prev => [record, ...prev]);
    try {
      const res = await fetch('/api/payroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record)
      });
      if (!res.ok) {
        setPayroll(prev => prev.filter(p => p.id !== record.id));
      }
    } catch (err) {
      setPayroll(prev => prev.filter(p => p.id !== record.id));
      console.error('Error adding payroll:', err);
    }
  };

  // 14. Daily Manpower Audit & Attendance
  const handleCreateManpowerAudit = async (auditData: any) => {
    try {
      const res = await fetch('/api/manpower-audits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(auditData)
      });
      if (res.ok) {
        const newAudit = await res.json();
        setManpowerAudits(prev => [newAudit, ...prev.filter(a => a.id !== newAudit.id)]);
        setContractors(prev => prev.map(c => c.id === auditData.contractorId ? { ...c, activeManpower: Number(auditData.verifiedHeadcount) } : c));
      } else {
        // Fallback: add locally
        const newAudit: DailyManpowerAudit = {
          id: `AUD-${Date.now()}`,
          date: new Date().toISOString().split('T')[0],
          contractorId: auditData.contractorId,
          contractorName: auditData.contractorName,
          specialty: auditData.specialty,
          shift: auditData.shift || 'Morning',
          claimedHeadcount: Number(auditData.claimedHeadcount || 0),
          verifiedHeadcount: Number(auditData.verifiedHeadcount || 0),
          discrepancy: Number(auditData.claimedHeadcount || 0) - Number(auditData.verifiedHeadcount || 0),
          assignedSectorOrLot: auditData.assignedSectorOrLot,
          supervisorName: auditData.supervisorName || 'Site Supervisor',
          gpsCoordinates: auditData.gpsCoordinates || '14.2789° N, 121.1245° E (LDM Project Site)',
          verificationStatus: (Number(auditData.claimedHeadcount || 0) - Number(auditData.verifiedHeadcount || 0)) === 0 ? 'VERIFIED_MATCH' : 'DISCREPANCY_FLAGGED',
          photoEvidenceVerified: true,
          remarks: auditData.remarks || '',
          productivityIndex: Number(auditData.productivityIndex || 90)
        };
        setManpowerAudits(prev => [newAudit, ...prev]);
        setContractors(prev => prev.map(c => c.id === auditData.contractorId ? { ...c, activeManpower: Number(auditData.verifiedHeadcount) } : c));
      }
    } catch (err) {
      console.error('Error logging manpower audit:', err);
      // Fallback: add locally on exception
      const newAudit: DailyManpowerAudit = {
        id: `AUD-${Date.now()}`,
        date: new Date().toISOString().split('T')[0],
        contractorId: auditData.contractorId,
        contractorName: auditData.contractorName,
        specialty: auditData.specialty,
        shift: auditData.shift || 'Morning',
        claimedHeadcount: Number(auditData.claimedHeadcount || 0),
        verifiedHeadcount: Number(auditData.verifiedHeadcount || 0),
        discrepancy: Number(auditData.claimedHeadcount || 0) - Number(auditData.verifiedHeadcount || 0),
        assignedSectorOrLot: auditData.assignedSectorOrLot,
        supervisorName: auditData.supervisorName || 'Site Supervisor',
        gpsCoordinates: auditData.gpsCoordinates || '14.2789° N, 121.1245° E (LDM Project Site)',
        verificationStatus: (Number(auditData.claimedHeadcount || 0) - Number(auditData.verifiedHeadcount || 0)) === 0 ? 'VERIFIED_MATCH' : 'DISCREPANCY_FLAGGED',
        photoEvidenceVerified: true,
        remarks: auditData.remarks || '',
        productivityIndex: Number(auditData.productivityIndex || 90)
      };
      setManpowerAudits(prev => [newAudit, ...prev]);
      setContractors(prev => prev.map(c => c.id === auditData.contractorId ? { ...c, activeManpower: Number(auditData.verifiedHeadcount) } : c));
    }
  };

  // 15. Manual Labor Allocation Update
  const handleSaveAllocation = async (alloc: LaborAllocation) => {
    setLaborAllocations(prev => {
      const exists = prev.some(a => a.id === alloc.id);
      if (exists) {
        return prev.map(a => a.id === alloc.id ? alloc : a);
      }
      return [...prev, alloc];
    });

    // Update contractor active manpower if matching
    setContractors(prev => prev.map(c => {
      if (c.id === alloc.contractorId) {
        return { ...c, activeManpower: alloc.assignedHeadcount };
      }
      return c;
    }));

    try {
      await fetch('/api/labor-allocations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(alloc)
      });
    } catch (err) {
      console.error('Failed to sync labor allocation to database:', err);
    }
  };

  // 16. Apply AI Labor Optimization Recommendation (Verified DB Application via Secure Client)
  const handleApplyAIRecommendation = async (recId: string): Promise<boolean> => {
    const rec = aiRecommendations.find(r => r.id === recId);
    if (!rec) return false;

    try {
      const csrfToken = getCsrfToken();
      const res = await secureFetch('/api/labor-allocations/apply-ai-rec', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'x-csrf-token': csrfToken } : {})
        },
        credentials: 'include',
        body: JSON.stringify({ recId })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to apply recommendation');
      }

      // Refresh actual database records rather than fabricating frontend allocation state
      await reloadAllData();
      return true;
    } catch (err: any) {
      console.error('Failed to sync AI recommendation to database:', err);
      throw err;
    }
  };

  const handleDismissAIRecommendation = async (recId: string): Promise<boolean> => {
    try {
      const csrfToken = getCsrfToken();
      const res = await secureFetch('/api/ai-recommendations/dismiss', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'x-csrf-token': csrfToken } : {})
        },
        credentials: 'include',
        body: JSON.stringify({ recId })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to dismiss recommendation');
      }
      // Refresh actual database state from server
      await reloadAllData();
      return true;
    } catch (err) {
      console.error('Failed to dismiss AI recommendation:', err);
      throw err;
    }
  };

  // --- AUTOCAD & PMS SUITE HANDLERS ---
  const handleImportCADLots = async (lots: CADParsedLot[]) => {
    try {
      const res = await fetch('/api/slots/import-cad', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parcelId: 'PARCEL-CST', lots }),
      });
      if (res.ok) {
        fetchSlots();
      }
    } catch (e) {
      console.error('Failed to import CAD lots:', e);
    }
  };

  const handleClearAllLots = async () => {
    // Optimistic: clear immediately
    const prevSlots = slots;
    setSlots([]);
    try {
      const res = await fetch('/api/slots/clear-all', { method: 'DELETE' });
      if (!res.ok) {
        setSlots(prevSlots);
      }
    } catch (e) {
      setSlots(prevSlots);
      console.error('Failed to clear lots:', e);
    }
  };

  const handleAddTask = async (taskData: Omit<ProjectTask, 'id' | 'createdAt' | 'updatedAt'>) => {
    const tempId = `task-opt-${Date.now()}`;
    const optimisticTask: ProjectTask = {
      id: tempId,
      ...taskData,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      subtasks: taskData.subtasks || [],
      tags: taskData.tags || []
    } as ProjectTask;

    setTasks(prev => [optimisticTask, ...prev]);

    try {
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(taskData),
      });
      if (res.ok) {
        const newTask = await res.json();
        const parsedNewTask = {
          ...newTask,
          subtasks: newTask.subtasksJson ? JSON.parse(newTask.subtasksJson) : (newTask.subtasks || []),
          tags: newTask.tags ? (typeof newTask.tags === 'string' ? newTask.tags.split(',') : newTask.tags) : []
        };
        setTasks(prev => prev.map(t => t.id === tempId ? parsedNewTask : t));
      } else {
        setTasks(prev => prev.filter(t => t.id !== tempId));
      }
    } catch (e) {
      setTasks(prev => prev.filter(t => t.id !== tempId));
      console.error('Failed to create task:', e);
    }
  };

  const handleUpdateTaskStatus = async (taskId: string, status: TaskStatus) => {
    // Optimistic: update immediately with synchronized progress
    const prevTask = tasks.find(t => t.id === taskId);
    const newProgress = status === 'COMPLETED'
      ? 1.0
      : status === 'IN_PROGRESS'
        ? (prevTask?.progress && prevTask.progress > 0 ? prevTask.progress : 0.5)
        : (status === 'TODO' || status === 'BACKLOG' ? 0.0 : prevTask?.progress ?? 0);

    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status, progress: newProgress } : t)));
    try {
      const res = await fetch(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, progress: newProgress }),
      });
      if (!res.ok && prevTask) {
        setTasks(prev => prev.map(t => t.id === taskId ? prevTask : t));
      }
    } catch (e) {
      if (prevTask) setTasks(prev => prev.map(t => t.id === taskId ? prevTask : t));
      console.error('Failed to update task:', e);
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    tombstoneId(taskId);
    // Optimistic: remove immediately
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    try {
      const res = await fetch(`/api/tasks/${taskId}`, { method: 'DELETE' });
      if (!res.ok) {
        fetchTasks();
      }
    } catch (e) {
      fetchTasks();
      console.error('Failed to delete task:', e);
    }
  };

  const handleClearAllTasks = async () => {
    const prev = tasks;
    setTasks([]);
    try {
      const res = await fetch('/api/tasks-clear-all', { method: 'DELETE' });
      if (!res.ok) {
        setTasks(prev);
      }
    } catch (e) {
      setTasks(prev);
      console.error('Failed to clear all tasks:', e);
    }
  };

  const handleAddSiteLog = async (logData: Omit<DailySiteLog, 'id' | 'createdAt'>) => {
    try {
      const res = await fetch('/api/site-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(logData),
      });
      if (res.ok) {
        const newLog = await res.json();
        setSiteLogs(prev => [newLog, ...prev]);
      }
    } catch (e) {
      console.error('Failed to save site log:', e);
    }
  };

  const handleAddDocument = async (docData: Omit<ProjectDocument, 'id' | 'createdAt'>) => {
    try {
      const res = await fetch('/api/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(docData),
      });
      if (res.ok) {
        const newDoc = await res.json();
        setDocuments(prev => [newDoc, ...prev]);
      } else {
        const data = await res.json().catch(() => null);
        console.error('Failed to save document:', data?.error || res.statusText);
        if (data?.error) {
          alert(`Upload failed: ${data.error}`);
        }
      }
    } catch (e) {
      console.error('Failed to save document:', e);
    }
  };

  const handleUpdateDocument = async (id: string, docData: Partial<ProjectDocument>) => {
    try {
      const res = await fetch(`/api/documents/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(docData),
      });
      if (res.ok) {
        const updated = await res.json();
        setDocuments(prev => prev.map(d => d.id === id ? updated : d));
      }
    } catch (e) {
      console.error('Failed to update document:', e);
    }
  };

  const handleDeleteDocument = async (id: string): Promise<boolean> => {
    tombstoneId(id);
    setDocuments(prev => prev.filter(d => d.id !== id));
    try {
      const res = await fetch(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        console.error('Failed to delete document:', res.status);
        await fetchDocuments();
        return false;
      }
      return true;
    } catch (e) {
      console.error('Failed to delete document:', e);
      await fetchDocuments();
      return false;
    }
  };

  const handleAddRisk = async (riskData: Omit<ProjectRisk, 'id' | 'createdAt'>) => {
    try {
      const res = await fetch('/api/risks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(riskData),
      });
      if (res.ok) {
        const newRisk = await res.json();
        setRisks(prev => [newRisk, ...prev]);
      }
    } catch (e) {
      console.error('Failed to save risk:', e);
    }
  };

  const handleDeleteParcel = async (parcelId: string) => {
    tombstoneId(parcelId);
    const prevParcel = parcels.find(p => p.id === parcelId);
    setParcels(prev => prev.filter(p => p.id !== parcelId));
    try {
      const res = await fetch(`/api/parcels/${parcelId}`, { method: 'DELETE' });
      if (!res.ok && prevParcel) {
        setParcels(prev => [...prev, prevParcel]);
      }
    } catch (e) {
      if (prevParcel) setParcels(prev => [...prev, prevParcel]);
      console.error('Failed to delete parcel:', e);
    }
  };

  const handleApplyAIPricing = async (updates: { slotId: string; newBasePrice: number }[], targetMargin: number) => {
    // Optimistic: apply prices immediately
    setSlots(prev => prev.map(s => {
      const update = updates.find(u => u.slotId === s.id);
      return update ? { ...s, basePrice: update.newBasePrice } : s;
    }));
    try {
      const res = await fetch('/api/slots/apply-ai-pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates,
          targetMargin,
          actorName: session && typeof session === 'object' ? session.name : 'Operations Lead',
          actorRole: 'ADMIN'
        })
      });
      if (!res.ok) {
        fetchSlots(); // Revert from server
      }
    } catch (e) {
      fetchSlots();
      console.error('Failed to apply AI pricing:', e);
    }
  };

  const handleRecordPayment = async (paymentData: any) => {
    const res = await fetch('/api/payments/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(paymentData)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || 'Failed to record payment');
    }
    await Promise.all([fetchClients(), fetchProjects(), fetchAuditLogs()]);
    return data;
  };

  const handleDisbursePayroll = async (id?: string, all?: boolean) => {
    const res = await fetch('/api/payroll/disburse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, all })
    });
    if (!res.ok) throw new Error('Failed to disburse payroll');
    await fetchPayroll();
    await fetchAuditLogs();
  };

  const handleAddPermit = async (permitData: Partial<GovernmentPermit>) => {
    const tempId = `permit-opt-${Date.now()}`;
    const optimisticPermit: GovernmentPermit = {
      id: tempId,
      projectId: permitData.projectId || '',
      projectName: permitData.projectName || 'Commercial Fit-Out',
      permitName: permitData.permitName || 'Government Clearance',
      permitType: permitData.permitType || 'LGU_BUILDING_PERMIT',
      issuingAgency: permitData.issuingAgency || 'LGU City Engineering Office',
      referenceNo: permitData.referenceNo || `REF-${Date.now()}`,
      status: (permitData.status as any) || 'PENDING',
      applicationDate: permitData.applicationDate || new Date().toISOString().split('T')[0],
      approvalDate: permitData.approvalDate || null,
      expiryDate: permitData.expiryDate || null,
      notes: permitData.notes || '',
      documentUrl: permitData.documentUrl || '',
      createdAt: new Date().toISOString(),
      ...permitData
    };

    // Instant optimistic update (0ms UI latency)
    setPermits(prev => [optimisticPermit, ...prev]);

    try {
      const res = await fetch('/api/permits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(permitData)
      });
      if (res.ok) {
        const created = await res.json();
        if (created && created.id) {
          setPermits(prev => prev.map(p => p.id === tempId ? created : p));
        }
      } else {
        setPermits(prev => prev.filter(p => p.id !== tempId));
      }
    } catch (err) {
      setPermits(prev => prev.filter(p => p.id !== tempId));
      console.error('Failed to file permit:', err);
    }
  };

  const handleUpdatePermitStatus = async (permitId: string, status: any, notes?: string) => {
    setPermits(prev => prev.map(p => p.id === permitId ? { ...p, status, notes: notes || p.notes } : p));
    try {
      await fetch(`/api/permits/${permitId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, notes })
      });
    } catch (err) {
      console.error('Failed to update permit status:', err);
    }
  };

  const handleDeletePermit = async (permitId: string) => {
    tombstoneId(permitId);
    setPermits(prev => prev.filter(p => p.id !== permitId));
    try {
      await fetch(`/api/permits/${permitId}`, { method: 'DELETE' });
    } catch (err) {
      console.error('Failed to delete permit:', err);
    }
  };

  const handleAddScheduleEvent = async (eventData: Partial<ScheduleEvent>) => {
    const tempId = `event-opt-${Date.now()}`;
    const optimisticEvent: ScheduleEvent = {
      id: tempId,
      title: eventData.title || 'Construction Milestone',
      description: eventData.description || '',
      eventType: eventData.eventType || 'MILESTONE',
      eventDate: eventData.eventDate || new Date().toISOString().split('T')[0],
      startTime: eventData.startTime || '08:00',
      endTime: eventData.endTime || '17:00',
      location: eventData.location || 'Commercial Site',
      organizerName: eventData.organizerName || 'Engr. Ricardo Gomez',
      participants: eventData.participants || 'Site Engineering Team',
      status: eventData.status || 'SCHEDULED',
      createdAt: new Date().toISOString(),
      ...eventData
    };

    // Instant optimistic update (0ms UI latency)
    setScheduleEvents(prev => [...prev, optimisticEvent]);

    try {
      const res = await fetch('/api/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(eventData)
      });
      if (res.ok) {
        const created = await res.json();
        if (created && created.id) {
          setScheduleEvents(prev => prev.map(e => e.id === tempId ? created : e));
        }
      } else {
        setScheduleEvents(prev => prev.filter(e => e.id !== tempId));
      }
    } catch (err) {
      setScheduleEvents(prev => prev.filter(e => e.id !== tempId));
      console.error('Failed to create schedule event:', err);
    }
  };

  const handleUpdatePermit = async (permitId: string, updates: Partial<GovernmentPermit>) => {
    setPermits(prev => prev.map(p => p.id === permitId ? { ...p, ...updates } : p));
    try {
      await fetch(`/api/permits/${permitId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      });
    } catch (err) {
      console.error('Failed to update permit:', err);
    }
  };

  const handleUpdateScheduleEvent = async (eventId: string, updates: Partial<ScheduleEvent>) => {
    setScheduleEvents(prev => prev.map(e => e.id === eventId ? { ...e, ...updates } : e));
    try {
      await fetch(`/api/schedule/${eventId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      });
    } catch (err) {
      console.error('Failed to update schedule event:', err);
    }
  };

  const handleDeleteScheduleEvent = async (eventId: string) => {
    tombstoneId(eventId);
    setScheduleEvents(prev => prev.filter(e => e.id !== eventId));
    try {
      await fetch(`/api/schedule/${eventId}`, { method: 'DELETE' });
    } catch (err) {
      console.error('Failed to delete schedule event:', err);
    }
  };

  const handleCreateProject = async (projectData: Partial<ProjectProfile>) => {
    const tempId = projectData.id || `proj-opt-${Date.now()}`;
    const optimisticProject: ProjectProfile = {
      id: tempId,
      name: projectData.name || 'New Commercial Project',
      clientName: projectData.clientName || 'Fit-Out Client',
      description: projectData.description || '',
      location: projectData.location || 'Metro Manila',
      budget: Number(projectData.budget || 0),
      fundsCollected: Number(projectData.fundsCollected || 0),
      progressPercentage: 0,
      status: 'PLANNING',
      targetHandoverDate: projectData.targetHandoverDate || new Date(Date.now() + 90 * 86400000).toISOString().split('T')[0],
      startDate: projectData.startDate || new Date().toISOString().split('T')[0],
      assignedWorkersCount: 0,
      tasksCount: 0,
      milestonesCount: 0,
      isPrivateAccounting: false,
      weatherSuspended: false,
      ...projectData
    };

    // Instant optimistic update (0ms UI latency, deduplicated by id)
    setProjects(prev => (prev.some(p => p.id === optimisticProject.id) ? prev : [optimisticProject, ...prev]));

    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(projectData)
      });
      if (res.ok) {
        const created = await res.json();
        if (created && created.id) {
          setProjects(prev => prev.map(p => p.id === tempId ? created : p));
        }
      } else {
        setProjects(prev => prev.filter(p => p.id !== tempId));
      }
    } catch (err) {
      setProjects(prev => prev.filter(p => p.id !== tempId));
      console.error('Failed to create project:', err);
    }
  };

  const handleUpdateProject = async (id: string, updates: Partial<ProjectProfile>) => {
    // Optimistic state update across all project views
    setProjects(prev => prev.map(p => p.id === id ? { ...p, ...updates } : p));
    try {
      const res = await fetch(`/api/projects/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      });
      if (res.ok) {
        const updated = await res.json();
        if (updated && updated.name) {
          setProjects(prev => prev.map(p => p.id === id ? { ...p, ...updated } : p));
        }
      }
    } catch (err) {
      console.error('Failed to update project:', err);
    }
  };

  const handleDeleteProject = async (id: string) => {
    tombstoneId(id);
    setProjects(prev => prev.filter(p => p.id !== id));
    try {
      await fetch(`/api/projects/${id}`, { method: 'DELETE' });
    } catch (err) {
      console.error('Failed to delete project:', err);
    }
  };

  const handleAddExtendedPayroll = async (item: Partial<ExtendedPayrollItem>) => {
    const tempId = `ep-opt-${Date.now()}`;
    const optimisticEp: any = {
      id: tempId,
      workerName: item.workerName || 'Worker',
      contractorCompany: item.contractorCompany || 'Contractor',
      projectName: item.projectName || 'Project',
      role: item.role || 'Skilled Artisan',
      hoursWorked: item.hoursWorked || 0,
      daysWorked: item.daysWorked || 0,
      dailyRate: item.dailyRate || 0,
      overtimeHours: item.overtimeHours || 0,
      grossPay: item.grossPay || 0,
      deductions: item.deductions || 0,
      netPay: item.netPay || 0,
      status: 'Pending',
      paymentMethod: item.paymentMethod || 'Bank Transfer',
      createdAt: new Date().toISOString(),
      ...item
    };
    setExtendedPayroll(prev => [optimisticEp, ...prev]);

    try {
      const res = await fetch('/api/extended-payroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item)
      });
      if (res.ok) {
        const created = await res.json();
        if (created && created.id) {
          setExtendedPayroll(prev => prev.map(p => p.id === tempId ? created : p));
        }
      } else {
        setExtendedPayroll(prev => prev.filter(p => p.id !== tempId));
      }
    } catch (err) {
      setExtendedPayroll(prev => prev.filter(p => p.id !== tempId));
      console.error('Failed to add payroll entry:', err);
    }
  };

  const handleUpdateExtendedPayroll = async (id: string, updates: Partial<ExtendedPayrollItem>) => {
    setExtendedPayroll(prev => prev.map(p => p.id === id ? { ...p, ...updates } : p));
    try {
      const res = await fetch(`/api/extended-payroll/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      });
      if (res.ok) {
        const updated = await res.json();
        setExtendedPayroll(prev => prev.map(p => p.id === id ? { ...p, ...updated } : p));
      }
    } catch (err) {
      console.error('Failed to update payroll entry:', err);
    }
  };

  const handleDeleteExtendedPayroll = async (id: string) => {
    tombstoneId(id);
    setExtendedPayroll(prev => prev.filter(p => p.id !== id));
    try {
      await fetch(`/api/extended-payroll/${id}`, { method: 'DELETE' });
    } catch (err) {
      console.error('Failed to delete payroll entry:', err);
    }
  };

  const handleSubmitChangeOrder = async (order: Partial<ChangeOrder>) => {
    const tempId = `co-opt-${Date.now()}`;
    const optimisticCo: any = {
      id: tempId,
      orderNumber: order.orderNumber || `CO-${new Date().getFullYear()}-NEW`,
      title: order.title || 'Change Request',
      projectId: order.projectId,
      projectName: order.projectName || '',
      contractorName: order.contractorName || 'LDM Construction Crew',
      requestedAmount: Number(order.requestedAmount || 0),
      approvedAmount: null,
      status: 'PENDING',
      justification: order.justification || '',
      approvedBy: null,
      submittedDate: new Date().toISOString().split('T')[0],
      createdAt: new Date().toISOString(),
      ...order
    };
    setChangeOrders(prev => [optimisticCo, ...prev]);

    try {
      const res = await fetch('/api/change-orders', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(order)
      });
      if (res.ok) {
        const created = await res.json();
        if (created && created.id) {
          setChangeOrders(prev => prev.map(c => c.id === tempId ? created : c));
        } else {
          await fetchChangeOrders();
        }
      } else {
        const errBody = await res.json().catch(() => ({}));
        setChangeOrders(prev => prev.filter(c => c.id !== tempId));
        throw new Error(errBody?.error || `Failed to create change order (HTTP ${res.status}).`);
      }
    } catch (err) {
      setChangeOrders(prev => prev.filter(c => c.id !== tempId));
      console.error('Failed to submit change order:', err);
      throw err;
    }
  };

  const handleUpdateChangeOrderStatus = async (id: string, status: 'APPROVED' | 'REJECTED' | 'CANCELLED', approvedAmount?: number) => {
    const previousOrders = changeOrders;
    setChangeOrders(prev => prev.map(c => c.id === id ? { ...c, status, approvedAmount: approvedAmount !== undefined ? approvedAmount : c.approvedAmount } : c));
    try {
      const endpoint = status === 'CANCELLED' ? `/api/change-orders/${encodeURIComponent(id)}/cancel` : `/api/change-orders/${encodeURIComponent(id)}`;
      const res = await fetch(endpoint, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status,
          approvedAmount,
          approvedBy: (typeof session === 'object' && session?.name) ? session.name : 'Operations Director'
        })
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        setChangeOrders(previousOrders);
        throw new Error(errBody?.error || `Failed to update change order status (HTTP ${res.status}).`);
      }
      const updated = await res.json();
      if (updated && updated.id) {
        setChangeOrders(prev => prev.map(c => c.id === id ? { ...c, ...updated } : c));
      }
    } catch (err) {
      setChangeOrders(previousOrders);
      console.error('Failed to update change order status:', err);
      throw err;
    }
  };

  const handleSubmitRfi = async (rfi: Partial<ProjectRFI>) => {
    const tempId = `rfi-opt-${Date.now()}`;
    const optimisticRfi: any = {
      id: tempId,
      projectId: rfi.projectId || '',
      projectName: rfi.projectName || 'Active Site',
      rfiNumber: rfi.rfiNumber || `RFI-${Date.now().toString().slice(-4)}`,
      subject: rfi.subject || 'Design Clarification',
      question: rfi.question || '',
      suggestedSolution: rfi.suggestedSolution || '',
      assignedTo: rfi.assignedTo || 'Lead Architect',
      priority: rfi.priority || 'MEDIUM',
      status: 'OPEN',
      dateSubmitted: new Date().toISOString(),
      dateRequired: rfi.dateRequired || new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
      officialAnswer: '',
      answeredBy: '',
      answeredAt: null,
      drawingsAffected: rfi.drawingsAffected || '',
      costImpactEstimated: Number(rfi.costImpactEstimated || 0),
      scheduleImpactDays: Number(rfi.scheduleImpactDays || 0),
      createdAt: new Date().toISOString(),
      ...rfi
    };
    setRfis(prev => [optimisticRfi, ...prev]);

    try {
      const res = await fetch('/api/rfis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rfi)
      });
      if (res.ok) {
        const created = await res.json();
        if (created && created.id) {
          setRfis(prev => prev.map(r => r.id === tempId ? created : r));
        }
      } else {
        setRfis(prev => prev.filter(r => r.id !== tempId));
      }
    } catch (err) {
      setRfis(prev => prev.filter(r => r.id !== tempId));
      console.error('Failed to submit RFI:', err);
    }
  };

  const handleAnswerRfi = async (id: string, answer: string, status: 'OPEN' | 'UNDER_REVIEW' | 'ANSWERED' | 'CLOSED') => {
    try {
      const res = await fetch(`/api/rfis/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer, status })
      });
      if (res.ok) {
        fetchRfis();
      }
    } catch (err) {
      console.error('Failed to answer RFI:', err);
    }
  };

  const handleUpdateQuotationStatus = async (id: string, status: any, notes?: string) => {
    try {
      const res = await fetch(`/api/quotations/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, projectNotes: notes })
      });
      if (res.ok) {
        fetchQuotations();
      }
    } catch (err) {
      console.error('Failed to update quotation status:', err);
    }
  };

  const handleConvertQuotationToProject = async (quotation: FitoutQuotationItem) => {
    try {
      const res = await fetch(`/api/quotations/${quotation.id}/convert-to-project`, {
        method: 'POST'
      });
      if (res.ok) {
        fetchQuotations();
        fetchProjects();
      }
    } catch (err) {
      console.error('Failed to convert quotation to project:', err);
    }
  };

  const handleTriggerAiLaborScan = async (): Promise<{ success: boolean; message: string; source?: string }> => {
    try {
      const csrfToken = getCsrfToken();
      const res = await secureFetch('/api/ai-recommendations/scan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'x-csrf-token': csrfToken } : {})
        },
        credentials: 'include'
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'AI scan failed');
      }
      if (data.recommendations && Array.isArray(data.recommendations)) {
        setAiRecommendations(data.recommendations);
      }
      // Refresh portfolio data asynchronously so the AI Scan button resets immediately
      void reloadAllData();
      return {
        success: true,
        message: data.message || `AI Optimization scan completed: ${data.count || 0} recommendations generated.`,
        source: data.source
      };
    } catch (err: any) {
      console.error('Failed to trigger live AI labor scan:', err);
      throw err;
    }
  };

  const handleLogManpowerAudit = async (auditData: any) => {
    await handleCreateManpowerAudit(auditData);
  };

  // --- RENDERING ROUTER ---

  const renderActiveWorkspace = () => {
    // Priority 1: Landing Page (frame 1 instant render, ZERO skeleton flash)
    if (activeView === 'landing') {
      return (
        <LandingPage
          session={session}
          onEnterPortal={() => {
            if (session && isSessionValid(session)) {
              setActiveView('dashboard');
              try {
                window.history.pushState({}, '', '/dashboard');
              } catch { /* silent */ }
            } else {
              setActiveView('login');
              setUnauthView('login');
              setSessionExpiryNotice(null);
              try {
                window.history.pushState({}, '', '/login');
              } catch { /* silent */ }
            }
          }}
        />
      );
    }

    // Priority 2: Login Portal (frame 1 instant render, ZERO skeleton flash)
    if (activeView === 'login') {
      return (
        <LoginPortal
          onLoginSuccess={(s) => handleInitiateLogin(s)}
          onBackToLanding={() => {
            setUnauthView('landing');
            setActiveView('landing');
            setSessionExpiryNotice(null);
            try {
              window.history.pushState({}, '', '/');
            } catch { /* silent */ }
          }}
          initialInviteToken={urlInviteToken}
        />
      );
    }

    // Priority 3: Only when actively on /dashboard:
    // If validating session with backend, render lightweight neutral ERP shell skeleton
    if (authStatus === 'checking') {
      return <ERPShellSkeleton />;
    }

    // Priority 4: If unauthenticated on /dashboard route:
    if (authStatus === 'unauthenticated' || !session) {
      return (
        <LoginPortal
          onLoginSuccess={(s) => handleInitiateLogin(s)}
          onBackToLanding={() => {
            setUnauthView('landing');
            setActiveView('landing');
            setSessionExpiryNotice(null);
            try {
              window.history.pushState({}, '', '/');
            } catch { /* silent */ }
          }}
          initialInviteToken={urlInviteToken}
        />
      );
    }

    // Priority 5: Authenticated on dashboard — renders LDM Construction Project Management Operations Portal
    return (
      <AdminPortal
        onNavigateToLanding={() => {
          setActiveView('landing');
          try {
            window.history.pushState({}, '', '/');
          } catch { /* silent */ }
        }}
        parcels={parcels}
        slots={slots}
        clients={clients}
        contractors={contractors}
        qaLogs={qaLogs}
        punchListDefects={punchListDefects}
        civilWorksMilestones={civilWorksMilestones}
        auditLogs={auditLogs}
        payroll={payroll}
        budget={budget}
        manpowerAudits={manpowerAudits}
        laborAllocations={laborAllocations}
        aiRecommendations={aiRecommendations}
        tasks={tasks}
        siteLogs={siteLogs}
        documents={documents}
        risks={risks}
        changeOrders={changeOrders}
        rfis={rfis}
        quotations={quotations}
        permits={permits}
        scheduleEvents={scheduleEvents}
        projects={projects}
        extendedPayroll={extendedPayroll}
        session={session}
        onAddParcel={handleAddParcel}
        onSubdivideParcel={handleSubdivideParcel}
        onRegisterClient={handleRegisterClient}
        onDeleteClient={handleDeleteClient}
        onAssignClient={handleAssignClient}
        onTransitionSlotStatus={handleTransitionSlotStatus}
        onUpdateTitlePipeline={handleUpdateTitlePipeline}
        onVerifyKyc={handleVerifyKyc}
        onCreateDefect={handleCreateDefect}
        onUpdateDefect={handleUpdateDefect}
        onUpdateCivilMilestone={handleUpdateCivilMilestone}
        onRegisterContractor={handleRegisterContractor}
        onDeleteContractor={handleDeleteContractor}
        onUpdateContractor={handleUpdateContractor}
        onUpdateContractors={handleUpdateContractors}
        onAddQALog={handleAddQALog}
        onAddPayroll={handleAddPayroll}
        onCreateManpowerAudit={handleCreateManpowerAudit}
        onSaveAllocation={handleSaveAllocation}
        onApplyAIRecommendation={handleApplyAIRecommendation}
        onDismissAIRecommendation={handleDismissAIRecommendation}
        onAddTask={handleAddTask}
        onUpdateTaskStatus={handleUpdateTaskStatus}
        onDeleteTask={handleDeleteTask}
        onClearAllTasks={handleClearAllTasks}
        onAddSiteLog={handleAddSiteLog}
        onAddDocument={handleAddDocument}
        onUpdateDocument={handleUpdateDocument}
        onDeleteDocument={handleDeleteDocument}
        onSyncSchedule={handleSyncSchedule}
        onAddRisk={handleAddRisk}
        onImportCADLots={handleImportCADLots}
        onClearAllLots={handleClearAllLots}
        onDeleteParcel={handleDeleteParcel}
        onApplyAIPricing={handleApplyAIPricing}
        onAddPermit={handleAddPermit}
        onUpdatePermitStatus={handleUpdatePermitStatus}
        onUpdatePermit={handleUpdatePermit}
        onDeletePermit={handleDeletePermit}
        onAddScheduleEvent={handleAddScheduleEvent}
        onUpdateScheduleEvent={handleUpdateScheduleEvent}
        onDeleteScheduleEvent={handleDeleteScheduleEvent}
        onCreateProject={handleCreateProject}
        onUpdateProject={handleUpdateProject}
        onDeleteProject={handleDeleteProject}
        onAddExtendedPayroll={handleAddExtendedPayroll}
        onUpdateExtendedPayroll={handleUpdateExtendedPayroll}
        onDeleteExtendedPayroll={handleDeleteExtendedPayroll}
        onRecordPayment={handleRecordPayment}
        onDisbursePayroll={handleDisbursePayroll}
        onSubmitChangeOrder={handleSubmitChangeOrder}
        onUpdateChangeOrderStatus={handleUpdateChangeOrderStatus}
        onSubmitRfi={handleSubmitRfi}
        onAnswerRfi={handleAnswerRfi}
        onUpdateQuotationStatus={handleUpdateQuotationStatus}
        onConvertQuotationToProject={handleConvertQuotationToProject}
        onTriggerAiLaborScan={handleTriggerAiLaborScan}
        onLogManpowerAudit={handleLogManpowerAudit}
        onLogout={handleInitiateLogout}
        onUpdateSession={handleUpdateSession}
        isInitialLoading={isInitialLoading}
        onRefreshAllData={() => reloadAllData(true)}
      />
    );
  };

  const isDashboardShellActive =
    activeView === 'dashboard' && authStatus === 'authenticated' && Boolean(session);

  return (
    <div className={`w-full relative bg-slate-950 ${isDashboardShellActive
      ? 'h-screen h-[100dvh] overflow-hidden flex flex-col'
      : 'min-h-screen flex flex-col justify-between overflow-x-hidden'
      }`}>

      {/* Session Expiry Security Audit Banner */}
      {sessionExpiryNotice && authStatus === 'unauthenticated' && (
        <div className="bg-amber-950/95 border-b border-amber-600/50 text-amber-200 px-4 py-2.5 text-xs flex items-center justify-between z-50 animate-fadeIn backdrop-blur-md sticky top-0 shadow-lg shrink-0">
          <div className="flex items-center gap-2.5 max-w-5xl mx-auto">
            <span className="font-semibold uppercase tracking-wider text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded font-mono">
              SECURITY AUDIT
            </span>
            <span className="font-medium text-amber-100">{sessionExpiryNotice}</span>
          </div>
          <button
            onClick={() => setSessionExpiryNotice(null)}
            className="text-amber-400 hover:text-white text-xs font-bold px-2 py-1 cursor-pointer transition-colors"
            title="Dismiss notice"
          >
            ✕
          </button>
        </div>
      )}

      {/* Fullscreen Animated Loading/Transition Layer */}
      {loadingState.active && (
        <LoadingScreen
          session={loadingState.pendingSession || null}
          mode={loadingState.mode}
          onComplete={() => {
            if (loadingState.mode === 'login' && loadingState.pendingSession) {
              setSession(loadingState.pendingSession);
              setAuthStatus('authenticated');
              setActiveView('dashboard');
              setDataReloadTrigger(prev => prev + 1);
            } else if (loadingState.mode === 'logout') {
              setSession(null);
              setAuthStatus('unauthenticated');
              setActiveView('landing');
              setUnauthView('landing');
            }
            setLoadingState({ active: false, mode: 'login', pendingSession: null });
          }}
        />
      )}

      <div className={`w-full ${isDashboardShellActive ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'flex-1'}`}>
        {renderActiveWorkspace()}
      </div>
    </div>
  );
}
