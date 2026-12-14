// register_dhm11.js - Logic đăng ký nghiệp vụ DHM11 (Delivering Happiness Masterclass 11 - Hà Nội)
// Bao gồm: UUID generation, POST no-cors, JSONP/fetch polling, retry/backoff, UI state.
// SCOPE: Nghiệp vụ đăng ký. Analytics công khai tạm tắt khi chưa chốt chính sách.

// ============================================================
// CONFIG
// ============================================================
const _win = typeof window !== 'undefined' ? window : {};
const DHM11_WEBAPP_URL = _win.CUSTOM_WEBAPP_URL || "https://script.google.com/macros/s/AKfycbw0vTBMod1rp4f_906BcjwXbPhlb9ltiDiwVPdaOg4fOWZZOlpmy7jp2fOSrETQQe9PZQ/exec";
const JSONP_MAX_ATTEMPTS = Number(_win.DHM11_JSONP_MAX_ATTEMPTS) || 5;
const JSONP_POLL_DELAY_MS = Number(_win.DHM11_JSONP_POLL_DELAY_MS) || 3000;
const JSONP_TIMEOUT_MS = Number(_win.DHM11_JSONP_TIMEOUT_MS) || 5000;
const PAYMENT_STATUS_MAX_ATTEMPTS = Number(_win.DHM11_PAYMENT_STATUS_MAX_ATTEMPTS) || 120;
const PAYMENT_STATUS_POLL_DELAY_MS = Number(_win.DHM11_PAYMENT_STATUS_POLL_DELAY_MS) || 5000;
const PAYMENT_STATUS_BACKGROUND_DELAY_MS = Number(_win.DHM11_PAYMENT_STATUS_BACKGROUND_DELAY_MS) || 30000;
const CALLBACK_PREFIX = 'dh11Jsonp_';
const CALLBACK_REGEX = /^dh11Jsonp_[A-Za-z0-9]{16,40}$/;
const DH_FORM_LANE = _win.DH_FORM_LANE || 'dh11';
const DH_INTEREST_URL = _win.DH_INTEREST_URL || 'next_dhm.html';
const DHM11_ZALO_GROUP_URL = _win.DHM11_ZALO_GROUP_URL || 'https://zalo.me/g/bpciwxdkqccp8krkof4g';
const LAST_REGISTRATION_UUID_KEY = 'DHM11_lastRegistrationUuid';
const LAST_PAYMENT_STATUS_KEY = 'DHM11_lastPaymentStatus';
const REGISTRATION_UUID_KEY = 'DHM11_registrationUuid';
const LEGACY_REGISTRATION_UUID_KEY = 'dh11_registrationUuid';
const PAYMENT_CODE_KEY = 'DHM11_paymentCode';
const LEGACY_PAYMENT_CODE_KEY = 'dh11_paymentCode';
const PAYMENT_PHONE_KEY = 'DHM11_paymentPhone';
const LEGACY_PAYMENT_PHONE_KEY = 'dh11_paymentPhone';
const PAYMENT_NAME_KEY = 'DHM11_paymentName';
const LEGACY_PAYMENT_NAME_KEY = 'dh11_paymentName';

// ============================================================
// UUID GENERATION (Condition 1: crypto-safe, no Math.random)
// ============================================================
function generateRegistrationUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    // Fallback: crypto.getRandomValues (không dùng Math.random)
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const arr = new Uint8Array(16);
        crypto.getRandomValues(arr);
        arr[6] = (arr[6] & 0x0f) | 0x40; // version 4
        arr[8] = (arr[8] & 0x3f) | 0x80; // variant
        const hex = Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
    }
    throw new Error('[DHM11] crypto API không khả dụng - không thể tạo UUID an toàn.');
}

// ============================================================
// UUID SESSION MANAGEMENT
// ============================================================
function getOrCreateRegistrationUuid() {
    let uuid = sessionStorage.getItem(REGISTRATION_UUID_KEY) || sessionStorage.getItem(LEGACY_REGISTRATION_UUID_KEY);
    if (!uuid) {
        uuid = generateRegistrationUuid();
    }
    sessionStorage.setItem(REGISTRATION_UUID_KEY, uuid);
    return uuid;
}

function clearRegistrationUuid() {
    sessionStorage.removeItem(REGISTRATION_UUID_KEY);
    sessionStorage.removeItem(LEGACY_REGISTRATION_UUID_KEY);
}

function rememberLastRegistration(uuid, paymentStatus) {
    if (!uuid) return;
    sessionStorage.setItem(LAST_REGISTRATION_UUID_KEY, String(uuid));
    if (paymentStatus) sessionStorage.setItem(LAST_PAYMENT_STATUS_KEY, String(paymentStatus));
}

function clearLastRegistration() {
    sessionStorage.removeItem(LAST_REGISTRATION_UUID_KEY);
    sessionStorage.removeItem(LAST_PAYMENT_STATUS_KEY);
}

function clearPaymentReference() {
    sessionStorage.removeItem(PAYMENT_CODE_KEY);
    sessionStorage.removeItem(LEGACY_PAYMENT_CODE_KEY);
    sessionStorage.removeItem(PAYMENT_PHONE_KEY);
    sessionStorage.removeItem(LEGACY_PAYMENT_PHONE_KEY);
    sessionStorage.removeItem(PAYMENT_NAME_KEY);
    sessionStorage.removeItem(LEGACY_PAYMENT_NAME_KEY);
}

function clearAllDhm11SessionState() {
    Object.keys(sessionStorage).forEach(key => {
        if (key.startsWith('DHM11_') || key.startsWith('dh11_')) {
            sessionStorage.removeItem(key);
        }
    });
}

function resetRegistrationAndReload() {
    clearAllDhm11SessionState();
    window.location.replace(window.location.pathname);
}

function normalizePhone(phone) {
    if (!phone) return '';
    var digits = String(phone).replace(/\D/g, '');
    if (digits.indexOf('0084') === 0 && digits.length > 6) return '0' + digits.slice(4);
    if (digits.indexOf('84') === 0 && digits.length > 6) return '0' + digits.slice(2);
    if (digits.length === 9 && /^[35789]/.test(digits)) return '0' + digits;
    return digits;
}

