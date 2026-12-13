/**
 * =========================================================================
 * 1. ОНЛАЙН-ВРЕМЯ (МСК) И РАСПИСАНИЕ ОТКРЫТИЯ БУКВ
 * =========================================================================
 */
let baseOnlineUtcMs = null;
let basePerfNow = null;
let decryptedSecret = null;

async function fetchOnlineUtcTime() {
  const sources = [
    async () => {
      const res = await fetch('https://timeapi.io/api/time/current/zone?timeZone=Europe/Moscow', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      return Date.parse(data.dateTime + '+03:00');
    },
    async () => {
      const res = await fetch('https://worldtimeapi.org/api/timezone/Europe/Moscow', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      return data.unixtime * 1000;
    },
    async () => {
      const res = await fetch('https://www.cloudflare.com/cdn-cgi/trace', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      const text = await res.text();
      const match = text.match(/ts=([\d.]+)/);
      if (!match) throw new Error();
      return Math.floor(parseFloat(match[1]) * 1000);
    }
  ];

  for (const getTime of sources) {
    try {
      const utcMs = await getTime();
      if (utcMs && !Number.isNaN(utcMs)) return utcMs;
    } catch (_) {}
  }
  return null;
}

function getCurrentOnlineUtcMs() {
  if (baseOnlineUtcMs === null) return null;
  return baseOnlineUtcMs + (performance.now() - basePerfNow);
}

// Время открытия ячейки i (последняя открывается в targetUtcMs, остальные на день раньше каждая)
function getSlotUnlockUtcMs(index) {
  if (index === 0) return 0;
  const daysBeforeTarget = (CONFIG.codeLength - 1) - index;
  return CONFIG.targetUtcMs - daysBeforeTarget * 86400 * 1000;
}

/**
 * =========================================================================
 * 2. СОХРАНЕНИЕ ПРОГРЕССА В LOCALSTORAGE
 * =========================================================================
 */
function getStorageKey() {
  const sig = (CONFIG.encryptedPayload || 'dev').slice(0, 16);
  return `vault_progress_${sig}`;
}

function loadSavedLetters() {
  const base = [CONFIG.firstLetter.toUpperCase()];
  try {
    const raw = localStorage.getItem(getStorageKey());
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed[0] === base[0]) {
      return parsed.slice(0, CONFIG.codeLength);
    }
  } catch (_) {}
  return base;
}

function saveSolvedLetters(letters) {
  try {
    localStorage.setItem(getStorageKey(), JSON.stringify(letters));
  } catch (_) {}
}

window.resetLocalProgress = function () {
  localStorage.removeItem(getStorageKey());
  buildCodeSlots();
  setFeedback('Прогресс сброшен', true);
};

/**
 * =========================================================================
 * 3. КРИПТОГРАФИЯ (PBKDF2 600k + AES-256-GCM)
 * =========================================================================
 */
const SALT = new TextEncoder().encode('VAULT_HARDENED_2026_MSK');

function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function derivePrefixHash(prefixStr) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(prefixStr.trim().toUpperCase()),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: SALT, iterations: 600000, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return uint8ToBase64(new Uint8Array(bits));
}

async function deriveAesKey(fullPassword) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(fullPassword.trim().toUpperCase()),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: SALT, iterations: 600000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function decryptVault(fullPassword) {
  if (!CONFIG.encryptedPayload) return null;
  try {
    const raw = base64ToUint8(CONFIG.encryptedPayload);
    const iv = raw.slice(0, 12);
    const data = raw.slice(12);
    const key = await deriveAesKey(fullPassword);
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
    return JSON.parse(new TextDecoder().decode(decrypted));
  } catch {
    return null;
  }
}

/**
 * =========================================================================
 * 4. ОТРИСОВКА ЯЧЕЕК И ПРОВЕРКА БУКВ ПО ДНЯМ
 * =========================================================================
 */
function setFeedback(msg, isOk = false) {
  const el = document.getElementById('feedbackMsg');
  el.textContent = msg;
  el.classList.toggle('ok', isOk);
}

function getNextUnsolvedIndex(solved) {
  return solved.length < CONFIG.codeLength ? solved.length : -1;
}

function buildCodeSlots() {
  const container = document.getElementById('codeSlots');
  const unlockBtn = document.getElementById('unlockBtn');
  container.innerHTML = '';

  const nowUtc = getCurrentOnlineUtcMs();
  const solved = loadSavedLetters();
  const nextIdx = getNextUnsolvedIndex(solved);

  for (let i = 0; i < CONFIG.codeLength; i++) {
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 1;
    input.className = 'code-char';
    input.autocomplete = 'off';
    input.dataset.index = i;

    if (i < solved.length) {
      input.value = solved[i];
      input.readOnly = true;
      input.classList.add('solved');
    } else if (nowUtc !== null && nowUtc >= getSlotUnlockUtcMs(i) && i === nextIdx) {
      input.classList.add('active-slot');
      input.addEventListener('input', (e) => {
        e.target.value = e.target.value.toUpperCase().replace(/\s/g, '');
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') handleAction();
      });
    } else {
      input.value = '🔒';
      input.disabled = true;
      input.classList.add('locked-slot');
    }

    container.appendChild(input);
  }

  if (nowUtc === null) {
    unlockBtn.disabled = true;
    unlockBtn.textContent = 'ОЖИДАНИЕ СЕТИ...';
    return;
  }

  if (nextIdx === -1) {
    unlockBtn.disabled = false;
    unlockBtn.textContent = 'ОТКРЫТЬ СЕЙФ';
  } else if (nowUtc >= getSlotUnlockUtcMs(nextIdx)) {
    unlockBtn.disabled = false;
    unlockBtn.textContent = nextIdx === CONFIG.codeLength - 1 ? 'ОТКРЫТЬ СЕЙФ' : 'ЗАФИКСИРОВАТЬ СИМВОЛ';
  } else {
    unlockBtn.disabled = true;
    unlockBtn.textContent = 'СЛОТ ЗАБЛОКИРОВАН';
  }
}

function triggerShake() {
  const door = document.getElementById('safeDoor');
  door.classList.remove('shake');
  void door.offsetWidth;
  door.classList.add('shake');
}

async function handleAction() {
  const nowUtc = getCurrentOnlineUtcMs();
  if (!nowUtc) {
    setFeedback('НЕТ СИНХРОНИЗАЦИИ ВРЕМЕНИ');
    return;
  }

  const solved = loadSavedLetters();
  const nextIdx = getNextUnsolvedIndex(solved);

  if (nextIdx === -1) {
    if (nowUtc < CONFIG.targetUtcMs) {
      setFeedback('ДОСТУП ЗАКРЫТ ДО 20.12.2026 00:00 МСК');
      triggerShake();
      return;
    }
    await openVaultWithPassword(solved.join(''));
    return;
  }

  if (nowUtc < getSlotUnlockUtcMs(nextIdx)) {
    setFeedback('ЯЧЕЙКА ПОКА ЗАБЛОКИРОВАНА');
    triggerShake();
    return;
  }

  const activeInput = document.querySelector(`.code-char[data-index="${nextIdx}"]`);
  const char = (activeInput?.value || '').trim().toUpperCase();
  if (!char) {
    setFeedback('ВВЕДИ СИМВОЛ');
    triggerShake();
    return;
  }

  const btn = document.getElementById('unlockBtn');
  btn.disabled = true;
  setFeedback('ПРОВЕРКА СИМВОЛА...', true);

  const candidatePrefix = solved.join('') + char;
  const expectedHash = CONFIG.letterHashes?.[nextIdx - 1];

  if (!expectedHash) {
    setFeedback('КОНФИГ НЕ НАСТРОЕН (?setup=1)');
    btn.disabled = false;
    return;
  }

  const candidateHash = await derivePrefixHash(candidatePrefix);

  if (candidateHash !== expectedHash) {
    setFeedback('НЕВЕРНЫЙ СИМВОЛ');
    if (activeInput) {
      activeInput.value = '';
      activeInput.focus();
    }
    triggerShake();
    buildCodeSlots();
    return;
  }

  const updated = [...solved, char];
  saveSolvedLetters(updated);
  setFeedback(`СИМВОЛ [${char}] ПРИНЯТ И СОХРАНЁН`, true);
  buildCodeSlots();

  if (updated.length === CONFIG.codeLength && nowUtc >= CONFIG.targetUtcMs) {
    await openVaultWithPassword(updated.join(''));
  }
}

/**
 * =========================================================================
 * 5. ТАЙМЕР, ОТКРЫТИЕ СЕЙФА И ФИНАЛЬНЫЙ ЭКРАН
 * =========================================================================
 */
let lastRenderedSlotState = '';

function updateTimerTick() {
  const nowUtc = getCurrentOnlineUtcMs();
  if (nowUtc === null) return;

  const diff = CONFIG.targetUtcMs - nowUtc;
  const ledDot = document.getElementById('ledDot');
  const statusText = document.getElementById('statusText');
  const display = document.getElementById('countdownDisplay');

  if (diff <= 0) {
    display.textContent = '00д 00ч 00м 00с';
    ledDot.classList.add('ready');
    statusText.textContent = 'ВРЕМЯ ПРИШЛО // КОД АКТИВЕН';
  } else {
    const totalSec = Math.floor(diff / 1000);
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    display.textContent = `${pad(days)}д ${pad(hours)}ч ${pad(mins)}м ${pad(secs)}с`;
    statusText.textContent = 'ПОЭТАПНАЯ РАЗБЛОКИРОВКА';
  }

  const unlockedCount = Array.from({ length: CONFIG.codeLength }, (_, i) =>
    nowUtc >= getSlotUnlockUtcMs(i) ? 1 : 0
  ).join('');
  if (unlockedCount !== lastRenderedSlotState) {
    lastRenderedSlotState = unlockedCount;
    buildCodeSlots();
  }
}

async function initClock() {
  const syncInfo = document.getElementById('syncInfo');
  const statusText = document.getElementById('statusText');
  const utcMs = await fetchOnlineUtcTime();

  if (!utcMs) {
    statusText.textContent = 'ОШИБКА СЕТИ';
    syncInfo.textContent = 'Нет связи с сервером времени. Обнови страницу.';
    return;
  }

  baseOnlineUtcMs = utcMs;
  basePerfNow = performance.now();
  const mskDate = new Date(utcMs + 3 * 3600 * 1000);
  syncInfo.textContent = `Время МСК синхронизировано (${mskDate.toISOString().slice(0, 10)})`;

  updateTimerTick();
  setInterval(updateTimerTick, 1000);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (s) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[s]));
}

