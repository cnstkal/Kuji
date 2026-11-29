import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  getFirestore, collection, addDoc, getDocs, doc,
  updateDoc, deleteDoc, setDoc, getDoc, query, orderBy, where,
  onSnapshot, serverTimestamp, increment, writeBatch
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, deleteUser, reauthenticateWithCredential,
  EmailAuthProvider, browserLocalPersistence, browserSessionPersistence,
  setPersistence
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

// ── Firebase ──
const firebaseConfig = {
  apiKey: "AIzaSyBafQDv-J-6t0P8-es8VTVJ-liO1sYb9Lk",
  authDomain: "kuji-9b614.firebaseapp.com",
  projectId: "kuji-9b614",
  storageBucket: "kuji-9b614.firebasestorage.app",
  messagingSenderId: "206867619538",
  appId: "1:206867619538:web:8b2c20fe05f41afa47570b"
};
const fbApp = initializeApp(firebaseConfig);
const db = getFirestore(fbApp);
const auth = getAuth(fbApp);

// ── Cloudinary ──
const CLOUD = "dbljkloal";
const PRESET = "Everything";

// ── Admin password ──
// 모든 기기에서 동일하게 적용되도록 Firestore(settings.global)에 저장합니다.
// (예전 버전에서 쓰던 localStorage 값이 있으면 최초 1회 마이그레이션에 사용)
const LEGACY_LOCAL_ADMIN_PW = localStorage.getItem("kuji_admin_pw");
const LEGACY_LOCAL_ADMIN_PW_DISABLED = localStorage.getItem("kuji_admin_pw_disabled") === "true";

// ── Grade meta ──
const GRADE_META = {
  SSR: { color: "#FFD700", glow: "glow-ssr", bg: "#FFD70022" },
  SR:  { color: "#C084FC", glow: "glow-sr",  bg: "#C084FC22" },
  R:   { color: "#60A5FA", glow: "glow-r",   bg: "#60A5FA22" },
  N:   { color: "#94A3B8", glow: "glow-n",   bg: "#94A3B822" },
};
const GRADE_ORDER = { SSR:0, SR:1, R:2, N:3 };

// 관리자가 직접 지정한 순서(order)가 있으면 그 순서로, 없으면 기존 방식(최신 추가순)으로 정렬
function sortedKujiTypes(arr) {
  const list = [...arr];
  const hasOrder = list.length > 0 && list.every(k => typeof k.order === "number");
  if (hasOrder) list.sort((a, b) => a.order - b.order);
  else list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return list;
}

// ── State ──
let products = [];
let kujiTypes = []; // list of { id, name, desc, price, active }
let currentKujiId = null; // selected kuji type id
let settings = {
  title: "IDOL KUJI",
  subtitle: "당신의 운명을 뽑아보세요",
  price: 3000,
  queueMax: 10,
  notice: "",
  adminPw: LEGACY_LOCAL_ADMIN_PW || "2026",
  adminPwDisabled: LEGACY_LOCAL_ADMIN_PW_DISABLED
};
let adminPwSettingsLoaded = false;
let lastOneEligible = false; // 통털이(슬롯1~끝 전체를 한번에) 성공 시에만 true
let userDraws = [];
let currentUser = null;
let userId = null;
let userProfile = null;  // { points, warnings, email, ... }
let isAdmin = false;
let isAuthMode = "login";
let editId = null;
let currentImageUrl = "";
let isDrawing = false;
let isBoardOpen = false;
let selectedSlots = new Set();
let drawnSlots = new Set();  // for current session
let sessionDrawnCount = 0;   // how many slots used in current session
let totalSlots = 200;
let sessionStartSlot = 0;    // offset for current board reset cycle
let adminMsgTargetUid = null;
let slotMap = {};  // { slotIdx: productId } — 미리 배정된 슬롯맵
let debugMode = localStorage.getItem("kuji_debug_mode") === "true";
let adminMsgTargetEmail = null;
let queueUnsub = null;
// ── New feature state ──
let lastOneProduct = null; // { name, desc } from Firestore settings

// ── Failsafe: if Firebase never responds (blocked network, etc), force-hide loading ──
setTimeout(() => {
  const el = document.getElementById("loading");
  if (el && el.style.display !== "none") {
    console.warn("Firebase 응답 지연 - 강제로 로딩 화면을 닫습니다.");
    el.style.display = "none";
    document.getElementById("tab-draw").style.display = "block";
    document.getElementById("nav-draw").className = "nav-btn active";
    try { renderDrawTab(); } catch(e) { console.error(e); }
  }
}, 8000);

// ── Restore admin session on reload ──
if (localStorage.getItem("kuji_admin_session") === "true") {
  isAdmin = true;
}

// ── Auth state ──
onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  try {
    if (user) {
      userId = user.uid;
      document.getElementById("user-email-badge").textContent = user.email.split("@")[0];
      document.getElementById("user-email-badge").style.display = "";
      document.getElementById("point-badge").style.display = "";
      document.getElementById("login-btn").style.display = "none";
      // Load user profile
      try {
        await ensureUserProfile(user);
      } catch(e) {
        console.error("ensureUserProfile error:", e);
      }
      await loadAll();
      try {
        setupInboxListener();
      } catch(e) {
        console.error("setupInboxListener error:", e);
      }
      // SSR 실시간 피드
      try { startSsrFeed(); } catch(e) {}
    } else {
      userId = null;
      userProfile = null;
      userDraws = [];
      document.getElementById("user-email-badge").style.display = "none";
      document.getElementById("point-badge").style.display = "none";
      document.getElementById("login-btn").style.display = "";
      await loadAll();
    }
  } catch(e) {
    console.error("onAuthStateChanged error:", e);
  } finally {
    document.getElementById("loading").style.display = "none";
    // Show tabs (they are hidden by default)
    document.getElementById("tab-draw").style.display = "block";
    document.getElementById("nav-draw").className = "nav-btn active";
    try { renderDrawTab(); } catch(e) { console.error("renderDrawTab error:", e); }
    try { renderCollectionTab(); } catch(e) { console.error("renderCollectionTab error:", e); }
    try { renderMyPage(); } catch(e) { console.error("renderMyPage error:", e); }
    if (isAdmin) {
      document.getElementById("nav-admin").style.display = "";
      document.getElementById("admin-logout-btn").style.display = "";
      try { renderAdminTab(); } catch(e) { console.error("renderAdminTab error:", e); }
    }
  }
});

async function ensureUserProfile(user) {
  const ref = doc(db, "users", user.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      email: user.email,
      points: 0,
      warnings: 0,
      createdAt: Date.now()
    });
    userProfile = { points: 0, warnings: 0, email: user.email };
  } else {
    userProfile = snap.data();
  }
  updatePointBadge();
}

function updatePointBadge() {
  if (!userProfile) return;
  if (debugMode) {
    document.getElementById("point-badge").textContent = "🛠️ ∞P";
    document.getElementById("my-points").textContent = "∞P (디버그)";
  } else {
    document.getElementById("point-badge").textContent = `💎 ${(userProfile.points || 0).toLocaleString()}P`;
    document.getElementById("my-points").textContent = `${(userProfile.points || 0).toLocaleString()}P`;
  }
}

// ── Inbox listener ──
let inboxUnsub = null;
function setupInboxListener() {
  if (!userId) return;
  if (inboxUnsub) inboxUnsub();
  const q = query(collection(db, "users", userId, "messages"), orderBy("sentAt", "desc"));
  inboxUnsub = onSnapshot(q, (snap) => {
    const msgs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderInbox(msgs);
  });
}

function renderInbox(msgs) {
  const card = document.getElementById("inbox-card");
  const list = document.getElementById("inbox-list");
  if (!msgs.length) { card.style.display = "none"; return; }
  card.style.display = "";
  const visible = msgs.slice(0, 4);
  const overflow = msgs.slice(4);
  if (overflow.length && userId) {
    // Auto-delete older messages beyond the most recent 4
    overflow.forEach(m => {
      deleteDoc(doc(db, "users", userId, "messages", m.id)).catch(() => {});
    });
  }
  list.innerHTML = visible.map(m => `
    <div class="msg-row">
      <div class="msg-row-from">📨 관리자</div>
      <div class="msg-row-text">${escHtml(m.text)}</div>
      <div class="msg-row-time">${new Date(m.sentAt).toLocaleString("ko-KR")}</div>
    </div>
  `).join("");
}

// ── Load data ──
async function loadAll() {
  try {
    const [pSnap, sSnap, kSnap] = await Promise.all([
      getDocs(collection(db, "products")),
      getDoc(doc(db, "settings", "global")),
      getDocs(collection(db, "kujiTypes"))
    ]);
    const allProducts = pSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    // createdAt 있는 건 최신순, 없는 기존 상품은 맨 아래
    allProducts.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    window._allProductsAdmin = allProducts;
    kujiTypes = kSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    kujiTypes.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    // Filter products by current kuji type
    if (currentKujiId) {
      products = allProducts.filter(p => p.kujiId === currentKujiId);
    } else {
      products = allProducts;
    }
    if (sSnap.exists()) {
      Object.assign(settings, sSnap.data());
      if (sSnap.data().lastOneProduct) lastOneProduct = sSnap.data().lastOneProduct;
    }
    // 기존에 이 기기(localStorage)에만 저장돼 있던 관리자 비밀번호를
    // Firestore(settings.global)에 아직 한 번도 옮기지 않았다면 1회 마이그레이션
    if (!adminPwSettingsLoaded) {
      adminPwSettingsLoaded = true;
      if (!sSnap.exists() || sSnap.data().adminPw === undefined) {
        try { await setDoc(doc(db, "settings", "global"), { adminPw: settings.adminPw, adminPwDisabled: settings.adminPwDisabled }, { merge: true }); } catch(e) {}
      }
    }

    if (userId) {
      const dSnap = await getDocs(query(collection(db, "draws", userId, "items"), orderBy("drawnAt", "desc")));
      userDraws = dSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      // Reload user profile (points may have changed)
      const uSnap = await getDoc(doc(db, "users", userId));
      if (uSnap.exists()) { userProfile = uSnap.data(); updatePointBadge(); }
    }
    // Load session state (drawnSlots persisted per session in Firestore)
    if (userId) await loadSessionState();
  } catch(e) {
    console.error("loadAll error:", e);
  }
}

// ── Session state ──
function sessionDocId() {
  return currentKujiId ? `kuji_${currentKujiId}` : "global";
}

async function loadSessionState() {
  try {
    const sRef = doc(db, "sessions", sessionDocId());
    const sSnap = await getDoc(sRef);
    const kt = kujiTypes.find(k => k.id === currentKujiId);
    totalSlots = (kt && kt.slots) ? kt.slots : 200;
    if (sSnap.exists()) {
      const d = sSnap.data();
      drawnSlots = new Set(d.drawnSlots || []);
      slotMap = d.slotMap || {};  // { "0": productId, "1": productId, ... }
      if (drawnSlots.size >= totalSlots) {
        await resetSession();
      } else if (!d.slotMap || Object.keys(d.slotMap).length === 0) {
        // slotMap 없으면 새로 배정
        await generateSlotMap();
      }
    } else {
      await setDoc(sRef, { drawnSlots: [], sessionNum: 1, slotMap: {} });
      drawnSlots = new Set();
      slotMap = {};
      await generateSlotMap();
    }
  } catch(e) { console.warn("session load err", e); }
}