function cleanPrefillField(value, maxLen = 160) {
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, maxLen);
}

function decodeInvitePayload(rawToken) {
    if (typeof rawToken !== 'string') return null;
    const token = rawToken.trim();
    if (!token || token.length > 2048 || !/^[A-Za-z0-9\-_=]+$/.test(token)) {
        return null;
    }

    let b64 = token.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) {
        b64 += '=';
    }

    let jsonText = '';
    try {
        if (typeof atob === 'function') {
            const binary = atob(b64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            if (typeof TextDecoder === 'function') {
                jsonText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            } else {
                jsonText = decodeURIComponent(escape(binary));
            }
        } else if (typeof Buffer !== 'undefined') {
            jsonText = Buffer.from(b64, 'base64').toString('utf8');
        } else {
            return null;
        }
    } catch (_) {
        return null;
    }

    try {
        const parsed = JSON.parse(jsonText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return {
            name: cleanPrefillField(parsed.name || parsed.fullName || ''),
            email: cleanPrefillField(parsed.email || ''),
            phone: normalizePhone(parsed.phone || ''),
            company: cleanPrefillField(parsed.company || ''),
            jobTitle: cleanPrefillField(parsed.jobTitle || parsed.title || '')
        };
    } catch (_) {
        return null;
    }
}

function extractPrefillDataFromSearch(searchString) {
    const empty = { hasAny: false, name: '', email: '', phone: '', company: '', jobTitle: '', isComplete: false };
    if (typeof searchString !== 'string' || !searchString.trim()) return empty;

    let params;
    try {
        params = new URLSearchParams(searchString);
    } catch (_) {
        return empty;
    }

    const inviteRaw = params.get('invite');
    let resolved = inviteRaw ? decodeInvitePayload(inviteRaw) : null;

    if (!resolved) {
        const name = cleanPrefillField(params.get('name') || params.get('fullname') || params.get('hoten') || '');
        const email = cleanPrefillField(params.get('email') || params.get('mail') || '');
        const phone = normalizePhone(params.get('phone') || params.get('sdt') || params.get('tel') || '');
        const company = cleanPrefillField(params.get('company') || '');
        const jobTitle = cleanPrefillField(params.get('jobTitle') || params.get('title') || '');
        resolved = { name, email, phone, company, jobTitle };
    }

    const hasAny = Boolean(resolved.name || resolved.email || resolved.phone || resolved.company || resolved.jobTitle);
    const isComplete = Boolean(resolved.name && resolved.email && resolved.phone && resolved.phone.length >= 9);
    return {
        hasAny,
        name: resolved.name,
        email: resolved.email,
        phone: resolved.phone,
        company: resolved.company,
        jobTitle: resolved.jobTitle,
        isComplete
    };
}

function buildPaymentCodeFromPhone(phone) {
    var normalizedPhone = normalizePhone(phone);
    var codeDigits = normalizedPhone.replace(/^0/, '');
    if (!/^\d{3,}$/.test(codeDigits)) return '';
    return 'DHM11' + codeDigits.slice(-9);
}

function isValidSePayPaymentCode(code) {
    return /^(DHM11|DH11)\d{3,9}$/.test(String(code || '').toUpperCase());
}

function normalizePaymentCodeToken(code) {
    return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function getStoredPaymentCode() {
    const paymentCode = String(
        sessionStorage.getItem(PAYMENT_CODE_KEY) ||
        sessionStorage.getItem(LEGACY_PAYMENT_CODE_KEY) ||
        ''
    ).toUpperCase();
    return isValidSePayPaymentCode(paymentCode) ? paymentCode : '';
}

function getResumeParamsFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const rawUuid = String(params.get('uuid') || '').trim();
    const rawPaymentCode = normalizePaymentCodeToken(params.get('paymentCode') || '');
    const paymentCode = isValidSePayPaymentCode(rawPaymentCode) ? rawPaymentCode : '';

    if (!rawUuid && !paymentCode && params.get('resume') === null) {
        return null;
    }

    return {
        uuid: rawUuid,
        paymentCode
    };
}

function primeResumeStateFromUrl() {
    const resumeParams = getResumeParamsFromUrl();
    if (!resumeParams) return null;

    clearLastRegistration();
    clearPaymentReference();
    sessionStorage.setItem(LAST_PAYMENT_STATUS_KEY, 'PENDING');
    if (resumeParams.uuid) sessionStorage.setItem(LAST_REGISTRATION_UUID_KEY, resumeParams.uuid);
    if (resumeParams.paymentCode) {
        sessionStorage.setItem(PAYMENT_CODE_KEY, resumeParams.paymentCode);
        if (resumeParams.paymentCode.startsWith('DHM11')) {
            const derivedPhone = '0' + resumeParams.paymentCode.slice(5);
            sessionStorage.setItem(PAYMENT_PHONE_KEY, derivedPhone);
        } else if (resumeParams.paymentCode.startsWith('DH11')) {
            const derivedPhone = '0' + resumeParams.paymentCode.slice(4);
            sessionStorage.setItem(PAYMENT_PHONE_KEY, derivedPhone);
        }
    }

    return resumeParams;
}

function rememberPaymentReference(data) {
    var paymentPhone = normalizePhone(data.phone || '');
    var paymentCode = buildPaymentCodeFromPhone(paymentPhone);
    sessionStorage.setItem(PAYMENT_PHONE_KEY, paymentPhone);
    sessionStorage.setItem(PAYMENT_NAME_KEY, data.fullName || '');
    sessionStorage.removeItem(LEGACY_PAYMENT_PHONE_KEY);
    sessionStorage.removeItem(LEGACY_PAYMENT_NAME_KEY);
    if (paymentCode) {
        sessionStorage.setItem(PAYMENT_CODE_KEY, paymentCode);
        sessionStorage.removeItem(LEGACY_PAYMENT_CODE_KEY);
    } else {
        sessionStorage.removeItem(PAYMENT_CODE_KEY);
        sessionStorage.removeItem(LEGACY_PAYMENT_CODE_KEY);
    }
    return paymentCode;
}

// Khởi tạo UUID ổn định khi load trang (bền qua reload/retry)
const registrationUuid = typeof sessionStorage !== 'undefined' ? getOrCreateRegistrationUuid() : '';

// ============================================================
// CALLBACK NAME GENERATION (Condition 3: prefix cố định + độ dài giới hạn)
// ============================================================
function generateCallbackName() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const arr = new Uint8Array(20);
    crypto.getRandomValues(arr);
    const random = Array.from(arr).map(b => chars[b % chars.length]).join('');
    const name = CALLBACK_PREFIX + random; // dh11Jsonp_ + 20 ký tự = 30 ký tự tổng
    if (!CALLBACK_REGEX.test(name)) {
        throw new Error('[DHM11] Callback name không hợp lệ: ' + name);
    }
    return name;
}

