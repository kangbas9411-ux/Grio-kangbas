import {
  getRedirectResult,
  onAuthStateChanged,
  signOut,
  type User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  formatAuthErrorMessage,
  handleFirestoreError,
  isAdminUser,
  OperationType,
  signInWithGoogleSmart,
  testConnection,
} from './firebaseClient';

export interface RoomConfig {
  id: string;
  roomLabel: string;
  icon: string;
  title: string;
  author: string;
  desc: string;
  buttonText: string;
  visible: boolean;
}

export interface SiteConfig {
  brandTitle: string;
  kickerText: string;
  heroSubtitle: string;
  welcomeTitle: string;
  welcomeMessage: string;
  gridColumns: number;
  rooms: RoomConfig[];
  updatedBy: string;
}

interface VisitorSessionRecord {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  status: 'online' | 'offline';
  lastPage: string;
  loginCount: number;
  firstEnteredMs: number;
  lastSeenMs: number;
}

interface ActivityLogRecord {
  id: string;
  uid: string;
  displayName: string;
  email: string;
  action: 'login' | 'visit_portal' | 'open_room' | 'logout';
  target: string;
  createdAtMs: number;
}

declare global {
  interface Window {
    __kangbasPutarSambutan?: () => void;
    __kangbasBukaBeranda?: () => void;
    __kangbasBukaAdminPanel?: () => void;
    __kangbasSinkronLokasi?: () => void;
  }
}

const SESSION_LOGGED_KEY = 'kangbas_session_logged_uid_v1';
const QRIS_SHOWN_KEY = 'kangbas_qris_shown_uid_v1';
const ONLINE_WINDOW_MS = 3 * 60 * 1000;

let defaultConfigSnapshot: SiteConfig | null = null;
let activeConfig: SiteConfig | null = null;
let draftConfig: SiteConfig | null = null;

function formatWaktuLengkap(ms: number): string {
  if (!ms) return 'Baru saja';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return 'Baru saja';
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function captureDefaultConfigFromDom(): SiteConfig {
  const brandSpan = document.querySelector('#nav-brand span');
  const kickerEl = document.getElementById('hero-kicker-label');
  const subtitleEl = document.getElementById('hero-subtitle-text');
  const welcomeTitleEl = document.getElementById('modal-judul-sambutan');
  const welcomeMsgEl = document.getElementById('modal-pesan-sambutan');
  const gridEl = document.querySelector<HTMLElement>('.grid-kamar');

  const rooms: RoomConfig[] = [];
  if (gridEl) {
    const cards = gridEl.querySelectorAll<HTMLElement>('section.card[data-room-id]');
    cards.forEach((card) => {
      const id = card.getAttribute('data-room-id') || '';
      const roomLabel = card.querySelector('.card-room-num')?.textContent?.trim() || id;
      const icon = card.querySelector('.card-icon-wrap')?.textContent?.trim() || '📦';
      const rawTitle = card.querySelector('.card-title')?.textContent?.trim() || '';
      const title = rawTitle.startsWith(icon) ? rawTitle.slice(icon.length).trim() : rawTitle;
      const author = card.querySelector('.card-author')?.textContent?.trim() || '';
      const desc = card.querySelector('.card-desc')?.textContent?.trim() || '';
      const buttonText = card.querySelector('.card-bottom .btn')?.textContent?.trim() || 'BUKA →';
      rooms.push({
        id,
        roomLabel,
        icon,
        title,
        author,
        desc,
        buttonText,
        visible: true,
      });
    });
  }

  const rawWelcomeHtml = welcomeMsgEl?.innerHTML || '';
  const defaultWelcomeMessage = rawWelcomeHtml
    ? rawWelcomeHtml
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .join('\n')
    : 'Assalamualaikum...\nSugeng rawuh di Alat Konten Gratis Kangbas.\nMonggo, silakan buat karya njenengan.\nMugo-mugo berkah... Aamiin. 🤲';

  return {
    brandTitle: (brandSpan?.textContent || 'ALAT KONTEN GRATIS KANGBAS').trim(),
    kickerText: (kickerEl?.textContent || 'Alat Kreator Kangbas').trim(),
    heroSubtitle: (subtitleEl?.textContent || '').replace(/\s+/g, ' ').trim(),
    welcomeTitle: (welcomeTitleEl?.textContent || 'Assalamualaikum, Sugeng Rawuh!').trim(),
    welcomeMessage: defaultWelcomeMessage,
    gridColumns: 3,
    rooms,
    updatedBy: 'system',
  };
}

function cloneConfig(cfg: SiteConfig): SiteConfig {
  return {
    brandTitle: cfg.brandTitle,
    kickerText: cfg.kickerText,
    heroSubtitle: cfg.heroSubtitle,
    welcomeTitle: cfg.welcomeTitle,
    welcomeMessage: cfg.welcomeMessage,
    gridColumns: cfg.gridColumns,
    updatedBy: cfg.updatedBy,
    rooms: cfg.rooms.map((r) => ({ ...r })),
  };
}

function mergeConfigWithDefaults(raw: Partial<SiteConfig>, base: SiteConfig): SiteConfig {
  const rawRooms = Array.isArray(raw.rooms) ? raw.rooms : [];
  const mergedRooms: RoomConfig[] = [];
  const seenIds = new Set<string>();

  for (const item of rawRooms) {
    if (!item || typeof item.id !== 'string') continue;
    const def = base.rooms.find((r) => r.id === item.id);
    if (!def || seenIds.has(def.id)) continue;
    seenIds.add(def.id);
    mergedRooms.push({
      id: def.id,
      roomLabel: typeof item.roomLabel === 'string' && item.roomLabel.trim() ? item.roomLabel.trim().slice(0, 32) : def.roomLabel,
      icon: typeof item.icon === 'string' && item.icon.trim() ? item.icon.trim().slice(0, 8) : def.icon,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 100) : def.title,
      author: typeof item.author === 'string' ? item.author.trim().slice(0, 80) : def.author,
      desc: typeof item.desc === 'string' && item.desc.trim() ? item.desc.trim().slice(0, 360) : def.desc,
      buttonText: typeof item.buttonText === 'string' && item.buttonText.trim() ? item.buttonText.trim().slice(0, 60) : def.buttonText,
      visible: typeof item.visible === 'boolean' ? item.visible : true,
    });
  }

  for (const def of base.rooms) {
    if (!seenIds.has(def.id)) {
      mergedRooms.push({ ...def });
    }
  }

  const cols = typeof raw.gridColumns === 'number' && raw.gridColumns >= 1 && raw.gridColumns <= 4
    ? Math.round(raw.gridColumns)
    : base.gridColumns;

  return {
    brandTitle: typeof raw.brandTitle === 'string' && raw.brandTitle.trim() ? raw.brandTitle.trim().slice(0, 80) : base.brandTitle,
    kickerText: typeof raw.kickerText === 'string' && raw.kickerText.trim() ? raw.kickerText.trim().slice(0, 60) : base.kickerText,
    heroSubtitle: typeof raw.heroSubtitle === 'string' && raw.heroSubtitle.trim() ? raw.heroSubtitle.trim().slice(0, 400) : base.heroSubtitle,
    welcomeTitle: typeof raw.welcomeTitle === 'string' && raw.welcomeTitle.trim() ? raw.welcomeTitle.trim().slice(0, 100) : base.welcomeTitle,
    welcomeMessage: typeof raw.welcomeMessage === 'string' && raw.welcomeMessage.trim() ? raw.welcomeMessage.trim().slice(0, 400) : base.welcomeMessage,
    gridColumns: cols,
    rooms: mergedRooms,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : base.updatedBy,
  };
}