// 슬롯에 상품 미리 배정 (진짜 쿠지처럼)
async function generateSlotMap() {
  const kt = kujiTypes.find(k => k.id === currentKujiId);
  totalSlots = (kt && kt.slots) ? kt.slots : 200;

  // 반드시 현재 쿠지판의 상품만 쓰도록 Firestore에서 직접 조회
  let kujiProducts = products.filter(p => p.kujiId === currentKujiId);

  // products가 아직 안 로딩됐거나 필터 결과가 비어있으면 Firestore fallback
  if (!kujiProducts.length && currentKujiId) {
    try {
      const pSnap = await getDocs(query(
        collection(db, "products"),
        where("kujiId", "==", currentKujiId)
      ));
      kujiProducts = pSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch(e) { console.warn("product fetch fallback err", e); }
  }

  // 재고 기반으로 슬롯 풀 만들기: remaining 수만큼 해당 productId를 넣음
  const pool = [];
  for (const p of kujiProducts) {
    const rem = (p.remaining !== undefined ? p.remaining : p.count) || 0;
    for (let i = 0; i < rem; i++) pool.push(p.id);
  }

  // 풀이 비어있으면 배정 불가
  if (!pool.length) { slotMap = {}; return; }

  // 슬롯 수보다 재고가 적으면 풀을 반복해서 채움
  const filled = [];
  while (filled.length < totalSlots) {
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    filled.push(...shuffled);
  }
  const slotPool = filled.slice(0, totalSlots);

  // 최종 셔플 (Fisher-Yates)
  for (let i = slotPool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [slotPool[i], slotPool[j]] = [slotPool[j], slotPool[i]];
  }

  slotMap = {};
  for (let i = 0; i < totalSlots; i++) {
    slotMap[String(i)] = slotPool[i];
  }

  // Firestore에 저장
  try {
    const sRef = doc(db, "sessions", sessionDocId());
    await updateDoc(sRef, { slotMap });
  } catch(e) { console.warn("slotMap save err", e); }
}

async function saveSessionState() {
  try {
    const sRef = doc(db, "sessions", sessionDocId());
    await updateDoc(sRef, { drawnSlots: [...drawnSlots] });
    // slotMap은 generateSlotMap에서 별도 저장하므로 여기선 drawnSlots만
  } catch(e) {}
}

async function resetSession() {
  const sRef = doc(db, "sessions", sessionDocId());
  const snap = await getDoc(sRef);
  const num = snap.exists() ? (snap.data().sessionNum || 1) + 1 : 1;
  await setDoc(sRef, { drawnSlots: [], sessionNum: num, slotMap: {} });
  drawnSlots = new Set();
  slotMap = {};
  selectedSlots = new Set();
  // Reset remaining stock for this kuji type only
  const pDocs = await getDocs(collection(db, "products"));
  const batch = writeBatch(db);
  pDocs.docs.forEach(d => {
    const pd = d.data();
    if (!currentKujiId || pd.kujiId === currentKujiId) {
      batch.update(doc(db, "products", d.id), { remaining: pd.count });
    }
  });
  await batch.commit();
  await loadAll();
  // 재고 리셋 후 슬롯맵 재생성
  await generateSlotMap();
}

async function getSessionNum() {
  try {
    const snap = await getDoc(doc(db, "sessions", sessionDocId()));
    return snap.exists() ? (snap.data().sessionNum || 1) : 1;
  } catch { return 1; }
}

// ── Queue system ──
// 대기 신청 후 일정 시간(연결 끊김 등으로) 응답이 없으면 자동으로 정리해서,
// 실제로는 아무도 대기하지 않는데 "대기 있음"으로 잘못 표시되는 문제를 막습니다.
const QUEUE_STALE_MS = 10 * 60 * 1000; // 10분

async function cleanupStaleQueueEntries(entries) {
  const now = Date.now();
  const stale = entries.filter(e => now - (e.lastSeenAt || e.requestedAt || 0) > QUEUE_STALE_MS);
  if (stale.length) {
    try {
      const batch = writeBatch(db);
      stale.forEach(e => batch.delete(doc(db, "queue", "list", "entries", e.id)));
      await batch.commit();
    } catch(e) {}
  }
  return entries.filter(e => now - (e.lastSeenAt || e.requestedAt || 0) <= QUEUE_STALE_MS);
}

async function checkQueue() {
  // Check if someone else is currently "active"
  try {
    const qSnap = await getDoc(doc(db, "queue", "state"));
    if (!qSnap.exists()) return { active: false };
    const d = qSnap.data();
    const now = Date.now();
    // If activeUntil is in future and not current user
    if (d.activeUid && d.activeUid !== userId && d.activeUntil > now) {
      return { active: true, activeUid: d.activeUid };
    }
    return { active: false };
  } catch { return { active: false }; }
}

async function claimSession() {
  // Claim 30 minutes of active time
  const until = Date.now() + 30 * 60 * 1000;
  await setDoc(doc(db, "queue", "state"), { activeUid: userId, activeUntil: until });
}

let myQueueDocId = null;
let queueCheckInterval = null;

async function requestQueue() {
  if (!userId) { alert("로그인이 필요해요"); return; }
  try {
    // 이미 대기 중인지 확인
    const existing = await getDocs(query(
      collection(db, "queue", "list", "entries"),
      where("uid", "==", userId)
    ));
    if (!existing.empty) {
      myQueueDocId = existing.docs[0].id;
    } else {
      const ref = await addDoc(collection(db, "queue", "list", "entries"), {
        uid: userId,
        email: currentUser.email,
        requestedAt: Date.now(),
        lastSeenAt: Date.now()
      });
      myQueueDocId = ref.id;
    }
    // UI 전환: 신청 버튼 숨기고 대기 중 UI 표시
    document.getElementById("queue-action-btns").style.display = "none";
    document.getElementById("queue-joined-btns").style.display = "flex";
    document.getElementById("queue-wait-info").style.display = "";
    // 대기 정보 업데이트 시작
    await updateQueueInfo();
    if (queueCheckInterval) clearInterval(queueCheckInterval);
    queueCheckInterval = setInterval(async () => {
      await updateQueueInfo();
    }, 10000);
  } catch(e) { alert("대기 신청 실패: " + e.message); }
}

async function updateQueueInfo() {
  try {
    const snap = await getDocs(query(
      collection(db, "queue", "list", "entries"),
      orderBy("requestedAt", "asc")
    ));
    let entries = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    entries = await cleanupStaleQueueEntries(entries); // 끊긴 접속(유령 대기) 자동 정리
    const myIdx = entries.findIndex(e => e.uid === userId);
    if (myIdx === -1) {
      // 대기 목록에서 사라짐 = 내 차례이거나 취소됨
      clearQueueWatcher();
      document.getElementById("queue-banner").style.display = "none";
      // 바로 입장
      if (userId && currentKujiId) {
        await claimSession();
        isBoardOpen = true;
        document.getElementById("board-view").style.display = "block";
        document.getElementById("enter-board-btn").style.display = "none";
        try { document.querySelector(".enter-board-wrap > div").style.display = "none"; } catch(e) {}
        document.getElementById("results-area").style.display = "none";
        selectedSlots = new Set();
        renderKujiBoard();
      }
      return;
    }
    const position = myIdx + 1; // 1-based
    const ahead = myIdx; // 나 앞에 있는 사람 수
    // 실제로 대기 중인 사람은 살아있다는 신호(heartbeat)를 남겨서 자동 정리 대상이 되지 않게 함
    try { await updateDoc(doc(db, "queue", "list", "entries", entries[myIdx].id), { lastSeenAt: Date.now() }); } catch(e) {}
    const posText = document.getElementById("queue-position-text");
    const etaText = document.getElementById("queue-eta-text");
    if (posText) posText.textContent = ahead === 0 ? "🎉 곧 내 차례예요!" : `대기 ${position}번째 (앞에 ${ahead}명)`;
    // 예상 대기 시간 (1명당 평균 5~15분 가정, 중간값 10분)
    if (etaText) {
      if (ahead === 0) {
        etaText.textContent = "잠시 후 뽑기를 시작할 수 있어요";
      } else {
        const estMin = ahead * 10;
        etaText.textContent = `예상 대기 시간 약 ${estMin}분`;
      }
    }
  } catch(e) { console.warn("queue info error", e); }
}

async function checkMyQueueTurn() {
  await updateQueueInfo();
}

async function cancelQueueRequest() {
  if (!confirm("대기를 취소할까요?")) return;
  try {
    if (myQueueDocId) {
      await deleteDoc(doc(db, "queue", "list", "entries", myQueueDocId));
      myQueueDocId = null;
    } else {
      // uid로 찾아서 삭제
      const snap = await getDocs(query(
        collection(db, "queue", "list", "entries"),
        where("uid", "==", userId)
      ));
      const batch = writeBatch(db);
      snap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
    clearQueueWatcher();
    document.getElementById("queue-banner").style.display = "none";
    document.getElementById("queue-action-btns").style.display = "flex";
    document.getElementById("queue-joined-btns").style.display = "none";
    document.getElementById("queue-wait-info").style.display = "none";
  } catch(e) { alert("취소 실패: " + e.message); }
}

function clearQueueWatcher() {
  if (queueCheckInterval) { clearInterval(queueCheckInterval); queueCheckInterval = null; }
  myQueueDocId = null;
}

window.checkMyQueueTurn = checkMyQueueTurn;
window.cancelQueueRequest = cancelQueueRequest;

// ── Theme ──
let isDark = true;
function toggleTheme() {
  isDark = !isDark;
  document.body.className = isDark ? "" : "light";
  document.getElementById("theme-btn").textContent = isDark ? "☀️" : "🌙";
}
window.toggleTheme = toggleTheme;

// ── Tab switch ──
function switchTab(name) {
  ["draw","collection","mypage","admin"].forEach(t => {
    const el = document.getElementById(`tab-${t}`);
    if (el) el.style.display = "none";
    const nb = document.getElementById(`nav-${t}`);
    if (nb) nb.className = "nav-btn";
  });
  const tabEl = document.getElementById(`tab-${name}`);
  if (tabEl) tabEl.style.display = "block";
  const nb = document.getElementById(`nav-${name}`);
  if (nb) nb.className = name === "admin" ? "nav-btn admin-active" : "nav-btn active";
  if (name === "collection") renderCollectionTab();
  if (name === "mypage") renderMyPage();
  if (name === "admin") renderAdminTab();
}
window.switchTab = switchTab;

// ── Render draw tab ──
async function renderDrawTab() {
  document.getElementById("kuji-title").textContent = settings.title;
  document.getElementById("kuji-subtitle").textContent = settings.subtitle;
  // Price from current kuji type
  const kt = kujiTypes.find(k => k.id === currentKujiId);
  const curPrice = kt ? (kt.price || 0) : 0;
  document.getElementById("kuji-price-display").textContent = curPrice.toLocaleString();
  renderKujiTypeSelector();
  if (document.getElementById("s-title")) {
    document.getElementById("s-title").value = settings.title;
    document.getElementById("s-subtitle").value = settings.subtitle;
    document.getElementById("s-queue-max").value = settings.queueMax || 10;
    // fake queue admin fields
    const fqSel = document.getElementById("s-fake-queue");
    if (fqSel) {
      fqSel.value = settings.fakeQueue || "off";
      toggleFakeQueueSettings();
    }
    const fqMin = document.getElementById("s-fake-min");
    if (fqMin) fqMin.value = settings.fakeQueueMin || 3;
    const fqMax = document.getElementById("s-fake-max");
    if (fqMax) fqMax.value = settings.fakeQueueMax || 15;
    const fsMin = document.getElementById("s-fake-speed-min");
    if (fsMin) fsMin.value = settings.fakeSpeedMin || 8;
    const fsMax = document.getElementById("s-fake-speed-max");
    if (fsMax) fsMax.value = settings.fakeSpeedMax || 25;
  }

  // Notice
  const noticeBanner = document.getElementById("global-notice");
  if (settings.notice) {
    noticeBanner.style.display = "flex";
    document.getElementById("global-notice-text").textContent = settings.notice;
  } else {
    noticeBanner.style.display = "none";
  }

  // Grade grid
  const gg = document.getElementById("grade-grid");
  gg.innerHTML = "";
  Object.entries(GRADE_META).forEach(([g, m]) => {
    const cnt = products.filter(p => p.grade === g && (p.remaining ?? p.count) > 0)
      .reduce((a, b) => a + (b.remaining ?? b.count), 0);
    const el = document.createElement("div");
    el.className = "grade-card";
    el.style.border = `1px solid ${m.color}44`;
    el.innerHTML = `<div class="grade-label" style="color:${m.color}">${g}</div><div class="grade-count">${cnt}</div><div class="grade-sub">남음</div>`;
    gg.appendChild(el);
  });

  // Products preview - only for selected kuji type
  const pg = document.getElementById("products-preview");
  const productsSection = pg.closest(".products-section");
  pg.innerHTML = "";
  if (!currentKujiId) {
    productsSection.style.display = "none";
  } else {
    productsSection.style.display = "";
    const sortedProducts = [...products].sort((a,b) => {
      const gd = (GRADE_ORDER[a.grade]??9)-(GRADE_ORDER[b.grade]??9);
      if (gd !== 0) return gd;
      const ra = a.remaining ?? a.count ?? 0;
      const rb = b.remaining ?? b.count ?? 0;
      if (ra !== rb) return ra - rb;
      return (a.name||"").localeCompare(b.name||"");
    });
    sortedProducts.forEach(p => {
    const meta = GRADE_META[p.grade] || GRADE_META.N;
    const remaining = p.remaining ?? p.count;
    const el = document.createElement("div");
    el.className = "prod-card";
    el.style.border = `1px solid ${meta.color}33`;
    const imgHtml = p.imageUrl
      ? `<img class="prod-card-img" src="${p.imageUrl}" alt="${p.name}" loading="lazy"/>`
      : `<div class="prod-card-no-img" style="background:${meta.color}11">🎁</div>`;
    el.innerHTML = `
      <div class="prod-card-img-wrap">${imgHtml}</div>
      ${remaining <= 0 ? `<div class="prod-sold-badge">SOLD OUT</div>` : ""}
      <div class="prod-card-body">
        <div class="prod-card-grade" style="color:${meta.color}">${p.grade}</div>
        <div class="prod-card-name">${p.name}</div>
        <div class="prod-card-remain">재고 ${remaining}/${p.count}</div>
      </div>
    `;
      pg.appendChild(el);
    });
  }

  // Session info
  const kt2 = kujiTypes.find(k => k.id === currentKujiId);
  totalSlots = (kt2 && kt2.slots) ? kt2.slots : 200;
  const remain = totalSlots - drawnSlots.size;
  document.getElementById("remain-slots-main").textContent = remain;
  const sNum = await getSessionNum();
  document.getElementById("session-num-display").textContent = sNum;

  // Enter button
  const btn = document.getElementById("enter-board-btn");
  const hint = document.getElementById("enter-btn-hint");
  if (!userId) {
    btn.disabled = true;
    hint.textContent = "로그인 후 이용 가능합니다";
    hint.style.display = "";
  } else if (!currentKujiId) {
    btn.disabled = true;
    hint.textContent = "위에서 쿠지 종류를 먼저 선택하세요";
    hint.style.display = "";
  } else {
    btn.disabled = false;
    hint.textContent = `현재 ${remain}개 슬롯 남음`;
    hint.style.display = "";
  }

  // Board if open
  if (isBoardOpen) renderKujiBoard();
}

// ── Enter / exit board ──
async function enterBoard() {
  if (!userId) { showLoginModal(); return; }
  if (!currentKujiId) { alert("뽑기 종류를 먼저 선택해주세요"); return; }

  // Fake queue mode
  if (settings.fakeQueue === "on") {
    enterFakeQueue();
    return;
  }

  // Check queue
  const qState = await checkQueue();
  if (qState.active) {
    document.getElementById("queue-banner").style.display = "block";
    document.getElementById("queue-banner-sub").textContent = "현재 다른 분이 진행 중입니다. 대기를 신청하면 순서가 되면 알려드려요.";
    return;
  }
  // Claim session
  await claimSession();

  isBoardOpen = true;
  document.getElementById("board-view").style.display = "block";
  document.getElementById("enter-board-btn").style.display = "none";
  document.querySelector(".enter-board-wrap > div").style.display = "none";
  document.getElementById("results-area").style.display = "none";
  selectedSlots = new Set();
  renderKujiBoard();
}

async function exitBoard() {
  isBoardOpen = false;
  lastOneEligible = false;
  document.getElementById("board-view").style.display = "none";
  document.getElementById("enter-board-btn").style.display = "";
  document.querySelector(".enter-board-wrap > div").style.display = "";
  selectedSlots = new Set();
  // 내가 잡고 있던 "진행 중" 락을 풀어줘서 다른 사람이 바로 들어올 수 있게 함
  try {
    const qSnap = await getDoc(doc(db, "queue", "state"));
    if (qSnap.exists() && qSnap.data().activeUid === userId) {
      await setDoc(doc(db, "queue", "state"), { activeUid: null, activeUntil: 0 });
    }
  } catch(e) {}
}
window.exitBoard = exitBoard;
window.enterBoard = enterBoard;

// ── Render board ──
async function renderKujiBoard() {
  const remain = totalSlots - drawnSlots.size;
  document.getElementById("board-remain-slots").textContent = remain;
  const sNum = await getSessionNum();
  document.getElementById("board-session-num").textContent = sNum;

  // Queue max limit warn
  const hasQueue = await checkQueueHasOthers();
  const limitWarn = document.getElementById("board-limit-warn");
  const qMax = settings.queueMax || 10;
  if (hasQueue) {
    limitWarn.style.display = "";
    limitWarn.textContent = `대기 있음: 최대 ${qMax}판`;
  } else {
    limitWarn.style.display = "none";
  }

  const grid = document.getElementById("kujiboard-grid");
  grid.innerHTML = "";
  for (let i = 0; i < totalSlots; i++) {
    const slot = document.createElement("div");
    const isDrawn = drawnSlots.has(i);
    const isSel = selectedSlots.has(i);
    slot.className = "slot" + (isDrawn ? " drawn" : isSel ? " selected" : "");
    slot.dataset.idx = i;
    slot.innerHTML = `<span class="slot-num">${String(i+1).padStart(3,"0")}</span>`;
    if (!isDrawn) slot.onclick = () => toggleSlot(i);
    grid.appendChild(slot);
  }
  updateOpenBtn();
}

async function checkQueueHasOthers() {
  try {
    const snap = await getDocs(collection(db, "queue", "list", "entries"));
    let entries = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    entries = await cleanupStaleQueueEntries(entries);
    return entries.some(e => e.uid !== userId);
  } catch { return false; }
}

function randomSelectSlots() {
  lastOneEligible = false;
  // Clear current selection
  selectedSlots.forEach(idx => {
    const el = document.querySelector(`#kujiboard-grid .slot[data-idx="${idx}"]`);
    if (el) el.className = "slot";
  });
  selectedSlots.clear();

  // Pick up to 10 available slots randomly
  const available = [];
  for (let i = 0; i < totalSlots; i++) {
    if (!drawnSlots.has(i)) available.push(i);
  }
  // Shuffle
  for (let i = available.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [available[i], available[j]] = [available[j], available[i]];
  }
  const picks = available.slice(0, 10);
  picks.forEach(idx => {
    selectedSlots.add(idx);
    const el = document.querySelector(`#kujiboard-grid .slot[data-idx="${idx}"]`);
    if (el) el.className = "slot selected";
  });
  playSound("select");
  updateOpenBtn();
}
window.randomSelectSlots = randomSelectSlots;

function selectAllSlots() {
  // 전체 슬롯 선택 (통털이) — 판이 시작부터(드로우된 슬롯이 0개) 일 때 한 번에 전체를 선택해야만
  // 라스트원상 자격이 주어짐
  lastOneEligible = (drawnSlots.size === 0);
  selectedSlots.forEach(idx => {
    const el = document.querySelector(`#kujiboard-grid .slot[data-idx="${idx}"]`);
    if (el) el.className = "slot";
  });
  selectedSlots.clear();
  const available = [];
  for (let i = 0; i < totalSlots; i++) {
    if (!drawnSlots.has(i)) available.push(i);
  }
  available.forEach(idx => {
    selectedSlots.add(idx);
    const el = document.querySelector(`#kujiboard-grid .slot[data-idx="${idx}"]`);
    if (el) el.className = "slot selected";
  });
  playSound("select");
  updateOpenBtn();
}
window.selectAllSlots = selectAllSlots;


function toggleSlot(idx) {
  if (drawnSlots.has(idx)) return;
  const avail = products.filter(p => (p.remaining ?? p.count) > 0);
  if (!avail.length) { alert("남은 상품이 없어요!"); return; }
  lastOneEligible = false; // 개별 선택/해제가 들어가면 "통째로" 조건이 깨짐

  // Check queue max limit
  // (only enforce at purchase time in handleDraw)
  if (selectedSlots.has(idx)) {
    selectedSlots.delete(idx);
    playSound("deselect");
  } else {
    selectedSlots.add(idx);
    playSound("select");
  }
  const slotEl = document.querySelector(`#kujiboard-grid .slot[data-idx="${idx}"]`);
  if (slotEl) slotEl.className = "slot" + (selectedSlots.has(idx) ? " selected" : "");
  updateOpenBtn();
}
window.toggleSlot = toggleSlot;

function updateOpenBtn() {
  const cnt = selectedSlots.size;
  const btn = document.getElementById("open-btn");
  const label = document.getElementById("open-btn-label");
  document.getElementById("selected-count-label").textContent = cnt;
  const kt = kujiTypes.find(k => k.id === currentKujiId);
  const unitPrice = kt ? (kt.price || 0) : 0;
  const price = unitPrice * cnt;
  if (cnt === 0) {
    btn.disabled = true;
    label.textContent = "슬롯을 선택해주세요";
    document.getElementById("open-btn-hint").textContent = "원하는 슬롯을 선택하세요";
  } else {
    btn.disabled = false;
    label.textContent = `${cnt}개 오픈 · ${price.toLocaleString()}P`;
    document.getElementById("open-btn-hint").textContent = `포인트 ${price.toLocaleString()}P 차감됩니다`;
  }
}

// ── Draw ──
async function handleDraw() {
  if (isDrawing || !userId) return;
  const drawCount = selectedSlots.size;
  if (drawCount === 0) return;

  // Points check
  const kt = kujiTypes.find(k => k.id === currentKujiId);
  const unitPrice = kt ? (kt.price || 0) : 0;
  const cost = debugMode ? 0 : unitPrice * drawCount;
  const pts = userProfile?.points || 0;
  if (!debugMode && pts < cost) {
    alert(`포인트가 부족해요!\n필요: ${cost.toLocaleString()}P · 보유: ${pts.toLocaleString()}P\n\n포인트를 충전해주세요.`);
    showPointModal();
    return;
  }

  // Queue limit check
  let hasQueue = false;
  try { hasQueue = await checkQueueHasOthers(); } catch(e) { console.warn("queue check failed", e); }
  const qMax = settings.queueMax || 10;
  if (hasQueue && drawCount > qMax) {
    alert(`대기가 있을 때는 최대 ${qMax}개까지만 선택할 수 있어요.`);
    return;
  }

  isDrawing = true;
  const btn = document.getElementById("open-btn");
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> 오픈 중...`;
  const resultsArea = document.getElementById("results-area");
  resultsArea.style.display = "none";
  document.getElementById("results-grid").innerHTML = "";
  document.getElementById("result-tags").innerHTML = "";
  playSound("open");

  const slotsToOpen = [...selectedSlots];
  slotsToOpen.forEach(idx => {
    const el = document.querySelector(`#kujiboard-grid .slot[data-idx="${idx}"]`);
    if (el) el.className = "slot spinning";
  });

  const watchdog = setTimeout(() => {
    if (isDrawing) {
      isDrawing = false;
      btn.disabled = selectedSlots.size === 0;
      btn.innerHTML = `✦ <span id="open-btn-label">슬롯을 선택해주세요</span>`;
      alert("처리 시간이 너무 오래 걸려요. 다시 시도해주세요.");
    }
  }, 15000);

  try {
    await new Promise(r => setTimeout(r, 200));

    // ── 슬롯에 미리 박힌 상품을 그대로 읽기 ──
    const drawn = [];
    const used = {};
    // 현재 쿠지판 상품만 참조 (삭제된 상품 제거)
    const allProds = (window._allProductsAdmin || []).length
      ? window._allProductsAdmin
      : products;
    const validProductIds = new Set(allProds.filter(p => p.kujiId === currentKujiId).map(p => p.id));

    // slotMap에 유효하지 않은 productId가 있으면 즉시 재생성
    const slotMapProductIds = new Set(Object.values(slotMap));
    const hasInvalidSlots = [...slotMapProductIds].some(id => !validProductIds.has(id));
    if (hasInvalidSlots || !slotMapProductIds.size) {
      await generateSlotMap();
      // 재생성 후 pool이 비었으면 에러
      if (!Object.keys(slotMap).length) {
        throw new Error("상품 재고가 없어요. 관리자에게 문의하거나 쿠지판을 리셋해주세요.");
      }
    }

    for (const idx of slotsToOpen) {
      const productId = slotMap[String(idx)];
      if (!productId) continue;
      const item = allProds.find(p => p.id === productId);
      if (!item) continue;
      drawn.push(item);
      used[item.id] = (used[item.id] || 0) + 1;
    }

    if (!drawn.length) throw new Error("슬롯에 배정된 상품이 없어요. 쿠지판을 리셋해주세요.");

    // Single atomic batch: stock decrement (via increment, race-safe),
    // point deduction, draw records, and point history — one round trip.
    const batch = writeBatch(db);
    Object.entries(used).forEach(([id, cnt]) => {
      batch.update(doc(db, "products", id), { remaining: increment(-cnt) });
    });
    batch.update(doc(db, "users", userId), { points: increment(-cost) });
    drawn.forEach(item => {
      const ref = doc(collection(db, "draws", userId, "items"));
      batch.set(ref, {
        productId: item.id, name: item.name, grade: item.grade,
        imageUrl: item.imageUrl || "", description: item.description || "",
        drawnAt: Date.now()
      });
    });
    const phRef = doc(collection(db, "users", userId, "pointHistory"));
    batch.set(phRef, { amount: -cost, reason: `쿠지 ${drawCount}개 뽑기`, at: Date.now() });

    await batch.commit();

    // Mark slots as drawn (global session)
    slotsToOpen.forEach(idx => drawnSlots.add(idx));
    selectedSlots.clear();
    saveSessionState(); // fire-and-forget; doesn't block result display

    // Update local caches immediately so UI reflects the draw without a full reload
    Object.entries(used).forEach(([id, cnt]) => {
      const p = products.find(x => x.id === id);
      if (p) p.remaining = Math.max(0, (p.remaining ?? p.count) - cnt);
      const cached = (window._allProductsAdmin || []).find(x => x.id === id);
      if (cached) cached.remaining = Math.max(0, (cached.remaining ?? cached.count) - cnt);
    });
    if (userProfile) userProfile.points = Math.max(0, (userProfile.points || 0) - cost);
    userDraws = [
      ...drawn.map(item => ({
        id: `local_${Date.now()}_${Math.random()}`, productId: item.id, name: item.name,
        grade: item.grade, imageUrl: item.imageUrl || "", description: item.description || "",
        drawnAt: Date.now()
      })),
      ...userDraws
    ];
    updatePointBadge();
    // 자동충전 체크 (비동기, UI 블로킹 없음)
    setTimeout(() => checkAutoCharge().catch(() => {}), 500);

    clearTimeout(watchdog);
    isDrawing = false;
    btn.innerHTML = `✦ <span id="open-btn-label">슬롯을 선택해주세요</span>`;
    btn.disabled = true;

    // Show results immediately
    renderKujiBoard();
    renderGradeGrid();
    renderResults(drawn);

    const hasSSR = drawn.some(d => d.grade === "SSR");
    const hasRare = drawn.some(d => d.grade === "SR");
    if (hasSSR) { playSound("ssr"); launchConfetti(); }
    else if (hasRare) launchConfetti();
    else playSound("reveal");

    // ── 라스트원상 처리 ──
    if (lastOneEligible && lastOneProduct && lastOneProduct.name) {
      lastOneEligible = false;
      try {
        const loRef = doc(collection(db, "draws", userId, "items"));
        await setDoc(loRef, {
          productId: "lastone_award", name: "[라스트원상] " + lastOneProduct.name,
          grade: "SSR", imageUrl: "", description: lastOneProduct.desc || "",
          drawnAt: Date.now(), isLastOne: true
        });
        userDraws.unshift({
          id: loRef.id, productId: "lastone_award",
          name: "[라스트원상] " + lastOneProduct.name,
          grade: "SSR", imageUrl: "", description: lastOneProduct.desc || "",
          drawnAt: Date.now(), isLastOne: true
        });
      } catch(e) {}
      document.getElementById("lastone-modal-name").textContent = lastOneProduct.name;
      document.getElementById("lastone-modal-desc").textContent = lastOneProduct.desc || "";
      document.getElementById("lastone-modal").style.display = "flex";
      playSound("ssr");
      launchConfetti();
      setTimeout(launchConfetti, 600);
      setTimeout(launchConfetti, 1200);
    }

    // ── SSR 전역 알림 (비차단) ──
    if (hasSSR) {
      const ssrItem = drawn.find(d => d.grade === "SSR");
      const kt2 = kujiTypes.find(k => k.id === currentKujiId);
      setDoc(doc(db, "ssrFeed", "latest"), {
        kujiName: kt2 ? kt2.name : "쿠지",
        itemName: ssrItem ? ssrItem.name : "SSR 상품",
        at: Date.now()
      }).catch(() => {});
    }

    // ── 업적 체크 (비차단, 결과 표시 후 실행) ──
    setTimeout(() => checkAndGrantAchievements().catch(() => {}), 1000);

    // ── 자동충전 체크 (비차단) ──
    setTimeout(() => checkAutoCharge().catch(() => {}), 500);

    // 판 소진 시 리셋
    if (drawnSlots.size >= totalSlots) {
      setTimeout(async () => {
        alert("🎉 200개 슬롯이 모두 소진됐어요! 새 판이 시작됩니다.");
        await resetSession();
        await loadAll();
        renderDrawTab();
      }, 2000);
    }
    // ※ 백그라운드 loadAll 제거 — 로컬 캐시만으로 UI 업데이트 완료
  } catch(err) {
    console.error("draw failed:", err);
    clearTimeout(watchdog);
    slotsToOpen.forEach(idx => {
      const el = document.querySelector(`#kujiboard-grid .slot[data-idx="${idx}"]`);
      if (el && !drawnSlots.has(idx)) el.className = "slot selected";
    });
    alert("뽑기 처리 중 문제가 발생했어요. 다시 시도해주세요.\n(" + (err?.message || err) + ")");
  } finally {
    clearTimeout(watchdog);
    isDrawing = false;
    btn.disabled = selectedSlots.size === 0;
    if (!btn.innerHTML.includes("open-btn-label")) {
      btn.innerHTML = `✦ <span id="open-btn-label">슬롯을 선택해주세요</span>`;
    }
  }
}
window.handleDraw = handleDraw;

