import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const AUTHOR_NAME_MIN = 1;
const AUTHOR_NAME_MAX = 60;
const MESSAGE_MIN = 2;
const MESSAGE_MAX = 600;
const ALLOWED_ROOM_TAGS = ['Umum', 'Kamar 01', 'Kamar 02', 'Kamar 03', 'Kamar 04', 'Kamar 05', 'Kamar 06', 'Kamar 07', 'Kamar 08', 'Kamar 09'] as const;
type RoomTag = (typeof ALLOWED_ROOM_TAGS)[number];
const ADMIN_EMAIL = 'niladonat2@gmail.com';

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

interface CommentRecord {
  id: string;
  authorId: string;
  authorName: string;
  roomTag: string;
  message: string;
  status: string;
  createdAtMs: number;
}

function formatWaktuIndonesia(ms: number): string {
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

function initKomentarSection(): void {
  const authBarEl = document.getElementById('komentar-auth-bar');
  const formEl = document.getElementById('komentar-form') as HTMLFormElement | null;
  const namaInputEl = document.getElementById('komentar-nama') as HTMLInputElement | null;
  const kamarSelectEl = document.getElementById('komentar-kamar') as HTMLSelectElement | null;
  const pesanInputEl = document.getElementById('komentar-pesan') as HTMLTextAreaElement | null;
  const charCountEl = document.getElementById('komentar-char-count');
  const btnSubmitEl = document.getElementById('btn-kirim-komentar') as HTMLButtonElement | null;
  const statusEl = document.getElementById('komentar-status');
  const countBadgeEl = document.getElementById('komentar-total-badge');
  const listEl = document.getElementById('komentar-list');

  if (!authBarEl || !formEl || !namaInputEl || !kamarSelectEl || !pesanInputEl || !btnSubmitEl || !listEl) {
    return;
  }

  let currentUser: User | null = null;
  let latestComments: CommentRecord[] = [];
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  function setStatus(text: string, jenis: 'info' | 'sukses' | 'galat' = 'info'): void {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = 'komentar-status ' + (text ? 'terlihat status-' + jenis : '');
  }

  function updateCharCounter(): void {
    if (!charCountEl || !pesanInputEl) return;
    const len = pesanInputEl.value.length;
    charCountEl.textContent = `${len} / ${MESSAGE_MAX}`;
  }

  function isCurrentUserAdmin(): boolean {
    return Boolean(
      currentUser &&
        currentUser.emailVerified &&
        currentUser.email === ADMIN_EMAIL
    );
  }

  function renderAuthBar(): void {
    if (!authBarEl || !formEl || !namaInputEl) return;
    authBarEl.innerHTML = '';

    if (currentUser) {
      const infoWrap = document.createElement('div');
      infoWrap.className = 'komentar-user-pill';

      const dot = document.createElement('span');
      dot.className = 'komentar-user-dot';
      dot.setAttribute('aria-hidden', 'true');

      const label = document.createElement('span');
      label.textContent = `Masuk sebagai ${currentUser.displayName || currentUser.email || 'Pengunjung'}`;

      infoWrap.appendChild(dot);
      infoWrap.appendChild(label);

      const logoutBtn = document.createElement('button');
      logoutBtn.type = 'button';
      logoutBtn.className = 'btn-komentar-logout';
      logoutBtn.textContent = 'Keluar';
      logoutBtn.addEventListener('click', () => {
        void signOut(auth);
      });

      authBarEl.appendChild(infoWrap);
      authBarEl.appendChild(logoutBtn);

      formEl.classList.remove('is-locked');
      if (!namaInputEl.value.trim() && currentUser.displayName) {
        namaInputEl.value = currentUser.displayName.slice(0, AUTHOR_NAME_MAX);
      }
      btnSubmitEl!.disabled = false;
    } else {
      const note = document.createElement('p');
      note.className = 'komentar-login-note';
      note.textContent = 'Masuk dengan akun Google untuk menulis komentar atau saran.';

      const loginBtn = document.createElement('button');
      loginBtn.type = 'button';
      loginBtn.className = 'btn-komentar-login';
      loginBtn.textContent = 'Masuk dengan Google untuk Berkomentar';
      loginBtn.addEventListener('click', async () => {
        setStatus('');
        try {
          await signInWithPopup(auth, provider);
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (!msg.includes('popup-closed-by-user')) {
            setStatus('Gagal masuk dengan Google. Silakan coba lagi.', 'galat');
          }
        }
      });

      authBarEl.appendChild(note);
      authBarEl.appendChild(loginBtn);
      formEl.classList.add('is-locked');
      btnSubmitEl!.disabled = true;
    }
  }

  function renderComments(): void {
    if (!listEl) return;
    listEl.innerHTML = '';

    if (countBadgeEl) {
      countBadgeEl.textContent = `${latestComments.length} Komentar`;
    }

    if (latestComments.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'komentar-empty';
      empty.textContent = 'Belum ada komentar. Jadilah yang pertama menulis komentar atau masukan untuk Alat Konten Gratis Kangbas!';
      listEl.appendChild(empty);
      return;
    }

    const adminActive = isCurrentUserAdmin();

    latestComments.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'komentar-item';

      const head = document.createElement('div');
      head.className = 'komentar-item-head';

      const metaLeft = document.createElement('div');
      metaLeft.className = 'komentar-item-meta';

      const authorEl = document.createElement('strong');
      authorEl.className = 'komentar-item-author';
      authorEl.textContent = item.authorName;

      const roomEl = document.createElement('span');
      roomEl.className = 'komentar-item-room';
      roomEl.textContent = item.roomTag;

      const timeEl = document.createElement('span');
      timeEl.className = 'komentar-item-time';
      timeEl.textContent = formatWaktuIndonesia(item.createdAtMs);

      metaLeft.appendChild(authorEl);
      metaLeft.appendChild(roomEl);
      metaLeft.appendChild(timeEl);
      head.appendChild(metaLeft);

      if (currentUser && (currentUser.uid === item.authorId || adminActive)) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-komentar-hapus';
        delBtn.textContent = 'Hapus';
        delBtn.addEventListener('click', async () => {
          delBtn.disabled = true;
          try {
            await deleteDoc(doc(db, 'comments', item.id));
            setStatus('Komentar berhasil dihapus.', 'sukses');
          } catch (error) {
            setStatus('Gagal menghapus komentar.', 'galat');
            handleFirestoreError(error, OperationType.DELETE, `comments/${item.id}`);
          } finally {
            delBtn.disabled = false;
          }
        });
        head.appendChild(delBtn);
      }

      const body = document.createElement('p');
      body.className = 'komentar-item-body';
      body.textContent = item.message;

      card.appendChild(head);
      card.appendChild(body);
      listEl.appendChild(card);
    });
  }

  pesanInputEl.addEventListener('input', updateCharCounter);
  updateCharCounter();

  formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    setStatus('');

    if (!currentUser) {
      setStatus('Silakan masuk dengan Google terlebih dahulu.', 'galat');
      return;
    }

    if (!currentUser.emailVerified) {
      setStatus('Akun Google Anda perlu verifikasi email untuk mengirim komentar.', 'galat');
      return;
    }

    const cleanName = namaInputEl.value.trim().slice(0, AUTHOR_NAME_MAX);
    const cleanMessage = pesanInputEl.value.trim();
    const rawRoom = kamarSelectEl.value as RoomTag;
    const roomTag: RoomTag = ALLOWED_ROOM_TAGS.includes(rawRoom) ? rawRoom : 'Umum';

    if (cleanName.length < AUTHOR_NAME_MIN) {
      setStatus('Nama tidak boleh kosong.', 'galat');
      namaInputEl.focus();
      return;
    }

    if (cleanMessage.length < MESSAGE_MIN || cleanMessage.length > MESSAGE_MAX) {
      setStatus(`Panjang komentar harus antara ${MESSAGE_MIN} sampai ${MESSAGE_MAX} karakter.`, 'galat');
      pesanInputEl.focus();
      return;
    }

    btnSubmitEl.disabled = true;
    btnSubmitEl.textContent = 'Mengirim...';

    const path = 'comments';
    try {
      await addDoc(collection(db, path), {
        authorId: currentUser.uid,
        authorName: cleanName,
        roomTag,
        message: cleanMessage,
        status: 'published',
        createdAt: serverTimestamp(),
      });
      pesanInputEl.value = '';
      updateCharCounter();
      setStatus('Terima kasih! Komentar Anda berhasil dikirim.', 'sukses');
    } catch (error) {
      setStatus('Gagal mengirim komentar. Silakan coba beberapa saat lagi.', 'galat');
      handleFirestoreError(error, OperationType.CREATE, path);
    } finally {
      btnSubmitEl.disabled = !currentUser;
      btnSubmitEl.textContent = 'Kirim Komentar →';
    }
  });

  onAuthStateChanged(auth, (user) => {
    currentUser = user;
    renderAuthBar();
    renderComments();
  });

  const commentsQuery = query(collection(db, 'comments'), where('status', '==', 'published'));
  onSnapshot(
    commentsQuery,
    (snapshot) => {
      const parsed: CommentRecord[] = snapshot.docs.map((snap) => {
        const data = snap.data();
        const ts = data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : 0;
        return {
          id: snap.id,
          authorId: typeof data.authorId === 'string' ? data.authorId : '',
          authorName: typeof data.authorName === 'string' ? data.authorName : 'Pengunjung',
          roomTag: typeof data.roomTag === 'string' ? data.roomTag : 'Umum',
          message: typeof data.message === 'string' ? data.message : '',
          status: typeof data.status === 'string' ? data.status : 'published',
          createdAtMs: ts,
        };
      });
      parsed.sort((a, b) => b.createdAtMs - a.createdAtMs);
      latestComments = parsed;
      renderComments();
    },
    (error) => {
      setStatus('Tidak dapat memuat daftar komentar saat ini.', 'galat');
      handleFirestoreError(error, OperationType.LIST, 'comments');
    }
  );

  void testConnection();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initKomentarSection);
} else {
  initKomentarSection();
}