function applySiteConfigToDom(cfg: SiteConfig): void {
  const brandSpan = document.querySelector('#nav-brand span');
  const heroTitle = document.getElementById('hero-main-title');
  const kickerEl = document.getElementById('hero-kicker-label');
  const subtitleEl = document.getElementById('hero-subtitle-text');
  const welcomeTitleEl = document.getElementById('modal-judul-sambutan');
  const welcomeMsgEl = document.getElementById('modal-pesan-sambutan');
  const gridEl = document.querySelector<HTMLElement>('.grid-kamar');
  const commentSelectEl = document.getElementById('komentar-kamar') as HTMLSelectElement | null;

  if (brandSpan) brandSpan.textContent = cfg.brandTitle;
  if (heroTitle) heroTitle.textContent = cfg.brandTitle;
  if (kickerEl) kickerEl.textContent = cfg.kickerText;
  if (subtitleEl) subtitleEl.textContent = cfg.heroSubtitle;
  if (welcomeTitleEl) welcomeTitleEl.textContent = cfg.welcomeTitle;
  if (welcomeMsgEl) welcomeMsgEl.textContent = cfg.welcomeMessage;

  if (gridEl) {
    gridEl.classList.remove('cols-1', 'cols-2', 'cols-3', 'cols-4');
    gridEl.classList.add(`cols-${cfg.gridColumns}`);

    cfg.rooms.forEach((room) => {
      const card = gridEl.querySelector<HTMLElement>(`section.card[data-room-id="${room.id}"]`);
      if (!card) return;
      gridEl.appendChild(card);

      card.classList.toggle('is-hidden', !room.visible);

      const roomNumEl = card.querySelector('.card-room-num');
      if (roomNumEl) roomNumEl.textContent = room.roomLabel;

      const iconEl = card.querySelector('.card-icon-wrap');
      if (iconEl) iconEl.textContent = room.icon;

      const titleEl = card.querySelector('.card-title');
      if (titleEl) titleEl.textContent = `${room.icon} ${room.title}`;

      const authorEl = card.querySelector<HTMLElement>('.card-author');
      if (authorEl) {
        authorEl.textContent = room.author;
        authorEl.classList.toggle('is-hidden', !room.author);
      }

      const descEl = card.querySelector('.card-desc');
      if (descEl) descEl.textContent = room.desc;

      const btnEl = card.querySelector('.card-bottom .btn');
      if (btnEl) btnEl.textContent = room.buttonText;

      if (commentSelectEl) {
        const numMatch = room.id.match(/kamar-(\d+)/);
        if (numMatch) {
          const optVal = `Kamar ${numMatch[1]}`;
          const opt = commentSelectEl.querySelector<HTMLOptionElement>(`option[value="${optVal}"]`);
          if (opt) {
            opt.textContent = `${room.roomLabel} — ${room.title}`;
          }
        }
      }
    });
  }
}

function formatActionLabel(action: ActivityLogRecord['action']): string {
  switch (action) {
    case 'login':
      return 'Login Google';
    case 'visit_portal':
      return 'Masuk Portal';
    case 'open_room':
      return 'Buka Kamar';
    case 'logout':
      return 'Keluar';
    default:
      return action;
  }
}