function renderGradeGrid() {
  const gg = document.getElementById("grade-grid");
  gg.innerHTML = "";
  Object.entries(GRADE_META).forEach(([g, m]) => {
    const cnt = products.filter(p => p.grade === g && (p.remaining ?? p.count) > 0)
      .reduce((a, b) => a + (b.remaining ?? b.count), 0);
    const el = document.createElement("div");
    el.className = "grade-card";
    el.style.border = `1px solid ${m.color}44`;
    el.innerHTML = `<div class="grade-label" style="color:${m.color}">${g}</div><div class="grade-count">${cnt}</div><div class="grade-sub">남음</div>`;
    gg.appendChild(el);
  });
}

// ── Render results ──
function renderResults(items) {
  const area = document.getElementById("results-area");
  const grid = document.getElementById("results-grid");
  area.style.display = "block";
  grid.innerHTML = "";

  const n = items.length;
  const cols = n <= 2 ? n : n <= 4 ? 2 : n <= 6 ? 3 : 4;
  grid.style.display = "grid";
  grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  grid.style.gap = "10px";
  grid.style.marginBottom = "12px";

  items.forEach((item, i) => {
    const meta = GRADE_META[item.grade] || GRADE_META.N;
    const wrap = document.createElement("div");
    wrap.className = `kuji-card-wrap ${meta.glow}`;

    const front = document.createElement("div");
    front.className = "kuji-card-front";
    front.style.background = `linear-gradient(160deg,${meta.color}18,${meta.bg})`;
    front.style.border = `1.5px solid ${meta.color}`;
    front.style.borderRadius = "14px";
    front.style.opacity = "0";
    front.style.transform = "scale(.9)";
    front.style.transition = "opacity .3s ease,transform .3s ease";
    front.style.position = "relative";

    const imgHtml = item.imageUrl
      ? `<img class="kuji-img" src="${item.imageUrl}" alt="${item.name}" loading="lazy"/>`
      : `<div class="kuji-no-img" style="background:rgba(0,0,0,.2)">🎁</div>`;

    front.innerHTML = `
      <div class="grade-badge" style="background:${meta.color};color:#000">${item.grade}</div>
      <div class="kuji-img-wrap">${imgHtml}</div>
      <div class="kuji-card-info" style="background:linear-gradient(160deg,${meta.color}18,${meta.bg})">
        <div class="kuji-card-name" style="color:${meta.color}">${escHtml(item.name)}</div>
        ${item.description ? `<div class="kuji-card-desc">${escHtml(item.description)}</div>` : ""}
      </div>
    `;
    wrap.appendChild(front);
    grid.appendChild(wrap);

    setTimeout(() => {
      front.style.opacity = "1";
      front.style.transform = "scale(1)";
      playSound("reveal");
    }, i * 60);
  });

  const tagEl = document.getElementById("result-tags");
  tagEl.innerHTML = "";
  const counts = {};
  items.forEach(i => { counts[i.grade] = (counts[i.grade] || 0) + 1; });
  Object.entries(counts).forEach(([g, c]) => {
    const m = GRADE_META[g] || GRADE_META.N;
    const t = document.createElement("div");
    t.className = "result-tag";
    t.style.background = m.bg; t.style.color = m.color;
    t.style.border = `1px solid ${m.color}44`;
    t.textContent = `${g} ×${c}`;
    tagEl.appendChild(t);
  });

  area.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// ── Collection ──
async function saveShippingInfo() {
  if (!userId) { showLoginModal(); return; }
  const name = document.getElementById("my-name-input").value.trim();
  const phone = document.getElementById("my-phone-input").value.trim();
  const address = document.getElementById("my-address-input").value.trim();
  if (!name || !phone || !address) { alert("이름, 전화번호, 주소를 모두 입력해주세요"); return; }
  try {
    const shippingInfo = { name, phone, address, email: currentUser?.email || "" };
    await updateDoc(doc(db, "users", userId), { shippingInfo });
    userProfile.shippingInfo = shippingInfo;
    alert("배송 정보가 저장됐어요!");
  } catch(e) { alert("저장 실패: " + e.message); }
}
window.saveShippingInfo = saveShippingInfo;

// ── Shipping request for collection items ──
async function requestShipping(drawItemId) {
  if (!userId) { showLoginModal(); return; }
  const item = userDraws.find(d => d.id === drawItemId);
  if (!item) return;
  if (item.shippingRequested) { alert("이미 배송 신청된 상품이에요"); return; }
  const sp = userProfile?.shippingInfo;
  if (!sp || !sp.name || !sp.phone || !sp.address) {
    alert("배송 정보(이름, 전화번호, 주소)를 마이페이지에서 먼저 입력해주세요");
    switchTab("mypage");
    return;
  }
  if (!confirm(`"${item.name}" 상품을 아래 주소로 배송 신청할까요?\n\n받는분: ${sp.name}\n연락처: ${sp.phone}\n주소: ${sp.address}`)) return;
  try {
    await addDoc(collection(db, "shippingRequests"), {
      uid: userId, email: currentUser?.email || "",
      drawItemId: item.id, productId: item.productId || "", name: item.name, grade: item.grade,
      shippingInfo: sp, requestedAt: Date.now(), status: "requested"
    });
    await updateDoc(doc(db, "draws", userId, "items", item.id), { shippingRequested: true });
    item.shippingRequested = true;
    renderCollectionTab();
    alert("배송 신청이 완료됐어요!");
  } catch(e) { alert("배송 신청 실패: " + e.message); }
}
window.requestShipping = requestShipping;

async function resetMyCollection() {
  if (!userId) { showLoginModal(); return; }
  if (!userDraws.length) { alert("초기화할 컬렉션이 없어요"); return; }
  if (!confirm("내 컬렉션을 전부 초기화할까요? 뽑은 기록이 모두 삭제되고 복구할 수 없어요.")) return;
  try {
    const snap = await getDocs(collection(db, "draws", userId, "items"));
    const batch = writeBatch(db);
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    userDraws = [];
    renderCollectionTab();
    renderMyPage();
    alert("컬렉션이 초기화됐어요");
  } catch(e) { alert("초기화 실패: " + e.message); }
}
window.resetMyCollection = resetMyCollection;

function renderCollectionTab() {
  if (!userId) {
    document.getElementById("col-login-notice").style.display = "";
    document.getElementById("col-empty").style.display = "none";
    document.getElementById("col-content").style.display = "none";
    document.getElementById("col-count").textContent = "";
    return;
  }
  document.getElementById("col-login-notice").style.display = "none";

  if (!userDraws.length) {
    document.getElementById("col-empty").style.display = "";
    document.getElementById("col-content").style.display = "none";
    document.getElementById("col-count").textContent = "총 0개 보유";
    return;
  }
  document.getElementById("col-empty").style.display = "none";
  document.getElementById("col-content").style.display = "";
  document.getElementById("col-count").textContent = `총 ${userDraws.length}개 보유`;

  // Stats
  const stats = document.getElementById("col-stats");
  stats.innerHTML = "";
  const counts = {};
  userDraws.forEach(d => { counts[d.grade] = (counts[d.grade] || 0) + 1; });
  Object.entries(GRADE_META).forEach(([g, m]) => {
    if (!counts[g]) return;
    const t = document.createElement("div");
    t.className = "col-stat-tag";
    t.style.background = m.bg; t.style.color = m.color;
    t.style.border = `1px solid ${m.color}44`;
    t.textContent = `${g} ×${counts[g]}`;
    stats.appendChild(t);
  });

  // Group by productId — but keep lastOne items separate (always pinned to top)
  const lastOneItems = [];
  const grouped = {};
  userDraws.forEach(d => {
    if (d.isLastOne) { lastOneItems.push(d); return; }
    const key = d.productId || d.name;
    if (!grouped[key]) grouped[key] = { ...d, qty: 0, firstAt: d.drawnAt, ids: [], shippedCount: 0 };
    grouped[key].qty++;
    grouped[key].ids.push(d.id);
    if (d.shippingRequested) grouped[key].shippedCount++;
    if (d.drawnAt > grouped[key].drawnAt) grouped[key].drawnAt = d.drawnAt;
    if (d.drawnAt < grouped[key].firstAt) grouped[key].firstAt = d.drawnAt;
  });

  const sortKey = document.getElementById("col-sort").value;
  let arr = Object.values(grouped);
  if (colGradeFilter !== "ALL") arr = arr.filter(item => item.grade === colGradeFilter);
  if (sortKey === "grade-asc") arr.sort((a,b) => (GRADE_ORDER[a.grade]??9)-(GRADE_ORDER[b.grade]??9));
  else if (sortKey === "grade-desc") arr.sort((a,b) => (GRADE_ORDER[b.grade]??9)-(GRADE_ORDER[a.grade]??9));
  else if (sortKey === "date-desc") arr.sort((a,b) => b.drawnAt-a.drawnAt);
  else if (sortKey === "date-asc") arr.sort((a,b) => a.firstAt-b.firstAt);
  else if (sortKey === "name-asc") arr.sort((a,b) => a.name.localeCompare(b.name,"ko"));
  else if (sortKey === "count-desc") arr.sort((a,b) => b.qty-a.qty);

  const grid = document.getElementById("col-grid");
  grid.innerHTML = "";

  // ── 라스트원상 최상단 고정 카드 ──
  if (lastOneItems.length && (colGradeFilter === "ALL" || colGradeFilter === "SSR")) {
    // 전체 span 카드 (그리드 상단 full width)
    const loHeader = document.createElement("div");
    loHeader.style.cssText = `
      grid-column: 1 / -1;
      background: linear-gradient(135deg, #FFD70022, #F472B622);
      border: 2px solid #FFD700;
      border-radius: 18px;
      padding: 16px;
      display: flex;
      align-items: center;
      gap: 14px;
      margin-bottom: 4px;
      animation: lastOnePulse 3s infinite;
    `;
    loHeader.innerHTML = `
      <div style="font-size:2.2rem;flex-shrink:0;animation:float 2s ease infinite;">🏅</div>
      <div style="flex:1;min-width:0;">
        <div style="font-size:.6rem;font-weight:800;letter-spacing:.15em;color:#FFD700;margin-bottom:2px;">LAST ONE AWARD</div>
        ${lastOneItems.map(lo => `
          <div style="font-size:.9rem;font-weight:800;color:#fff;word-break:break-all;">${escHtml(lo.name.replace("[라스트원상] ",""))}</div>
          ${lo.description ? `<div style="font-size:.72rem;color:#ccc;">${escHtml(lo.description)}</div>` : ""}
          <div style="font-size:.62rem;color:#FFD70099;margin-top:2px;">${lo.drawnAt ? new Date(lo.drawnAt).toLocaleDateString("ko-KR") : ""} 획득</div>
        `).join("")}
      </div>
      <div style="font-size:.65rem;font-weight:700;padding:4px 10px;border-radius:20px;background:#FFD700;color:#000;flex-shrink:0;">SSR</div>
    `;
    grid.appendChild(loHeader);
  }

  // 나머지 일반 아이템
  window._colArrCache = arr;
  arr.forEach((item, idx) => {
    const meta = GRADE_META[item.grade] || GRADE_META.N;
    const el = document.createElement("div");
    el.className = "col-item";
    el.style.border = `1px solid ${meta.color}44`;
    el.style.cursor = "pointer";
    const imgHtml = item.imageUrl
      ? `<img class="col-item-img" src="${item.imageUrl}" alt="${item.name}" loading="lazy"/>`
      : `<div class="col-item-no-img" style="background:${meta.color}18">🎁</div>`;
    const dateStr = item.drawnAt ? new Date(item.drawnAt).toLocaleDateString("ko-KR") : "";
    const canShip = item.shippedCount < item.qty;
    const unshippedId = item.ids.find(id => {
      const d = userDraws.find(x => x.id === id);
      return d && !d.shippingRequested;
    });
    el.innerHTML = `
      <div class="col-item-img-wrap">${imgHtml}</div>
      ${item.qty > 1 ? `<div class="col-count-badge">×${item.qty}</div>` : ""}
      <div class="col-item-body">
        <div class="col-item-grade" style="color:${meta.color}">${item.grade}</div>
        <div class="col-item-name">${escHtml(item.name)}</div>
        <div class="col-item-date">${dateStr}</div>
        ${canShip
          ? `<button class="text-btn" style="margin-top:6px;width:100%;" onclick="requestShipping('${unshippedId}')">📦 배송 신청</button>`
          : `<div class="col-item-date" style="color:var(--accent)">배송 신청 완료</div>`}
      </div>
    `;
    el.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      showColLightbox(idx);
    });
    grid.appendChild(el);
  });
}
window.renderCollectionTab = renderCollectionTab;