// ============================================================
// JSONP / FETCH POLLING (Condition 2: chỉ trả success/state/registrationUuid/error)
// ============================================================
function pollRegistrationStatus(uuid, attempt, paymentCode) {
    const normalizedPaymentCode = isValidSePayPaymentCode(paymentCode)
        ? String(paymentCode).toUpperCase()
        : getStoredPaymentCode();
    const fetchStatusOptIn = window.DHM11_ENABLE_FETCH_STATUS === true;
    if (fetchStatusOptIn && window.DHM11_STATUS_CHECK_MODE === 'fetch') {
        return fetchRegistrationStatus(uuid, attempt, normalizedPaymentCode);
    }

    return new Promise((resolve, reject) => {
        let callbackName;
        try {
            callbackName = generateCallbackName();
        } catch (e) {
            return reject(e);
        }

        let settled = false;
        let timeoutId;
        let scriptEl;

        // Định nghĩa hàm callback tạm thời trên window
        window[callbackName] = function (data) {
            if (settled) return;
            settled = true;
            cleanup();
            // Chỉ đọc các trường an toàn, không log data toàn bộ để tránh PII leakage
            resolve({
                success: !!data.success,
                state: data.state || null,
                registrationUuid: data.registrationUuid || null,
                paymentStatus: data.paymentStatus || null,
                error: data.error || null,
                message: data.message || null,
                interestLink: data.interestLink || null
            });
        };

        function cleanup() {
            clearTimeout(timeoutId);
            if (scriptEl && scriptEl.parentNode) {
                scriptEl.parentNode.removeChild(scriptEl);
            }
            // Xóa callback khỏi window để tránh rò rỉ bộ nhớ và DOM pollution
            try { delete window[callbackName]; } catch (e) { window[callbackName] = undefined; }
        }

        timeoutId = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('JSONP_TIMEOUT'));
        }, JSONP_TIMEOUT_MS);

        const url = DHM11_WEBAPP_URL
            + '?action=checkStatus'
            + '&uuid=' + encodeURIComponent(uuid)
            + (normalizedPaymentCode ? '&paymentCode=' + encodeURIComponent(normalizedPaymentCode) : '')
            + '&lane=' + encodeURIComponent(DH_FORM_LANE)
            + '&callback=' + encodeURIComponent(callbackName);

        scriptEl = document.createElement('script');
        scriptEl.src = url;
        scriptEl.onerror = function () {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('JSONP_LOAD_ERROR'));
        };
        document.head.appendChild(scriptEl);
    });
}

async function fetchRegistrationStatus(uuid, attempt, paymentCode) {
    if (window.DHM11_REGISTRATION_CLOSED === true) {
        return {
            success: false,
            state: 'REGISTRATION_CLOSED',
            error: 'REGISTRATION_CLOSED',
            interestLink: DH_INTEREST_URL
        };
    }
    const callbackName = CALLBACK_PREFIX + 'FetchStatus' + String(attempt).padStart(2, '0') + 'ABCDEFGH';
    const url = DHM11_WEBAPP_URL
        + '?action=checkStatus'
        + '&uuid=' + encodeURIComponent(uuid)
        + (paymentCode ? '&paymentCode=' + encodeURIComponent(paymentCode) : '')
        + '&lane=' + encodeURIComponent(DH_FORM_LANE)
        + '&callback=' + encodeURIComponent(callbackName)
        + '&_=' + Date.now();

    const response = await fetch(url, { method: 'GET', cache: 'no-store' });
    const text = await response.text();
    const prefix = callbackName + '(';
    if (!response.ok) {
        throw new Error('STATUS_HTTP_' + response.status);
    }
    if (text.indexOf(prefix) !== 0 || text.slice(-2) !== ');') {
        throw new Error('STATUS_BAD_JSONP');
    }

    const data = JSON.parse(text.slice(prefix.length, -2));
    return {
        success: !!data.success,
        state: data.state || null,
        registrationUuid: data.registrationUuid || null,
        paymentStatus: data.paymentStatus || null,
        error: data.error || null,
        message: data.message || null,
        interestLink: data.interestLink || null
    };
}

function fetchRegistrationAvailability() {
    if (window.DHM11_REGISTRATION_CLOSED === true) {
        return Promise.resolve({ registrationOpen: false, interestLink: DH_INTEREST_URL });
    }
    return new Promise((resolve, reject) => {
        let callbackName;
        try {
            callbackName = generateCallbackName();
        } catch (e) {
            return reject(e);
        }

        let settled = false;
        let timeoutId;
        const scriptEl = document.createElement('script');

        window[callbackName] = function (data) {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(data || {});
        };

        function cleanup() {
            clearTimeout(timeoutId);
            if (scriptEl.parentNode) scriptEl.parentNode.removeChild(scriptEl);
            try { delete window[callbackName]; } catch (e) { window[callbackName] = undefined; }
        }

        timeoutId = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('AVAILABILITY_TIMEOUT'));
        }, JSONP_TIMEOUT_MS);

        scriptEl.src = DHM11_WEBAPP_URL
            + '?action=checkRegistrationAvailability'
            + '&lane=' + encodeURIComponent(DH_FORM_LANE)
            + '&callback=' + encodeURIComponent(callbackName)
            + '&_=' + Date.now();
        scriptEl.onerror = function () {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('AVAILABILITY_LOAD_ERROR'));
        };
        document.head.appendChild(scriptEl);
    });
}