export function initPortalAuthAndAdmin(): void {
  defaultConfigSnapshot = captureDefaultConfigFromDom();
  activeConfig = cloneConfig(defaultConfigSnapshot);
  draftConfig = cloneConfig(defaultConfigSnapshot);

  const modalEl = document.getElementById('kangbas-welcome-modal');
  const qrisModalEl = document.getElementById('kangbas-qris-modal');
  const btnTutupQris = document.getElementById('btn-tutup-qris') as HTMLButtonElement | null;
  const modalAuthBox = document.getElementById('modal-auth-box');
  const modalErrorEl = document.getElementById('modal-auth-error');
  const btnLoginGate = document.getElementById('btn-login-google-gate') as HTMLButtonElement | null;
  const btnMasukModal = document.getElementById('btn-tutup-sapaan') as HTMLButtonElement | null;
  const btnSwitchModal = document.getElementById('btn-ganti-akun-modal') as HTMLButtonElement | null;
  const topbarUserArea = document.getElementById('topbar-user-area');
  const adminQuickBanner = document.getElementById('admin-quick-banner');
  const btnQuickLayout = document.getElementById('btn-quick-admin-layout');
  const btnQuickLogs = document.getElementById('btn-quick-admin-logs');

  const adminPanelEl = document.getElementById('admin-panel');
  const adminEmailEl = document.getElementById('admin-panel-email');
  const btnAdminKembali = document.getElementById('btn-admin-kembali');
  const tabLayoutBtn = document.getElementById('admin-tab-layout');
  const tabLogsBtn = document.getElementById('admin-tab-logs');
  const paneLayoutEl = document.getElementById('admin-pane-layout');
  const paneLogsEl = document.getElementById('admin-pane-logs');

  // Admin Layout form fields
  const cfgBrandInput = document.getElementById('cfg-brand-title') as HTMLInputElement | null;
  const cfgKickerInput = document.getElementById('cfg-kicker-text') as HTMLInputElement | null;
  const cfgSubtitleInput = document.getElementById('cfg-hero-subtitle') as HTMLTextAreaElement | null;
  const cfgWelcomeTitleInput = document.getElementById('cfg-welcome-title') as HTMLInputElement | null;
  const cfgWelcomeMsgInput = document.getElementById('cfg-welcome-message') as HTMLTextAreaElement | null;
  const cfgGridColsSelect = document.getElementById('cfg-grid-columns') as HTMLSelectElement | null;
  const roomsEditorContainer = document.getElementById('admin-rooms-editor');
  const btnSaveConfig = document.getElementById('btn-admin-save-config') as HTMLButtonElement | null;
  const btnResetConfig = document.getElementById('btn-admin-reset-config') as HTMLButtonElement | null;
  const configStatusEl = document.getElementById('admin-config-status');

  // Admin Logs elements
  const statOnlineEl = document.getElementById('admin-stat-online');
  const statTotalUsersEl = document.getElementById('admin-stat-total-users');
  const statTotalLogsEl = document.getElementById('admin-stat-total-logs');
  const logsSearchInput = document.getElementById('admin-logs-search') as HTMLInputElement | null;
  const sessionsListEl = document.getElementById('admin-sessions-list');
  const activityListEl = document.getElementById('admin-activity-list');

  let currentUser: User | null = null;
  let currentRoomLabel = 'Beranda';
  let heartbeatTimer: number | null = null;
  let siteConfigUnsub: Unsubscribe | null = null;
  let sessionsUnsub: Unsubscribe | null = null;
  let logsUnsub: Unsubscribe | null = null;
  let cachedSessions: VisitorSessionRecord[] = [];
  let cachedLogs: ActivityLogRecord[] = [];
  let isExplicitLoginPending = false;
  let sessionWriteChain: Promise<void> = Promise.resolve();

  function enqueueSessionWrite(task: () => Promise<void>): Promise<void> {
    const next = sessionWriteChain.then(task, task);
    sessionWriteChain = next.catch(() => {});
    return next;
  }

  function maybeShowQrisModal(user: User, forceShow = false): void {
    if (!qrisModalEl || !user.emailVerified) return;
    if (!forceShow) {
      try {
        if (sessionStorage.getItem(QRIS_SHOWN_KEY) === user.uid) {
          return;
        }
      } catch {
        // Ignore storage error
      }
    }
    try {
      sessionStorage.setItem(QRIS_SHOWN_KEY, user.uid);
    } catch {
      // Ignore storage error
    }
    qrisModalEl.classList.remove('tersembunyi');
  }

  function setModalError(msg: string): void {
    if (!modalErrorEl) return;
    modalErrorEl.textContent = msg;
    modalErrorEl.classList.toggle('is-hidden', !msg);
  }

  function setConfigStatus(msg: string, jenis: 'sukses' | 'galat' | 'info' = 'info'): void {
    if (!configStatusEl) return;
    configStatusEl.textContent = msg;
    configStatusEl.className = 'komentar-status ' + (msg ? `terlihat status-${jenis}` : '');
  }

  function stopAdminRealtimeLogs(): void {
    if (sessionsUnsub) {
      sessionsUnsub();
      sessionsUnsub = null;
    }
    if (logsUnsub) {
      logsUnsub();
      logsUnsub = null;
    }
    cachedSessions = [];
    cachedLogs = [];
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  async function recordVisitorActivity(
    user: User,
    action: ActivityLogRecord['action'],
    target: string,
    incrementLogin: boolean
  ): Promise<void> {
    if (!user.emailVerified || !user.email) return;
    const rawName = (user.displayName || '').trim();
    const fallbackName = (user.email.split('@')[0] || 'Pengunjung').trim() || 'Pengunjung';
    const displayName = (rawName || fallbackName).slice(0, 80);
    const email = user.email.trim().slice(0, 160);
    const photoURL = (user.photoURL || '').trim().slice(0, 500);
    const safeTarget = (target || '').trim().slice(0, 100) || 'Beranda';
    const safeLastPage = safeTarget.slice(0, 80) || 'Beranda';
    const sessionRef = doc(db, 'visitor_sessions', user.uid);

    await enqueueSessionWrite(async () => {
      try {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(sessionRef);
          if (!snap.exists()) {
            tx.set(sessionRef, {
              uid: user.uid,
              displayName,
              email,
              photoURL,
              status: action === 'logout' ? 'offline' : 'online',
              lastPage: safeLastPage,
              loginCount: 1,
              firstEnteredAt: serverTimestamp(),
              lastSeenAt: serverTimestamp(),
            });
          } else {
            const existingData = snap.data();
            const prevCount =
              typeof existingData.loginCount === 'number' &&
              Number.isInteger(existingData.loginCount) &&
              existingData.loginCount >= 1
                ? existingData.loginCount
                : 1;
            tx.update(sessionRef, {
              displayName,
              email,
              photoURL,
              status: action === 'logout' ? 'offline' : 'online',
              lastPage: safeLastPage,
              loginCount: incrementLogin ? prevCount + 1 : prevCount,
              lastSeenAt: serverTimestamp(),
            });
          }
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `visitor_sessions/${user.uid}`);
      }
    });

    try {
      await addDoc(collection(db, 'activity_logs'), {
        uid: user.uid,
        displayName,
        email,
        action,
        target: safeTarget,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'activity_logs');
    }
  }

  async function updatePresenceHeartbeat(user: User, status: 'online' | 'offline'): Promise<void> {
    if (!user.emailVerified || !user.email) return;
    const rawName = (user.displayName || '').trim();
    const fallbackName = (user.email.split('@')[0] || 'Pengunjung').trim() || 'Pengunjung';
    const displayName = (rawName || fallbackName).slice(0, 80);
    const email = user.email.trim().slice(0, 160);
    const photoURL = (user.photoURL || '').trim().slice(0, 500);
    const safeLastPage = (currentRoomLabel || '').trim().slice(0, 80) || 'Beranda';
    const sessionRef = doc(db, 'visitor_sessions', user.uid);

    await enqueueSessionWrite(async () => {
      try {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(sessionRef);
          if (!snap.exists()) return;
          const existingData = snap.data();
          const prevCount =
            typeof existingData.loginCount === 'number' &&
            Number.isInteger(existingData.loginCount) &&
            existingData.loginCount >= 1
              ? existingData.loginCount
              : 1;
          tx.update(sessionRef, {
            displayName,
            email,
            photoURL,
            status,
            lastPage: safeLastPage,
            loginCount: prevCount,
            lastSeenAt: serverTimestamp(),
          });
        });
      } catch {
        // Avoid crashing page on background visibility heartbeat
      }
    });
  }

  function startHeartbeat(user: User): void {
    stopHeartbeat();
    heartbeatTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && auth.currentUser?.uid === user.uid) {
        void updatePresenceHeartbeat(user, 'online');
      }
    }, 60000);
  }

  async function handleGoogleLogin(fromModalGate: boolean): Promise<void> {
    setModalError('');
    isExplicitLoginPending = true;
    if (btnLoginGate) {
      btnLoginGate.disabled = true;
      btnLoginGate.textContent = 'Menghubungkan ke Google...';
    }
    try {
      const cred = await signInWithGoogleSmart();
      if (cred?.user) {
        try {
          sessionStorage.setItem(SESSION_LOGGED_KEY, cred.user.uid);
        } catch {
          // Ignore storage error
        }
        if (fromModalGate && modalEl) {
          modalEl.classList.add('tersembunyi');
        }
        maybeShowQrisModal(cred.user, true);
        try {
          await recordVisitorActivity(cred.user, 'login', 'Masuk Griyo Kangbas', true);
        } catch {
          // Structured error already logged by handleFirestoreError
        }
      }
    } catch (error) {
      const friendly = formatAuthErrorMessage(error);
      if (friendly) {
        setModalError(friendly);
      }
    } finally {
      isExplicitLoginPending = false;
      if (btnLoginGate) {
        btnLoginGate.disabled = false;
        btnLoginGate.innerHTML =
          '<span class="g-icon" aria-hidden="true">G</span><span class="btn-masuk-stack"><span class="btn-masuk-kecil">klik</span><span class="btn-masuk-besar">MASUK</span></span>';
      }
    }
  }

  async function handleLogout(): Promise<void> {
    const user = currentUser;
    stopHeartbeat();
    stopAdminRealtimeLogs();
    if (user) {
      try {
        await recordVisitorActivity(user, 'logout', 'Keluar dari Griyo Kangbas', false);
      } catch {
        // Proceed with signOut even if log write fails
      }
    }
    try {
      sessionStorage.removeItem(SESSION_LOGGED_KEY);
      sessionStorage.removeItem(QRIS_SHOWN_KEY);
    } catch {
      // Ignore storage error
    }
    window.__kangbasBukaBeranda?.();
    qrisModalEl?.classList.add('tersembunyi');
    modalEl?.classList.remove('tersembunyi');
    await signOut(auth);
  }

  function switchAdminTab(tab: 'layout' | 'logs'): void {
    const isLayout = tab === 'layout';
    tabLayoutBtn?.classList.toggle('aktif', isLayout);
    tabLogsBtn?.classList.toggle('aktif', !isLayout);
    paneLayoutEl?.classList.toggle('is-hidden', !isLayout);
    paneLogsEl?.classList.toggle('is-hidden', isLayout);
  }

  function renderAdminLayoutEditor(): void {
    if (!draftConfig) return;
    if (cfgBrandInput) cfgBrandInput.value = draftConfig.brandTitle;
    if (cfgKickerInput) cfgKickerInput.value = draftConfig.kickerText;
    if (cfgSubtitleInput) cfgSubtitleInput.value = draftConfig.heroSubtitle;
    if (cfgWelcomeTitleInput) cfgWelcomeTitleInput.value = draftConfig.welcomeTitle;
    if (cfgWelcomeMsgInput) cfgWelcomeMsgInput.value = draftConfig.welcomeMessage;
    if (cfgGridColsSelect) cfgGridColsSelect.value = String(draftConfig.gridColumns);

    if (!roomsEditorContainer) return;
    roomsEditorContainer.innerHTML = '';

    draftConfig.rooms.forEach((room, index) => {
      const card = document.createElement('div');
      card.className = `admin-room-row${room.visible ? '' : ' is-dimmed'}`;

      const head = document.createElement('div');
      head.className = 'admin-room-row-head';

      const titleBadge = document.createElement('div');
      titleBadge.className = 'admin-room-row-title';
      titleBadge.textContent = `#${index + 1} · ${room.icon} ${room.roomLabel} (${room.title})`;

      const controls = document.createElement('div');
      controls.className = 'admin-room-row-actions';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn-mini-admin';
      upBtn.textContent = '↑ Naik';
      upBtn.disabled = index === 0;
      upBtn.addEventListener('click', () => {
        if (!draftConfig || index === 0) return;
        const arr = draftConfig.rooms;
        const temp = arr[index - 1];
        arr[index - 1] = arr[index];
        arr[index] = temp;
        renderAdminLayoutEditor();
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'btn-mini-admin';
      downBtn.textContent = '↓ Turun';
      downBtn.disabled = index === draftConfig!.rooms.length - 1;
      downBtn.addEventListener('click', () => {
        if (!draftConfig || index >= draftConfig.rooms.length - 1) return;
        const arr = draftConfig.rooms;
        const temp = arr[index + 1];
        arr[index + 1] = arr[index];
        arr[index] = temp;
        renderAdminLayoutEditor();
      });

      const visLabel = document.createElement('label');
      visLabel.className = 'admin-toggle-label';
      const visCheck = document.createElement('input');
      visCheck.type = 'checkbox';
      visCheck.checked = room.visible;
      visCheck.addEventListener('change', () => {
        room.visible = visCheck.checked;
        card.classList.toggle('is-dimmed', !room.visible);
      });
      const visText = document.createElement('span');
      visText.textContent = 'Tampilkan';
      visLabel.appendChild(visCheck);
      visLabel.appendChild(visText);

      controls.appendChild(upBtn);
      controls.appendChild(downBtn);
      controls.appendChild(visLabel);
      head.appendChild(titleBadge);
      head.appendChild(controls);

      const fieldsGrid = document.createElement('div');
      fieldsGrid.className = 'admin-room-fields-grid';

      const makeInput = (labelText: string, val: string, maxLen: number, onChange: (v: string) => void) => {
        const wrap = document.createElement('div');
        const lbl = document.createElement('label');
        lbl.className = 'tool-label';
        lbl.textContent = labelText;
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'tool-input';
        inp.maxLength = maxLen;
        inp.value = val;
        inp.addEventListener('input', () => onChange(inp.value));
        wrap.appendChild(lbl);
        wrap.appendChild(inp);
        return wrap;
      };

      fieldsGrid.appendChild(
        makeInput('Label Kamar', room.roomLabel, 32, (v) => {
          room.roomLabel = v;
        })
      );
      fieldsGrid.appendChild(
        makeInput('Ikon Emoji', room.icon, 8, (v) => {
          room.icon = v;
        })
      );
      fieldsGrid.appendChild(
        makeInput('Judul Kamar', room.title, 100, (v) => {
          room.title = v;
        })
      );
      fieldsGrid.appendChild(
        makeInput('Sub-label / Author', room.author, 80, (v) => {
          room.author = v;
        })
      );
      fieldsGrid.appendChild(
        makeInput('Teks Tombol', room.buttonText, 60, (v) => {
          room.buttonText = v;
        })
      );

      const descWrap = document.createElement('div');
      descWrap.className = 'admin-room-desc-wrap';
      const descLbl = document.createElement('label');
      descLbl.className = 'tool-label';
      descLbl.textContent = 'Deskripsi Kamar';
      const descInp = document.createElement('textarea');
      descInp.className = 'komentar-textarea admin-mini-textarea';
      descInp.maxLength = 360;
      descInp.value = room.desc;
      descInp.addEventListener('input', () => {
        room.desc = descInp.value;
      });
      descWrap.appendChild(descLbl);
      descWrap.appendChild(descInp);

      card.appendChild(head);
      card.appendChild(fieldsGrid);
      card.appendChild(descWrap);
      roomsEditorContainer.appendChild(card);
    });
  }

  function renderAdminLogsView(): void {
    const keyword = (logsSearchInput?.value || '').trim().toLowerCase();
    const nowMs = Date.now();

    const onlineCount = cachedSessions.filter(
      (s) => s.status === 'online' && nowMs - s.lastSeenMs <= ONLINE_WINDOW_MS
    ).length;

    if (statOnlineEl) statOnlineEl.textContent = String(onlineCount);
    if (statTotalUsersEl) statTotalUsersEl.textContent = String(cachedSessions.length);
    if (statTotalLogsEl) statTotalLogsEl.textContent = String(cachedLogs.length);

    if (sessionsListEl) {
      sessionsListEl.innerHTML = '';
      const filteredSessions = cachedSessions.filter((s) => {
        if (!keyword) return true;
        return (
          s.displayName.toLowerCase().includes(keyword) ||
          s.email.toLowerCase().includes(keyword) ||
          s.lastPage.toLowerCase().includes(keyword)
        );
      });

      if (filteredSessions.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'komentar-empty';
        empty.textContent = 'Belum ada pengunjung tercatat.';
        sessionsListEl.appendChild(empty);
      } else {
        filteredSessions.forEach((s) => {
          const isOnlineNow = s.status === 'online' && nowMs - s.lastSeenMs <= ONLINE_WINDOW_MS;
          const row = document.createElement('div');
          row.className = 'admin-log-item';

          const avatarHtml = s.photoURL
            ? `<img src="${escapeHtml(s.photoURL)}" alt="${escapeHtml(s.displayName)}" class="admin-log-avatar" referrerpolicy="no-referrer">`
            : `<div class="admin-log-avatar-fallback">${escapeHtml((s.displayName[0] || 'G').toUpperCase())}</div>`;

          row.innerHTML = `
            <div class="admin-log-main">
              ${avatarHtml}
              <div class="admin-log-info">
                <div class="admin-log-name-row">
                  <strong>${escapeHtml(s.displayName)}</strong>
                  <span class="admin-presence-badge ${isOnlineNow ? 'is-online' : 'is-offline'}">
                    ${isOnlineNow ? '● Sedang di Dalam' : '○ Pernah Masuk'}
                  </span>
                </div>
                <div class="admin-log-email">${escapeHtml(s.email)}</div>
                <div class="admin-log-meta">
                  Lokasi terakhir: <strong>${escapeHtml(s.lastPage)}</strong> · Masuk: <strong>${s.loginCount}x</strong> · Pertama: ${escapeHtml(formatWaktuLengkap(s.firstEnteredMs))} · Terakhir aktif: ${escapeHtml(formatWaktuLengkap(s.lastSeenMs))}
                </div>
              </div>
            </div>
          `;
          sessionsListEl.appendChild(row);
        });
      }
    }

    if (activityListEl) {
      activityListEl.innerHTML = '';
      const filteredLogs = cachedLogs.filter((item) => {
        if (!keyword) return true;
        return (
          item.displayName.toLowerCase().includes(keyword) ||
          item.email.toLowerCase().includes(keyword) ||
          item.target.toLowerCase().includes(keyword) ||
          formatActionLabel(item.action).toLowerCase().includes(keyword)
        );
      });

      if (filteredLogs.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'komentar-empty';
        empty.textContent = 'Belum ada catatan aktivitas.';
        activityListEl.appendChild(empty);
      } else {
        filteredLogs.forEach((item) => {
          const row = document.createElement('div');
          row.className = 'admin-activity-row';

          const left = document.createElement('div');
          left.className = 'admin-activity-left';
          left.innerHTML = `
            <div class="admin-activity-top">
              <span class="admin-action-tag action-${escapeHtml(item.action)}">${escapeHtml(formatActionLabel(item.action))}</span>
              <strong>${escapeHtml(item.displayName)}</strong>
              <span class="admin-log-email">(${escapeHtml(item.email)})</span>
            </div>
            <div class="admin-activity-target">
              ${escapeHtml(item.target)} · <span class="admin-activity-time">${escapeHtml(formatWaktuLengkap(item.createdAtMs))}</span>
            </div>
          `;

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'btn-komentar-hapus';
          delBtn.textContent = 'Hapus';
          delBtn.addEventListener('click', async () => {
            delBtn.disabled = true;
            try {
              await deleteDoc(doc(db, 'activity_logs', item.id));
            } catch (error) {
              handleFirestoreError(error, OperationType.DELETE, `activity_logs/${item.id}`);
            } finally {
              delBtn.disabled = false;
            }
          });

          row.appendChild(left);
          row.appendChild(delBtn);
          activityListEl.appendChild(row);
        });
      }
    }
  }

  function startAdminRealtimeLogs(): void {
    if (!isAdminUser(currentUser)) return;
    if (sessionsUnsub && logsUnsub) return;

    const sessionsQ = query(collection(db, 'visitor_sessions'), limit(100));
    sessionsUnsub = onSnapshot(
      sessionsQ,
      (snap) => {
        const list: VisitorSessionRecord[] = snap.docs.map((d) => {
          const data = d.data();
          const firstMs = data.firstEnteredAt instanceof Timestamp ? data.firstEnteredAt.toMillis() : 0;
          const lastMs = data.lastSeenAt instanceof Timestamp ? data.lastSeenAt.toMillis() : 0;
          return {
            uid: typeof data.uid === 'string' ? data.uid : d.id,
            displayName: typeof data.displayName === 'string' ? data.displayName : 'Pengunjung',
            email: typeof data.email === 'string' ? data.email : '',
            photoURL: typeof data.photoURL === 'string' ? data.photoURL : '',
            status: data.status === 'offline' ? 'offline' : 'online',
            lastPage: typeof data.lastPage === 'string' ? data.lastPage : 'Beranda',
            loginCount: typeof data.loginCount === 'number' ? data.loginCount : 1,
            firstEnteredMs: firstMs,
            lastSeenMs: lastMs,
          };
        });
        list.sort((a, b) => b.lastSeenMs - a.lastSeenMs);
        cachedSessions = list;
        renderAdminLogsView();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'visitor_sessions');
      }
    );

    const logsQ = query(collection(db, 'activity_logs'), limit(120));
    logsUnsub = onSnapshot(
      logsQ,
      (snap) => {
        const list: ActivityLogRecord[] = snap.docs.map((d) => {
          const data = d.data();
          const ts = data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : 0;
          const actionVal = data.action;
          const safeAction: ActivityLogRecord['action'] =
            actionVal === 'login' || actionVal === 'visit_portal' || actionVal === 'open_room' || actionVal === 'logout'
              ? actionVal
              : 'visit_portal';
          return {
            id: d.id,
            uid: typeof data.uid === 'string' ? data.uid : '',
            displayName: typeof data.displayName === 'string' ? data.displayName : 'Pengunjung',
            email: typeof data.email === 'string' ? data.email : '',
            action: safeAction,
            target: typeof data.target === 'string' ? data.target : 'Griyo Kangbas',
            createdAtMs: ts,
          };
        });
        list.sort((a, b) => b.createdAtMs - a.createdAtMs);
        cachedLogs = list;
        renderAdminLogsView();
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'activity_logs');
      }
    );
  }

  function openAdminPanel(initialTab: 'layout' | 'logs'): void {
    if (!isAdminUser(currentUser)) return;
    if (activeConfig) {
      draftConfig = cloneConfig(activeConfig);
    }
    renderAdminLayoutEditor();
    switchAdminTab(initialTab);
    startAdminRealtimeLogs();
    window.__kangbasBukaAdminPanel?.();
  }

  function renderAuthUi(user: User | null): void {
    const adminActive = isAdminUser(user);
    const signedIn = Boolean(user && user.emailVerified);
    document.body.classList.toggle('is-admin-user', adminActive);
    document.body.classList.toggle('portal-terkunci', !signedIn);
    if (modalEl) {
      modalEl.classList.toggle('tersembunyi', signedIn);
    }
    if (signedIn) {
      setModalError('');
    }

    if (modalAuthBox) {
      if (signedIn && user) {
        modalAuthBox.classList.remove('is-hidden');
        modalAuthBox.innerHTML = `
          <div class="modal-user-card">
            ${
              user.photoURL
                ? `<img src="${escapeHtml(user.photoURL)}" alt="${escapeHtml(user.displayName || 'Pengguna')}" class="modal-user-avatar" referrerpolicy="no-referrer">`
                : `<div class="modal-user-avatar-fallback">${escapeHtml((user.displayName || user.email || 'G')[0].toUpperCase())}</div>`
            }
            <div class="modal-user-meta">
              <div class="modal-user-name">${escapeHtml(user.displayName || 'Pengguna Google')}</div>
              <div class="modal-user-email">${escapeHtml(user.email || '')}${adminActive ? ' · <strong>Admin</strong>' : ''}</div>
            </div>
          </div>
        `;
      } else {
        modalAuthBox.classList.add('is-hidden');
        modalAuthBox.innerHTML = '';
      }
    }

    if (btnLoginGate) {
      btnLoginGate.classList.toggle('is-hidden', signedIn);
    }
    if (btnMasukModal) {
      btnMasukModal.classList.toggle('is-hidden', !signedIn);
    }
    if (btnSwitchModal) {
      btnSwitchModal.classList.toggle('is-hidden', !signedIn);
    }

    if (topbarUserArea) {
      topbarUserArea.innerHTML = '';
      if (signedIn && user) {
        const chip = document.createElement('div');
        chip.className = 'topbar-user-chip';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'topbar-user-name';
        nameSpan.textContent = user.displayName || user.email || 'Akun Google';
        chip.appendChild(nameSpan);
        topbarUserArea.appendChild(chip);

        if (adminActive) {
          const adminBtn = document.createElement('button');
          adminBtn.type = 'button';
          adminBtn.id = 'btn-topbar-admin';
          adminBtn.className = 'btn-topbar-admin';
          adminBtn.textContent = '⚙️ Admin';
          adminBtn.title = 'Pengaturan Admin';
          adminBtn.addEventListener('click', () => openAdminPanel('layout'));
          topbarUserArea.appendChild(adminBtn);
        }

        const logoutBtn = document.createElement('button');
        logoutBtn.type = 'button';
        logoutBtn.id = 'btn-topbar-logout';
        logoutBtn.className = 'btn-topbar-logout';
        logoutBtn.textContent = 'Keluar';
        logoutBtn.addEventListener('click', () => {
          void handleLogout();
        });
        topbarUserArea.appendChild(logoutBtn);
      } else {
        const loginBtn = document.createElement('button');
        loginBtn.type = 'button';
        loginBtn.id = 'btn-topbar-login';
        loginBtn.className = 'btn-topbar-login';
        loginBtn.setAttribute('aria-label', 'Masuk dengan Google');
        loginBtn.innerHTML = '<span class="btn-masuk-kecil">klik</span><span class="btn-masuk-besar">MASUK</span>';
        loginBtn.addEventListener('click', () => {
          void handleGoogleLogin(true);
        });
        topbarUserArea.appendChild(loginBtn);
      }
    }

    if (adminQuickBanner) {
      adminQuickBanner.classList.toggle('is-hidden', !adminActive);
    }

    if (adminEmailEl) {
      adminEmailEl.textContent = adminActive && user?.email
        ? `Masuk sebagai Admin: ${user.email}`
        : 'Akses terbatas khusus Admin.';
    }

    if (!adminActive) {
      stopAdminRealtimeLogs();
      if (adminPanelEl?.classList.contains('aktif')) {
        window.__kangbasBukaBeranda?.();
      }
    }
  }

  async function loadInitialSiteConfig(): Promise<void> {
    if (!defaultConfigSnapshot) return;
    try {
      const snap = await getDoc(doc(db, 'site_config', 'portal'));
      if (snap.exists()) {
        activeConfig = mergeConfigWithDefaults(snap.data() as Partial<SiteConfig>, defaultConfigSnapshot);
        draftConfig = cloneConfig(activeConfig);
        applySiteConfigToDom(activeConfig);
      }
    } catch {
      // Fall back silently to default HTML config if not yet initialized
    }
  }

  function subscribeSiteConfig(): void {
    if (siteConfigUnsub || !defaultConfigSnapshot) return;
    siteConfigUnsub = onSnapshot(
      doc(db, 'site_config', 'portal'),
      (snap) => {
        if (!defaultConfigSnapshot) return;
        if (snap.exists()) {
          activeConfig = mergeConfigWithDefaults(snap.data() as Partial<SiteConfig>, defaultConfigSnapshot);
          applySiteConfigToDom(activeConfig);
          if (!adminPanelEl?.classList.contains('aktif')) {
            draftConfig = cloneConfig(activeConfig);
          }
        }
      },
      () => {
        // Ignore config listener error if signed out mid-flight
      }
    );
  }

  btnLoginGate?.addEventListener('click', () => {
    void handleGoogleLogin(true);
  });

  btnSwitchModal?.addEventListener('click', () => {
    void handleGoogleLogin(true);
  });

  btnTutupQris?.addEventListener('click', () => {
    qrisModalEl?.classList.add('tersembunyi');
    window.__kangbasPutarSambutan?.();
  });

  btnQuickLayout?.addEventListener('click', () => openAdminPanel('layout'));
  btnQuickLogs?.addEventListener('click', () => openAdminPanel('logs'));
  btnAdminKembali?.addEventListener('click', () => {
    if (window.history && window.history.back && window.location.hash === '#admin-panel') {
      window.history.back();
    } else {
      window.__kangbasBukaBeranda?.();
    }
  });

  tabLayoutBtn?.addEventListener('click', () => switchAdminTab('layout'));
  tabLogsBtn?.addEventListener('click', () => {
    switchAdminTab('logs');
    startAdminRealtimeLogs();
    renderAdminLogsView();
  });

  logsSearchInput?.addEventListener('input', renderAdminLogsView);

  btnSaveConfig?.addEventListener('click', async () => {
    if (!currentUser || !isAdminUser(currentUser) || !draftConfig || !defaultConfigSnapshot) return;

    draftConfig.brandTitle = (cfgBrandInput?.value || defaultConfigSnapshot.brandTitle).trim().slice(0, 80) || defaultConfigSnapshot.brandTitle;
    draftConfig.kickerText = (cfgKickerInput?.value || defaultConfigSnapshot.kickerText).trim().slice(0, 60) || defaultConfigSnapshot.kickerText;
    draftConfig.heroSubtitle = (cfgSubtitleInput?.value || defaultConfigSnapshot.heroSubtitle).trim().slice(0, 400) || defaultConfigSnapshot.heroSubtitle;
    draftConfig.welcomeTitle = (cfgWelcomeTitleInput?.value || defaultConfigSnapshot.welcomeTitle).trim().slice(0, 100) || defaultConfigSnapshot.welcomeTitle;
    draftConfig.welcomeMessage = (cfgWelcomeMsgInput?.value || defaultConfigSnapshot.welcomeMessage).trim().slice(0, 400) || defaultConfigSnapshot.welcomeMessage;
    const colsParsed = Number(cfgGridColsSelect?.value || 3);
    draftConfig.gridColumns = colsParsed >= 1 && colsParsed <= 4 ? colsParsed : 3;

    const cleanRooms = draftConfig.rooms.slice(0, 15).map((r, i) => {
      const fallback = defaultConfigSnapshot!.rooms.find((d) => d.id === r.id) || defaultConfigSnapshot!.rooms[i];
      return {
        id: r.id,
        roomLabel: (r.roomLabel || fallback?.roomLabel || r.id).trim().slice(0, 32),
        icon: (r.icon || fallback?.icon || '📦').trim().slice(0, 8),
        title: (r.title || fallback?.title || r.id).trim().slice(0, 100),
        author: (r.author || '').trim().slice(0, 80),
        desc: (r.desc || fallback?.desc || '').trim().slice(0, 360),
        buttonText: (r.buttonText || fallback?.buttonText || 'BUKA →').trim().slice(0, 60),
        visible: Boolean(r.visible),
      };
    });

    btnSaveConfig.disabled = true;
    btnSaveConfig.textContent = 'Menyimpan...';
    setConfigStatus('');

    const payload = {
      brandTitle: draftConfig.brandTitle,
      kickerText: draftConfig.kickerText,
      heroSubtitle: draftConfig.heroSubtitle,
      welcomeTitle: draftConfig.welcomeTitle,
      welcomeMessage: draftConfig.welcomeMessage,
      gridColumns: draftConfig.gridColumns,
      rooms: cleanRooms,
      updatedBy: (currentUser.email || 'admin').slice(0, 160),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'site_config', 'portal'), payload);
      activeConfig = mergeConfigWithDefaults(
        { ...payload, updatedBy: payload.updatedBy },
        defaultConfigSnapshot
      );
      applySiteConfigToDom(activeConfig);
      setConfigStatus('Pengaturan tata letak & nama berhasil disimpan dan diterapkan!', 'sukses');
    } catch (error) {
      setConfigStatus('Gagal menyimpan pengaturan. Pastikan Anda masuk sebagai Admin.', 'galat');
      handleFirestoreError(error, OperationType.WRITE, 'site_config/portal');
    } finally {
      btnSaveConfig.disabled = false;
      btnSaveConfig.textContent = '💾 Simpan & Terapkan Pengaturan';
    }
  });

  btnResetConfig?.addEventListener('click', async () => {
    if (!currentUser || !isAdminUser(currentUser) || !defaultConfigSnapshot) return;
    draftConfig = cloneConfig(defaultConfigSnapshot);
    renderAdminLayoutEditor();
    applySiteConfigToDom(draftConfig);
    setConfigStatus('Pratinjau direset ke standar. Tekan "Simpan & Terapkan Pengaturan" untuk menyimpan permanen.', 'info');
  });

  window.addEventListener('kangbas:room-change', (ev: Event) => {
    const customEv = ev as CustomEvent<{ panelId?: string; label?: string }>;
    const detail = customEv.detail || {};
    currentRoomLabel = detail.label || detail.panelId || 'Beranda';
    if (currentUser && currentUser.emailVerified) {
      if (detail.panelId && detail.panelId !== 'beranda' && detail.panelId !== 'admin-panel') {
        void recordVisitorActivity(currentUser, 'open_room', `Membuka ${currentRoomLabel}`, false);
      } else {
        void updatePresenceHeartbeat(currentUser, 'online');
      }
    }
  });

  window.addEventListener('pagehide', () => {
    if (currentUser && currentUser.emailVerified) {
      void updatePresenceHeartbeat(currentUser, 'offline');
    }
  });

  onAuthStateChanged(auth, (user) => {
    currentUser = user;
    renderAuthUi(user);
    if (user && user.emailVerified) {
      window.__kangbasSinkronLokasi?.();
      startHeartbeat(user);
      if (isExplicitLoginPending) {
        return;
      }
      maybeShowQrisModal(user, false);
      let alreadyLoggedSession = false;
      try {
        alreadyLoggedSession = sessionStorage.getItem(SESSION_LOGGED_KEY) === user.uid;
      } catch {
        alreadyLoggedSession = false;
      }
      if (!alreadyLoggedSession) {
        try {
          sessionStorage.setItem(SESSION_LOGGED_KEY, user.uid);
        } catch {
          // Ignore storage error
        }
        void recordVisitorActivity(user, 'visit_portal', 'Membuka Griyo Kangbas', true).catch(() => {});
      } else {
        void updatePresenceHeartbeat(user, 'online');
      }
    } else {
      qrisModalEl?.classList.add('tersembunyi');
      stopHeartbeat();
      stopAdminRealtimeLogs();
    }
  });

  void getRedirectResult(auth)
    .then(async (res) => {
      if (res?.user && res.user.emailVerified) {
        let alreadyLoggedSession = false;
        try {
          alreadyLoggedSession = sessionStorage.getItem(SESSION_LOGGED_KEY) === res.user.uid;
          sessionStorage.setItem(SESSION_LOGGED_KEY, res.user.uid);
        } catch {
          // Ignore storage error
        }
        modalEl?.classList.add('tersembunyi');
        maybeShowQrisModal(res.user, true);
        try {
          await recordVisitorActivity(
            res.user,
            'login',
            'Masuk Griyo Kangbas',
            !alreadyLoggedSession
          );
        } catch {
          // Structured error already logged by handleFirestoreError
        }
      }
    })
    .catch((err) => {
      const friendly = formatAuthErrorMessage(err);
      if (friendly) setModalError(friendly);
    });

  void loadInitialSiteConfig();
  subscribeSiteConfig();
  void testConnection();
}