// ── 컬렉션 상품 크게보기 ──
function showColLightbox(idx) {
  const item = (window._colArrCache || [])[idx];
  if (!item) return;
  const meta = GRADE_META[item.grade] || GRADE_META.N;
  const gradeEl = document.getElementById("lightbox-grade");
  gradeEl.textContent = item.grade;
  gradeEl.style.color = meta.color;
  gradeEl.style.background = meta.bg;
  document.getElementById("lightbox-name").textContent = item.name;
  document.getElementById("lightbox-desc").textContent = item.description || "";
  const imgWrap = document.getElementById("lightbox-img-wrap");
  imgWrap.innerHTML = item.imageUrl
    ? `<img src="${escHtml(item.imageUrl)}" alt="${escHtml(item.name)}" style="width:100%;display:block;"/>`
    : `<div style="font-size:4rem;text-align:center;padding:60px 0;background:${meta.color}18;">🎁</div>`;
  document.getElementById("img-lightbox-modal").style.display = "flex";
}
window.showColLightbox = showColLightbox;

function closeLightbox() {
  document.getElementById("img-lightbox-modal").style.display = "none";
}
window.closeLightbox = closeLightbox;

// ── My Page ──
async function renderMyPage() {
  if (!userId) {
    document.getElementById("mypage-login-notice").style.display = "";
    document.getElementById("mypage-content").style.display = "none";
    return;
  }
  document.getElementById("mypage-login-notice").style.display = "none";
  document.getElementById("mypage-content").style.display = "";
  document.getElementById("my-email").textContent = currentUser?.email || "-";
  document.getElementById("my-points").textContent = `${(userProfile?.points || 0).toLocaleString()}P`;
  const warns = userProfile?.warnings || 0;
  document.getElementById("my-warn").innerHTML = warns > 0
    ? `${warns}회 <span class="warn-badge">경고</span>`
    : "없음";
  document.getElementById("my-draws").textContent = `${userDraws.length}회`;
  // Total amount spent (sum of point charges, in 원, 1P = 1원)
  let total = 0;
  try {
    const hSnap = await getDocs(collection(db, "users", userId, "pointHistory"));
    total = hSnap.docs.reduce((sum, d) => {
      const a = d.data().amount || 0;
      return a > 0 ? sum + a : sum;
    }, 0);
    document.getElementById("my-total-spent").textContent = `${total.toLocaleString()}원`;
  } catch(e) { document.getElementById("my-total-spent").textContent = "0원"; }
  // Shipping profile fields
  const sp = userProfile?.shippingInfo || {};
  if (document.getElementById("my-name-input")) document.getElementById("my-name-input").value = sp.name || "";
  if (document.getElementById("my-phone-input")) document.getElementById("my-phone-input").value = sp.phone || "";
  if (document.getElementById("my-shipping-email-input")) document.getElementById("my-shipping-email-input").value = currentUser?.email || "";
  if (document.getElementById("my-address-input")) document.getElementById("my-address-input").value = sp.address || "";

  // VIP 등급 렌더링
  renderVipSection(total);
  // 업적 렌더링
  renderAchievements();
  // 출석 룰렛 상태
  renderRoulette();
}

// ── Point modal ──
let payAmount = 0;
let autoChargeEnabled = false;
let autoChargeThreshold = 10000;  // 포인트 이하일 때 충전 트리거
let autoChargeAmt = 30000;        // 자동충전 금액 (DOM 독립 변수)
let autoCharging = false;         // 중복 실행 방지 플래그

function showPointModal() {
  if (!userId) { showLoginModal(); return; }
  document.getElementById("point-modal-balance").textContent = `보유: ${(userProfile?.points || 0).toLocaleString()}P`;
  document.getElementById("point-error").textContent = "";
  document.getElementById("point-success").textContent = "";
  document.getElementById("point-amount").value = "";
  payAmount = 0;
  document.getElementById("point-step-1").style.display = "";
  document.getElementById("point-step-2").style.display = "none";
  document.getElementById("point-step-3").style.display = "none";
  // 자동충전 UI 복원
  const toggle = document.getElementById("auto-charge-toggle");
  if (toggle) {
    toggle.checked = autoChargeEnabled;
    document.getElementById("auto-charge-config").style.display = autoChargeEnabled ? "" : "none";
    document.getElementById("auto-charge-threshold").value = autoChargeThreshold;
    // select 복원
    const sel = document.getElementById("auto-charge-amount-select");
    const knownVals = ["10000","30000","50000","100000"];
    if (knownVals.includes(String(autoChargeAmt))) {
      sel.value = autoChargeAmt;
      document.getElementById("auto-charge-amount-custom").style.display = "none";
    } else {
      sel.value = "custom";
      document.getElementById("auto-charge-amount-custom").style.display = "";
      document.getElementById("auto-charge-amount-custom").value = autoChargeAmt;
    }
  }
  // 패키지 선택 초기화
  document.querySelectorAll(".point-pkg").forEach(el => {
    el.style.border = "2px solid var(--border)";
    el.style.background = "var(--card)";
  });
  loadPointHistory();
  document.getElementById("point-modal").style.display = "flex";
}
window.showPointModal = showPointModal;

function toggleAutoCharge(enabled) {
  autoChargeEnabled = enabled;
  document.getElementById("auto-charge-config").style.display = enabled ? "" : "none";
  if (enabled) saveAutoChargeSettings();
}
window.toggleAutoCharge = toggleAutoCharge;

function saveAutoChargeSettings() {
  autoChargeThreshold = parseInt(document.getElementById("auto-charge-threshold")?.value) || 10000;
  const sel = document.getElementById("auto-charge-amount-select")?.value;
  if (sel === "custom") {
    const custom = parseInt(document.getElementById("auto-charge-amount-custom")?.value);
    if (custom && custom >= 10000) autoChargeAmt = custom;
  } else {
    autoChargeAmt = parseInt(sel) || 30000;
  }
}
window.saveAutoChargeSettings = saveAutoChargeSettings;

function onAutoChargeAmountSelect() {
  const sel = document.getElementById("auto-charge-amount-select").value;
  const customInput = document.getElementById("auto-charge-amount-custom");
  customInput.style.display = sel === "custom" ? "" : "none";
  if (sel !== "custom") saveAutoChargeSettings();
}
window.onAutoChargeAmountSelect = onAutoChargeAmountSelect;

async function checkAutoCharge() {
  if (!autoChargeEnabled || !userId || autoCharging) return;
  saveAutoChargeSettings(); // 최신 설정 반영
  const pts = userProfile?.points || 0;
  if (pts > autoChargeThreshold) return;
  autoCharging = true;
  try {
    await doChargePoint(autoChargeAmt);
    const toast = document.createElement("div");
    toast.style.cssText = "position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:#22D3EE;color:#000;padding:10px 20px;border-radius:20px;font-weight:700;font-size:.82rem;z-index:9999;pointer-events:none;animation:fadeIn .3s ease;";
    toast.textContent = `⚡ 자동 충전 ${autoChargeAmt.toLocaleString()}P 완료!`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
  } catch(e) { console.warn("자동충전 실패:", e.message); }
  finally { autoCharging = false; }
}

function onCustomAmountInput() {
  const val = parseInt(document.getElementById("point-amount").value);
  if (val && val >= 1000) {
    payAmount = val;
    // 패키지 선택 해제
    document.querySelectorAll(".point-pkg").forEach(el => {
      el.style.border = "2px solid var(--border)";
      el.style.background = "var(--card)";
    });
  }
}
window.onCustomAmountInput = onCustomAmountInput;

function selectPkg(amt) {
  document.querySelectorAll(".point-pkg").forEach(el => {
    const isSelected = el.dataset.amt == amt;
    el.style.border = isSelected ? "2px solid var(--accent)" : "2px solid var(--border)";
    el.style.background = isSelected ? "var(--accent)18" : "var(--card)";
  });
  payAmount = amt;
  // 직접 입력 초기화
  document.getElementById("point-amount").value = "";
}
window.selectPkg = selectPkg;

// ── Collection grade filter ──
let colGradeFilter = "ALL";
function setColGradeFilter(grade) {
  colGradeFilter = grade;
  document.querySelectorAll(".col-grade-filter").forEach(btn => {
    const isActive = btn.dataset.grade === grade;
    btn.style.opacity = isActive ? "1" : "0.5";
    btn.style.transform = isActive ? "scale(1.05)" : "scale(1)";
  });
  renderCollectionTab();
}
window.setColGradeFilter = setColGradeFilter;

function goPayStep() {
  const errEl = document.getElementById("point-error");
  errEl.textContent = "";
  // 직접 입력값이 있으면 우선 적용
  const customVal = parseInt(document.getElementById("point-amount")?.value);
  if (customVal && customVal >= 10000) payAmount = customVal;
  if (!payAmount || payAmount < 10000) { errEl.textContent = "최소 10,000원 이상 선택하거나 입력해주세요"; return; }
  const amt = payAmount;
  document.getElementById("pay-amount-display").textContent = `${amt.toLocaleString()}원`;
  document.getElementById("point-step-1").style.display = "none";
  document.getElementById("point-step-2").style.display = "";
}
window.goPayStep = goPayStep;

function backToStep1() {
  document.getElementById("point-step-1").style.display = "";
  document.getElementById("point-step-2").style.display = "none";
}
window.backToStep1 = backToStep1;

async function doPayment() {
  const method = document.querySelector("input[name='pay-method']:checked")?.value || "card";
  document.getElementById("point-step-2").style.display = "none";
  document.getElementById("point-step-3").style.display = "";
  // Simulate payment processing
  await new Promise(r => setTimeout(r, 1800));
  await doChargePoint(payAmount);
}
window.doPayment = doPayment;