function renderVaultContent(secret) {
  decryptedSecret = secret;
  const img1Html = secret.img1 ? `<img src="${secret.img1}" alt="">` : `[ 01 ]`;
  const img2Html = secret.img2 ? `<img src="${secret.img2}" alt="">` : `[ 02 ]`;

  document.getElementById('vaultInterior').innerHTML = `
    <div>
      <div class="interior-header">
        <h2>СЕЙФ ОТКРЫТ // ДОСТУП РАЗРЕШЁН</h2>
        <p>Выбери один из двух вариантов ниже</p>
      </div>
      <div class="options-grid">
        <div class="gift-card" data-choice="${escapeHtml(secret.t1)}" onclick="selectGift(this)">
          <div>
            <div class="gift-img-slot">${img1Html}</div>
            <div class="gift-title">${escapeHtml(secret.t1)}</div>
            <div class="gift-desc">${escapeHtml(secret.d1)}</div>
          </div>
        </div>
        <div class="gift-card" data-choice="${escapeHtml(secret.t2)}" onclick="selectGift(this)">
          <div>
            <div class="gift-img-slot">${img2Html}</div>
            <div class="gift-title">${escapeHtml(secret.t2)}</div>
            <div class="gift-desc">${escapeHtml(secret.d2)}</div>
          </div>
        </div>
      </div>
    </div>
    <div class="confirm-box">
      <button class="steel-btn" id="confirmChoiceBtn" disabled onclick="confirmGift()">
        ПОДТВЕРДИТЬ ВЫБОР
      </button>
    </div>
  `;
}