// ============================================================
// UI STATE HELPERS
// ============================================================
function setSubmitState(btn, spinnerEl, textEl, text, disabled) {
    if (!btn) return;
    btn.disabled = disabled;
    if (spinnerEl) spinnerEl.style.display = disabled ? 'inline-block' : 'none';
    if (textEl) textEl.innerText = text;
}

function ensurePaidModal() {
    let modal = document.getElementById('paymentCompleteModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'paymentCompleteModal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'paymentCompleteTitle');
    modal.style.cssText = 'display:none; position:fixed; inset:0; z-index:9999; background:rgba(10,15,28,0.72); align-items:center; justify-content:center; padding:20px;';
    modal.innerHTML = `
        <div style="width:min(520px, 100%); background:#ffffff; color:#111827; border-radius:16px; padding:28px; box-shadow:0 24px 70px rgba(0,0,0,0.28); text-align:center;">
            <div style="font-size:3rem; line-height:1; margin-bottom:14px;">✅</div>
            <h2 id="paymentCompleteTitle" style="margin:0 0 12px; color:#047857; font-size:1.45rem;">Đã hoàn tất chi phí hậu cần</h2>
            <p style="margin:0 0 18px; color:#374151; line-height:1.55;">Chúc mừng bạn! Hệ thống đã ghi nhận thanh toán thành công. Bạn có thể tham gia nhóm Zalo DHM11 Hà Nội (Blended) để nhận thông báo, lịch trình và kết nối với CultureCode Team.</p>
            <a id="paymentCompleteZaloLink" href="${DHM11_ZALO_GROUP_URL}" target="_blank" rel="noopener" style="display:block; background:#0068ff; color:#ffffff; text-decoration:none; font-weight:700; border-radius:10px; padding:13px 18px; margin-bottom:10px;">Tham gia nhóm Zalo lớp DHM11 Hà Nội</a>
            <button id="paymentCompleteNewRegistration" type="button" style="display:block; width:100%; border:1px solid #047857; background:#ecfdf5; color:#047857; font-weight:700; border-radius:10px; padding:12px 18px; margin-bottom:10px; cursor:pointer;">Đăng ký người khác</button>
            <a id="paymentCompleteClose" href="https://culturecode-feedforward.vercel.app/" style="display:block; width:100%; border:1px solid #d1d5db; background:#ffffff; color:#374151; font-weight:700; border-radius:10px; padding:12px 18px; text-decoration:none; cursor:pointer;">Quay về trang chủ</a>
        </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (event) => {
        if (event.target.id === 'paymentCompleteNewRegistration') {
            resetRegistrationAndReload();
            return;
        }
        if (event.target === modal || event.target.id === 'paymentCompleteClose') {
            clearLastRegistration();
            clearPaymentReference();
            modal.style.display = 'none';
        }
    });
    return modal;
}

function showPaymentCompleteModal(uuid) {
    const modalKey = 'DHM11_paid_modal_shown_' + String(uuid || registrationUuid || '');
    if (sessionStorage.getItem(modalKey) === 'true') return;
    sessionStorage.setItem(modalKey, 'true');
    const modal = ensurePaidModal();
    modal.style.display = 'flex';
}

function renderPaymentStatus(paymentStatus) {
    const statusEl = document.getElementById('successPaymentStatus');
    if (!statusEl) return;

    const status = String(paymentStatus || 'PENDING').toUpperCase();
    if (status === 'PAID') {
        statusEl.textContent = 'Đã thanh toán';
        statusEl.style.color = '#86efac';
        const zaloEl = document.getElementById('successZaloGroupLink');
        if (zaloEl) zaloEl.style.display = 'inline-block';
        return;
    }
    statusEl.textContent = 'Chờ thanh toán';
    statusEl.style.color = 'var(--warm-yellow)';
}

function renderPaymentReference(uuid) {
    const paymentPhone = sessionStorage.getItem(PAYMENT_PHONE_KEY) || sessionStorage.getItem(LEGACY_PAYMENT_PHONE_KEY) || '';
    const storedPaymentCode = sessionStorage.getItem(PAYMENT_CODE_KEY) || sessionStorage.getItem(LEGACY_PAYMENT_CODE_KEY) || '';
    const paymentCode = isValidSePayPaymentCode(storedPaymentCode)
        ? storedPaymentCode
        : buildPaymentCodeFromPhone(paymentPhone);
    if (!paymentCode) {
        sessionStorage.removeItem(PAYMENT_CODE_KEY);
        sessionStorage.removeItem(LEGACY_PAYMENT_CODE_KEY);
    }
    const transferContent = paymentCode || 'Số điện thoại không hợp lệ';
    const paymentAmount = String(window.DHM11_PAYMENT_AMOUNT || 250000);
    const paymentAccount = window.DHM11_PAYMENT_ACCOUNT || '';
    const paymentAccountLabel = window.DHM11_PAYMENT_ACCOUNT_LABEL || paymentAccount;
    const paymentBank = window.DHM11_PAYMENT_BANK || '';
    const qrTemplate = window.DHM11_QR_TEMPLATE || 'compact';
    const qrShowInfo = window.DHM11_QR_SHOW_INFO === false ? 'false' : 'true';
    const qrHolder = window.DHM11_PAYMENT_HOLDER || '';
    const qrUrl = paymentAccount && paymentBank && paymentCode
        ? 'https://qr.sepay.vn/img?' + new URLSearchParams({
            acc: paymentAccount,
            bank: paymentBank,
            amount: paymentAmount,
            des: transferContent,
            template: qrTemplate,
            showinfo: qrShowInfo,
            holder: qrHolder
        }).toString()
        : '';

    const uuidEl = document.getElementById('successRegistrationUuid');
    const paymentCodeEl = document.getElementById('successPaymentCode');
    const contentEl = document.getElementById('successTransferContent');
    const qrEl = document.getElementById('successPaymentQr');
    const qrWrapperEl = document.getElementById('successPaymentQrWrapper');
    const accountEl = document.getElementById('successPaymentAccount');
    const amountEl = document.getElementById('successPaymentAmount');

    if (uuidEl) uuidEl.textContent = uuid || '';
    if (paymentCodeEl) paymentCodeEl.textContent = paymentCode || 'Đang tạo mã';
    if (contentEl) contentEl.textContent = transferContent || 'DHM119xxxxxxxx';
    if (accountEl) accountEl.textContent = paymentAccountLabel || 'Chưa cấu hình tài khoản thanh toán';
    if (amountEl) amountEl.textContent = Number(paymentAmount).toLocaleString('vi-VN') + 'đ';
    if (qrEl && qrWrapperEl) {
        if (qrUrl) {
            qrEl.src = qrUrl;
            qrEl.alt = 'QR thanh toán DHM11';
            qrWrapperEl.style.display = 'block';
        } else {
            qrEl.removeAttribute('src');
            qrWrapperEl.style.display = 'none';
        }
    }
}

function showInlineError(message) {
    const errorDiv = document.getElementById('registrationError');
    if (!errorDiv) return;
    errorDiv.style.display = 'block';
    errorDiv.textContent = message;
}

function showRegistrationClosed(interestLink) {
    const form = document.getElementById('crmForm');
    const header = document.querySelector('.header');
    const success = document.getElementById('successMessage');
    const closed = document.getElementById('registrationClosed');
    const closedLink = document.getElementById('registrationClosedInterestLink');
    if (closedLink) closedLink.href = interestLink || DH_INTEREST_URL;
    if (form) form.style.display = 'none';
    if (header) header.style.display = 'none';
    if (success) success.style.display = 'none';
    if (closed) closed.style.display = 'block';
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function ensureStartNewRegistrationButton() {
    const success = document.getElementById('successMessage');
    if (!success || document.getElementById('startNewRegistrationBtn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'startNewRegistrationBtn';
    btn.className = 'btn-submit';
    btn.style.cssText = 'display:block; width:100%; margin-top:1rem; background:rgba(255,255,255,0.12); border:1px solid rgba(255,255,255,0.28); color:#ffffff; font-weight:700;';
    btn.textContent = 'Đăng ký người khác';
    btn.addEventListener('click', resetRegistrationAndReload);
    success.appendChild(btn);
}

async function startPaymentStatusPolling(uuid, initialStatus) {
    renderPaymentStatus(initialStatus);
    if (String(initialStatus || '').toUpperCase() === 'PAID') {
        rememberLastRegistration(uuid, 'PAID');
        showPaymentCompleteModal(uuid);
        return;
    }

    for (let attempt = 0; attempt < PAYMENT_STATUS_MAX_ATTEMPTS; attempt++) {
        await new Promise(r => setTimeout(r, PAYMENT_STATUS_POLL_DELAY_MS));
        try {
            const result = await pollRegistrationStatus(uuid, attempt);
            if (result.success) {
                const status = String(result.paymentStatus || result.state || '').toUpperCase();
                rememberLastRegistration(uuid, status || initialStatus || 'PENDING');
                renderPaymentStatus(result.paymentStatus || result.state);
                if (status === 'PAID') {
                    showPaymentCompleteModal(uuid);
                    return;
                }
            }
        } catch (err) {
            console.warn('[DHM11] Không kiểm tra được trạng thái thanh toán:', err.message);
        }
    }

    // Nếu người dùng thanh toán muộn hơn nhịp fast-poll ban đầu, tiếp tục kiểm tra chậm hơn
    while (document.getElementById('successMessage')?.style.display === 'block') {
        await new Promise(r => setTimeout(r, PAYMENT_STATUS_BACKGROUND_DELAY_MS));
        try {
            const result = await pollRegistrationStatus(uuid, 'background');
            if (result.success) {
                const status = String(result.paymentStatus || result.state || '').toUpperCase();
                rememberLastRegistration(uuid, status || 'PENDING');
                renderPaymentStatus(result.paymentStatus || result.state);
                if (status === 'PAID') {
                    showPaymentCompleteModal(uuid);
                    return;
                }
            }
        } catch (err) {
            console.warn('[DHM11] Không kiểm tra được trạng thái thanh toán nền:', err.message);
        }
    }
}

function showSuccess(uuid, paymentStatus, options) {
    const form = document.getElementById('crmForm');
    const header = document.querySelector('.header');
    const success = document.getElementById('successMessage');
    const shouldPersist = !options || options.persist !== false;
    if (shouldPersist) rememberLastRegistration(uuid, paymentStatus || 'PENDING');
    renderPaymentReference(uuid);
    renderPaymentStatus(paymentStatus);
    if (String(paymentStatus || '').toUpperCase() === 'PAID') showPaymentCompleteModal(uuid);
    if (form) form.style.display = 'none';
    if (header) header.style.display = 'none';
    if (success) {
        success.style.display = 'block';
        ensureStartNewRegistrationButton();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
    clearRegistrationUuid();
    startPaymentStatusPolling(uuid, paymentStatus);
}

function showRetryMessage(uuid) {
    const errorDiv = document.getElementById('registrationError');
    if (errorDiv) {
        errorDiv.style.display = 'block';
        errorDiv.innerHTML = `
            <p>Đăng ký của bạn đang được xử lý. Nếu chưa nhận được email xác nhận sau 5 phút,
            bạn vui lòng bấm <strong>Kiểm tra lại</strong> bên dưới hoặc liên hệ CultureCode Team kèm số điện thoại đã đăng ký để được hỗ trợ.</p>
            <button id="retryPollBtn" type="button" class="btn-retry">Kiểm tra lại</button>`;
        const retryBtn = document.getElementById('retryPollBtn');
        if (retryBtn) {
            retryBtn.addEventListener('click', () => {
                errorDiv.style.display = 'none';
                startPolling(uuid, 0);
            });
        }
    }
}

// ============================================================
// POLLING ORCHESTRATOR
// ============================================================
async function startPolling(uuid, startAttempt) {
    const btn = document.getElementById('submitBtn');
    const spinner = btn ? btn.querySelector('.loading-spinner') : null;
    const textEl = btn ? btn.querySelector('.btn-text') : null;

    for (let attempt = startAttempt; attempt < JSONP_MAX_ATTEMPTS; attempt++) {
        setSubmitState(btn, spinner, textEl,
            `Đang xác nhận đăng ký... (Lần ${attempt + 1}/${JSONP_MAX_ATTEMPTS})`, true);

        try {
            const result = await pollRegistrationStatus(uuid, attempt);

            // Condition 4: chỉ thành công khi state là REGISTERED (UUID tồn tại thực sự)
            // PENDING = trạng thái thanh toán của registration đã tồn tại
            if (result.success && (result.state === 'REGISTERED' || result.state === 'PENDING' || result.state === 'PAID')) {
                const resolvedUuid = result.registrationUuid || uuid;
                showSuccess(resolvedUuid, result.paymentStatus || result.state);
                return;
            }

            // NOT_FOUND: Sheets có thể đang trễ, thử tiếp
            if (result.error === 'NOT_FOUND') {
                console.info(`[DHM11] Lần ${attempt + 1}: NOT_FOUND - có thể Sheets đang trễ, thử tiếp.`);
            } else if (result.error === 'REGISTRATION_CLOSED' || result.state === 'REGISTRATION_CLOSED') {
                showRegistrationClosed(result.interestLink);
                return;
            } else if (result.error === 'AMBIGUOUS_PAYMENT_CODE') {
                setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
                showInlineError('Số điện thoại này đã được dùng cho nhiều lượt đăng ký. CultureCode Team sẽ liên hệ trực tiếp để kiểm tra và hỗ trợ bạn.');
                return;
            } else if (result.error === 'DUPLICATE_PAID' || result.error === 'DUPLICATE_PENDING') {
                setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
                showInlineError(result.message || 'Số điện thoại này đã được đăng ký DHM11. Vui lòng không đăng ký lại.');
                return;
            } else {
                console.warn('[DHM11] Phản hồi không nhận ra:', result.state, result.error);
            }
        } catch (err) {
            console.error(`[DHM11] Lần ${attempt + 1} lỗi:`, err.message);
        }

        // Chờ trước lần thử tiếp theo (trừ lần cuối)
        if (attempt < JSONP_MAX_ATTEMPTS - 1) {
            await new Promise(r => setTimeout(r, JSONP_POLL_DELAY_MS));
        }
    }

    // Thất bại sau toàn bộ lần thử - KHÔNG xóa UUID
    setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
    showRetryMessage(uuid);
}

// ============================================================
// FORM SUBMIT HANDLER
// ============================================================
if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('crmForm');
    if (!form) return;

    if (window.DHM11_REGISTRATION_CLOSED === true) {
        clearAllDhm11SessionState();
        clearLastRegistration();
        clearPaymentReference();
        clearRegistrationUuid();
        showRegistrationClosed(DH_INTEREST_URL);
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            showRegistrationClosed(DH_INTEREST_URL);
        });
        return;
    }

    const phoneInput = document.querySelector('input[name="phone"]');
    let _phoneDebounceTimer = null;
    let lastCheckedPhone = '';
    let phoneValidated = false;

    function showPhoneValidating() {
        let errorDiv = document.getElementById('phoneInputError');
        if (!errorDiv) {
            errorDiv = document.createElement('div');
            errorDiv.id = 'phoneInputError';
            errorDiv.className = 'field-error-message';
            errorDiv.style.cssText = 'color:#60a5fa; font-size:0.85rem; margin-top:6px;';
            if (phoneInput) phoneInput.parentNode.appendChild(errorDiv);
        }
        errorDiv.textContent = 'Đang kiểm tra số điện thoại...';
        errorDiv.style.color = '#60a5fa';
        errorDiv.style.display = 'block';
    }

    function hidePhoneError() {
        const errorDiv = document.getElementById('phoneInputError');
        if (errorDiv) {
            errorDiv.style.display = 'none';
        }
        const btn = document.getElementById('submitBtn');
        if (btn) btn.disabled = false;
        const quickBtn = document.getElementById('btnPrefillQuickSubmit');
        if (quickBtn) quickBtn.disabled = false;
    }

    function showPhoneError(msg) {
        let errorDiv = document.getElementById('phoneInputError');
        if (!errorDiv) {
            errorDiv = document.createElement('div');
            errorDiv.id = 'phoneInputError';
            errorDiv.className = 'field-error-message';
            errorDiv.style.cssText = 'color:#f87171; font-size:0.85rem; margin-top:6px;';
            if (phoneInput) phoneInput.parentNode.appendChild(errorDiv);
        }
        errorDiv.textContent = msg;
        errorDiv.style.color = '#f87171';
        errorDiv.style.display = 'block';

        const btn = document.getElementById('submitBtn');
        if (btn) btn.disabled = true;
        const quickBtn = document.getElementById('btnPrefillQuickSubmit');
        if (quickBtn) quickBtn.disabled = true;
    }

    async function validatePhoneRealtime() {
        if (window.DHM11_REGISTRATION_CLOSED === true) return;
        if (!phoneInput) return;
        const phoneVal = phoneInput.value.trim();
        const normalizedPhone = normalizePhone(phoneVal);

        if (!normalizedPhone || normalizedPhone.length < 9) {
            phoneValidated = false;
            hidePhoneError();
            return;
        }

        if (normalizedPhone === lastCheckedPhone) {
            return;
        }

        lastCheckedPhone = normalizedPhone;
        phoneValidated = false;

        const paymentCode = buildPaymentCodeFromPhone(normalizedPhone);
        if (!paymentCode) {
            showPhoneError('Số điện thoại không hợp lệ để tạo mã thanh toán.');
            return;
        }

        showPhoneValidating();

        try {
            const preflight = await pollRegistrationStatus(registrationUuid, 'preSubmit', paymentCode);
            if (preflight.error === 'AMBIGUOUS_PAYMENT_CODE') {
                showPhoneError('Số điện thoại này đã được dùng cho nhiều lượt đăng ký. CultureCode Team sẽ liên hệ trực tiếp để kiểm tra và hỗ trợ bạn.');
                return;
            }
            if (preflight.error === 'DUPLICATE_PAID' || preflight.error === 'DUPLICATE_PENDING') {
                showPhoneError(preflight.message || 'Số điện thoại này đã được đăng ký DHM11. Vui lòng không đăng ký lại.');
                return;
            }
            if (preflight.success && preflight.registrationUuid && preflight.registrationUuid !== registrationUuid) {
                showPhoneError('Số điện thoại này đã có đăng ký DHM11. Vui lòng không đăng ký lại.');
                return;
            }

            phoneValidated = true;
            hidePhoneError();
        } catch (err) {
            console.warn('[DHM11] Không check trùng SĐT realtime được:', err.message);
            phoneValidated = false;
            const errorDiv = document.getElementById('phoneInputError');
            if (errorDiv && errorDiv.textContent === 'Đang kiểm tra số điện thoại...') {
                errorDiv.style.display = 'none';
            }
            const btn = document.getElementById('submitBtn');
            if (btn) btn.disabled = false;
        }
    }

    if (phoneInput) {
        phoneInput.addEventListener('blur', validatePhoneRealtime);
        phoneInput.addEventListener('input', () => {
            phoneValidated = false;
            clearTimeout(_phoneDebounceTimer);
            _phoneDebounceTimer = setTimeout(validatePhoneRealtime, 800);
        });
    }

    const resumeParams = primeResumeStateFromUrl();
    const resumeUuid = (resumeParams && resumeParams.uuid) || sessionStorage.getItem(LAST_REGISTRATION_UUID_KEY) || '';
    const resumePaymentCode = (resumeParams && resumeParams.paymentCode) || getStoredPaymentCode();
    if (resumeUuid || resumePaymentCode) {
        const lastKnownStatus = sessionStorage.getItem(LAST_PAYMENT_STATUS_KEY) || 'PENDING';

        // INSTANT RESUME: Mở thẳng Step 2 (Xác nhận chuyển khoản & VietQR) ngay lập tức
        if (resumeParams && (resumeParams.paymentCode || resumeParams.uuid)) {
            showSuccess(resumeUuid, 'PENDING', { persist: true });
        }

        pollRegistrationStatus(resumeUuid, 'resume', resumePaymentCode).then((result) => {
            const resolvedUuid = result.registrationUuid || resumeUuid;
            const resolvedStatus = String(result.paymentStatus || result.state || lastKnownStatus || '').toUpperCase();
            if (result.success && (result.state === 'REGISTERED' || result.state === 'PENDING' || result.state === 'PAID')) {
                showSuccess(
                    resolvedUuid,
                    result.paymentStatus || result.state || lastKnownStatus,
                    { persist: resolvedStatus !== 'PAID' }
                );
                if (resolvedStatus === 'PAID') {
                    clearLastRegistration();
                    clearPaymentReference();
                }
                return;
            }
            if (String(lastKnownStatus).toUpperCase() === 'PAID') {
                showSuccess(resolvedUuid, 'PAID', { persist: false });
                clearLastRegistration();
                clearPaymentReference();
                return;
            }
            if (!resumeParams || (!resumeParams.paymentCode && !resumeParams.uuid)) {
                clearLastRegistration();
            }
        }).catch(() => {
            if (String(lastKnownStatus).toUpperCase() === 'PAID') {
                showSuccess(resumeUuid, 'PAID', { persist: false });
                clearLastRegistration();
                clearPaymentReference();
            }
        });
    } else {
        (function applyPrefillFromUrl() {
            const prefill = extractPrefillDataFromSearch(window.location.search);
            if (!prefill.hasAny) return;

            const nameEl = form.querySelector('input[name="fullName"]');
            const emailEl = form.querySelector('input[name="email"]');
            const companyEl = form.querySelector('input[name="company"]');
            const jobTitleEl = form.querySelector('input[name="jobTitle"]');

            if (nameEl && prefill.name && !nameEl.value) nameEl.value = prefill.name;
            if (emailEl && prefill.email && !emailEl.value) emailEl.value = prefill.email;
            if (phoneInput && prefill.phone && !phoneInput.value) phoneInput.value = prefill.phone;
            if (companyEl && prefill.company && !companyEl.value) companyEl.value = prefill.company;
            if (jobTitleEl && prefill.jobTitle && !jobTitleEl.value) jobTitleEl.value = prefill.jobTitle;

            try {
                if (window.history && typeof window.history.replaceState === 'function') {
                    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
                }
            } catch (_) {}

            if (prefill.isComplete) {
                const bannerEl = document.getElementById('prefillWelcomeBanner');
                const welcomeNameEl = document.getElementById('prefillWelcomeName');
                const quickBtnEl = document.getElementById('btnPrefillQuickSubmit');
                if (welcomeNameEl) welcomeNameEl.textContent = prefill.name;
                if (bannerEl) bannerEl.style.display = 'block';
                if (quickBtnEl) {
                    quickBtnEl.addEventListener('click', () => {
                        if (typeof form.requestSubmit === 'function') {
                            form.requestSubmit();
                        } else {
                            const submitBtnEl = document.getElementById('submitBtn');
                            if (submitBtnEl) submitBtnEl.click();
                        }
                    });
                }
            }

            if (prefill.phone && prefill.phone.length >= 9) {
                validatePhoneRealtime();
            }
        })();

        fetchRegistrationAvailability().then((result) => {
            if (result && result.registrationOpen === false) {
                showRegistrationClosed(result.interestLink);
            }
        }).catch((err) => {
            console.warn('[DHM11] Không kiểm tra được trạng thái mở đăng ký:', err.message);
        });
    }

    // Ghi UUID vào hidden field nếu có
    const uuidInput = document.getElementById('registrationUuid');
    if (uuidInput) uuidInput.value = registrationUuid;

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearTimeout(_phoneDebounceTimer);
        hidePhoneError();

        const btn = document.getElementById('submitBtn');
        const spinner = btn ? btn.querySelector('.loading-spinner') : null;
        const textEl = btn ? btn.querySelector('.btn-text') : null;

        setSubmitState(btn, spinner, textEl, 'Đang gửi đăng ký...', true);

        try {
            const availability = await fetchRegistrationAvailability();
            if (availability && availability.registrationOpen === false) {
                setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
                showRegistrationClosed(availability.interestLink);
                return;
            }
        } catch (err) {
            console.warn('[DHM11] Không kiểm tra được cap trước khi gửi, backend vẫn sẽ chặn nếu đã đủ:', err.message);
        }

        // --- Thu thập dữ liệu form ---
        const formData = new FormData(e.target);
        const data = Object.fromEntries(formData.entries());

        // Checkboxes purpose
        const purposeChoices = formData.getAll('purpose');
        let purposeList = [...purposeChoices];
        const idxPurp = purposeList.indexOf('Khác');
        if (idxPurp !== -1) purposeList[idxPurp] = `Khác: ${data.purposeOther || ''}`;
        data.purpose = purposeList.filter(p => p !== 'Khác').join(', ');
        delete data.purposeOther;

        // Checkboxes attendedPrograms
        const progChoices = formData.getAll('attendedPrograms');
        let progList = [...progChoices];
        const idxProg = progList.indexOf('Khác');
        if (idxProg !== -1) progList[idxProg] = `Khác: ${data.attendedProgramsOther || ''}`;
        data.attendedPrograms = progList.length > 0 ? progList.filter(p => p !== 'Khác').join(', ') : 'Chưa tham gia';
        delete data.attendedProgramsOther;

        // Radio sourceHearing
        if (data.sourceHearing === 'Khác') {
            data.sourceHearing = `Khác: ${data.sourceHearingOther || ''}`;
        }
        delete data.sourceHearingOther;

        // --- Chuẩn hóa Referrer Source & Partner ---
        const refSourceVal = data.referrerSource || 'Nguồn khác';
        if (refSourceVal === 'GEM Global' || refSourceVal === 'Smart Train') {
            data.referrerName = refSourceVal;
            data.referrerPhone = '';
        } else {
            data.referrerName = (data.referrerName || '').trim();
            data.referrerPhone = (data.referrerPhone || '').trim();
        }
        delete data.referrerSource;

        // Gắn UUID và metadata
        data.registrationUuid = registrationUuid;
        data.type = 'EVENT_LEAD_DHM11';
        data.source = 'Web_DHM11_HN_Official';
        data.event = 'REGISTER_SUBMIT';
        const paymentCode = rememberPaymentReference(data);
        if (!paymentCode) {
            setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
            showInlineError('Số điện thoại chưa đúng định dạng (cần đủ 9–10 chữ số). Bạn vui lòng kiểm tra lại nhé.');
            return;
        }
        data.paymentCode = paymentCode;
        data.transferContent = paymentCode;

        // Chặn trùng SĐT trước khi gửi POST no-cors để user không thấy success giả.
        if (!phoneValidated) {
            try {
                const preflight = await pollRegistrationStatus(registrationUuid, 'preSubmit', paymentCode);
                if (preflight.error === 'AMBIGUOUS_PAYMENT_CODE') {
                    setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
                    showPhoneError('Số điện thoại này đã được dùng cho nhiều lượt đăng ký. CultureCode Team sẽ liên hệ trực tiếp để kiểm tra và hỗ trợ bạn.');
                    return;
                }
                if (preflight.error === 'DUPLICATE_PAID' || preflight.error === 'DUPLICATE_PENDING') {
                    setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
                    showPhoneError(preflight.message || 'Số điện thoại này đã được đăng ký DHM11. Vui lòng không đăng ký lại.');
                    return;
                }
                if (preflight.success && preflight.registrationUuid && preflight.registrationUuid !== registrationUuid) {
                    setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
                    showPhoneError('Số điện thoại này đã có đăng ký DHM11. Vui lòng không đăng ký lại.');
                    return;
                }
            } catch (err) {
                setSubmitState(btn, spinner, textEl, 'Gửi đăng ký & Hoàn tất', false);
                showInlineError('Không kiểm tra được trạng thái trùng số điện thoại. Vui lòng thử lại sau ít phút.');
                return;
            }
        }

        // --- POST no-cors (gửi dữ liệu - không đọc response) ---
        try {
            await fetch(DHM11_WEBAPP_URL, {
                method: 'POST',
                mode: 'no-cors',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
        } catch (err) {
            console.warn('[DHM11] POST gặp lỗi mạng, tiến hành polling kiểm tra:', err.message);
        }

        // --- Analytics (tạm tắt khi chưa chốt chính sách) ---
        if (window.logAnalytics) {
            window.logAnalytics('REGISTER_SUBMIT', data.fullName, { registrationUuid }).catch(() => {});
        }

        // --- Polling để xác nhận nghiệp vụ ---
        await startPolling(registrationUuid, 0);
    });

    // --- COLLAPSIBLE REFERRER SECTION LOGIC ---
    const refGem = document.getElementById('refPartnerGem');
    const refSmart = document.getElementById('refPartnerSmart');
    const refOther = document.getElementById('refPartnerOther');
    const refSection = document.getElementById('referrerDetailsSection');
    const refNameInput = document.getElementById('referrerName');
    const refPhoneInput = document.getElementById('referrerPhone');

    function updateReferrerUiState() {
        if (!refSection) return;
        if (refOther && refOther.checked) {
            refSection.classList.add('visible');
            if (refNameInput) refNameInput.required = false;
        } else {
            refSection.classList.remove('visible');
            if (refNameInput) {
                refNameInput.required = false;
                refNameInput.value = "";
            }
            if (refPhoneInput) {
                refPhoneInput.value = "";
            }
        }
    }

    [refGem, refSmart, refOther].forEach(el => {
        if (el) el.addEventListener('change', updateReferrerUiState);
    });

    updateReferrerUiState();

    // --- ACCORDION FOR ADDITIONAL INFO ---
    const trigger = document.getElementById('additionalInfoTrigger');
    const section = document.getElementById('additionalInfoSection');
    if (trigger && section) {
        trigger.addEventListener('click', () => {
            const isVisible = section.classList.toggle('visible');
            const arrow = trigger.querySelector('.arrow');
            if (arrow) {
                arrow.style.transform = isVisible ? 'rotate(180deg)' : 'rotate(0deg)';
            }
        });
    }
});

if (typeof window !== 'undefined') {
    window.__dhm11PrefillHelpers = { decodeInvitePayload, extractPrefillDataFromSearch };
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { decodeInvitePayload, extractPrefillDataFromSearch, normalizePhone };
}