async function loadPointHistory() {
  const hist = document.getElementById("point-history");
  hist.innerHTML = '<div style="color:var(--sub);font-size:.78rem;text-align:center">로딩 중...</div>';
  try {
    const snap = await getDocs(query(
      collection(db, "users", userId, "pointHistory"),
      orderBy("at", "desc")
    ));
    const items = snap.docs.map(d => d.data());
    if (!items.length) { hist.innerHTML = '<div style="color:var(--sub);font-size:.78rem;text-align:center">내역 없음</div>'; return; }
    hist.innerHTML = items.slice(0, 20).map(i => `
      <div class="point-item">
        <span>${escHtml(i.reason || "-")}</span>
        <span class="${i.amount > 0 ? 'point-plus' : 'point-minus'}">${i.amount > 0 ? '+' : ''}${i.amount.toLocaleString()}P</span>
      </div>
    `).join("");
  } catch { hist.innerHTML = ""; }
}

async function doChargePoint(amt) {
  // amt는 항상 파라미터로 받음 — DOM input에 의존하지 않음
  const errEl = document.getElementById("point-error");
  const sucEl = document.getElementById("point-success");
  if (errEl) { errEl.textContent = ""; }
  if (sucEl) { sucEl.textContent = ""; }
  if (!amt || amt < 10000) {
    if (errEl) errEl.textContent = "최소 10,000원 이상 입력해주세요";
    return;
  }

  try {
    // ── VIP 적립 계산 ──
    const totalSpent = await getTotalSpent();
    const vipRate = getVipRate(totalSpent);
    const cashback = Math.floor(amt * vipRate);

    const batch = writeBatch(db);
    batch.update(doc(db, "users", userId), { points: increment(amt) });
    await batch.commit();
    await addDoc(collection(db, "users", userId, "pointHistory"), {
      amount: amt, reason: `포인트 충전`, at: Date.now()
    });
    // VIP 적립금
    if (cashback > 0) {
      await updateDoc(doc(db, "users", userId), { points: increment(cashback) });
      await addDoc(collection(db, "users", userId, "pointHistory"), {
        amount: cashback, reason: `VIP 적립금 (${(vipRate*100).toFixed(1)}%)`, at: Date.now()
      });
    }
    userProfile.points = (userProfile.points || 0) + amt + cashback;
    updatePointBadge();
    payAmount = 0;
    // 모달이 열려있을 때만 UI 업데이트 (자동충전 시에는 모달 닫혀있을 수 있음)
    const modalOpen = document.getElementById("point-modal")?.style.display !== "none";
    if (modalOpen) {
      const s3 = document.getElementById("point-step-3");
      const s1 = document.getElementById("point-step-1");
      if (s3) s3.style.display = "none";
      if (s1) s1.style.display = "";
      if (sucEl) sucEl.textContent = `${amt.toLocaleString()}P 충전 완료!` + (cashback > 0 ? ` VIP 적립 +${cashback}P 🎉` : " 🎉");
      const bal = document.getElementById("point-modal-balance");
      if (bal) bal.textContent = `보유: ${(userProfile.points).toLocaleString()}P`;
      const inp = document.getElementById("point-amount");
      if (inp) inp.value = "";
      loadPointHistory();
    }
    renderMyPage();
  } catch(e) {
    const modalOpen = document.getElementById("point-modal")?.style.display !== "none";
    if (modalOpen) {
      const s3 = document.getElementById("point-step-3");
      const s1 = document.getElementById("point-step-1");
      if (s3) s3.style.display = "none";
      if (s1) s1.style.display = "";
      if (errEl) errEl.textContent = "충전 실패: " + e.message;
    }
    throw e; // 자동충전에서 catch할 수 있게 re-throw
  }
}
window.doChargePoint = doChargePoint;

// ── Auth ──
function showLoginModal() {
  isAuthMode = "login";
  updateAuthModal();
  document.getElementById("auth-modal").style.display = "flex";
  document.getElementById("auth-error").textContent = "";
  setTimeout(() => document.getElementById("auth-email").focus(), 100);
}
window.showLoginModal = showLoginModal;

function updateAuthModal() {
  const isLogin = isAuthMode === "login";
  document.getElementById("auth-modal-title").textContent = isLogin ? "로그인" : "회원가입";
  document.getElementById("auth-modal-sub").textContent = isLogin ? "이메일과 비밀번호로 로그인하세요" : "새 계정을 만들어보세요";
  document.getElementById("auth-submit-btn").textContent = isLogin ? "로그인" : "가입하기";
  document.getElementById("auth-toggle-btn").textContent = isLogin ? "회원가입" : "이미 계정이 있어요";
  document.getElementById("auth-pw2").style.display = isLogin ? "none" : "";
  document.getElementById("remember-row").style.display = isLogin ? "" : "none";
}
function toggleAuthMode() {
  isAuthMode = isAuthMode === "login" ? "signup" : "login";
  updateAuthModal();
  document.getElementById("auth-error").textContent = "";
}
window.toggleAuthMode = toggleAuthMode;

async function doAuth() {
  const email = document.getElementById("auth-email").value.trim();
  const pw = document.getElementById("auth-pw").value;
  const pw2 = document.getElementById("auth-pw2").value;
  const remember = document.getElementById("auth-remember").checked;
  const errEl = document.getElementById("auth-error");
  errEl.textContent = "";
  if (!email || !pw) { errEl.textContent = "이메일과 비밀번호를 입력하세요"; return; }
  if (isAuthMode === "signup" && pw !== pw2) { errEl.textContent = "비밀번호가 일치하지 않아요"; return; }
  if (isAuthMode === "signup" && pw.length < 6) { errEl.textContent = "비밀번호는 6자 이상이어야 해요"; return; }

  const btn = document.getElementById("auth-submit-btn");
  btn.disabled = true; btn.textContent = "처리 중...";

  try {
    const persistence = remember ? browserLocalPersistence : browserSessionPersistence;
    await setPersistence(auth, persistence);
    if (isAuthMode === "login") {
      await signInWithEmailAndPassword(auth, email, pw);
    } else {
      await createUserWithEmailAndPassword(auth, email, pw);
    }
    document.getElementById("auth-modal").style.display = "none";
    ["auth-email","auth-pw","auth-pw2"].forEach(id => document.getElementById(id).value = "");
  } catch(e) {
    const msgs = {
      "auth/user-not-found": "존재하지 않는 계정이에요",
      "auth/wrong-password": "비밀번호가 틀렸어요",
      "auth/email-already-in-use": "이미 사용 중인 이메일이에요",
      "auth/invalid-email": "올바른 이메일 형식이 아니에요",
      "auth/weak-password": "비밀번호가 너무 약해요",
      "auth/invalid-credential": "이메일 또는 비밀번호가 올바르지 않아요",
    };
    errEl.textContent = msgs[e.code] || e.message;
  }
  btn.disabled = false;
  btn.textContent = isAuthMode === "login" ? "로그인" : "가입하기";
}
window.doAuth = doAuth;

async function userLogout() {
  if (!confirm("로그아웃 할까요?")) return;
  await signOut(auth);
  isBoardOpen = false;
  document.getElementById("board-view").style.display = "none";
  document.getElementById("enter-board-btn").style.display = "";
}
window.userLogout = userLogout;

function showDeleteAccount() {
  document.getElementById("delete-error").textContent = "";
  document.getElementById("delete-pw").value = "";
  document.getElementById("delete-account-modal").style.display = "flex";
}
window.showDeleteAccount = showDeleteAccount;

function showChangePw() {
  document.getElementById("change-pw-error").textContent = "";
  document.getElementById("change-pw-success").textContent = "";
  ["change-pw-current","change-pw-new","change-pw-new2"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("change-pw-modal").style.display = "flex";
}
window.showChangePw = showChangePw;

async function doChangePw() {
  const cur = document.getElementById("change-pw-current").value;
  const np = document.getElementById("change-pw-new").value;
  const np2 = document.getElementById("change-pw-new2").value;
  const errEl = document.getElementById("change-pw-error");
  const sucEl = document.getElementById("change-pw-success");
  errEl.textContent = ""; sucEl.textContent = "";
  if (!cur || !np || !np2) { errEl.textContent = "모든 항목을 입력해주세요"; return; }
  if (np !== np2) { errEl.textContent = "새 비밀번호가 일치하지 않아요"; return; }
  if (np.length < 6) { errEl.textContent = "비밀번호는 6자 이상이어야 해요"; return; }
  try {
    const { updatePassword } = await import("https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js");
    const cred = EmailAuthProvider.credential(currentUser.email, cur);
    await reauthenticateWithCredential(currentUser, cred);
    await updatePassword(currentUser, np);
    sucEl.textContent = "비밀번호가 변경됐어요!";
    setTimeout(() => { document.getElementById("change-pw-modal").style.display = "none"; }, 1500);
  } catch(e) {
    const msgs = { "auth/wrong-password": "현재 비밀번호가 틀렸어요", "auth/invalid-credential": "현재 비밀번호가 틀렸어요" };
    errEl.textContent = msgs[e.code] || e.message;
  }
}
window.doChangePw = doChangePw;


async function doDeleteAccount() {
  const pw = document.getElementById("delete-pw").value;
  const errEl = document.getElementById("delete-error");
  errEl.textContent = "";
  if (!pw) { errEl.textContent = "비밀번호를 입력해주세요"; return; }
  try {
    const cred = EmailAuthProvider.credential(currentUser.email, pw);
    await reauthenticateWithCredential(currentUser, cred);
    // Delete user draws
    const drawSnap = await getDocs(collection(db, "draws", userId, "items"));
    const batch = writeBatch(db);
    drawSnap.docs.forEach(d => batch.delete(d.ref));
    // Delete user doc
    batch.delete(doc(db, "users", userId));
    await batch.commit();
    await deleteUser(currentUser);
    document.getElementById("delete-account-modal").style.display = "none";
    alert("계정이 삭제됐습니다. 이용해주셔서 감사합니다.");
  } catch(e) {
    const msgs = {
      "auth/wrong-password": "비밀번호가 틀렸어요",
      "auth/invalid-credential": "비밀번호가 올바르지 않아요",
    };
    errEl.textContent = msgs[e.code] || e.message;
  }
}
window.doDeleteAccount = doDeleteAccount;

// ── Admin Auth ──
function showAdminLogin() {
  grantAdminAccess();
}
window.showAdminLogin = showAdminLogin;

function grantAdminAccess() {
  isAdmin = true;
  localStorage.setItem("kuji_admin_session", "true");
  document.getElementById("admin-modal").style.display = "none";
  document.getElementById("admin-pw-input").value = "";
  document.getElementById("nav-admin").style.display = "";
  document.getElementById("admin-logout-btn").style.display = "";
  renderAdminTab();
  switchTab("admin");
}
window.grantAdminAccess = grantAdminAccess;

function doAdminLogin() {
  const pw = document.getElementById("admin-pw-input").value;
  if (settings.adminPwDisabled || pw === settings.adminPw) {
    grantAdminAccess();
  } else { alert("비밀번호가 틀렸어요"); }
}
window.doAdminLogin = doAdminLogin;

async function toggleAdminPwDisabled(checked) {
  settings.adminPwDisabled = checked;
  try { await setDoc(doc(db, "settings", "global"), { adminPwDisabled: checked }, { merge: true }); }
  catch(e) { alert("저장 실패: " + e.message); }
}
window.toggleAdminPwDisabled = toggleAdminPwDisabled;

// ── Logo secret tap (5 taps within 3 seconds) ──
let logoTapCount = 0;
let logoTapTimer = null;
function handleLogoClick() {
  logoTapCount++;
  if (logoTapTimer) clearTimeout(logoTapTimer);
  if (logoTapCount >= 5) {
    logoTapCount = 0;
    if (isAdmin) { switchTab("admin"); }
    else { showAdminLogin(); }
    return;
  }
  logoTapTimer = setTimeout(() => { logoTapCount = 0; }, 3000);
}
window.handleLogoClick = handleLogoClick;

// ── Kuji Type functions ──
async function saveKujiType() {
  const name = document.getElementById("kt-name").value.trim();
  const desc = document.getElementById("kt-desc").value.trim();
  const price = parseInt(document.getElementById("kt-price").value) || 9000;
  const slots = parseInt(document.getElementById("kt-slots").value) || 200;
  const editIdVal = document.getElementById("kt-edit-id").value;
  if (!name) { alert("쿠지 이름을 입력하세요"); return; }
  const btn = document.getElementById("kt-save-btn");
  btn.disabled = true;
  try {
    if (editIdVal) {
      await updateDoc(doc(db, "kujiTypes", editIdVal), { name, desc, price, slots });
    } else {
      await addDoc(collection(db, "kujiTypes"), { name, desc, price, slots, createdAt: Date.now() });
    }
    cancelKujiTypeEdit();
    await loadAll();
    renderAdminTab();
    renderKujiTypeSelector();
  } catch(e) {
    console.error("saveKujiType error:", e);
    alert("저장 실패: " + (e.message || e.code || e));
  } finally {
    btn.disabled = false;
  }
}
window.saveKujiType = saveKujiType;

function cancelKujiTypeEdit() {
  document.getElementById("kt-name").value = "";
  document.getElementById("kt-desc").value = "";
  document.getElementById("kt-edit-id").value = "";
  document.getElementById("kt-save-btn").textContent = "추가";
  document.getElementById("kt-cancel-btn").style.display = "none";
}
window.cancelKujiTypeEdit = cancelKujiTypeEdit;

function editKujiType(id) {
  const kt = kujiTypes.find(k => k.id === id); if (!kt) return;
  document.getElementById("kt-name").value = kt.name;
  document.getElementById("kt-desc").value = kt.desc || "";
  document.getElementById("kt-price").value = kt.price || 9000;
  document.getElementById("kt-slots").value = kt.slots || 200;
  document.getElementById("kt-edit-id").value = id;
  document.getElementById("kt-save-btn").textContent = "수정 완료";
  document.getElementById("kt-cancel-btn").style.display = "";
}
window.editKujiType = editKujiType;

async function deleteKujiType(id) {
  if (!confirm("이 쿠지 종류를 삭제할까요?\n연결된 상품들은 쿠지 종류가 해제됩니다.")) return;
  try {
    await deleteDoc(doc(db, "kujiTypes", id));
    if (currentKujiId === id) currentKujiId = null;
    await loadAll();
    renderAdminTab();
    renderKujiTypeSelector();
    renderDrawTab();
  } catch(e) { alert("삭제 실패: " + e.message); }
}
window.deleteKujiType = deleteKujiType;

async function resetSingleKujiBoard(kujiId, kujiName) {
  if (!confirm(`"${kujiName}" 판을 리셋할까요?\n\n✅ 초기화: 재고 + 슬롯 세션\n❌ 유지: 유저 컬렉션(뽑기 기록)`)) return;
  try {
    // Reset session doc for this kuji
    const sRef = doc(db, "sessions", `kuji_${kujiId}`);
    const snap = await getDoc(sRef);
    const num = snap.exists() ? (snap.data().sessionNum || 1) + 1 : 1;
    await setDoc(sRef, { drawnSlots: [], sessionNum: num });

    // Reset remaining stock for this kuji type only
    const pDocs = await getDocs(collection(db, "products"));
    const batch = writeBatch(db);
    pDocs.docs.forEach(d => {
      const pd = d.data();
      if (pd.kujiId === kujiId) {
        batch.update(doc(db, "products", d.id), { remaining: pd.count });
      }
    });
    await batch.commit();

    // If currently viewing this kuji, reset local state too
    if (currentKujiId === kujiId) {
      drawnSlots = new Set();
      slotMap = {};
      selectedSlots = new Set();
      await loadAll();
      await generateSlotMap();
      renderDrawTab();
      if (isBoardOpen) renderKujiBoard();
    } else {
      await loadAll();
      renderAdminProducts();
    }
    alert(`"${kujiName}" 판이 새로 시작됩니다! (${num}판째)`);
  } catch(e) { alert("리셋 실패: " + e.message); }
}
window.resetSingleKujiBoard = resetSingleKujiBoard;

function renderAdminKujiTypes() {
  const list = document.getElementById("kuji-type-admin-list");
  if (!list) return;
  if (!kujiTypes.length) {
    list.innerHTML = '<div style="color:var(--sub);text-align:center;padding:20px">쿠지 종류를 추가해주세요</div>';
    return;
  }
  list.innerHTML = "";
  const sortedTypes = sortedKujiTypes(kujiTypes);
  sortedTypes.forEach((kt, i) => {
    const el = document.createElement("div");
    el.className = "product-item";
    el.innerHTML = `
      <div class="product-info">
        <div class="product-name-row">
          <span class="product-name" style="font-size:.9rem">${escHtml(kt.name)}</span>
        </div>
        <div class="product-meta">${escHtml(kt.desc || "")} · ${(kt.price||0).toLocaleString()}P/판 · ${kt.slots||200}슬롯</div>
      </div>
      <div class="product-actions">
        <button class="reset-btn" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg2);color:var(--text);cursor:pointer;font-size:.8rem;font-family:inherit;" ${i===0?'disabled style="opacity:.3"':''} onclick="moveKujiType('${kt.id}',-1)">▲</button>
        <button class="reset-btn" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg2);color:var(--text);cursor:pointer;font-size:.8rem;font-family:inherit;" ${i===sortedTypes.length-1?'disabled style="opacity:.3"':''} onclick="moveKujiType('${kt.id}',1)">▼</button>
        <button class="edit-btn" onclick="editKujiType('${kt.id}')">수정</button>
        <button class="reset-btn" style="padding:6px 12px;border-radius:8px;border:1px solid #38BDF844;background:#38BDF811;color:#38BDF8;cursor:pointer;font-size:.75rem;font-family:inherit;" onclick="resetSingleKujiBoard('${kt.id}','${kt.name}')">🔄 리셋</button>
        <button class="del-btn" onclick="deleteKujiType('${kt.id}')">삭제</button>
      </div>
    `;
    list.appendChild(el);
  });
  // Update kuji type select in product form
  const sel = document.getElementById("f-kuji-id");
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '<option value="">-- 쿠지 종류 선택 --</option>' +
      sortedTypes.map(k => `<option value="${k.id}" ${cur===k.id?'selected':''}>${escHtml(k.name)}</option>`).join("");
  }
}