async function openVaultWithPassword(fullPass) {
  const secret = await decryptVault(fullPass);
  if (!secret || !secret.t1) {
    setFeedback('ОШИБКА ДЕШИФРОВКИ СЕЙФА');
    return;
  }

  renderVaultContent(secret);
  setFeedback('');
  document.getElementById('ledDot').classList.add('open');
  document.getElementById('statusText').textContent = 'КОД ПРИНЯТ // ОТКРЫТИЕ';

  const wheel = document.getElementById('vaultWheel');
  const door = document.getElementById('safeDoor');
  wheel.classList.add('spin');
  setTimeout(() => door.classList.add('unbolted'), 450);
  setTimeout(() => door.classList.add('unlocked'), 800);
}

let selectedChoice = null;

function selectGift(cardEl) {
  const btn = document.getElementById('confirmChoiceBtn');
  if (!btn) return;
  document.querySelectorAll('.gift-card').forEach((c) => c.classList.remove('selected'));
  cardEl.classList.add('selected');
  selectedChoice = cardEl.dataset.choice;
  btn.disabled = false;
}

function confirmGift() {
  if (!selectedChoice || !decryptedSecret) return;

  const bTitle = decryptedSecret.bTitle || 'С ДНЁМ РОЖДЕНИЯ!';
  const bMsg = decryptedSecret.bMsg || '';
  const bImg = decryptedSecret.bImg || '';

  const mediaHtml = bImg
    ? `<img src="${bImg}" alt="">`
    : `<div class="bday-placeholder">[ 20.12 // HAPPY BIRTHDAY ]</div>`;

  document.getElementById('vaultInterior').innerHTML = `
    <div class="bday-screen">
      <div class="bday-badge">ВЫБРАНО: ${escapeHtml(selectedChoice)}</div>
      <div class="bday-img-box">${mediaHtml}</div>
      <div class="bday-title">${escapeHtml(bTitle)}</div>
      ${bMsg ? `<div class="bday-message">${escapeHtml(bMsg)}</div>` : ''}
    </div>
  `;
}