async function moveKujiType(id, dir) {
  const list = sortedKujiTypes(kujiTypes);
  const idx = list.findIndex(k => k.id === id);
  const swapIdx = idx + dir;
  if (idx === -1 || swapIdx < 0 || swapIdx >= list.length) return;
  // 모든 항목에 순차적인 order 값을 부여(아직 없던 항목 포함)한 뒤 두 항목을 교체
  list.forEach((k, i) => { k.order = i; });
  const tmp = list[idx].order;
  list[idx].order = list[swapIdx].order;
  list[swapIdx].order = tmp;
  try {
    const batch = writeBatch(db);
    list.forEach(k => batch.update(doc(db, "kujiTypes", k.id), { order: k.order }));
    await batch.commit();
    kujiTypes = list;
    renderAdminKujiTypes();
    renderKujiTypeSelector();
  } catch(e) { alert("순서 변경 실패: " + e.message); }
}
window.moveKujiType = moveKujiType;

// Render kuji type cards on draw tab
function renderKujiTypeSelector() {
  const list = document.getElementById("kuji-type-list");
  const section = document.getElementById("kuji-type-section");
  if (!list) return;
  if (!kujiTypes.length) {
    section.style.display = "none";
    return;
  }
  section.style.display = "";
  const sortedTypes = sortedKujiTypes(kujiTypes);
  list.innerHTML = sortedTypes.map(kt => `
    <div class="kuji-type-card ${currentKujiId === kt.id ? 'active' : ''}"
         data-kujitypeid="${kt.id}"
         style="cursor:pointer">
      <div class="kuji-type-card-name">${escHtml(kt.name)}</div>
      ${kt.desc ? `<div class="kuji-type-card-desc">${escHtml(kt.desc)}</div>` : ""}
      <div class="kuji-type-card-price">${(kt.price||0).toLocaleString()}P / 판</div>
    </div>
  `).join("");
  // Attach touch/click listeners directly (avoids mobile tap delay)
  list.querySelectorAll(".kuji-type-card").forEach(card => {
    let tapped = false;
    card.addEventListener("touchstart", (e) => {
      tapped = true;
      e.preventDefault();
      selectKujiType(card.dataset.kujitypeid);
    }, { passive: false });
    card.addEventListener("click", () => {
      if (!tapped) selectKujiType(card.dataset.kujitypeid);
      tapped = false;
    });
  });
}

async function selectKujiType(id) {
  if (currentKujiId === id) return;
  currentKujiId = id;
  drawnSlots = new Set();
  slotMap = {};
  selectedSlots = new Set();
  isBoardOpen = false;
  document.getElementById("board-view").style.display = "none";
  document.getElementById("enter-board-btn").style.display = "";
  document.getElementById("results-area").style.display = "none";
  await loadAll();
  renderKujiTypeSelector();
  renderDrawTab();
}
window.selectKujiType = selectKujiType;


async function changeAdminPw() {
  const np = document.getElementById("new-admin-pw").value;
  const np2 = document.getElementById("new-admin-pw2").value;
  if (!np) { alert("새 비밀번호를 입력하세요"); return; }
  if (np !== np2) { alert("비밀번호가 일치하지 않아요"); return; }
  if (np.length < 4) { alert("비밀번호는 4자 이상이어야 해요"); return; }
  try {
    await setDoc(doc(db, "settings", "global"), { adminPw: np }, { merge: true });
    settings.adminPw = np;
    document.getElementById("new-admin-pw").value = "";
    document.getElementById("new-admin-pw2").value = "";
    alert("비밀번호가 변경됐어요! (모든 기기에 동일하게 적용됩니다)");
  } catch(e) { alert("변경 실패: " + e.message); }
}
window.changeAdminPw = changeAdminPw;


function toggleDebugMode(enabled) {
  debugMode = enabled;
  localStorage.setItem("kuji_debug_mode", enabled ? "true" : "false");
  const label = document.getElementById("debug-mode-label");
  const notice = document.getElementById("debug-mode-active-notice");
  if (label) label.textContent = enabled ? "디버그 모드 ON 🔴" : "디버그 모드 OFF";
  if (notice) notice.style.display = enabled ? "" : "none";
  // 포인트 배지에 표시
  updatePointBadge();
  // 토스트 알림
  const toast = document.createElement("div");
  toast.style.cssText = "position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:" + (enabled ? "#FF6B6B" : "#34D399") + ";color:#fff;padding:10px 20px;border-radius:20px;font-weight:700;font-size:.82rem;z-index:9999;pointer-events:none;animation:fadeIn .3s ease;";
  toast.textContent = enabled ? "🛠️ 디버그 모드 ON — 포인트 무한대!" : "✅ 디버그 모드 OFF";
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2500);
}
window.toggleDebugMode = toggleDebugMode;

function adminLogout() {
  isAdmin = false;
  localStorage.removeItem("kuji_admin_session");
  document.getElementById("nav-admin").style.display = "none";
  document.getElementById("admin-logout-btn").style.display = "none";
  if (document.getElementById("tab-admin").style.display !== "none") switchTab("draw");
}
window.adminLogout = adminLogout;

// ── Fake queue settings toggle ──
function toggleFakeQueueSettings() {
  const val = document.getElementById("s-fake-queue")?.value;
  const show = val === "on";
  const s1 = document.getElementById("fake-queue-settings");
  const s2 = document.getElementById("fake-queue-speed");
  if (s1) s1.style.display = show ? "" : "none";
  if (s2) s2.style.display = show ? "" : "none";
}
window.toggleFakeQueueSettings = toggleFakeQueueSettings;

// ── Fake queue system ──
let fakeQueueTimer = null;
let fakeQueuePosition = 0;
let fakeQueueTotal = 0;
const FAKE_NAMES = ["user_a4f2","aniha...","k_fan92","idol77","star_j","neo_99","cube88","l_pick","kpop12","misty_","wave33","sunny7","hyun_k","coco_m","jade11"];

function enterFakeQueue() {
  if (!userId) { showLoginModal(); return; }
  const min = settings.fakeQueueMin || 3;
  const max = settings.fakeQueueMax || 15;
  fakeQueueTotal = min + Math.floor(Math.random() * (max - min + 1));
  fakeQueuePosition = fakeQueueTotal + 1; // I'm at the back

  document.getElementById("fake-queue-room").style.display = "block";
  document.getElementById("enter-board-btn").style.display = "none";
  try { document.querySelector(".enter-board-wrap > div").style.display = "none"; } catch(e) {}
  document.getElementById("board-view").style.display = "none";
  document.getElementById("results-area").style.display = "none";

  updateFakeQueueUI();
  scheduleFakeQueueTick();
}
window.enterFakeQueue = enterFakeQueue;

function updateFakeQueueUI() {
  const posText = document.getElementById("fq-position-text");
  const curUser = document.getElementById("fq-current-user");
  const curAction = document.getElementById("fq-current-action");
  const myTurn = document.getElementById("fq-my-turn-banner");
  const enterBtn = document.getElementById("fq-enter-btn");

  if (fakeQueuePosition <= 1) {
    posText.innerHTML = `내 대기 순서: <strong style="color:#FFD700">곧 내 차례!</strong>`;
    curUser.textContent = "대기 완료";
    curAction.textContent = "";
    myTurn.style.display = "";
    enterBtn.style.display = "";
  } else {
    posText.innerHTML = `내 대기 순서: <strong style="color:var(--text)">${fakeQueuePosition - 1}</strong>번째`;
    const frontName = FAKE_NAMES[Math.floor(Math.random() * FAKE_NAMES.length)];
    curUser.textContent = `${frontName} 뽑기 중...`;
    curAction.textContent = "슬롯을 선택하고 있어요";
    myTurn.style.display = "none";
    enterBtn.style.display = "none";
  }
}

function addFakeDrawFeed(name, grade, item) {
  const feed = document.getElementById("fq-draw-feed");
  const meta = GRADE_META[grade] || GRADE_META.N;
  const row = document.createElement("div");
  row.style.cssText = `font-size:.72rem;padding:4px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;`;
  row.innerHTML = `
    <span style="color:var(--sub)">${name}</span>
    <span style="color:${meta.color};font-weight:700">[${grade}] ${item}</span>
  `;
  feed.insertBefore(row, feed.children[1] || null);
  // Keep max 8 items
  while (feed.children.length > 9) feed.removeChild(feed.lastChild);
}

// Pick a real product from the CURRENT kuji type's pool and consume real stock + a real slot,
// so fake-queue draws behave like genuine draws on the shared board.
async function consumeFakeDraw() {
  const avail = products.filter(p => p.kujiId === currentKujiId && (p.remaining ?? p.count) > 0);
  if (!avail.length) return null;
  const pick = weightedDraw(avail);
  if (!pick) return null;

  // Decrement stock in Firestore (atomic, race-safe) + local cache
  try { await updateDoc(doc(db, "products", pick.id), { remaining: increment(-1) }); } catch(e) {}
  pick.remaining = Math.max(0, (pick.remaining ?? pick.count) - 1);
  const cached = (window._allProductsAdmin || []).find(p => p.id === pick.id);
  if (cached) cached.remaining = Math.max(0, (cached.remaining ?? cached.count) - 1);

  // Mark a random open slot as drawn on the shared board (this kuji type only)
  const openSlots = [];
  for (let i = 0; i < totalSlots; i++) if (!drawnSlots.has(i)) openSlots.push(i);
  if (openSlots.length) {
    const slotIdx = openSlots[Math.floor(Math.random() * openSlots.length)];
    drawnSlots.add(slotIdx);
    try { await saveSessionState(); } catch(e) {}
    if (isBoardOpen) renderKujiBoard();
  }
  renderGradeGrid();
  return pick;
}

function scheduleFakeQueueTick() {
  if (fakeQueueTimer) clearTimeout(fakeQueueTimer);
  if (fakeQueuePosition <= 1) return;
  const minMs = (settings.fakeSpeedMin || 8) * 1000;
  const maxMs = (settings.fakeSpeedMax || 25) * 1000;
  const delay = minMs + Math.random() * (maxMs - minMs);
  fakeQueueTimer = setTimeout(async () => {
    fakeQueuePosition--;
    // Add a fake draw to feed, using a REAL product from the current kuji type's pool
    const name = FAKE_NAMES[Math.floor(Math.random() * FAKE_NAMES.length)];
    const drawnItem = await consumeFakeDraw();
    if (drawnItem) addFakeDrawFeed(name, drawnItem.grade, drawnItem.name);
    updateFakeQueueUI();
    if (fakeQueuePosition > 1) scheduleFakeQueueTick();
  }, delay);
}

async function fakeQueueEnterBoard() {
  if (fakeQueueTimer) { clearTimeout(fakeQueueTimer); fakeQueueTimer = null; }
  document.getElementById("fake-queue-room").style.display = "none";
  if (!userId) { showLoginModal(); return; }
  if (!currentKujiId) { alert("뽑기 종류를 먼저 선택해주세요"); return; }
  // Skip the fake-queue check entirely and go straight into the board
  isBoardOpen = true;
  document.getElementById("board-view").style.display = "block";
  document.getElementById("enter-board-btn").style.display = "none";
  try { document.querySelector(".enter-board-wrap > div").style.display = "none"; } catch(e) {}
  document.getElementById("results-area").style.display = "none";
  selectedSlots = new Set();
  await loadAll();
  renderKujiBoard();
}
window.fakeQueueEnterBoard = fakeQueueEnterBoard;

function leaveFakeQueue() {
  if (fakeQueueTimer) { clearTimeout(fakeQueueTimer); fakeQueueTimer = null; }
  document.getElementById("fake-queue-room").style.display = "none";
  document.getElementById("enter-board-btn").style.display = "";
  try { document.querySelector(".enter-board-wrap > div").style.display = ""; } catch(e) {}
}
window.leaveFakeQueue = leaveFakeQueue;

// ── Admin functions ──
async function saveNotice() {
  const text = document.getElementById("notice-input").value.trim();
  await setDoc(doc(db, "settings", "global"), { notice: text }, { merge: true });
  settings.notice = text;
  renderDrawTab();
  alert(text ? "공지가 전송됐어요!" : "공지가 숨겨졌어요");
}
window.saveNotice = saveNotice;

async function saveSettings() {
  settings.title = document.getElementById("s-title").value;
  settings.subtitle = document.getElementById("s-subtitle").value;
  settings.queueMax = parseInt(document.getElementById("s-queue-max").value) || 10;
  settings.fakeQueue = document.getElementById("s-fake-queue").value;
  settings.fakeQueueMin = parseInt(document.getElementById("s-fake-min").value) || 3;
  settings.fakeQueueMax = parseInt(document.getElementById("s-fake-max").value) || 15;
  settings.fakeSpeedMin = parseInt(document.getElementById("s-fake-speed-min").value) || 8;
  settings.fakeSpeedMax = parseInt(document.getElementById("s-fake-speed-max").value) || 25;
  try {
    await setDoc(doc(db, "settings", "global"), settings, { merge: true });
    renderDrawTab();
    alert("저장됐어요!");
  } catch(e) { alert("저장 실패: " + e.message); }
}
window.saveSettings = saveSettings;

async function handleResetStock() {
  if (!isAdmin) { alert("관리자만 가능합니다"); return; }
  if (!confirm("재고만 초기화할까요? 뽑기 기록은 유지돼요.")) return;
  try {
    const pDocs = await getDocs(collection(db, "products"));
    const batch = writeBatch(db);
    pDocs.docs.forEach(d => batch.update(d.ref, { remaining: d.data().count }));
    await batch.commit();
    drawnSlots.clear(); selectedSlots.clear();
    await saveSessionState();
    await loadAll();
    renderDrawTab();
    alert("재고가 초기화됐어요!");
  } catch(e) { alert("실패: " + e.message); }
}
window.handleResetStock = handleResetStock;

async function handleResetAll() {
  if (!isAdmin) { alert("관리자만 가능합니다"); return; }
  if (!confirm("전체 초기화를 할까요?\n\n✅ 초기화되는 것: 재고 + 슬롯 세션\n❌ 유지되는 것: 유저 컬렉션(뽑기 기록)\n\n계속하시겠어요?")) return;
  try {
    await resetSession();
    drawnSlots.clear(); selectedSlots.clear();
    await loadAll();
    renderDrawTab();
    alert("전체 초기화 완료!\n(유저 컬렉션은 유지됩니다)");
  } catch(e) { alert("실패: " + e.message); }
}
window.handleResetAll = handleResetAll;

async function renderAdminTab() {
  const pwToggle = document.getElementById("admin-pw-disable-toggle");
  if (pwToggle) pwToggle.checked = !!settings.adminPwDisabled;
  // Debug mode restore
  const dbToggle = document.getElementById("debug-mode-toggle");
  if (dbToggle) {
    dbToggle.checked = debugMode;
    const label = document.getElementById("debug-mode-label");
    const notice = document.getElementById("debug-mode-active-notice");
    if (label) label.textContent = debugMode ? "디버그 모드 ON 🔴" : "디버그 모드 OFF";
    if (notice) notice.style.display = debugMode ? "" : "none";
  }
  // Products
  renderAdminProducts();
  // Kuji types
  renderAdminKujiTypes();
  // Last-one product
  renderAdminLastOne();
  // Users
  await loadAdminUsers();
}

function renderAdminProducts() {
  const list = document.getElementById("product-list");
  // Load ALL products for admin (not filtered by currentKujiId)
  // We need to fetch all products; use a temp variable
  const allProductsForAdmin = window._allProductsAdmin || products;
  document.getElementById("product-count").textContent = allProductsForAdmin.length;
  if (!allProductsForAdmin.length) {
    list.innerHTML = `<div style="color:var(--sub);text-align:center;padding:20px">상품을 추가해주세요</div>`;
    return;
  }
  list.innerHTML = "";

  // Group by kuji type
  const grouped = {};
  const noType = [];
  allProductsForAdmin.forEach(p => {
    if (p.kujiId) {
      if (!grouped[p.kujiId]) grouped[p.kujiId] = [];
      grouped[p.kujiId].push(p);
    } else {
      noType.push(p);
    }
  });

  const renderItem = (p) => {
    const meta = GRADE_META[p.grade] || GRADE_META.N;
    const el = document.createElement("div");
    el.className = "product-item";
    el.style.border = `1px solid ${meta.color}33`;
    const imgHtml = p.imageUrl
      ? `<img class="product-thumb" src="${p.imageUrl}" alt="${p.name}"/>`
      : `<div class="product-no-thumb" style="background:${meta.color}22">🎁</div>`;
    el.innerHTML = `
      ${imgHtml}
      <div class="product-info">
        <div class="product-name-row">
          <span class="product-grade-badge" style="color:${meta.color};background:${meta.color}22">${p.grade}</span>
          <span class="product-name">${escHtml(p.name)}</span>
        </div>
        <div class="product-meta">재고 ${p.remaining ?? p.count}/${p.count}</div>
      </div>
      <div class="product-actions">
        <button class="edit-btn" data-action="edit" data-id="${p.id}" style="touch-action:manipulation">수정</button>
        <button class="del-btn" data-action="del" data-id="${p.id}" style="touch-action:manipulation">삭제</button>
      </div>
    `;
    list.appendChild(el);
  };

  // Render each kuji type section (관리자 지정 순서)
  sortedKujiTypes(kujiTypes).forEach(kt => {
    const items = grouped[kt.id];
    if (!items || !items.length) return;
    const header = document.createElement("div");
    header.style.cssText = "font-size:.78rem;font-weight:700;color:var(--accent);padding:10px 4px 6px;border-bottom:1px solid var(--border);margin-top:12px;margin-bottom:6px;";
    header.textContent = `✦ ${kt.name} (${items.length}개)`;
    list.appendChild(header);
    // 최신 추가순
    [...items].sort((a,b) => (b.createdAt||0)-(a.createdAt||0)).forEach(renderItem);
  });

  // No-type products
  if (noType.length) {
    const header = document.createElement("div");
    header.style.cssText = "font-size:.78rem;font-weight:700;color:var(--sub);padding:10px 4px 6px;border-bottom:1px solid var(--border);margin-top:12px;margin-bottom:6px;";
    header.textContent = `기타 (미분류, ${noType.length}개)`;
    list.appendChild(header);
    noType.sort((a,b) => (b.createdAt||0)-(a.createdAt||0)).forEach(renderItem);
  }

  // Event delegation for edit/delete buttons (fixes mobile tap issues)
  // Only attach once — re-attaching on every render was stacking duplicate listeners
  if (!list._delegationAttached) {
    list._delegationAttached = true;
    const handleProductAction = (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      e.preventDefault();
      const id = btn.dataset.id;
      if (btn.dataset.action === "edit") editProduct(id);
      else if (btn.dataset.action === "del") deleteProduct(id);
    };
    list.addEventListener("touchend", handleProductAction, { passive: false });
    list.addEventListener("click", handleProductAction);
  }
}

async function loadAdminUsers() {
  const list = document.getElementById("user-list");
  list.innerHTML = '<div style="color:var(--sub);text-align:center;padding:20px">로딩 중...</div>';
  try {
    const snap = await getDocs(collection(db, "users"));
    const users = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (!users.length) { list.innerHTML = '<div style="color:var(--sub);text-align:center;padding:20px">가입한 회원이 없어요</div>'; return; }
    list.innerHTML = "";
    users.forEach(u => {
      const el = document.createElement("div");
      el.className = "user-row";
      el.innerHTML = `
        <div style="flex:1;min-width:0;">
          <div class="user-row-email">${escHtml(u.email || u.id)}${u.warnings > 0 ? `<span class="warn-badge">경고 ${u.warnings}</span>` : ""}</div>
          <div class="user-row-meta">포인트 ${(u.points||0).toLocaleString()}P · 가입 ${u.createdAt ? new Date(u.createdAt).toLocaleDateString("ko-KR") : "-"}</div>
        </div>
        <div class="user-actions">
          <button class="warn-btn" onclick="doWarnUser('${u.id}')">경고</button>
          <button class="msg-btn" onclick="showAdminMsg('${u.id}','${escHtml(u.email||"")}')">메시지</button>
          <button class="kick-btn" onclick="doKickUser('${u.id}')">탈퇴</button>
        </div>
      `;
      list.appendChild(el);
    });
  } catch(e) {
    list.innerHTML = `
      <div style="color:#FF6B6B;text-align:center;padding:20px">
        <div style="font-weight:700;margin-bottom:8px;">회원 목록 로드 실패</div>
        <div style="font-size:.78rem;color:var(--sub);margin-bottom:12px;">${e.message}</div>
        <div style="font-size:.75rem;color:var(--sub);background:var(--bg2);padding:12px;border-radius:10px;text-align:left;line-height:1.8;">
          <strong>Firebase Firestore 보안 규칙에서</strong><br>
          <code style="color:var(--accent)">match /users/{uid} { allow read: if request.auth != null; }</code><br>
          위 규칙을 추가하면 관리자가 회원 목록을 볼 수 있어요.
        </div>
      </div>
    `;
  }
}

async function doWarnUser(uid) {
  if (!confirm("이 유저에게 경고를 줄까요?")) return;
  try {
    await updateDoc(doc(db, "users", uid), { warnings: increment(1) });
    await addDoc(collection(db, "users", uid, "messages"), {
      text: "⚠️ 운영 정책 위반으로 경고가 부여됐습니다.",
      sentAt: Date.now()
    });
    alert("경고가 부여됐어요.");
    await loadAdminUsers();
  } catch(e) { alert("실패: " + e.message); }
}
window.doWarnUser = doWarnUser;

async function doKickUser(uid) {
  if (!confirm("이 유저를 강제 탈퇴시킬까요?\n포인트와 데이터가 삭제됩니다.")) return;
  try {
    // Delete user doc (Firebase Auth delete requires server-side SDK or user re-auth)
    await deleteDoc(doc(db, "users", uid));
    const drawSnap = await getDocs(collection(db, "draws", uid, "items"));
    const batch = writeBatch(db);
    drawSnap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    alert("탈퇴 처리됐습니다.\n(Firebase Auth 계정 삭제는 서버 SDK가 필요합니다)");
    await loadAdminUsers();
  } catch(e) { alert("실패: " + e.message); }
}
window.doKickUser = doKickUser;

function showAdminMsg(uid, email) {
  adminMsgTargetUid = uid;
  adminMsgTargetEmail = email;
  document.getElementById("admin-msg-target").textContent = `받는 사람: ${email || uid}`;
  document.getElementById("admin-msg-text").value = "";
  document.getElementById("admin-msg-modal").style.display = "flex";
}
window.showAdminMsg = showAdminMsg;

async function doSendAdminMsg() {
  const text = document.getElementById("admin-msg-text").value.trim();
  if (!text) { alert("메시지를 입력해주세요"); return; }
  try {
    await addDoc(collection(db, "users", adminMsgTargetUid, "messages"), {
      text, sentAt: Date.now(), from: "admin"
    });
    document.getElementById("admin-msg-modal").style.display = "none";
    alert("메시지를 전송했어요!");
  } catch(e) { alert("전송 실패: " + e.message); }
}
window.doSendAdminMsg = doSendAdminMsg;

// ── Image resize helper ──
function resizeImageFile(file, maxPx = 800, quality = 0.82) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxPx || height > maxPx) {
        if (width > height) { height = Math.round(height * maxPx / width); width = maxPx; }
        else { width = Math.round(width * maxPx / height); height = maxPx; }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      canvas.toBlob(blob => resolve(blob || file), "image/jpeg", quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}

// ── Image upload ──
async function handleImageUpload(e) {
  const file = e.target.files[0]; if (!file) return;
  const btn = document.getElementById("upload-btn");
  btn.textContent = "업로드 중..."; btn.disabled = true;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    // Resize before upload for speed
    const resized = await resizeImageFile(file, 800, 0.82);
    const fd = new FormData();
    fd.append("file", resized, "image.jpg");
    fd.append("upload_preset", PRESET);
    const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD}/image/upload`, { method: "POST", body: fd, signal: controller.signal });
    if (!r.ok) {
      const errText = await r.text().catch(() => "");
      throw new Error(`Cloudinary 응답 오류 (${r.status}): ${errText.slice(0,200)}`);
    }
    const d = await r.json();
    if (!d.secure_url) throw new Error("업로드 응답에 이미지 URL이 없어요: " + JSON.stringify(d).slice(0,200));
    currentImageUrl = d.secure_url;
    const preview = document.getElementById("img-preview");
    preview.src = currentImageUrl;
    preview.style.display = "";
    document.getElementById("del-img-btn").style.display = "";
  } catch(err) {
    console.error("handleImageUpload error:", err);
    if (err.name === "AbortError") {
      alert("이미지 업로드가 응답이 없어서 중단했어요.\nCloudinary 설정(cloud name / upload preset)을 확인해주세요.");
    } else {
      alert("업로드 실패: " + (err.message || err));
    }
  } finally {
    clearTimeout(timeoutId);
    btn.textContent = "이미지 선택"; btn.disabled = false;
  }
}
window.handleImageUpload = handleImageUpload;

function clearImage() {
  currentImageUrl = "";
  document.getElementById("img-preview").style.display = "none";
  document.getElementById("del-img-btn").style.display = "none";
  document.getElementById("file-input").value = "";
}
window.clearImage = clearImage;

async function saveProduct() {
  const name = document.getElementById("f-name").value.trim();
  if (!name) { alert("상품명을 입력하세요"); return; }
  const kujiId = document.getElementById("f-kuji-id").value;
  const data = {
    name,
    grade: document.getElementById("f-grade").value,
    rate: Number(document.getElementById("f-rate").value) || 10,
    count: Number(document.getElementById("f-count").value) || 2,
    description: document.getElementById("f-desc").value,
    imageUrl: currentImageUrl,
    kujiId: kujiId || null
  };
  if (data.count < 1) { alert("재고는 최소 1개 이상이어야 해요"); return; }
  const btn = document.getElementById("save-product-btn");
  btn.disabled = true; btn.textContent = "저장 중...";
  try {
    if (editId) {
      await updateDoc(doc(db, "products", editId), data);
    } else {
      await addDoc(collection(db, "products"), { ...data, remaining: data.count, createdAt: Date.now() });
    }
    cancelEdit();
    await loadAll();
    renderAdminProducts();
    renderDrawTab();
  } catch(e) {
    console.error("saveProduct error:", e);
    alert("저장 실패: " + (e.message || e.code || e));
  }
  finally { btn.disabled = false; btn.textContent = editId ? "수정 완료" : "상품 추가"; }
  // Note: cancelEdit() is called inside try block, which clears editId
}
window.saveProduct = saveProduct;

function cancelEdit() {
  editId = null; currentImageUrl = "";
  ["f-name","f-desc"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("f-grade").value = "R";
  document.getElementById("f-count").value = "1";
  const ktSelect = document.getElementById("f-kuji-id");
  if (ktSelect) ktSelect.value = "";
  document.getElementById("img-preview").style.display = "none";
  document.getElementById("del-img-btn").style.display = "none";
  document.getElementById("file-input").value = "";
  document.getElementById("form-title").textContent = "➕ 상품 추가";
  document.getElementById("save-product-btn").textContent = "상품 추가";
  document.getElementById("save-product-btn").disabled = false;
  document.getElementById("cancel-edit-btn").style.display = "none";
}
window.cancelEdit = cancelEdit;

function editProduct(id) {
  const allProductsForAdmin = window._allProductsAdmin || products;
  const p = allProductsForAdmin.find(x => x.id === id);
  if (!p) { alert("상품 정보를 찾을 수 없어요. 새로고침 후 다시 시도해주세요."); return; }
  editId = id; currentImageUrl = p.imageUrl || "";
  document.getElementById("f-name").value = p.name;
  document.getElementById("f-grade").value = p.grade;
  document.getElementById("f-rate").value = p.rate;
  document.getElementById("f-count").value = p.count;
  document.getElementById("f-desc").value = p.description || "";
  const ktSelect = document.getElementById("f-kuji-id");
  if (ktSelect) ktSelect.value = p.kujiId || "";
  const preview = document.getElementById("img-preview");
  if (p.imageUrl) { preview.src = p.imageUrl; preview.style.display = ""; document.getElementById("del-img-btn").style.display = ""; }
  else { preview.style.display = "none"; document.getElementById("del-img-btn").style.display = "none"; }
  document.getElementById("form-title").textContent = "✏️ 상품 수정";
  document.getElementById("save-product-btn").textContent = "수정 완료";
  document.getElementById("save-product-btn").disabled = false;
  document.getElementById("cancel-edit-btn").style.display = "";
  // 폼 위치로 스크롤 (맨 위가 아닌 폼 카드로)
  const formCard = document.getElementById("form-title")?.closest(".admin-card");
  if (formCard) formCard.scrollIntoView({ behavior: "smooth", block: "start" });
}
window.editProduct = editProduct;

async function deleteProduct(id) {
  if (!confirm("삭제할까요?")) return;
  try {
    await deleteDoc(doc(db, "products", id));
    await loadAll();
    renderAdminProducts();
    renderDrawTab();
  } catch(e) { alert("삭제 실패: " + e.message); }
}
window.deleteProduct = deleteProduct;

// ── Queue request (exposed) ──
window.requestQueue = requestQueue;

// ── Helpers ──
function weightedDraw(items) {
  // 완전 진짜 랜덤: 재고 있는 상품 하나를 1/N 확률로 균등 선택 (재고 수량 무관)
  // → SSR 1개짜리도 N등급 100개짜리도 동일한 1/N 확률
  const eligible = items.filter(item => {
    const rem = item.remaining !== undefined ? item.remaining : (item.count || 0);
    return rem > 0;
  });
  if (!eligible.length) return null;
  return eligible[Math.floor(Math.random() * eligible.length)];
}

// ════════════════════════════════════════
// ── Feature 1: Last-one award (라스트원상) ──
// ════════════════════════════════════════
async function saveLastOneProduct() {
  const name = document.getElementById("lo-name").value.trim();
  const desc = document.getElementById("lo-desc").value.trim();
  if (!name) { alert("라스트원상 상품명을 입력하세요"); return; }
  try {
    await setDoc(doc(db, "settings", "global"), { lastOneProduct: { name, desc } }, { merge: true });
    lastOneProduct = { name, desc };
    document.getElementById("lo-current").textContent = `현재: ${name} (${desc || "설명 없음"})`;
    alert("라스트원상 저장 완료!");
  } catch(e) { alert("저장 실패: " + e.message); }
}
window.saveLastOneProduct = saveLastOneProduct;

function renderAdminLastOne() {
  const el = document.getElementById("lo-current");
  if (!el) return;
  if (lastOneProduct && lastOneProduct.name) {
    el.textContent = `현재: ${lastOneProduct.name}${lastOneProduct.desc ? " (" + lastOneProduct.desc + ")" : ""}`;
    document.getElementById("lo-name").value = lastOneProduct.name;
    document.getElementById("lo-desc").value = lastOneProduct.desc || "";
  } else {
    el.textContent = "현재: 없음";
  }
}

// ════════════════════════════════════════
// ── Feature 2: 실시간 SSR 알림 피드 ──
// ════════════════════════════════════════
let ssrFeedLastAt = 0;
let ssrFeedUnsub = null;

function setupSsrFeedListener() {
  if (ssrFeedUnsub) return; // 이미 구독 중
  try {
    ssrFeedUnsub = onSnapshot(doc(db, "ssrFeed", "latest"), (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      if (!d.at || d.at <= ssrFeedLastAt) return;
      ssrFeedLastAt = d.at;
      // 내가 방금 뽑은 것은 표시 안 함 (3초 이내)
      if (Date.now() - d.at < 3000) return;
      showSsrFeedToast(d.kujiName, d.itemName);
    });
  } catch(e) {}
}

function showSsrFeedToast(kujiName, itemName) {
  const existing = document.querySelector(".ssr-feed-toast");
  if (existing) existing.remove();
  const t = document.createElement("div");
  t.className = "ssr-feed-toast";
  t.innerHTML = `
    <div class="ssr-feed-title">✨ [${escHtml(kujiName)}] SSR 당첨!</div>
    <div class="ssr-feed-body">${escHtml(itemName)}</div>
  `;
  document.body.appendChild(t);
  setTimeout(() => { if (t.parentNode) t.remove(); }, 5000);
}

// ════════════════════════════════════════
// ── Feature 3: 업적 시스템 ──
// ════════════════════════════════════════
const ACHIEVEMENTS = [
  { id: "draw100",   name: "뽑기 100회",    icon: "🎯", check: (draws, _) => draws >= 100 },
  { id: "draw200",   name: "뽑기 200회",    icon: "🎰", check: (draws, _) => draws >= 200 },
  { id: "draw300",   name: "뽑기 300회",    icon: "🏹", check: (draws, _) => draws >= 300 },
  { id: "draw500",   name: "뽑기 500회",    icon: "⭐", check: (draws, _) => draws >= 500 },
  { id: "draw1000",  name: "뽑기 1000회",   icon: "👑", check: (draws, _) => draws >= 1000 },
  { id: "firstSSR",  name: "첫 SSR 획득",   icon: "✨", check: (_, col) => col.some(d => d.grade === "SSR") },
  { id: "allGrades", name: "전 등급 수집",   icon: "🌈", check: (_, col) => { const gs = new Set(col.map(d => d.grade)); return ["SSR","SR","R","N"].every(g => gs.has(g)); } },
  { id: "lastone",   name: "라스트원상",     icon: "🏅", check: (_, col) => col.some(d => d.isLastOne) },
  { id: "vipGold",   name: "골드 VIP",      icon: "🥇", check: async () => { const t = await getTotalSpent(); return t >= 200000; } },
];

async function checkAndGrantAchievements() {
  if (!userId) return;
  const draws = userDraws.length;
  const unlocked = userProfile?.achievements || {};
  const newUnlocks = [];
  for (const ach of ACHIEVEMENTS) {
    if (unlocked[ach.id]) continue;
    let passed = false;
    try {
      // vipGold는 로컬 캐시로 근사치 확인 (Firestore 읽기 없음)
      if (ach.id === "vipGold") {
        passed = (userProfile?.totalSpentCache || 0) >= 200000;
      } else {
        passed = await ach.check(draws, userDraws);
      }
    } catch(e) {}
    if (passed) {
      newUnlocks.push(ach);
      unlocked[ach.id] = Date.now();
    }
  }
  if (newUnlocks.length) {
    // 업데이트는 merge로 최소화
    try {
      await updateDoc(doc(db, "users", userId), { achievements: unlocked });
      userProfile.achievements = unlocked;
    } catch(e) {}
    newUnlocks.forEach((ach, i) => {
      setTimeout(() => {
        const t = document.createElement("div");
        t.style.cssText = `position:fixed;bottom:${80 + i * 60}px;left:50%;transform:translateX(-50%);background:linear-gradient(135deg,#FFD700,#F472B6);color:#000;padding:10px 20px;border-radius:20px;font-weight:800;font-size:.82rem;z-index:9999;animation:fadeIn .3s ease;pointer-events:none;`;
        t.textContent = `🏆 업적 달성! ${ach.icon} ${ach.name}`;
        document.body.appendChild(t);
        setTimeout(() => t.remove(), 3500);
      }, i * 600);
    });
  }
}