/**
 * =========================================================================
 * 6. РЕЖИМ НАСТРОЙКИ (?setup=1)
 * =========================================================================
 */
function compressImageToDataUrl(file) {
  return new Promise((resolve) => {
    if (!file) return resolve('');
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const maxW = 540;
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

async function generateConfigBlock() {
  const pass = document.getElementById('cfgPass').value.trim().toUpperCase().replace(/\s/g, '');
  if (pass.length < 2) {
    alert('Введи пароль хотя бы из 2 символов');
    return;
  }

  const genBtn = document.getElementById('genBtn');
  genBtn.disabled = true;
  genBtn.textContent = 'ГЕНЕРАЦИЯ ХЭШЕЙ (1-2 СЕК)...';

  try {
    const letterHashes = [];
    for (let i = 1; i < pass.length; i++) {
      const h = await derivePrefixHash(pass.slice(0, i + 1));
      letterHashes.push(h);
    }

    const img1 = await compressImageToDataUrl(document.getElementById('cfgImg1').files[0]);
    const img2 = await compressImageToDataUrl(document.getElementById('cfgImg2').files[0]);
    const bImg = await compressImageToDataUrl(document.getElementById('cfgBdayImg').files[0]);

    const payloadObj = {
      t1: document.getElementById('cfgT1').value.trim() || 'ВАРИАНТ 1',
      d1: document.getElementById('cfgD1').value.trim() || '',
      img1,
      t2: document.getElementById('cfgT2').value.trim() || 'ВАРИАНТ 2',
      d2: document.getElementById('cfgD2').value.trim() || '',
      img2,
      bTitle: document.getElementById('cfgBdayTitle').value.trim() || 'С ДНЁМ РОЖДЕНИЯ!',
      bMsg: document.getElementById('cfgBdayMsg').value.trim() || '',
      bImg
    };

    const key = await deriveAesKey(pass);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(JSON.stringify(payloadObj))
    );

    const combined = new Uint8Array(iv.length + encrypted.byteLength);
    combined.set(iv, 0);
    combined.set(new Uint8Array(encrypted), iv.length);
    const b64 = uint8ToBase64(combined);

    document.getElementById('cfgOutput').value =
`const CONFIG = {
  targetUtcMs: Date.parse('2026-12-20T00:00:00+03:00'),
  firstLetter: '${pass[0]}',
  codeLength: ${pass.length},
  letterHashes: ${JSON.stringify(letterHashes)},
  encryptedPayload: '${b64}'
};`;
  } finally {
    genBtn.disabled = false;
    genBtn.textContent = 'ЗАШИФРОВАТЬ И СГЕНЕРИРОВАТЬ CONFIG.JS';
  }
}

if (new URLSearchParams(window.location.search).get('setup') === '1') {
  document.getElementById('setupPanel').style.display = 'block';
}

buildCodeSlots();
initClock();