function renderAchievements() {
  const grid = document.getElementById("achievement-grid");
  if (!grid) return;
  const unlocked = userProfile?.achievements || {};
  const draws = userDraws.length;
  grid.innerHTML = ACHIEVEMENTS.map(ach => {
    const isUnlocked = !!unlocked[ach.id];
    const dateStr = isUnlocked ? new Date(unlocked[ach.id]).toLocaleDateString("ko-KR") : "";
    return `<div class="ach-badge ${isUnlocked ? "unlocked" : ""}">
      <div class="ach-icon">${ach.icon}</div>
      <div class="ach-name">${escHtml(ach.name)}</div>
      ${isUnlocked ? `<div class="ach-locked-overlay" style="color:var(--accent);">${dateStr}</div>` : `<div class="ach-locked-overlay">🔒 미달성</div>`}
    </div>`;
  }).join("");
}

// ════════════════════════════════════════
// ── Feature 4: 출석 룰렛 ──
// ════════════════════════════════════════
const ROULETTE_PRIZES = [
  { label: "꽝",      emoji: "😢", points: 0,     weight: 50 },
  { label: "꽝",      emoji: "😢", points: 0,     weight: 20 },
  { label: "100P",    emoji: "🎁", points: 100,   weight: 15 },
  { label: "1000P",   emoji: "🎉", points: 1000,  weight: 8  },
  { label: "2000P",   emoji: "🎊", points: 2000,  weight: 5  },
  { label: "1회 무료권", emoji: "🎫", points: 0,  weight: 2, isFree: true },
  { label: "50000P",  emoji: "💰", points: 50000, weight: 0.1 },
];

function getRouletteKey() {
  const now = new Date();
  return `roulette_${userId}_${now.getFullYear()}_${now.getMonth()}_${now.getDate()}`;
}

function renderRoulette() {
  const doneMsg = document.getElementById("roulette-done-msg");
  const resultArea = document.getElementById("roulette-result-area");
  const spinBtn = document.getElementById("roulette-spin-btn");
  const wheel = document.getElementById("roulette-wheel-emoji");
  if (!doneMsg || !spinBtn) return;

  if (!userId) {
    // 로그인 안 된 상태: 버튼 보이되 클릭하면 로그인 유도
    doneMsg.style.display = "none";
    resultArea.style.display = "none";
    spinBtn.style.display = "";
    spinBtn.disabled = false;
    if (wheel) wheel.textContent = "🎰";
    return;
  }

  const key = getRouletteKey();
  const stored = localStorage.getItem(key);
  if (stored) {
    const data = JSON.parse(stored);
    doneMsg.style.display = "";
    spinBtn.style.display = "none";
    resultArea.style.display = "";
    document.getElementById("roulette-result-val").textContent = data.label + " " + data.emoji;
    document.getElementById("roulette-result-sub").textContent = data.points > 0 ? `+${data.points.toLocaleString()}P 지급됨` : (data.isFree ? "1회 무료권 지급됨" : "아쉽지만 다음 기회에!");
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(0,0,0,0);
    const diffH = Math.ceil((tomorrow - Date.now()) / 3600000);
    document.getElementById("roulette-next-time").textContent = `다음 룰렛까지 약 ${diffH}시간`;
    if (wheel) wheel.textContent = data.emoji;
  } else {
    doneMsg.style.display = "none";
    resultArea.style.display = "none";
    spinBtn.style.display = "";
    spinBtn.disabled = false;
    if (wheel) wheel.textContent = "🎰";
  }
}

async function spinRoulette() {
  if (!userId) { showLoginModal(); return; }
  const key = getRouletteKey();
  if (localStorage.getItem(key)) { renderRoulette(); return; }

  const btn = document.getElementById("roulette-spin-btn");
  const wheel = document.getElementById("roulette-wheel-emoji");
  btn.disabled = true;
  btn.textContent = "돌리는 중...";

  // 빠른 애니메이션
  const frames = ["🎰","7️⃣","🍀","⭐","💎","🌟","🎯","🎪","🏆","✨","💫","🎁"];
  let fi = 0;
  const anim = setInterval(() => { if(wheel) wheel.textContent = frames[fi++ % frames.length]; }, 80);
  await new Promise(r => setTimeout(r, 2000));
  clearInterval(anim);

  // 가중치 뽑기
  const total = ROULETTE_PRIZES.reduce((a, b) => a + b.weight, 0);
  let rand = Math.random() * total;
  let prize = ROULETTE_PRIZES[0];
  for (const p of ROULETTE_PRIZES) { rand -= p.weight; if (rand <= 0) { prize = p; break; } }

  if(wheel) wheel.textContent = prize.emoji;

  // 포인트 지급
  if (prize.points > 0 && userId) {
    try {
      await updateDoc(doc(db, "users", userId), { points: increment(prize.points) });
      await addDoc(collection(db, "users", userId, "pointHistory"), {
        amount: prize.points, reason: "출석 룰렛 보상", at: Date.now()
      });
      if (userProfile) userProfile.points = (userProfile.points || 0) + prize.points;
      updatePointBadge();
    } catch(e) {}
  }

  // 결과 저장 후 UI 갱신
  localStorage.setItem(key, JSON.stringify({ label: prize.label, emoji: prize.emoji, points: prize.points, isFree: !!prize.isFree }));

  btn.textContent = "🎡 룰렛 돌리기";
  renderRoulette();

  // 효과
  if (prize.points >= 1000 || prize.isFree) { playSound("ssr"); launchConfetti(); }
  else if (prize.points > 0) playSound("reveal");
  else playSound("deselect");

  // 결과 토스트
  const t = document.createElement("div");
  t.style.cssText = `position:fixed;bottom:90px;left:50%;transform:translateX(-50%);background:${prize.points >= 1000 ? "linear-gradient(135deg,#FFD700,#F472B6)" : "var(--card)"};color:${prize.points >= 1000 ? "#000" : "var(--text)"};border:1px solid ${prize.points > 0 ? "#FFD700" : "var(--border)"};padding:12px 24px;border-radius:20px;font-weight:800;font-size:.9rem;z-index:9999;animation:fadeIn .3s ease;white-space:nowrap;`;
  t.textContent = prize.points > 0 ? `${prize.emoji} ${prize.label} +${prize.points.toLocaleString()}P!` : (prize.isFree ? `${prize.emoji} 1회 무료권 획득!` : `${prize.emoji} 꽝... 내일 다시!`);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3000);
}
window.spinRoulette = spinRoulette;

// ════════════════════════════════════════
// ── Feature 5: VIP 등급 ──
// ════════════════════════════════════════
async function getTotalSpent() {
  if (!userId) return 0;
  try {
    const hSnap = await getDocs(collection(db, "users", userId, "pointHistory"));
    return hSnap.docs.reduce((sum, d) => {
      const a = d.data().amount || 0;
      return a > 0 && d.data().reason?.includes("충전") ? sum + a : sum;
    }, 0);
  } catch { return 0; }
}

function getVipTier(spent) {
  if (spent >= 500000) return { tier: "platinum", label: "💠 플래티넘", cls: "vip-platinum" };
  if (spent >= 200000) return { tier: "gold",     label: "🥇 골드",    cls: "vip-gold"     };
  if (spent >= 50000)  return { tier: "silver",   label: "🥈 실버",    cls: "vip-silver"   };
  return                      { tier: "bronze",   label: "🥉 브론즈",  cls: "vip-bronze"   };
}

function getVipRate(spent) {
  if (spent >= 500000) return 0.02;
  if (spent >= 200000) return 0.015;
  if (spent >= 50000)  return 0.01;
  return 0.005;
}

async function renderVipSection(totalSpent) {
  const badge = document.getElementById("my-vip-badge");
  const rateEl = document.getElementById("vip-rate-display");
  const cashEl = document.getElementById("vip-cashback-total");
  if (!badge) return;

  const spent = totalSpent !== undefined ? totalSpent : await getTotalSpent();
  const vip = getVipTier(spent);
  const rate = getVipRate(spent);

  badge.textContent = vip.label;
  badge.className = `vip-badge ${vip.cls}`;
  if (rateEl) rateEl.textContent = (rate * 100).toFixed(1) + "%";

  // 총 VIP 적립 포인트 계산
  if (cashEl && userId) {
    try {
      const hSnap = await getDocs(collection(db, "users", userId, "pointHistory"));
      const total = hSnap.docs.reduce((s, d) => {
        const a = d.data().amount || 0;
        return a > 0 && d.data().reason?.includes("VIP") ? s + a : s;
      }, 0);
      cashEl.textContent = total.toLocaleString() + "P";
    } catch { cashEl.textContent = "0P"; }
  }
}

// SSR 피드 구독 시작 (로그인 후)
function startSsrFeed() {
  setupSsrFeedListener();
}

function escHtml(str) {
  return String(str).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

// ── Sound ──
function playSound(type) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (type === "select") {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.setValueAtTime(660, ctx.currentTime);
      o.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.05);
      g.gain.setValueAtTime(0.15, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
      o.start(); o.stop(ctx.currentTime + 0.12);
    } else if (type === "deselect") {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.setValueAtTime(440, ctx.currentTime);
      o.frequency.exponentialRampToValueAtTime(330, ctx.currentTime + 0.07);
      g.gain.setValueAtTime(0.12, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1);
      o.start(); o.stop(ctx.currentTime + 0.1);
    } else if (type === "open") {
      [0, 0.08, 0.16].forEach((t, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.type = "sine";
        o.frequency.setValueAtTime(300 + i * 120, ctx.currentTime + t);
        g.gain.setValueAtTime(0.2, ctx.currentTime + t);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.12);
        o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.12);
      });
    } else if (type === "reveal") {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.type = "sine";
      o.frequency.setValueAtTime(500, ctx.currentTime);
      o.frequency.exponentialRampToValueAtTime(1200, ctx.currentTime + 0.2);
      g.gain.setValueAtTime(0.25, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
      o.start(); o.stop(ctx.currentTime + 0.3);
    } else if (type === "ssr") {
      [0,0.1,0.2,0.3].forEach((t,i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.type = "sine";
        const freqs = [523,659,784,1047];
        o.frequency.setValueAtTime(freqs[i], ctx.currentTime + t);
        g.gain.setValueAtTime(0.2, ctx.currentTime + t);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.15);
        o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.15);
      });
    }
  } catch(e) {}
}

// ── Confetti ──
function launchConfetti() {
  const container = document.getElementById("confetti-container");
  container.innerHTML = "";
  const colors = ["#38BDF8","#22D3EE","#FFD700","#60A5FA","#34D399","#F472B6"];
  for (let i = 0; i < 60; i++) {
    const el = document.createElement("div");
    const size = 6 + Math.random() * 8;
    el.style.cssText = `position:absolute;left:${Math.random()*100}%;top:-10px;width:${size}px;height:${size}px;border-radius:${Math.random()>.5?'50%':'2px'};background:${colors[Math.floor(Math.random()*colors.length)]};animation:confettiFall ${1.5+Math.random()}s ${Math.random()*1.5}s ease-in forwards;`;
    container.appendChild(el);
  }
  setTimeout(() => { container.innerHTML = ""; }, 4500);
}

// ── Zoom prevention (only block multi-touch zoom, not single taps) ──
document.addEventListener("gesturestart", e => e.preventDefault());
document.addEventListener("gesturechange", e => e.preventDefault());
// Prevent double-tap zoom only on non-interactive backgrounds
let lastTouchEnd = 0;
document.addEventListener("touchend", (e) => {
  const tag = e.target.tagName;
  const isInteractive = ["BUTTON","INPUT","SELECT","TEXTAREA","A","LABEL"].includes(tag)
    || e.target.closest("button,input,select,textarea,a,[onclick],[data-action]");
  if (isInteractive) return; // don't block button taps
  const now = Date.now();
  if (now - lastTouchEnd <= 300) e.preventDefault();
  lastTouchEnd = now;
}, { passive: false });
