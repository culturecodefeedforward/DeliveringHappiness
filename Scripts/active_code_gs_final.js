/**
 * DHM8 Email Automation - HARDENED VERSION (Gate 1 Rev 3.1 - ABCDE)
 * File: Scripts/active_code_gs_final.js
 * Copy toàn bộ nội dung này vào Apps Script Editor trước khi deploy.
 *
 * Script Properties bắt buộc:
 *   ENVIRONMENT           : "STAGING" hoặc "PRODUCTION"
 *   SPREADSHEET_ID        : ID của Google Sheet
 *   STAGING_ALLOWED_IDS   : danh sách ID staging, phân cách dấu phẩy
 *   PRODUCTION_ALLOWED_IDS: ID production duy nhất
 *   SEPAY_WEBHOOK_TOKEN   : token xác thực webhook SePay
 *                           Contract ưu tiên: Authorization header/token field.
 *                           Trong Apps Script Web App, header thực có thể được bridge
 *                           qua `Authorization`, `authorization`, `token` ở query/body.
 *   SEPAY_QUERY_TOKEN     : token truy vấn SePay API (chưa dùng trong Gate 1)
 *   OFFICIAL_ACCOUNT_NUMBER: số tài khoản nhận chính thức, dùng validate webhook
 *   TEST_MODE             : "true" khi staging
 *   RECIPIENT_ALLOWLIST   : email test, phân cách dấu phẩy (TEST_MODE)
 *   MOCK_QUOTA            : số giả lập quota (TEST_MODE, bỏ trống = dùng thật)
 *   KILL_SWITCH_REGISTRATION: "true" để tắt nhận đăng ký
 *   KILL_SWITCH_EMAIL     : "true" để tắt gửi email
 *   KILL_SWITCH_PAYMENT   : "true" để chuyển webhook vào DHM8_Inbox (chỉ nhánh SePay)
 *
 * Changelog Rev 3:
 *   - Fix Bug #1: stale leaseOwner trong processEmailQueue() → truyền leaseOwner mới claim vào item
 *   - Fix Bug #2: validate OFFICIAL_ACCOUNT_NUMBER; thay raw indexOf bằng normalized token matching
 *   - Fix Bug #3: duplicate registration backfill outbox nếu jobs bị thiếu
 *   - Fix Bug #4: align payment states với approved plan; bỏ state WRONG_ACCOUNT
 *   - Fix Bug #5: durable inbox duplicate cập nhật Raw Payload mới nhất
 *   - Fix Bug #6: thêm reprocessDurableInbox() và cleanupProcessedInbox()
 *   - Clarify: webhook token contract hỗ trợ Authorization bridge + token field
 */

// ─── CONSTANTS ───────────────────────────────────────────────
var BTC_EMAILS = ['chauhm71@gmail.com', 'vuhoang2708@gmail.com', 'hoanhn.edu.vn@gmail.com'];
var DHM8_PRICE = 250000;
var DHM8_REGISTRATION_CAP = 32;
var DHM9_REGISTRATION_CAP = 40;
var DHM10_REGISTRATION_CAP = 35;
var DHM11_REGISTRATION_CAP = 35;
var DHM11_FORCE_CLOSED = false;
var DEFAULT_INTEREST_URL = 'https://delivering-happiness.vercel.app/interest.html';
var DEFAULT_DH9_INTEREST_URL = 'https://delivering-happiness.vercel.app/interest_dh9.html';
var DEFAULT_DH10_INTEREST_URL = 'https://delivering-happiness.vercel.app/interest_dh10.html';
var DEFAULT_DH11_INTEREST_URL = 'https://delivering-happiness.vercel.app/next_dhm.html';
var CALLBACK_REGEX = /^dh(?:m8|9|10|11)Jsonp_[A-Za-z0-9]{16,40}$/;
var PROGRAM_INTEREST_CALLBACK_REGEX = /^programInterestJsonp_[A-Za-z0-9]{16,40}$/;
var NEXT_DHM_INTEREST_CALLBACK_REGEX = /^nextDhmInterestJsonp_[A-Za-z0-9]{16,40}$/;
var PROGRAM_INTEREST_SHEET_NAME = 'Program Interest';
var PROGRAM_INTEREST_EVENT_ID = 'PROGRAM_INTEREST_V1';
var PROGRAM_INTEREST_HEADERS = [
  'Timestamp', 'Interest UUID', 'Họ và tên', 'Email', 'Số điện thoại',
  'Công ty', 'Vai trò', 'Khu vực mong muốn', 'Chương trình quan tâm',
  'DHM8', 'DHM9', 'NVC', 'AI', 'DHM kỳ vọng', 'DHM khóa mong muốn',
  'NVC tình huống', 'NVC mối quan hệ', 'NVC kỳ vọng',
  'AI mức độ kinh nghiệm', 'AI nhu cầu ứng dụng', 'AI hình thức mong muốn',
  'Ghi chú', 'Đồng ý liên hệ', 'Source', 'Event ID'
];
var DEFAULT_ENVIRONMENT = 'PRODUCTION';
var DEFAULT_OFFICIAL_ACCOUNT_NUMBER = '8815369431';
var LEGACY_SEPAY_WEBHOOK_TOKEN = 'DHM8_SECURE_2026';
var MAIL_TRIGGER_FUNCTION = 'processEmailQueue';
var MAIL_TRIGGER_EVERY_MINUTES = 5;
var PAYMENT_BTC_EMAIL_TYPE = 'BTC_PAID';
var RUNTIME_BUILD_LABEL = 'DHM8_PREVIEW_EMAIL_DEBUG_20260618B';
var DEFAULT_PAYMENT_SUBACCOUNT = '96247CULTURECODE';
var DEFAULT_PAYMENT_BANK = 'BIDV';
var DEFAULT_PAYMENT_HOLDER = 'HA NGOC HOAN';
var DEFAULT_PAYMENT_HOLDER_DISPLAY = 'Hà Ngọc Hoàn';
var DEFAULT_PUBLIC_REGISTER_URL = 'https://delivering-happiness.vercel.app/register.html';
var DEFAULT_DH9_PUBLIC_REGISTER_URL = 'https://delivering-happiness.vercel.app/register_dh9_hanoi.html';
var DEFAULT_DH10_PUBLIC_REGISTER_URL = 'https://delivering-happiness.vercel.app/register_dhm10.html';
var DEFAULT_DH11_PUBLIC_REGISTER_URL = 'https://delivering-happiness.vercel.app/register_dhm11.html';
var DEFAULT_DHL_PUBLIC_REGISTER_URL = 'https://delivering-happiness.vercel.app/leadership_rsvp.html';
var DEFAULT_DHM8_ZALO_GROUP_URL = 'https://zalo.me/g/hpf7qu45j6qkft6hpghx';
var DEFAULT_DH9_ZALO_GROUP_URL = 'https://zalo.me/g/3wrsaoygrfcjubr0ie44';
var DEFAULT_DH10_ZALO_GROUP_URL = 'https://zalo.me/g/ukkgeekvhfxkzfdq7v0y';
var DEFAULT_DH11_ZALO_GROUP_URL = 'https://zalo.me/g/bpciwxdkqccp8krkof4g';
var DEFAULT_DHL_ZALO_GROUP_URL = 'https://zalo.me/g/awqtf1ayfblnrwi1y4bq';
var DHL_REGISTRATION_CAP = 25;

function getLaneKey_(value) {
  var normalized = String(value || '').toLowerCase();
  if (normalized === 'next_dhm' || normalized === 'nextdhm') return 'next_dhm';
  if (normalized === 'dh11' || normalized === 'dhm11') return 'dh11';
  if (normalized === 'dh10' || normalized === 'dhm10') return 'dh10';
  if (normalized === 'dh9' || normalized === 'dhm9') return 'dh9';
  if (normalized === 'dhl' || normalized === 'leadership') return 'dhl';
  return 'dh8';
}

function isDhlToken_(value) {
  var normalized = normalizePaymentCodeToken(value || '');
  return normalized.indexOf('DHL') === 0;
}

function containsDhlToken_(value) {
  var raw = String(value || '').toUpperCase();
  var tokens = raw.split(/[^A-Z0-9]+/)
    .map(function(token) { return normalizePaymentCodeToken(token); })
    .filter(function(token) { return token !== ''; });
  var stripped = normalizePaymentCodeToken(raw);
  if (stripped && tokens.indexOf(stripped) === -1) {
    tokens.push(stripped);
  }
  return tokens.some(function(token) { return isDhlToken_(token); });
}

function isDhm9Token_(value) {
  var normalized = normalizePaymentCodeToken(value || '');
  return normalized.indexOf('DH9') === 0 || normalized.indexOf('DHM9') === 0;
}

function containsDhm9Token_(value) {
  var raw = String(value || '').toUpperCase();
  var tokens = raw.split(/[^A-Z0-9]+/)
    .map(function(token) { return normalizePaymentCodeToken(token); })
    .filter(function(token) { return token !== ''; });
  var stripped = normalizePaymentCodeToken(raw);
  if (stripped && tokens.indexOf(stripped) === -1) {
    tokens.push(stripped);
  }
  return tokens.some(function(token) { return isDhm9Token_(token); });
}

function isDhm10Token_(value) {
  var normalized = normalizePaymentCodeToken(value || '');
  return normalized.indexOf('DH10') === 0 || normalized.indexOf('DHM10') === 0;
}

function containsDhm10Token_(value) {
  var raw = String(value || '').toUpperCase();
  var tokens = raw.split(/[^A-Z0-9]+/)
    .map(function(token) { return normalizePaymentCodeToken(token); })
    .filter(function(token) { return token !== ''; });
  var stripped = normalizePaymentCodeToken(raw);
  if (stripped && tokens.indexOf(stripped) === -1) {
    tokens.push(stripped);
  }
  return tokens.some(function(token) { return isDhm10Token_(token); });
}

function isDhm11Token_(value) {
  var normalized = normalizePaymentCodeToken(value || '');
  return normalized.indexOf('DH11') === 0 || normalized.indexOf('DHM11') === 0;
}

function containsDhm11Token_(value) {
  var raw = String(value || '').toUpperCase();
  var tokens = raw.split(/[^A-Z0-9]+/)
    .map(function(token) { return normalizePaymentCodeToken(token); })
    .filter(function(token) { return token !== ''; });
  var stripped = normalizePaymentCodeToken(raw);
  if (stripped && tokens.indexOf(stripped) === -1) {
    tokens.push(stripped);
  }
  return tokens.some(function(token) { return isDhm11Token_(token); });
}

function detectLaneKeyFromPaymentCode_(paymentCode) {
  if (isDhm11Token_(paymentCode)) return 'dh11';
  if (isDhm10Token_(paymentCode)) return 'dh10';
  if (isDhlToken_(paymentCode)) return 'dhl';
  if (isDhm9Token_(paymentCode)) return 'dh9';
  return 'dh8';
}

function detectLaneKeyFromPayload_(data) {
  var laneCandidate = String((data && (data.lane || data.registrationLane || data.eventLane)) || '').toLowerCase();
  if (laneCandidate === 'next_dhm' || laneCandidate === 'nextdhm') return 'next_dhm';
  var eventId = String((data && data.event_id) || '').toUpperCase();
  var type = String((data && data.type) || '').toUpperCase();
  var source = String((data && data.source) || '').toUpperCase();
  if (eventId.indexOf('NEXT_DHM') !== -1 || type.indexOf('NEXT_DHM') !== -1 || source.indexOf('NEXT_DHM') !== -1) {
    return 'next_dhm';
  }
  if (laneCandidate === 'dh11' || laneCandidate === 'dhm11') return 'dh11';
  if (laneCandidate === 'dh10' || laneCandidate === 'dhm10') return 'dh10';
  if (laneCandidate === 'dh9' || laneCandidate === 'dhm9') return 'dh9';
  if (laneCandidate === 'dhl' || laneCandidate === 'leadership') return 'dhl';
  var eventId = String((data && data.event_id) || '').toUpperCase();
  var type = String((data && data.type) || '').toUpperCase();
  var source = String((data && data.source) || '').toUpperCase();
  var content = data ? [
    data.transferContent,
    data.transactionContent,
    data.content,
    data.description,
    data.paymentCode,
    data.code
  ].join(' ').toUpperCase() : '';
  if (eventId.indexOf('DH11') !== -1 || eventId.indexOf('DHM11') !== -1 ||
      type.indexOf('DH11') !== -1 || type.indexOf('DHM11') !== -1 ||
      source.indexOf('DH11') !== -1 || source.indexOf('DHM11') !== -1 ||
      containsDhm11Token_(content)) {
    return 'dh11';
  }
  if (eventId.indexOf('DH10') !== -1 || eventId.indexOf('DHM10') !== -1 ||
      type.indexOf('DH10') !== -1 || type.indexOf('DHM10') !== -1 ||
      source.indexOf('DH10') !== -1 || source.indexOf('DHM10') !== -1 ||
      containsDhm10Token_(content)) {
    return 'dh10';
  }
  if (eventId.indexOf('DHL') !== -1 || eventId.indexOf('LEADERSHIP') !== -1 ||
      type.indexOf('DHL') !== -1 || type.indexOf('LEADERSHIP') !== -1 ||
      source.indexOf('DHL') !== -1 || source.indexOf('LEADERSHIP') !== -1 ||
      containsDhlToken_(content)) {
    return 'dhl';
  }
  if (eventId.indexOf('DH9') !== -1 || eventId.indexOf('DHM9') !== -1 ||
      type.indexOf('DH9') !== -1 || type.indexOf('DHM9') !== -1 ||
      source.indexOf('DH9') !== -1 || source.indexOf('DHM9') !== -1 ||
      containsDhm9Token_(content)) {
    return 'dh9';
  }
  return 'dh8';
}

function getLaneConfig_(laneKey) {
  var props = getScriptProperties_();
  var resolvedLane = getLaneKey_(laneKey);
  if (resolvedLane === 'next_dhm') {
    return {
      laneKey: 'next_dhm',
      paymentPrefix: 'NEXTDHM',
      paymentPrefixes: ['NEXTDHM'],
      registrationCap: 0,
      dataSheetName: 'Next_DHM_Interest',
      paymentsSheetName: '',
      outboxSheetName: '',
      inboxSheetName: '',
      interestSheetName: 'Next DHM Interest',
      interestUrl: (props.getProperty('NEXT_DHM_INTEREST_URL') || 'https://culturecode-feedforward.vercel.app/next_dhm.html').trim(),
      publicRegisterUrl: '',
      titleShort: 'Next DHM',
      classLabel: 'Delivering Happiness Masterclass (Next DHM)',
      cityLabel: 'Hà Nội & Các khóa tiếp theo',
      zaloGroupUrl: '',
      defaultEventId: 'NEXT_DHM_INTEREST',
      defaultInterestEventId: 'NEXT_DHM_INTEREST',
      defaultLeadType: 'EVENT_LEAD_NEXT_DHM',
      defaultLeadSource: 'Web_Next_DHM_Official',
      defaultInterestType: 'NEXT_DHM_INTEREST',
      defaultInterestSource: 'Web_Next_DHM_Interest'
    };
  }

  if (resolvedLane === 'dh11') {
    var dh11CapRaw = parseInt(props.getProperty('DH11_REGISTRATION_CAP'), 10);
    var dh11ForceClosedProp = String(props.getProperty('DH11_REGISTRATION_CLOSED') || '').trim().toLowerCase();
    var dh11ForceClosed = dh11ForceClosedProp === 'true' ? true : DHM11_FORCE_CLOSED;
    return {
      laneKey: 'dh11',
      paymentPrefix: 'DHM11',
      paymentPrefixes: ['DHM11', 'DH11'],
      registrationCap: isNaN(dh11CapRaw) ? DHM11_REGISTRATION_CAP : dh11CapRaw,
      forceClosed: dh11ForceClosed,
      dataSheetName: 'DHM11_Data',
      paymentsSheetName: 'DHM11_Payments',
      outboxSheetName: 'DHM11_Email_Outbox',
      inboxSheetName: 'DHM11_Inbox',
      interestSheetName: 'DHM11 interest',
      interestUrl: (props.getProperty('DH11_INTEREST_URL') || DEFAULT_DH11_INTEREST_URL).trim(),
      publicRegisterUrl: (props.getProperty('DH11_PUBLIC_REGISTER_URL') || DEFAULT_DH11_PUBLIC_REGISTER_URL).trim(),
      titleShort: 'DHM11',
      classLabel: 'Delivering Happiness Masterclass 11 (DHM11)',
      cityLabel: 'Hà Nội',
      scheduleLabel: 'Chủ Nhật, 17/01/2027 (08:00 – 17:00, đón tiếp từ 07:30)',
      onlineSessionLabel: 'Phiên Online khởi động Chặng 1: Dự kiến Thứ Năm, 14/01/2027 (khung giờ cụ thể sẽ xác nhận qua email)',
      venueLabel: 'Cơ sở Apollo English, Số 181 - 183 - 185 Phố Huế, Phường Hai Bà Trưng, TP. Hà Nội (địa chỉ cũ: Phường Phố Huế, Quận Hai Bà Trưng, Hà Nội)',
      zaloGroupUrl: (props.getProperty('DH11_ZALO_GROUP_URL') || DEFAULT_DH11_ZALO_GROUP_URL).trim(),
      defaultEventId: 'DHM11_REG_2027_OFFLINE_HN',
      defaultInterestEventId: 'DHM11_INTEREST',
      defaultLeadType: 'EVENT_LEAD_DHM11',
      defaultLeadSource: 'Web_DHM11_Official',
      defaultInterestType: 'DHM11_INTEREST',
      defaultInterestSource: 'Web_DHM11_Interest'
    };
  }

  if (resolvedLane === 'dh10') {
    return {
      laneKey: 'dh10',
      paymentPrefix: 'DHM10',
      paymentPrefixes: ['DHM10', 'DH10'],
      registrationCap: parseInt(props.getProperty('DH10_REGISTRATION_CAP'), 10) || DHM10_REGISTRATION_CAP,
      dataSheetName: 'DHM10_Data',
      paymentsSheetName: 'DHM10_Payments',
      outboxSheetName: 'DHM10_Email_Outbox',
      inboxSheetName: 'DHM10_Inbox',
      interestSheetName: 'DHM10 interest',
      interestUrl: (props.getProperty('DH10_INTEREST_URL') || DEFAULT_DH10_INTEREST_URL).trim(),
      publicRegisterUrl: (props.getProperty('DH10_PUBLIC_REGISTER_URL') || DEFAULT_DH10_PUBLIC_REGISTER_URL).trim(),
      titleShort: 'DHM10',
      classLabel: 'Delivering Happiness Masterclass 10 (DHM10)',
      cityLabel: 'TP.HCM (Offline)',
      zaloGroupUrl: (props.getProperty('DH10_ZALO_GROUP_URL') || DEFAULT_DH10_ZALO_GROUP_URL).trim(),
      defaultEventId: 'DHM10_REG_2026_OFFLINE_HCM',
      defaultInterestEventId: 'DHM10_INTEREST',
      defaultLeadType: 'EVENT_LEAD_DHM10',
      defaultLeadSource: 'Web_DHM10_Official',
      defaultInterestType: 'DHM10_INTEREST',
      defaultInterestSource: 'Web_DHM10_Interest'
    };
  }

  if (resolvedLane === 'dh9') {
    return {
      laneKey: 'dh9',
      paymentPrefix: 'DHM9',
      paymentPrefixes: ['DHM9', 'DH9'],
      registrationCap: parseInt(props.getProperty('DH9_REGISTRATION_CAP'), 10) || DHM9_REGISTRATION_CAP,
      dataSheetName: 'DHM9_Data',
      paymentsSheetName: 'DHM9_Payments',
      outboxSheetName: 'DHM9_Email_Outbox',
      inboxSheetName: 'DHM9_Inbox',
      interestSheetName: 'DHM9 interest',
      interestUrl: (props.getProperty('DH9_INTEREST_URL') || DEFAULT_DH9_INTEREST_URL).trim(),
      publicRegisterUrl: (props.getProperty('DH9_PUBLIC_REGISTER_URL') || DEFAULT_DH9_PUBLIC_REGISTER_URL).trim(),
      titleShort: 'DHM9',
      classLabel: 'Delivering Happiness Masterclass 9 (DHM9)',
      cityLabel: 'Hà Nội',
      zaloGroupUrl: (props.getProperty('DH9_ZALO_GROUP_URL') || DEFAULT_DH9_ZALO_GROUP_URL).trim(),
      defaultEventId: 'DHM9_REG_220826_HN',
      defaultInterestEventId: 'DHM9_INTEREST_220826_HN',
      defaultLeadType: 'EVENT_LEAD_DHM9',
      defaultLeadSource: 'Web_DHM9_Hanoi_Official',
      defaultInterestType: 'DHM9_INTEREST',
      defaultInterestSource: 'Web_DHM9_Interest'
    };
  }

  if (resolvedLane === 'dhl') {
    return {
      laneKey: 'dhl',
      paymentPrefix: 'DHL',
      paymentPrefixes: ['DHL'],
      registrationCap: parseInt(props.getProperty('DHL_REGISTRATION_CAP'), 10) || DHL_REGISTRATION_CAP,
      dataSheetName: 'DHL_Data',
      paymentsSheetName: 'DHL_Payments',
      outboxSheetName: 'DHL_Email_Outbox',
      inboxSheetName: 'DHL_Inbox',
      interestSheetName: 'DHL_Interest',
      interestUrl: '',
      publicRegisterUrl: (props.getProperty('DHL_PUBLIC_REGISTER_URL') || DEFAULT_DHL_PUBLIC_REGISTER_URL).trim(),
      titleShort: 'Leadership Workshop',
      classLabel: 'Team Happiness Starts With Your Leadership',
      cityLabel: 'TP.HCM',
      zaloGroupUrl: (props.getProperty('DHL_ZALO_GROUP_URL') || DEFAULT_DHL_ZALO_GROUP_URL).trim(),
      defaultEventId: 'LEADERSHIP_200926_HCM',
      defaultInterestEventId: 'DHL_INTEREST',
      defaultLeadType: 'EVENT_LEAD_LEADERSHIP',
      defaultLeadSource: 'Web_Leadership_RSVP',
      defaultInterestType: 'DHL_INTEREST',
      defaultInterestSource: 'Web_Leadership_Interest'
    };
  }

  return {
    laneKey: 'dh8',
    paymentPrefix: 'DH8',
    registrationCap: DHM8_REGISTRATION_CAP,
    dataSheetName: 'DHM8_Data',
    paymentsSheetName: 'DHM8_Payments',
    outboxSheetName: 'DHM8_Email_Outbox',
    inboxSheetName: 'DHM8_Inbox',
    interestSheetName: 'DH interest',
    interestUrl: (props.getProperty('INTEREST_URL') || DEFAULT_INTEREST_URL).trim(),
    publicRegisterUrl: (props.getProperty('PUBLIC_REGISTER_URL') || DEFAULT_PUBLIC_REGISTER_URL).trim(),
    titleShort: 'DHM8',
    classLabel: 'Delivering Happiness Masterclass 8 (DHM8)',
    cityLabel: 'HCM',
    zaloGroupUrl: (props.getProperty('DHM8_ZALO_GROUP_URL') || DEFAULT_DHM8_ZALO_GROUP_URL).trim(),
    defaultEventId: 'DHM8_REG_180726',
    defaultInterestEventId: 'DH_INTEREST',
    defaultLeadType: 'EVENT_LEAD_DHM8',
    defaultLeadSource: 'Web_DHM8_Official',
    defaultInterestType: 'DH_INTEREST',
    defaultInterestSource: 'Web_DH_Interest'
  };
}

function getScriptProperties_() {
  var props = PropertiesService.getScriptProperties();
  var updates = {};
  var env = props.getProperty('ENVIRONMENT');
  var activeSpreadsheet = null;

  try {
    activeSpreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  } catch (e) {
    activeSpreadsheet = null;
  }

  if (!env) {
    updates.ENVIRONMENT = DEFAULT_ENVIRONMENT;
    env = DEFAULT_ENVIRONMENT;
  }

  if (!props.getProperty('SPREADSHEET_ID') && activeSpreadsheet) {
    updates.SPREADSHEET_ID = activeSpreadsheet.getId();
  }

  var sheetId = props.getProperty('SPREADSHEET_ID') || updates.SPREADSHEET_ID || '';
  var allowKey = env === 'STAGING' ? 'STAGING_ALLOWED_IDS' : 'PRODUCTION_ALLOWED_IDS';
  if (!props.getProperty(allowKey) && sheetId) {
    updates[allowKey] = sheetId;
  }

  if (!props.getProperty('OFFICIAL_ACCOUNT_NUMBER')) {
    updates.OFFICIAL_ACCOUNT_NUMBER = DEFAULT_OFFICIAL_ACCOUNT_NUMBER;
  }
  if (env === 'PRODUCTION' && props.getProperty('OFFICIAL_ACCOUNT_NUMBER') !== DEFAULT_OFFICIAL_ACCOUNT_NUMBER) {
    updates.OFFICIAL_ACCOUNT_NUMBER = DEFAULT_OFFICIAL_ACCOUNT_NUMBER;
  }

  if (!props.getProperty('SEPAY_WEBHOOK_TOKEN')) {
    updates.SEPAY_WEBHOOK_TOKEN = LEGACY_SEPAY_WEBHOOK_TOKEN;
  }

  if (Object.keys(updates).length > 0) {
    props.setProperties(updates, false);
  }

  return props;
}

function getProcessEmailQueueTriggerInfo_() {
  try {
    var triggers = ScriptApp.getProjectTriggers();
    var count = 0;
    for (var i = 0; i < triggers.length; i++) {
      if (triggers[i].getHandlerFunction() === MAIL_TRIGGER_FUNCTION) {
        count++;
      }
    }
    return { present: count > 0, count: count, error: '' };
  } catch (err) {
    return { present: false, count: 0, error: err.message || String(err) };
  }
}

function ensureProcessEmailQueueTrigger_(ss) {
  var triggerInfo = getProcessEmailQueueTriggerInfo_();
  if (triggerInfo.present) return triggerInfo;

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    triggerInfo = getProcessEmailQueueTriggerInfo_();
    if (!triggerInfo.present) {
      ScriptApp.newTrigger(MAIL_TRIGGER_FUNCTION)
        .timeBased()
        .everyMinutes(MAIL_TRIGGER_EVERY_MINUTES)
        .create();
      if (ss) {
        writeSystemLog(ss, 'INFO',
          'Auto-created mail trigger',
          MAIL_TRIGGER_FUNCTION + ' every ' + MAIL_TRIGGER_EVERY_MINUTES + ' minutes');
      }
    }
  } finally {
    lock.releaseLock();
  }

  return getProcessEmailQueueTriggerInfo_();
}

// ─── FAIL-CLOSED SPREADSHEET ─────────────────────────────────
function getSpreadsheet() {
  var props = getScriptProperties_();
  var env = props.getProperty('ENVIRONMENT');
  var sheetId = props.getProperty('SPREADSHEET_ID');

  if (!env || (env !== 'STAGING' && env !== 'PRODUCTION')) {
    throw new Error('CRITICAL_ERROR: ENVIRONMENT missing or invalid. Halted.');
  }
  if (!sheetId || sheetId.trim() === '') {
    throw new Error('CRITICAL_ERROR: SPREADSHEET_ID missing. Halted.');
  }

  var allowedKey = env === 'STAGING' ? 'STAGING_ALLOWED_IDS' : 'PRODUCTION_ALLOWED_IDS';
  var allowedStr = props.getProperty(allowedKey);
  if (!allowedStr) {
    throw new Error('CRITICAL_ERROR: Allowlist for ' + env + ' not configured. Halted.');
  }
  var allowedIds = allowedStr.split(',').map(function(id) { return id.trim(); });
  if (allowedIds.indexOf(sheetId) === -1) {
    throw new Error('SECURITY_VIOLATION: Spreadsheet ID not in allowlist for ' + env + '. Access Denied.');
  }

  try {
    return SpreadsheetApp.openById(sheetId);
  } catch (e) {
    throw new Error('CRITICAL_ERROR: Cannot open spreadsheet ' + sheetId + ': ' + e.message);
  }
}

// ─── QUOTA GUARD ─────────────────────────────────────────────
function getRemainingQuota() {
  var mock = getScriptProperties_().getProperty('MOCK_QUOTA');
  if (mock !== null && mock !== '') return parseInt(mock, 10);
  return MailApp.getRemainingDailyQuota();
}

// ─── PHONE NORMALIZER ────────────────────────────────────────
function normalizePhone(phone) {
  if (!phone) return '';
  var digits = phone.toString().replace(/\D/g, '');
  if (digits.indexOf('0084') === 0 && digits.length > 6) digits = '0' + digits.slice(4);
  else if (digits.indexOf('84') === 0 && digits.length > 6) digits = '0' + digits.slice(2);

  if (digits.length === 9 && digits.indexOf('0') !== 0) {
    digits = '0' + digits;
  }
  return digits;
}

function buildPaymentCodeFromPhone(phone, laneKey) {
  var normalizedPhone = normalizePhone(phone);
  var codeDigits = normalizedPhone.replace(/^0/, '');
  if (!/^\d{3,}$/.test(codeDigits)) return '';
  return getLaneConfig_(laneKey).paymentPrefix + codeDigits.slice(-9);
}

function getPaymentPrefixesForLane_(config) {
  var prefixes = (config && config.paymentPrefixes) || (config && config.paymentPrefix ? [config.paymentPrefix] : []);
  return prefixes.filter(function(prefix, index) {
    return prefix && prefixes.indexOf(prefix) === index;
  });
}

function buildLegacyPaymentCodeFromUuid(uuid) {
  var compact = (uuid || '').toString().replace(/-/g, '').toUpperCase();
  if (!compact) return '';
  return 'DH' + compact.slice(0, 12);
}

function normalizePaymentCodeToken(code) {
  return (code || '').toString().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isActiveRegistrationStatus_(status) {
  var normalized = String(status || '').toUpperCase();
  return normalized === 'PENDING' || normalized === 'PAID';
}

function getPaymentCodeInfo_(phone, uuid, laneKey) {
  var config = getLaneConfig_(laneKey);
  var paymentCode = buildPaymentCodeFromPhone(phone, config.laneKey);
  var legacyPaymentCode = buildLegacyPaymentCodeFromUuid(uuid);
  var normalizedPhone = normalizePhone(phone);
  var codeDigits = normalizedPhone.replace(/^0/, '');
  var variants = [];
  var prefixVariants = [paymentCode];
  getPaymentPrefixesForLane_(config).forEach(function(prefix) {
    if (normalizedPhone) {
      prefixVariants.push(prefix + '-' + normalizedPhone);
      prefixVariants.push(prefix + normalizedPhone);
    }
    if (/^\d{3,}$/.test(codeDigits)) {
      prefixVariants.push(prefix + codeDigits.slice(-9));
    }
  });
  prefixVariants.concat([
    legacyPaymentCode
  ]).forEach(function(code) {
    var normalizedCode = normalizePaymentCodeToken(code);
    if (normalizedCode && variants.indexOf(normalizedCode) === -1) {
      variants.push(normalizedCode);
    }
  });
  return {
    paymentCode: paymentCode || legacyPaymentCode,
    legacyPaymentCode: legacyPaymentCode,
    variants: variants
  };
}

function buildQueryString_(params) {
  return Object.keys(params).filter(function(key) {
    return params[key] !== null && params[key] !== undefined && params[key] !== '';
  }).map(function(key) {
    return encodeURIComponent(key) + '=' + encodeURIComponent(params[key]);
  }).join('&');
}

function formatVndAmount_(amount) {
  return String(parseInt(amount, 10) || 0).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function getPaymentConfig_(laneKey) {
  var props = getScriptProperties_();
  var lane = getLaneConfig_(laneKey);
  var officialAccount = (props.getProperty('OFFICIAL_ACCOUNT_NUMBER') || DEFAULT_OFFICIAL_ACCOUNT_NUMBER).replace(/\s/g, '');
  var subAccount = (props.getProperty('PAYMENT_SUBACCOUNT') || DEFAULT_PAYMENT_SUBACCOUNT).trim();
  var bank = (props.getProperty('PAYMENT_BANK') || DEFAULT_PAYMENT_BANK).trim();
  var holder = (props.getProperty('PAYMENT_ACCOUNT_HOLDER') || DEFAULT_PAYMENT_HOLDER).trim();
  var holderDisplay = (props.getProperty('PAYMENT_ACCOUNT_HOLDER_DISPLAY') || DEFAULT_PAYMENT_HOLDER_DISPLAY).trim();

  return {
    amount: DHM8_PRICE,
    subAccount: subAccount,
    officialAccount: officialAccount,
    bank: bank,
    holder: holder,
    holderDisplay: holderDisplay,
    publicRegisterUrl: lane.publicRegisterUrl,
    accountLabel: 'VA ' + subAccount + ' / ' + bank + ' ' + officialAccount + ' / ' + holderDisplay
  };
}

function buildPaymentQrUrl_(paymentCode, laneKey) {
  if (!paymentCode) return '';
  var config = getPaymentConfig_(laneKey);
  return 'https://qr.sepay.vn/img?' + buildQueryString_({
    acc: config.subAccount,
    bank: config.bank,
    amount: String(config.amount),
    des: paymentCode,
    template: 'compact',
    showinfo: 'false',
    holder: config.holder
  });
}

function buildPaymentResumeUrl_(regUuid, paymentCode, laneKey) {
  var config = getPaymentConfig_(laneKey);
  var query = buildQueryString_({
    resume: '1',
    uuid: regUuid || '',
    paymentCode: paymentCode || ''
  });
  return config.publicRegisterUrl + (config.publicRegisterUrl.indexOf('?') === -1 ? '?' : '&') + query;
}

function getDhm8PaymentConfig_() {
  return getPaymentConfig_('dh8');
}

function getWebhookTokenFromRequest(e, body) {
  var params = (e && e.parameter) || {};
  var candidate = params.Authorization || params.authorization ||
    params.token || (body && (body.Authorization || body.authorization || body.token)) || '';
  if (candidate.indexOf('Bearer ') === 0) {
    return candidate.slice(7).trim();
  }
  return candidate;
}

function ensureStagingAdminAccess_(props, e, body) {
  var env = props.getProperty('ENVIRONMENT');
  if (env !== 'STAGING') {
    throw new Error('ADMIN_CONFIG_DISABLED');
  }
  var webhookToken = props.getProperty('SEPAY_WEBHOOK_TOKEN');
  var requestToken = getWebhookTokenFromRequest(e, body);
  if (!webhookToken || requestToken !== webhookToken) {
    throw new Error('INVALID_TOKEN');
  }
}

function ensureOperatorAccess_(props, e, body) {
  var webhookToken = props.getProperty('SEPAY_WEBHOOK_TOKEN') || LEGACY_SEPAY_WEBHOOK_TOKEN;
  var requestToken = getWebhookTokenFromRequest(e, body);
  if (!webhookToken || requestToken !== webhookToken) {
    throw new Error('INVALID_TOKEN');
  }
}

function handleOperatorHealthGet_(e) {
  var props = getScriptProperties_();
  ensureOperatorAccess_(props, e, null);
  var triggerInfo = getProcessEmailQueueTriggerInfo_();
  return jsonOut({
    success: true,
    environment: props.getProperty('ENVIRONMENT') || '',
    spreadsheetId: props.getProperty('SPREADSHEET_ID') || '',
    officialAccountNumber: props.getProperty('OFFICIAL_ACCOUNT_NUMBER') || '',
    sepayWebhookTokenConfigured: !!props.getProperty('SEPAY_WEBHOOK_TOKEN'),
    processEmailQueueTriggerPresent: triggerInfo.present,
    processEmailQueueTriggerCount: triggerInfo.count,
    processEmailQueueTriggerError: triggerInfo.error || '',
    amount: DHM8_PRICE
  });
}

function handleOperatorEnsureMailTriggerGet_(e) {
  var props = getScriptProperties_();
  ensureOperatorAccess_(props, e, null);
  var ss = getSpreadsheet();
  var before = getProcessEmailQueueTriggerInfo_();
  var after = ensureProcessEmailQueueTrigger_(ss);
  return jsonOut({
    success: true,
    before: before,
    after: after,
    amount: DHM8_PRICE
  });
}

function authorizeMailWorkerScopes() {
  var ss = getSpreadsheet();
  var before = getProcessEmailQueueTriggerInfo_();
  var after = ensureProcessEmailQueueTrigger_(ss);
  return {
    success: true,
    before: before,
    after: after,
    amount: DHM8_PRICE
  };
}

function handleOperatorRunEmailQueueGet_(e) {
  var props = getScriptProperties_();
  ensureOperatorAccess_(props, e, null);
  var ss = getSpreadsheet();
  var laneKey = ((e && e.parameter && e.parameter.lane) || 'dh8').toString().trim();
  var before = getEmailOutboxSummary_(ss, laneKey);
  processEmailQueue();
  var after = getEmailOutboxSummary_(ss, laneKey);
  return jsonOut({
    success: true,
    lane: laneKey,
    before: before,
    after: after
  });
}

function handleOperatorRuntimeDebugGet_(e) {
  var props = getScriptProperties_();
  ensureOperatorAccess_(props, e, null);
  return jsonOut({
    success: true,
    environment: props.getProperty('ENVIRONMENT') || '',
    runtimeBuildLabel: RUNTIME_BUILD_LABEL,
    paymentBtcEmailType: PAYMENT_BTC_EMAIL_TYPE,
    btcEmails: BTC_EMAILS.join(','),
    mailTriggerFunction: MAIL_TRIGGER_FUNCTION,
    mailTriggerEveryMinutes: MAIL_TRIGGER_EVERY_MINUTES
  });
}

function handleOperatorPreviewEmailGet_(e) {
  var props = getScriptProperties_();
  ensureOperatorAccess_(props, e, null);

  var lane = getLaneConfig_((e.parameter && e.parameter.lane) || 'dh8');
  var uuid = ((e.parameter && e.parameter.uuid) || '').toString().trim();
  var emailType = ((e.parameter && e.parameter.emailType) || 'PENDING').toString().trim().toUpperCase();
  if (!uuid) return jsonOut({ success: false, error: 'MISSING_UUID' });

  var ss = getSpreadsheet();
  var html = renderEmailBody(ss, emailType, uuid, lane.laneKey);
  var paymentConfig = getPaymentConfig_(lane.laneKey);

  return jsonOut({
    success: true,
    environment: props.getProperty('ENVIRONMENT') || '',
    runtimeBuildLabel: RUNTIME_BUILD_LABEL,
    lane: lane.laneKey,
    registrationUuid: uuid,
    emailType: emailType,
    amount: paymentConfig.amount,
    accountLabel: paymentConfig.accountLabel,
    hasAmountLine: html.indexOf('Số tiền:') !== -1,
    hasAccountLine: html.indexOf('Đích nhận tiền:') !== -1,
    hasResumeLink: html.indexOf('Mở lại trang thanh toán') !== -1,
    hasQrImage: html.indexOf('QR thanh toán ' + lane.titleShort) !== -1,
    hasLegacyCopy: html.indexOf('theo đúng nội dung chuyển khoản') !== -1,
    html: html
  });
}

function handleAdminConfigGet_(e) {
  var props = getScriptProperties_();
  ensureStagingAdminAccess_(props, e, null);
  return jsonOut({
    success: true,
    environment: props.getProperty('ENVIRONMENT') || '',
    officialAccountNumber: props.getProperty('OFFICIAL_ACCOUNT_NUMBER') || '',
    sepayWebhookTokenConfigured: !!props.getProperty('SEPAY_WEBHOOK_TOKEN'),
    amount: DHM8_PRICE
  });
}

function handleAdminConfigSet_(e, body) {
  var props = getScriptProperties_();
  ensureStagingAdminAccess_(props, e, body);
  var officialAccountNumber = ((body && body.officialAccountNumber) || '').toString().replace(/\s/g, '');
  if (!officialAccountNumber) {
    return jsonOut({ success: false, error: 'MISSING_OFFICIAL_ACCOUNT_NUMBER' });
  }
  props.setProperty('OFFICIAL_ACCOUNT_NUMBER', officialAccountNumber);
  return jsonOut({
    success: true,
    officialAccountNumber: officialAccountNumber,
    amount: DHM8_PRICE
  });
}

function handleAdminPaymentDebugGet_(e) {
  var props = getScriptProperties_();
  ensureStagingAdminAccess_(props, e, null);
  var lane = getLaneConfig_((e.parameter && e.parameter.lane) || 'dh8');

  var uuid = ((e.parameter && e.parameter.uuid) || '').toString().trim();
  if (!uuid) return jsonOut({ success: false, error: 'MISSING_UUID' });

  var ss = getSpreadsheet();
  var dataSheet = ss.getSheetByName(lane.dataSheetName);
  var paymentsSheet = ss.getSheetByName(lane.paymentsSheetName);
  var fallbackCodeInfo = getPaymentCodeInfo_('', uuid, lane.laneKey);
  var result = {
    success: true,
    registrationUuid: uuid,
    paymentStatus: null,
    paymentPhone: '',
    paymentCode: fallbackCodeInfo.paymentCode,
    paymentCodeLegacy: fallbackCodeInfo.legacyPaymentCode,
    paymentCodeVariants: fallbackCodeInfo.variants,
    paymentRow: null
  };

  if (dataSheet) {
    var dataRows = dataSheet.getDataRange().getValues();
    for (var i = 1; i < dataRows.length; i++) {
      if (String(dataRows[i][17]) === uuid) {
        var rowPhone = normalizePhone(dataRows[i][3]);
        var rowCodeInfo = getPaymentCodeInfo_(rowPhone, uuid);
        result.paymentStatus = dataRows[i][15] || '';
        result.paymentPhone = rowPhone;
        result.paymentCode = rowCodeInfo.paymentCode;
        result.paymentCodeLegacy = rowCodeInfo.legacyPaymentCode;
        result.paymentCodeVariants = rowCodeInfo.variants;
        break;
      }
    }
  }

  if (paymentsSheet) {
    var payRows = paymentsSheet.getDataRange().getValues();
    for (var j = payRows.length - 1; j >= 1; j--) {
      var candidateTokens = String(payRows[j][3] || '').toUpperCase()
        .split(/[\s\/\.,:;]+/)
        .map(function(t) { return normalizePaymentCodeToken(t); })
        .filter(function(t) { return t.indexOf('DH') === 0; });
      if (!result.paymentCandidates) result.paymentCandidates = [];
      if (result.paymentCodeVariants.some(function(code) { return candidateTokens.indexOf(code) !== -1; })) {
        result.paymentCandidates.push({
          transactionId: payRows[j][0],
          amount: payRows[j][1],
          account: payRows[j][2],
          content: payRows[j][3],
          gateway: payRows[j][4],
          state: payRows[j][5],
          matchedUuid: payRows[j][6]
        });
      }
      if (String(payRows[j][6]) === uuid) {
        result.paymentRow = {
          transactionId: payRows[j][0],
          amount: payRows[j][1],
          account: payRows[j][2],
          content: payRows[j][3],
          gateway: payRows[j][4],
          state: payRows[j][5],
          matchedUuid: payRows[j][6]
        };
        break;
      }
    }
  }

  return jsonOut(result);
}

// ─── SYSTEM LOG ──────────────────────────────────────────────
function writeSystemLog(ss, level, message, detail) {
  try {
    var sheet = ss.getSheetByName('DHM8_System_Logs');
    if (!sheet) {
      sheet = ss.insertSheet('DHM8_System_Logs');
      sheet.appendRow(['Timestamp', 'Level', 'Message', 'Detail']);
    }
    sheet.appendRow([new Date(), level, message, detail || '']);
  } catch (e) { /* log không được phép throw */ }
}

// ─── doPost ──────────────────────────────────────────────────
function doPost(e) {
  var props = getScriptProperties_();

  try {
    var body = JSON.parse(e.postData.contents);

    if (e.parameter.source === 'admin_config' || body.source === 'admin_config') {
      return handleAdminConfigSet_(e, body);
    }

    if (String(body.type || '').toUpperCase() === 'PROGRAM_INTEREST') {
      return handleProgramInterest_(body);
    }

    // --- BLOOMING ON 1 (5 NGÔN NGỮ TRÂN TRỌNG, WORKSHOP I•A•M & CRM FUNNEL) ---
    if (body.action === 'sync_5lang_result' || String(body.type || '').toUpperCase() === 'FIVE_LANG_SUBMISSION') {
      return handleBlooming5LangSubmission_(body);
    }
    if (body.action === 'sync_blooming_workshop' || String(body.type || '').toUpperCase() === 'BLOOMING_WORKSHOP_SUBMISSION') {
      return handleBloomingWorkshopSubmission_(body);
    }
    if (body.action === 'sync_blooming_checkin' || String(body.type || '').toUpperCase() === 'BLOOMING_CHECKIN') {
      return handleBloomingCheckinSubmission_(body);
    }
    if (body.action === 'blooming_funnel_optin' || String(body.type || '').toUpperCase() === 'BLOOMING_ON_INTEREST') {
      return handleBloomingFunnelOptin_(body);
    }
    if (body.action === 'online_kickoff_activation') {
      return handleOnlineKickoffActivation_(body);
    }

    if (String(body.type || '').toUpperCase().indexOf('INTEREST') !== -1) {
      return handleInterestLead_(body, detectLaneKeyFromPayload_(body));
    }

    // --- WEBHOOK SEPAY ---
    if (e.parameter.source === 'sepay' || body.source === 'sepay') {
      var webhookToken = props.getProperty('SEPAY_WEBHOOK_TOKEN');
      var requestToken = getWebhookTokenFromRequest(e, body);
      if (!webhookToken || requestToken !== webhookToken) {
        return jsonOut({ success: false, error: 'INVALID_TOKEN' });
      }

      var killPayment = props.getProperty('KILL_SWITCH_PAYMENT');
      if (killPayment === 'true') {
        return handleDurableInbox(body, detectLaneKeyFromPayload_(body));
      }
      return handleSePayWebhook(body, detectLaneKeyFromPayload_(body));
    }

    // --- BÀI TEST GIÁ TRỊ CỐT LÕI (PERSONAL VALUES) ---
    if (body.action === 'submit_pv') {
      return jsonOut(handlePersonalValuesSubmission(body));
    }

    // --- CỔNG ĐỊNH DANH AUTH GATE (SS, TKI, GTCL) ---
    if (body.action === 'register_or_request_link') {
      return handleAuthGateRegisterOrRequestLink_(body);
    }
    if (body.action === 'verify_token') {
      return handleAuthGateVerifyToken_(body.token, body.email);
    }
    if (body.action === 'sync_survey_completion') {
      return handleAuthGateSyncSurveyCompletion_(body);
    }

    // --- THỰC HÀNH LẠC QUAN ABCDE (HMAC GATEWAY & 1B-LMS) ---
    if (body.action === 'abcde_verify_lms_owner') {
      return jsonOut(handleAbcdeVerifyLmsOwner(body));
    }
    if (body.action === 'abcde_request_email_otp') {
      return jsonOut(handleAbcdeRequestEmailOtp(body));
    }
    if (body.action === 'abcde_verify_email_otp') {
      return jsonOut(handleAbcdeVerifyEmailOtp(body));
    }
    if (body.action === 'submit_abcde') {
      return jsonOut(handleAbcdeSubmission(body));
    }

    // --- ĐỔI MẬT KHẨU HỌC VIÊN LMS & LIÊN HỆ CULTURECODE ---
    if (body.action === 'update_password') {
      return jsonOut(handleLmsUpdatePassword_(body));
    }
    if (body.action === 'contact_culturecode') {
      return jsonOut(handleContactCulturecode_(body));
    }

    // --- QUẢN TRỊ HỌC VIÊN TẬP TRUNG (ADMIN MASTER ROSTER MUTATION) ---
    if (body.action === 'admin_add_learner') {
      return handleAdminAddLearner(body);
    }
    if (body.action === 'admin_instant_activate') {
      return handleAdminInstantActivate(body);
    }
    if (body.action === 'admin_toggle_enrollment_status') {
      return handleAdminToggleEnrollmentStatus(body);
    }
    if (body.action === 'save_coach_note') {
      return handleSaveCoachNote(body);
    }
    if (body.action === 'get_master_roster') {
      return handleGetMasterRoster(body);
    }
    if (body.action === 'resolve_login_identity') {
      return handleResolveLoginIdentity(body);
    }

    // --- LMS TELEMETRY, CHECKPOINT I•A•M & 5 TRẠM APOLLO ---
    if (
      body.action === 'sync_full_progress' ||
      body.action === 'auto_boot_sync' ||
      body.action === 'sync_quiz_result' ||
      body.action === 'sync_me_values' ||
      body.action === 'sync_iam_checkpoint' ||
      body.action === 'sync_habit_tracker' ||
      body.type === 'station_saved' ||
      body.type === 'full_submission' ||
      body.type === 'AUTO_BOOT_TELEMETRY' ||
      body.type === 'QUIZ_SUBMISSION' ||
      body.type === 'ME_VALUES_SUBMISSION'
    ) {
      return jsonOut(handleLmsAndIamTelemetry_(body));
    }

    // --- FORM ĐIỂM DANH ---
    if (body.isCheckin === 'true' || body.isCheckin === true) {
      return handleCheckin(body, detectLaneKeyFromPayload_(body));
    }

    // --- FORM ĐĂNG KÝ ---
    var killReg = props.getProperty('KILL_SWITCH_REGISTRATION');
    if (killReg === 'true') {
      return jsonOut({ success: false, error: 'REGISTRATION_DISABLED' });
    }
    return handleRegistration(body, detectLaneKeyFromPayload_(body));

  } catch (err) {
    return jsonOut({ success: false, error: 'SERVER_ERROR', message: err.message });
  }
}

// ─── doGet (JSONP checkStatus) ────────────────────────────────
function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : '';
  var callback = (e && e.parameter && e.parameter.callback) ? e.parameter.callback : '';

  // --- CỔNG ĐỊNH DANH AUTH GATE (Xác thực Magic Link qua GET) ---
  if (action === 'verify_token' || (e && e.parameter && e.parameter.token)) {
    var token = ((e && e.parameter && e.parameter.token) || '').trim();
    var email = ((e && e.parameter && e.parameter.email) || '').trim().toLowerCase();
    return handleAuthGateVerifyToken_(token, email);
  }

  // --- LỊCH SỬ LÀM BÀI TRẮC NGHIỆM GIÁ TRỊ CÁ NHÂN ---
  if (action === 'get_pv_history') {
    var pvEmail = ((e && e.parameter && e.parameter.email) || '').trim().toLowerCase();
    return handleGetPvHistory_(pvEmail);
  }

  if (action === 'getHealth') {
    return handleOperatorHealthGet_(e);
  }

  if (action === 'ensureMailTrigger') {
    return handleOperatorEnsureMailTriggerGet_(e);
  }

  if (action === 'runEmailQueue') {
    return handleOperatorRunEmailQueueGet_(e);
  }

  if (action === 'getRuntimeDebug') {
    return handleOperatorRuntimeDebugGet_(e);
  }

  if (action === 'previewEmail') {
    return handleOperatorPreviewEmailGet_(e);
  }

  if (action === 'getStagingConfig') {
    return handleAdminConfigGet_(e);
  }

  if (action === 'getPaymentDebug') {
    return handleAdminPaymentDebugGet_(e);
  }

  if (action === 'checkStatus') {
    // Condition 3: validate callback nghiêm ngặt
    if (!CALLBACK_REGEX.test(callback)) {
      return ContentService.createTextOutput('{"error":"INVALID_CALLBACK"}')
        .setMimeType(ContentService.MimeType.JSON);
    }
    var uuid = e.parameter.uuid || '';
    var paymentCode = normalizePaymentCodeToken(e.parameter.paymentCode || '');
    var lane = getLaneKey_(e.parameter.lane || detectLaneKeyFromPaymentCode_(paymentCode));
    var result = getRegistrationStatus({ uuid: uuid, paymentCode: paymentCode, lane: lane });
    // Condition 2: chỉ trả success, state, registrationUuid, error - KHÔNG trả PII
    var payload = JSON.stringify(result);
    return ContentService.createTextOutput(callback + '(' + payload + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  if (action === 'checkProgramInterestStatus') {
    if (!PROGRAM_INTEREST_CALLBACK_REGEX.test(callback)) {
      return ContentService.createTextOutput('{"error":"INVALID_CALLBACK"}')
        .setMimeType(ContentService.MimeType.JSON);
    }
    var interestStatus = getProgramInterestStatus_(e.parameter.interestUuid || e.parameter.uuid || '');
    return ContentService
      .createTextOutput(callback + '(' + JSON.stringify(interestStatus) + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  if (action === 'checkNextDhmInterestStatus') {
    if (!NEXT_DHM_INTEREST_CALLBACK_REGEX.test(callback)) {
      return ContentService.createTextOutput('{"error":"INVALID_CALLBACK"}')
        .setMimeType(ContentService.MimeType.JSON);
    }
    var nextDhmInterestStatus = getNextDhmInterestStatus_(e.parameter.interestUuid || '');
    return ContentService
      .createTextOutput(callback + '(' + JSON.stringify(nextDhmInterestStatus) + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  if (action === 'checkRegistrationAvailability') {
    var availability = getRegistrationAvailability_(getLaneKey_(e.parameter.lane));
    if (callback) {
      if (!CALLBACK_REGEX.test(callback)) {
        return ContentService.createTextOutput('{"error":"INVALID_CALLBACK"}')
          .setMimeType(ContentService.MimeType.JSON);
      }
      return ContentService.createTextOutput(callback + '(' + JSON.stringify(availability) + ');')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return jsonOut(availability);
  }

  if (action === 'submit_pv') {
    if (!CALLBACK_REGEX.test(callback)) {
      return ContentService.createTextOutput('{"error":"INVALID_CALLBACK"}')
        .setMimeType(ContentService.MimeType.JSON);
    }
    var result = handlePersonalValuesSubmission(e.parameter);
    return ContentService.createTextOutput(callback + '(' + JSON.stringify(result) + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  if (action === 'get_lms_iam_submissions') {
    var lmsData = handleGetLmsIamSubmissions_((e && e.parameter) ? e.parameter : {});
    if (callback && CALLBACK_REGEX.test(callback)) {
      return ContentService.createTextOutput(callback + '(' + JSON.stringify(lmsData) + ');')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return jsonOut(lmsData);
  }

  if (action === 'get_master_roster') {
    return handleGetMasterRoster((e && e.parameter) ? e.parameter : {});
  }

  if (action === 'migrate_apollo_35_columns') {
    var migRes = migrateApolloSheetTo35Columns_();
    return jsonOut({ success: true, result: migRes });
  }

  return jsonOut({ success: false, error: 'UNKNOWN_ACTION' });
}

function getInterestUrl_(laneKey) {
  return getLaneConfig_(laneKey).interestUrl;
}

function getDhm8RegistrationDataRowCount_(sheet) {
  if (!sheet) return 0;
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return 0;
  var values = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
  var count = 0;
  values.forEach(function(row) {
    var hasData = row.some(function(cell) {
      return String(cell || '').trim() !== '';
    });
    if (hasData) count++;
  });
  return count;
}

function getRegistrationPaidCount_(sheet) {
  if (!sheet) return 0;
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return 0;
  // Cột P (index 16 trong Sheet, index 15 trong mảng) = Payment Status.
  var values = sheet.getRange(2, 16, lastRow - 1, 1).getValues();
  var count = 0;
  values.forEach(function(row) {
    if (String(row[0] || '').trim().toUpperCase() === 'PAID') count++;
  });
  return count;
}

function buildRegistrationClosedPayload_(paidCount, laneKey, dataRowCount) {
  var lane = getLaneConfig_(laneKey);
  return {
    success: false,
    state: 'REGISTRATION_CLOSED',
    error: 'REGISTRATION_CLOSED',
    cap: lane.registrationCap,
    paidCount: paidCount,
    dataRowCount: dataRowCount,
    countBasis: 'PAID',
    interestLink: getInterestUrl_(lane.laneKey)
  };
}

function getRegistrationAvailability_(laneKey) {
  var lane = getLaneConfig_(laneKey);
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(lane.dataSheetName);
  var dataRowCount = getDhm8RegistrationDataRowCount_(sheet);
  var paidCount = getRegistrationPaidCount_(sheet);
  var isOpen = !lane.forceClosed && paidCount < lane.registrationCap;
  return {
    success: true,
    state: isOpen ? 'OPEN' : 'REGISTRATION_CLOSED',
    registrationOpen: isOpen,
    cap: lane.registrationCap,
    paidCount: paidCount,
    dataRowCount: dataRowCount,
    countBasis: 'PAID',
    interestLink: getInterestUrl_(lane.laneKey)
  };
}

// ─── REGISTRATION STATUS (Condition 4: chỉ REGISTERED khi UUID thực tồn tại) ─
function getRegistrationStatus(query) {
  var uuid = '';
  var paymentCode = '';
  if (typeof query === 'string') {
    uuid = query;
  } else if (query) {
    uuid = query.uuid || '';
    paymentCode = normalizePaymentCodeToken(query.paymentCode || '');
  }
  var lane = getLaneConfig_(query && query.lane ? query.lane : detectLaneKeyFromPaymentCode_(paymentCode));

  if ((!uuid || uuid.trim() === '') && !paymentCode) {
    return { success: false, error: 'MISSING_IDENTIFIER' };
  }
  try {
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName(lane.dataSheetName);
    if (!sheet) return { success: false, error: 'NOT_FOUND' };

    var data = sheet.getDataRange().getValues();
    // Cột R (index 17) = Registration UUID
    if (uuid && uuid.trim() !== '') {
      for (var i = 1; i < data.length; i++) {
        if (data[i][17] === uuid) {
          var paymentStatus = data[i][15] || 'PENDING';
          return {
            success: true,
            state: 'REGISTERED',
            registrationUuid: uuid,
            paymentStatus: paymentStatus,
            // KHÔNG trả tên, email, SĐT hay thông tin thanh toán chi tiết
          };
        }
      }
    }

    if (paymentCode) {
      var matches = [];
      for (var j = 1; j < data.length; j++) {
        var rowStatus = data[j][15] || 'PENDING';
        if (!isActiveRegistrationStatus_(rowStatus)) continue;
        var rowUuid = data[j][17] || '';
        var rowPhone = normalizePhone(data[j][3]);
        var rowCodeInfo = getPaymentCodeInfo_(rowPhone, rowUuid, lane.laneKey);
        if (rowCodeInfo.variants.indexOf(paymentCode) !== -1) {
          matches.push({
            registrationUuid: rowUuid,
            paymentStatus: rowStatus
          });
        }
      }

      if (matches.length === 1) {
        if (uuid && matches[0].registrationUuid && matches[0].registrationUuid !== uuid) {
          var duplicateStatus = String(matches[0].paymentStatus || '').toUpperCase();
          return {
            success: false,
            error: duplicateStatus === 'PAID' ? 'DUPLICATE_PAID' : 'DUPLICATE_PENDING',
            state: duplicateStatus === 'PAID' ? 'DUPLICATE_PAID' : 'DUPLICATE_PENDING',
            paymentStatus: duplicateStatus,
            message: duplicateStatus === 'PAID'
              ? 'Số điện thoại này đã được đăng ký và thanh toán ' + lane.titleShort + '. Vui lòng không đăng ký lại.'
              : 'Số điện thoại này đã có đăng ký ' + lane.titleShort + ' đang chờ thanh toán. Vui lòng không đăng ký lại.'
          };
        }
        return {
          success: true,
          state: 'REGISTERED',
          registrationUuid: matches[0].registrationUuid,
          paymentStatus: matches[0].paymentStatus
        };
      }

      var paidMatches = matches.filter(function(match) {
        return String(match.paymentStatus || '').toUpperCase() === 'PAID';
      });
      if (paidMatches.length === 1) {
        if (uuid && paidMatches[0].registrationUuid && paidMatches[0].registrationUuid !== uuid) {
          return {
            success: false,
            error: 'DUPLICATE_PAID',
            state: 'DUPLICATE_PAID',
            paymentStatus: 'PAID',
            message: 'Số điện thoại này đã được đăng ký và thanh toán ' + lane.titleShort + '. Vui lòng không đăng ký lại.'
          };
        }
        return {
          success: true,
          state: 'REGISTERED',
          registrationUuid: paidMatches[0].registrationUuid,
          paymentStatus: paidMatches[0].paymentStatus
        };
      }

      if (matches.length > 1) {
        return { success: false, error: 'AMBIGUOUS_PAYMENT_CODE' };
      }
    }

    var availability = getRegistrationAvailability_(lane.laneKey);
    if (!availability.registrationOpen) {
      return buildRegistrationClosedPayload_(availability.paidCount, lane.laneKey, availability.dataRowCount);
    }

    return { success: false, error: 'NOT_FOUND' };
  } catch (err) {
    return { success: false, error: 'SERVER_ERROR' };
  }
}

function getMissingRegistrationFields_(data) {
  var required = ['fullName', 'email', 'phone'];
  var missing = [];
  required.forEach(function(field) {
    if (!String((data && data[field]) || '').trim()) missing.push(field);
  });
  return missing;
}

// ─── DUPLICATE PHONE GUARD ───────────────────────────────────
function findActiveRegistrationsByPhone_(dataSheet, phone, laneKey) {
  var normalized = normalizePhone(phone);
  var submittedPaymentCode = buildPaymentCodeFromPhone(phone, laneKey);
  if (!normalized && !submittedPaymentCode) return [];
  var rows = dataSheet.getDataRange().getValues();
  var matches = [];
  for (var i = 1; i < rows.length; i++) {
    var rowPhone = normalizePhone(rows[i][3]);
    var rowPaymentCode = buildPaymentCodeFromPhone(rowPhone, laneKey);
    var status = String(rows[i][15] || '').toUpperCase();
    var samePhoneOrCode = (rowPhone === normalized) ||
      (submittedPaymentCode && rowPaymentCode === submittedPaymentCode);
    if (samePhoneOrCode && isActiveRegistrationStatus_(status)) {
      matches.push({
        rowIdx: i,
        uuid: rows[i][17],
        paymentStatus: status,
        email: rows[i][2],
        phone: rows[i][3]
      });
    }
  }
  return matches;
}

// ─── HANDLE REGISTRATION ─────────────────────────────────────
function handleRegistration(data, laneKey) {
  var lane = getLaneConfig_(laneKey);
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(lane.dataSheetName);
  if (!sheet) {
    sheet = ss.insertSheet(lane.dataSheetName);
    sheet.appendRow([
      'Timestamp','Họ và tên','Email','Số điện thoại','Linkedin',
      'Tên công ty','Chức danh','Quy mô công ty','Nguồn biết đến',
      'Chương trình đã tham gia','Mục đích tham gia','Mức độ tìm hiểu DH',
      '03 điều mong đợi','Tên người giới thiệu','SĐT người giới thiệu',
      'Payment Status','Event ID','Registration UUID','Địa điểm học'
    ]);
    sheet.getRange('1:1').setFontWeight('bold').setBackground('#fff2cc');
    sheet.setFrozenRows(1);
  }

  var uuid = data.registrationUuid || '';
  if (!uuid) return jsonOut({ success: false, error: 'MISSING_UUID' });

  var missingFields = getMissingRegistrationFields_(data);
  if (missingFields.length) {
    writeSystemLog(ss, 'WARN', 'Rejected incomplete registration payload', JSON.stringify({
      uuid: uuid,
      missingFields: missingFields,
      event: data.event || '',
      source: data.source || '',
      hasSessionId: !!data.sessionId
    }));
    return jsonOut({
      success: false,
      error: 'MISSING_REQUIRED_REGISTRATION_FIELDS',
      missingFields: missingFields
    });
  }

  // Idempotency: kiểm tra UUID đã tồn tại chưa
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var isDuplicate = false;
  try {
    var existing = sheet.getDataRange().getValues();
    for (var i = 1; i < existing.length; i++) {
      if (existing[i][17] === uuid) {
        isDuplicate = true;
        break;
      }
    }
    if (!isDuplicate) {
      // ─── PHONE DUPLICATE GUARD ────────────────────────────
      var activeByPhone = findActiveRegistrationsByPhone_(sheet, data.phone || '', lane.laneKey);
      if (activeByPhone.length >= 2) {
        writeSystemLog(ss, 'ERROR', 'DUPLICATE_ACTIVE_REGISTRATION blocked: ' + normalizePhone(data.phone || ''), uuid);
        return jsonOut({
          success: false,
          error: 'DUPLICATE_ACTIVE_REGISTRATION',
          message: 'Số điện thoại này đang có nhiều đăng ký active. BTC sẽ xử lý thủ công.'
        });
      }
      if (activeByPhone.length === 1) {
        var existingReg = activeByPhone[0];
        var existingPaymentCode = buildPaymentCodeFromPhone(existingReg.phone, lane.laneKey);
        var existingQrUrl = buildPaymentQrUrl_(existingPaymentCode, lane.laneKey);
        var existingResumeUrl = buildPaymentResumeUrl_(existingReg.uuid, existingPaymentCode, lane.laneKey);
        writeSystemLog(ss, 'WARN', 'DUPLICATE_PHONE blocked, returning existing: ' + existingReg.uuid, uuid);
        if (existingReg.paymentStatus === 'PAID') {
          return jsonOut({
            success: false,
            error: 'DUPLICATE_PAID',
            state: 'DUPLICATE_PAID',
            duplicate: true,
            paymentStatus: 'PAID',
            paymentCode: existingPaymentCode,
            message: 'Số điện thoại này đã được đăng ký và thanh toán ' + lane.titleShort + '. Vui lòng không đăng ký lại.'
          });
        }
        return jsonOut({
          success: false,
          error: 'DUPLICATE_PENDING',
          state: 'DUPLICATE_PENDING',
          duplicate: true,
          paymentStatus: 'PENDING',
          paymentCode: existingPaymentCode,
          message: 'Số điện thoại này đã có đăng ký ' + lane.titleShort + ' đang chờ thanh toán. Vui lòng không đăng ký lại.'
        });
      }
      // ─── END PHONE DUPLICATE GUARD ────────────────────────

      var dataRowCount = getDhm8RegistrationDataRowCount_(sheet);
      var paidCount = getRegistrationPaidCount_(sheet);
      if (lane.forceClosed || paidCount >= lane.registrationCap) {
        return jsonOut(buildRegistrationClosedPayload_(paidCount, lane.laneKey, dataRowCount));
      }
      sheet.appendRow([
        new Date(), data.fullName || '', data.email || '', data.phone || '',
        data.linkedin || '', data.company || '', data.jobTitle || '',
        data.companySize || '', data.sourceHearing || '',
        data.attendedPrograms || 'Chưa tham gia', data.purpose || '',
        data.happinessKnowledge || '', data.expectations || '',
        data.referrerName || '', data.referrerPhone || '',
        'PENDING', data.event_id || lane.defaultEventId, uuid,
        data.learningLocation || ''
      ]);
    }
  } finally {
    lock.releaseLock();
  }

  // Fix Bug #3: Backfill outbox jobs dù là đăng ký mới hay duplicate
  // enqueueEmail() tự bỏ qua nếu job đã tồn tại → an toàn để gọi idempotently
  enqueueEmail(ss, uuid, 'PENDING', data.email || '', 'Xác nhận đăng ký ' + lane.titleShort, lane.laneKey);
  var recipients = [].concat(BTC_EMAILS);
  if (data.referrerName === 'GEM Global') {
    recipients.push('hang.ho@gemglobal.edu.vn');
  } else if (data.referrerName === 'Smart Train') {
    recipients.push('thanh.pham@smarttrain.edu.vn');
  }
  enqueueEmail(ss, uuid, 'BTC', recipients.join(','), 'Thông báo đăng ký mới - ' + lane.titleShort, lane.laneKey);
  kickEmailQueueSafely_(ss, 'registration:' + uuid);

  writeSystemLog(ss, 'INFO', isDuplicate ? 'Duplicate reg + outbox backfill' : 'Đăng ký mới', uuid);
  return jsonOut({ success: true, state: 'REGISTERED', registrationUuid: uuid, duplicate: isDuplicate });
}

function handleInterestLead_(data, laneKey) {
  var lane = getLaneConfig_(laneKey);
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(lane.interestSheetName);
  var isNextDhm = (lane.laneKey === 'next_dhm' ||
                   String(data.type || '').toUpperCase().indexOf('NEXT_DHM') !== -1 ||
                   String(data.event_id || '').toUpperCase().indexOf('NEXT_DHM') !== -1 ||
                   String(data.source || '').toUpperCase().indexOf('NEXT_DHM') !== -1);

  if (!sheet) {
    sheet = ss.insertSheet(lane.interestSheetName);
    var headers = [
      'Timestamp','Họ và tên','Email','Số điện thoại','Công ty',
      'Chức danh','Ghi chú','Source','Event ID','Interest UUID'
    ];
    if (isNextDhm) {
      headers.push('Trạng thái đăng ký chính thức');
    }
    sheet.appendRow(headers);
    sheet.getRange('1:1').setFontWeight('bold').setBackground('#d9ead3');
    sheet.setFrozenRows(1);
  } else if (isNextDhm) {
    var lastCol = sheet.getLastColumn();
    if (lastCol > 0) {
      var firstRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      if (firstRow.indexOf('Trạng thái đăng ký chính thức') === -1) {
        sheet.getRange(1, lastCol + 1).setValue('Trạng thái đăng ký chính thức').setFontWeight('bold').setBackground('#d9ead3');
      }
    }
  }

  var uuid = data.interestUuid || '';
  if (!uuid) return jsonOut({ success: false, error: 'MISSING_UUID' });

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var isDuplicate = false;
  try {
    var existing = sheet.getDataRange().getValues();
    for (var i = 1; i < existing.length; i++) {
      if (existing[i][9] === uuid) {
        isDuplicate = true;
        break;
      }
    }
    if (!isDuplicate) {
      var row = [
        new Date(), data.fullName || '', data.email || '', data.phone || '',
        data.company || '', data.jobTitle || '', data.note || '',
        data.source || lane.defaultInterestSource, data.event_id || lane.defaultInterestEventId, uuid
      ];
      if (isNextDhm) {
        row.push(data.officialRegistrationStatus || 'Chưa đăng ký');
      }
      sheet.appendRow(row);
    }
  } finally {
    lock.releaseLock();
  }

  if (!isDuplicate) {
    try {
      sendInterestFacultyNotification_(ss, data, lane, uuid);
    } catch (e_mail) {
      writeSystemLog(ss, 'WARN', 'Gửi email thông báo quan tâm DHM10 cho BGH thất bại: ' + e_mail.message, uuid);
    }
  }

  writeSystemLog(ss, 'INFO', isDuplicate ? 'Duplicate interest lead' : 'Interest lead saved', uuid);
  return jsonOut({ success: true, state: 'INTEREST_SAVED', interestUuid: uuid, duplicate: isDuplicate });
}

function sendInterestFacultyNotification_(ss, data, lane, uuid) {
  var props = getScriptProperties_();
  var facultyStr = props.getProperty('FACULTY_EMAILS') || '';
  var facultyList = facultyStr ? facultyStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean) : [].concat(BTC_EMAILS);
  if (!facultyList || !facultyList.length) {
    facultyList = [].concat(BTC_EMAILS);
  }

  var name = escapeHtml_(data.fullName || '(Chưa nhập tên)');
  var phone = escapeHtml_(data.phone || 'Chưa cung cấp');
  var email = escapeHtml_(data.email || 'Chưa cung cấp');
  var location = escapeHtml_(data.location || 'Chưa chọn');
  var company = escapeHtml_(data.company || 'Chưa cung cấp');
  var jobTitle = escapeHtml_(data.jobTitle || 'Chưa cung cấp');
  var refName = escapeHtml_(data.referrerName || '');
  var refPhone = escapeHtml_(data.referrerPhone || '');
  var note = escapeHtml_(data.note || '');
  var timeStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'HH:mm:ss dd/MM/yyyy');

  var isNextDhm = String(data.type || '').toUpperCase().indexOf('NEXT_DHM') !== -1 ||
                  String(data.event_id || '').toUpperCase().indexOf('NEXT_DHM') !== -1 ||
                  String(data.source || '').toUpperCase().indexOf('NEXT_DHM') !== -1;
  var programTitle = isNextDhm ? 'Next DHM' : lane.titleShort;
  var programBadge = isNextDhm ? 'Next DHM (Hà Nội & Các khóa tiếp theo)' : (lane.titleShort + (lane.cityLabel ? ' (' + lane.cityLabel + ')' : ''));

  var subject = '[CultureCode] Thông báo Ban Giảng Huấn: Đăng ký quan tâm ' + programTitle + ' - ' + (data.fullName || 'Học viên') + ' (' + (data.location || programTitle) + ')';

  var body =
    '<div class="greeting">Kính gửi Ban Giảng Huấn & CultureCode Team,</div>' +
    '<div class="badge-congrats" style="display:inline-block; background-color:#eff6ff; color:#1e40af; border:1px solid #bfdbfe; padding:6px 14px; border-radius:6px; font-size:13px; font-weight:700; margin-bottom:18px; text-transform:uppercase;">' +
    '✨ Có đăng ký quan tâm mới — ' + escapeHtml_(programBadge) +
    '</div>' +
    '<div class="event-box" style="background-color:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:20px; margin:20px 0;">' +
    '<div class="event-title" style="font-size:16px; font-weight:bold; color:#0f766e; margin-bottom:12px;">📋 Chi tiết thông tin người quan tâm:</div>' +
    '<div class="event-detail"><strong>Họ và tên:</strong> ' + name + '</div>' +
    '<div class="event-detail"><strong>Số điện thoại / Zalo:</strong> ' + phone + '</div>' +
    '<div class="event-detail"><strong>Email:</strong> ' + email + '</div>' +
    '<div class="event-detail"><strong>Điểm cầu mong muốn:</strong> <span style="color:#d97706; font-weight:bold;">' + location + '</span></div>' +
    '<div class="event-detail"><strong>Đơn vị / Doanh nghiệp:</strong> ' + company + '</div>' +
    '<div class="event-detail"><strong>Chức danh / Vị trí:</strong> ' + jobTitle + '</div>' +
    (refName ? '<div class="event-detail"><strong>Người giới thiệu:</strong> ' + refName + (refPhone ? ' (' + refPhone + ')' : '') + '</div>' : '') +
    (note ? '<div class="event-detail" style="margin-top:8px; padding-top:8px; border-top:1px dashed #cbd5e1;"><strong>Ghi chú / Kỳ vọng:</strong><br><span style="font-style:italic; white-space:pre-wrap;">' + note + '</span></div>' : '') +
    '<div class="event-detail" style="margin-top:8px; font-size:12px; color:#64748b;"><strong>Thời gian ghi nhận:</strong> ' + timeStr + ' | <strong>Mã tham chiếu:</strong> ' + escapeHtml_(uuid) + '</div>' +
    '</div>' +
    '<p class="paragraph" style="font-size:13.5px; color:#64748b; font-style:italic;">Email này được gửi tự động từ hệ thống Delivering Happiness khi có khách hàng để lại thông tin quan tâm chương trình ' + escapeHtml_(programTitle) + '.</p>';

  var fullHtml = renderEmailShell_(
    programTitle + ' — Thông báo Đăng ký quan tâm mới',
    'Có người quan tâm mới: ' + name + ' (' + location + ')',
    body
  );

  var testMode = props.getProperty('TEST_MODE') === 'true';
  var allowlistStr = props.getProperty('RECIPIENT_ALLOWLIST') || '';
  var allowlist = allowlistStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean);
  var targetTo = facultyList.join(',');
  var finalSubject = subject;
  if (testMode) {
    if (!allowlist.length) {
      writeSystemLog(ss, 'WARN', 'Skipping Interest faculty email: TEST_MODE active but RECIPIENT_ALLOWLIST empty');
      return;
    }
    targetTo = allowlist.join(',');
    finalSubject = '[TEST -> ' + facultyList.join(',') + '] ' + subject;
  }

  MailApp.sendEmail({
    to: targetTo,
    subject: finalSubject,
    htmlBody: fullHtml
  });

  writeSystemLog(ss, 'INFO', 'Đã gửi mail thông báo quan tâm ' + programTitle + ' cho BGH', uuid + ' to ' + targetTo);
}

/**
 * Đánh dấu học viên đã đăng ký chính thức trong tab Next DHM Interest để loại trừ khỏi chiến dịch gửi mail sau này.
 */
function markOfficialRegistrationInNextDhm_(ss, email, cohortName) {
  if (!email) return false;
  try {
    var sheet = ss.getSheetByName('Next DHM Interest');
    if (!sheet) return false;
    var values = sheet.getDataRange().getValues();
    if (values.length <= 1) return false;
    var emailNorm = String(email).trim().toLowerCase();
    var colIdx = -1;
    var headers = values[0];
    for (var c = 0; c < headers.length; c++) {
      if (String(headers[c]).indexOf('Trạng thái đăng ký chính thức') !== -1) {
        colIdx = c;
        break;
      }
    }
    if (colIdx === -1) return false;
    var updated = false;
    for (var i = 1; i < values.length; i++) {
      var rowEmail = String(values[i][2] || '').trim().toLowerCase();
      if (rowEmail === emailNorm) {
        sheet.getRange(i + 1, colIdx + 1).setValue('Đã đăng ký (' + (cohortName || 'Chính thức') + ')');
        updated = true;
      }
    }
    return updated;
  } catch (err) {
    writeSystemLog(ss, 'WARN', 'Lỗi markOfficialRegistrationInNextDhm_: ' + err.message, email);
    return false;
  }
}

/**
 * Lọc danh sách học viên trong Next DHM Interest chưa đăng ký chính thức để gửi thông báo mở khóa mới.
 */
function getUnregisteredNextDhmLeads_(ss) {
  var sheet = ss.getSheetByName('Next DHM Interest');
  if (!sheet) return [];
  var rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return [];
  var headers = rows[0];
  var statusCol = -1;
  for (var c = 0; c < headers.length; c++) {
    if (String(headers[c]).indexOf('Trạng thái đăng ký chính thức') !== -1) {
      statusCol = c;
      break;
    }
  }
  var leads = [];
  for (var i = 1; i < rows.length; i++) {
    var status = statusCol !== -1 ? String(rows[i][statusCol] || '').trim() : '';
    if (status.indexOf('Đã đăng ký') !== -1) continue;
    leads.push({
      rowIndex: i + 1,
      fullName: rows[i][1],
      email: rows[i][2],
      phone: rows[i][3],
      company: rows[i][4],
      jobTitle: rows[i][5],
      note: rows[i][6],
      status: status || 'Chưa đăng ký'
    });
  }
  return leads;
}

function isValidProgramInterestUuid_(value) {
  var uuid = String(value || '').trim();
  return /^[0-9a-f]{32}$/i.test(uuid) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid);
}

function sanitizeProgramInterestText_(value, maxLength) {
  var normalized = String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .trim();
  var limit = Math.max(1, parseInt(maxLength, 10) || 500);
  if (normalized.length > limit) normalized = normalized.slice(0, limit);
  if (/^[=+\-@]/.test(normalized)) normalized = "'" + normalized;
  return normalized;
}

function normalizeProgramInterestPrograms_(value) {
  var raw = Array.isArray(value) ? value : String(value || '').split(',');
  var allowed = ['DHM8', 'DHM9', 'NVC', 'AI', 'PSYCHOLOGICAL_SAFETY', 'CULTURE101'];
  var result = [];
  raw.forEach(function(item) {
    var program = String(item || '').trim().toUpperCase();
    if (allowed.indexOf(program) !== -1 && result.indexOf(program) === -1) {
      result.push(program);
    }
  });
  return result;
}

function formatProgramInterestPrograms_(programs) {
  return programs.map(function(program) {
    if (program === 'PSYCHOLOGICAL_SAFETY') return 'An toàn tâm lý';
    if (program === 'CULTURE101') return 'Culture101';
    return program;
  }).join(', ');
}

function isProgramInterestConsentGranted_(value) {
  if (value === true) return true;
  var normalized = String(value || '').trim().toLowerCase();
  return normalized === 'true' || normalized === 'yes' || normalized === 'on' || normalized === '1';
}

function validateProgramInterestPayload_(data) {
  var uuid = String(data.interestUuid || '').trim();
  var email = String(data.email || '').trim().toLowerCase();
  var phone = String(data.phone || '').trim();
  var programs = normalizeProgramInterestPrograms_(data.interestedPrograms);
  var phoneDigits = phone.replace(/\D/g, '');
  var lengthLimits = {
    fullName: 120,
    email: 254,
    phone: 24,
    company: 160,
    role: 120,
    preferredLocation: 80,
    dhmExpectation: 1000,
    dhmPreferredCohort: 120,
    nvcSituation: 1200,
    nvcRelationship: 500,
    nvcExpectation: 500,
    aiExperienceLevel: 120,
    aiUseCase: 1200,
    aiPreferredFormat: 120,
    note: 1200,
    source: 120
  };

  for (var fieldName in lengthLimits) {
    if (Object.prototype.hasOwnProperty.call(lengthLimits, fieldName) &&
        String(data[fieldName] || '').length > lengthLimits[fieldName]) {
      return { ok: false, error: 'FIELD_TOO_LONG', field: fieldName };
    }
  }

  if (!isValidProgramInterestUuid_(uuid)) return { ok: false, error: 'INVALID_UUID' };
  if (!String(data.fullName || '').trim()) return { ok: false, error: 'MISSING_FULL_NAME' };
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'INVALID_EMAIL' };
  }
  if (!/^[0-9+().\s-]{8,24}$/.test(phone) || phoneDigits.length < 8 || phoneDigits.length > 15) {
    return { ok: false, error: 'INVALID_PHONE' };
  }
  if (!programs.length) return { ok: false, error: 'MISSING_PROGRAM' };
  if (!isProgramInterestConsentGranted_(data.consent)) {
    return { ok: false, error: 'CONSENT_REQUIRED' };
  }

  if (programs.indexOf('NVC') !== -1 &&
      (!String(data.nvcSituation || '').trim() ||
       !String(data.nvcRelationship || '').trim() ||
       !String(data.nvcExpectation || '').trim())) {
    return { ok: false, error: 'MISSING_NVC_DETAILS' };
  }

  if (programs.indexOf('AI') !== -1 &&
      (!String(data.aiExperienceLevel || '').trim() ||
       !String(data.aiUseCase || '').trim() ||
       !String(data.aiPreferredFormat || '').trim())) {
    return { ok: false, error: 'MISSING_AI_DETAILS' };
  }

  if ((programs.indexOf('DHM8') !== -1 || programs.indexOf('DHM9') !== -1) &&
      (!String(data.dhmExpectation || '').trim() ||
       !String(data.dhmPreferredCohort || '').trim())) {
    return { ok: false, error: 'MISSING_DHM_DETAILS' };
  }

  var dhmCohort = String(data.dhmPreferredCohort || '').trim();
  var allowedDhmCohorts = ['DHM8 TP.HCM', 'DHM9 Hà Nội', 'Chương trình tiếp theo'];
  if (dhmCohort && allowedDhmCohorts.indexOf(dhmCohort) === -1) {
    return { ok: false, error: 'INVALID_DHM_COHORT' };
  }
  if (programs.indexOf('DHM8') !== -1 && programs.indexOf('DHM9') === -1 && dhmCohort === 'DHM9 Hà Nội') {
    return { ok: false, error: 'DHM_COHORT_MISMATCH' };
  }
  if (programs.indexOf('DHM9') !== -1 && programs.indexOf('DHM8') === -1 && dhmCohort === 'DHM8 TP.HCM') {
    return { ok: false, error: 'DHM_COHORT_MISMATCH' };
  }

  return {
    ok: true,
    uuid: uuid,
    email: email,
    phone: phone,
    programs: programs
  };
}

function ensureProgramInterestSheet_(ss) {
  var sheet = ss.getSheetByName(PROGRAM_INTEREST_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(PROGRAM_INTEREST_SHEET_NAME);
    sheet.appendRow(PROGRAM_INTEREST_HEADERS);
    sheet.getRange('1:1').setFontWeight('bold').setBackground('#dbeafe');
    sheet.setFrozenRows(1);
    return sheet;
  }

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(PROGRAM_INTEREST_HEADERS);
    sheet.getRange('1:1').setFontWeight('bold').setBackground('#dbeafe');
    sheet.setFrozenRows(1);
    return sheet;
  }

  var existingHeaders = sheet.getRange(1, 1, 1, PROGRAM_INTEREST_HEADERS.length).getValues()[0];
  for (var i = 0; i < PROGRAM_INTEREST_HEADERS.length; i++) {
    if (String(existingHeaders[i] || '').trim() !== PROGRAM_INTEREST_HEADERS[i]) {
      throw new Error('PROGRAM_INTEREST_SCHEMA_MISMATCH');
    }
  }
  return sheet;
}

function handleProgramInterest_(data) {
  var validation = validateProgramInterestPayload_(data || {});
  if (!validation.ok) return jsonOut({ success: false, state: 'error', error: validation.error });

  var ss = getSpreadsheet();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var isDuplicate = false;

  try {
    var sheet = ensureProgramInterestSheet_(ss);
    var lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      var existingUuids = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
      for (var i = 0; i < existingUuids.length; i++) {
        if (String(existingUuids[i][0] || '').trim() === validation.uuid) {
          isDuplicate = true;
          break;
        }
      }
    }

    if (!isDuplicate) {
      var programs = validation.programs;
      sheet.appendRow([
        new Date(),
        validation.uuid,
        sanitizeProgramInterestText_(data.fullName, 120),
        sanitizeProgramInterestText_(validation.email, 254),
        sanitizeProgramInterestText_(validation.phone, 24),
        sanitizeProgramInterestText_(data.company, 160),
        sanitizeProgramInterestText_(data.role, 120),
        sanitizeProgramInterestText_(data.preferredLocation, 80),
        formatProgramInterestPrograms_(programs),
        programs.indexOf('DHM8') !== -1 ? 'TRUE' : 'FALSE',
        programs.indexOf('DHM9') !== -1 ? 'TRUE' : 'FALSE',
        programs.indexOf('NVC') !== -1 ? 'TRUE' : 'FALSE',
        programs.indexOf('AI') !== -1 ? 'TRUE' : 'FALSE',
        sanitizeProgramInterestText_(data.dhmExpectation, 1000),
        sanitizeProgramInterestText_(data.dhmPreferredCohort, 120),
        sanitizeProgramInterestText_(data.nvcSituation, 1200),
        sanitizeProgramInterestText_(data.nvcRelationship, 500),
        sanitizeProgramInterestText_(data.nvcExpectation, 500),
        sanitizeProgramInterestText_(data.aiExperienceLevel, 120),
        sanitizeProgramInterestText_(data.aiUseCase, 1200),
        sanitizeProgramInterestText_(data.aiPreferredFormat, 120),
        sanitizeProgramInterestText_(data.note, 1200),
        'TRUE',
        'Web_Program_Interest',
        PROGRAM_INTEREST_EVENT_ID
      ]);
    }
  } finally {
    lock.releaseLock();
  }

  writeSystemLog(
    ss,
    'INFO',
    isDuplicate ? 'Duplicate program interest' : 'Program interest saved',
    validation.uuid
  );
  return jsonOut({
    success: true,
    state: 'recorded',
    interestUuid: validation.uuid,
    duplicate: isDuplicate
  });
}

function getProgramInterestStatus_(interestUuid) {
  var uuid = String(interestUuid || '').trim();
  if (!isValidProgramInterestUuid_(uuid)) {
    return { success: false, state: 'error', error: 'INVALID_UUID' };
  }

  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(PROGRAM_INTEREST_SHEET_NAME);
  if (!sheet || sheet.getLastRow() <= 1) {
    return { success: true, state: 'not_found', interestUuid: uuid };
  }

  var existingUuids = sheet.getRange(2, 2, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < existingUuids.length; i++) {
    if (String(existingUuids[i][0] || '').trim() === uuid) {
      return { success: true, state: 'recorded', interestUuid: uuid };
    }
  }
  return { success: true, state: 'not_found', interestUuid: uuid };
}

function getNextDhmInterestStatus_(interestUuid) {
  var uuid = String(interestUuid || '').trim();
  if (!isValidProgramInterestUuid_(uuid)) {
    return { success: false, state: 'error', error: 'INVALID_UUID', interestUuid: uuid };
  }

  var lane = getLaneConfig_('next_dhm');
  var sheet = getSpreadsheet().getSheetByName(lane.interestSheetName);
  if (!sheet || sheet.getLastRow() <= 1) {
    return { success: true, state: 'not_found', interestUuid: uuid };
  }

  var lastColumn = sheet.getLastColumn();
  if (lastColumn < 1) {
    return { success: false, state: 'error', error: 'STATUS_SCHEMA_UNAVAILABLE', interestUuid: uuid };
  }
  var headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  var uuidColumn = -1;
  for (var h = 0; h < headers.length; h++) {
    if (String(headers[h] || '').trim().toLowerCase() === 'interest uuid') {
      uuidColumn = h + 1;
      break;
    }
  }
  if (uuidColumn < 1) {
    return { success: false, state: 'error', error: 'STATUS_SCHEMA_UNAVAILABLE', interestUuid: uuid };
  }

  var existingUuids = sheet.getRange(2, uuidColumn, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < existingUuids.length; i++) {
    if (String(existingUuids[i][0] || '').trim() === uuid) {
      return { success: true, state: 'recorded', interestUuid: uuid };
    }
  }
  return { success: true, state: 'not_found', interestUuid: uuid };
}

// ─── HANDLE SEPAY WEBHOOK ─────────────────────────────────────
function handleSePayWebhook(body, laneKey) {
  var lane = getLaneConfig_(laneKey || detectLaneKeyFromPayload_(body));
  var ss = getSpreadsheet();
  var paymentsSheet = ss.getSheetByName(lane.paymentsSheetName);
  if (!paymentsSheet) {
    paymentsSheet = ss.insertSheet(lane.paymentsSheetName);
    paymentsSheet.appendRow([
      'Transaction ID','Amount','Account','Content','Gateway',
      'State','Matched UUID','Duplicate Count','Last Seen At','Received At'
    ]);
    paymentsSheet.setFrozenRows(1);
  }

  var txId = (body.id || body.transactionId || '').toString();
  var amountIn = parseInt(body.transferAmount || body.amountIn || 0);
  // SePay payloads in the wild may use `content` / `description` instead of
  // only `transferContent` / `transactionContent`.
  var content = (
    body.transferContent ||
    body.transactionContent ||
    body.content ||
    body.description ||
    ''
  ).toUpperCase();
  var accountNo = (body.accountNumber || body.toAccount || '').replace(/\s/g,'');
  var gateway = body.gateway || '';

  if (!txId) return jsonOut({ success: false, error: 'MISSING_TX_ID' });

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var rows = paymentsSheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (rows[i][0].toString() === txId) {
        // Duplicate webhook - tăng count, không chèn dòng mới
        paymentsSheet.getRange(i + 1, 8).setValue((rows[i][7] || 0) + 1);
        paymentsSheet.getRange(i + 1, 9).setValue(new Date());
        return jsonOut({ success: true, duplicate: true });
      }
    }
    // Giao dịch mới
    paymentsSheet.appendRow([txId, amountIn, accountNo, content, gateway,
      'RECEIVED', '', 0, new Date(), new Date()]);
  } finally {
    lock.releaseLock();
  }

  // Fix Bug #2a: Validate official account number trước khi xử lý
  var props = getScriptProperties_();
  var officialAccount = (props.getProperty('OFFICIAL_ACCOUNT_NUMBER') || '').replace(/\s/g, '');
  if (officialAccount && accountNo && accountNo !== officialAccount) {
    updatePaymentState(paymentsSheet, txId, 'ERROR');
    writeSystemLog(ss, 'WARN', 'Sai số tài khoản nhận: ' + accountNo + ' (expected: ' + officialAccount + ')', txId);
    return jsonOut({ success: true });
  }

  // Kiểm tra số tiền
  if (amountIn !== DHM8_PRICE) {
    updatePaymentState(paymentsSheet, txId, 'NO_MATCH');
    writeSystemLog(ss, 'WARN', 'Số tiền không khớp: ' + amountIn, txId);
    return jsonOut({ success: true });
  }

  // Khớp học viên qua SĐT đã chuẩn hóa
  var dataSheet = ss.getSheetByName(lane.dataSheetName);
  if (!dataSheet) {
    updatePaymentState(paymentsSheet, txId, 'NO_MATCH');
    return jsonOut({ success: true });
  }

  var rawTokens = content.split(/[^A-Z0-9]+/i).map(function(t) {
    return (t || '').toString().trim().toUpperCase();
  }).filter(function(t) { return t !== ''; });
  var strippedContent = content.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  if (strippedContent && rawTokens.indexOf(strippedContent) === -1) {
    rawTokens.push(strippedContent);
  }
  var contentPhoneTokens = rawTokens.map(function(t) {
    return normalizePhone(t);
  }).filter(function(t) { return t.length >= 9; });
  var contentCodeTokens = rawTokens.map(function(t) {
    return t.replace(/[^A-Z0-9]/g, '');
  }).filter(function(t) { return t.indexOf('DH') === 0; });

  var dataRows = dataSheet.getDataRange().getValues();
  var matchedByCode = [];
  var matchedByPhone = [];
  for (var j = 1; j < dataRows.length; j++) {
    if (dataRows[j][15] !== 'PENDING') continue;
    var rowUuid = dataRows[j][17];
    var rowPhone = normalizePhone(dataRows[j][3]);
    var rowCodeInfo = getPaymentCodeInfo_(rowPhone, rowUuid, lane.laneKey);
    var matchedCode = rowCodeInfo.variants.filter(function(code) {
      return contentCodeTokens.indexOf(code) !== -1;
    })[0];
    if (matchedCode) {
      matchedByCode.push({ rowIdx: j, uuid: rowUuid, method: 'PAYMENT_CODE', paymentCodeToken: matchedCode });
      continue;
    }
    if (rowPhone && contentPhoneTokens.indexOf(rowPhone) !== -1) {
      matchedByPhone.push({ rowIdx: j, uuid: rowUuid, method: 'PHONE' });
    }
  }

  var matched = matchedByCode.length > 0 ? matchedByCode : matchedByPhone;

  if (matched.length === 0) {
    updatePaymentState(paymentsSheet, txId, 'NO_MATCH');
    writeSystemLog(ss, 'WARN', 'Không khớp học viên', txId);
  } else if (matched.length > 1) {
    updatePaymentState(paymentsSheet, txId, 'ERROR');
    writeSystemLog(ss, 'ERROR', 'Ambiguous matches: ' + matched.length, txId);
  } else {
    var m = matched[0];
    dataSheet.getRange(m.rowIdx + 1, 16).setValue('PAID');
    markOfficialRegistrationInNextDhm_(ss, dataRows[m.rowIdx][2], lane.titleShort);
    updatePaymentState(paymentsSheet, txId, 'MATCHED', m.uuid);
    enqueueEmail(ss, m.uuid, 'PAID', dataRows[m.rowIdx][2], 'Xác nhận thanh toán ' + lane.titleShort, lane.laneKey);
    var referrerName = dataRows[m.rowIdx][13] || '';
    var paymentRecipients = [].concat(BTC_EMAILS);
    if (referrerName === 'GEM Global') {
      paymentRecipients.push('hang.ho@gemglobal.edu.vn');
    } else if (referrerName === 'Smart Train') {
      paymentRecipients.push('thanh.pham@smarttrain.edu.vn');
    }
    var btcSubject = lane.laneKey === 'dhl'
      ? '[CultureCode] Thông báo BTC: Học viên hoàn tất chi phí hậu cần (catering) - Leadership Workshop (20/09)'
      : ('Thanh toán xác nhận - ' + lane.titleShort);
    enqueueEmail(ss, m.uuid, PAYMENT_BTC_EMAIL_TYPE, paymentRecipients.join(','), btcSubject, lane.laneKey);
    kickEmailQueueSafely_(ss, 'payment:' + txId);
    writeSystemLog(ss, 'INFO', 'Matched via ' + m.method + ': ' + m.uuid, txId);
  }

  return jsonOut({ success: true });
}

function updatePaymentState(sheet, txId, state, matchedUuid) {
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (rows[i][0].toString() === txId) {
      sheet.getRange(i + 1, 6).setValue(state);
      if (matchedUuid) sheet.getRange(i + 1, 7).setValue(matchedUuid);
      return;
    }
  }
}

// ─── DURABLE INBOX ───────────────────────────────────────────
function handleDurableInbox(body, laneKey) {
  var lane = getLaneConfig_(laneKey || detectLaneKeyFromPayload_(body));
  var ss = getSpreadsheet();
  var inbox = ss.getSheetByName(lane.inboxSheetName);
  if (!inbox) {
    inbox = ss.insertSheet(lane.inboxSheetName);
    inbox.appendRow(['Transaction ID','Raw Payload','State','Attempt Count',
      'Last Error','Received At','Processed At']);
    inbox.setFrozenRows(1);
  }
  var txId = (body.id || body.transactionId || '').toString();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var rows = inbox.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (rows[i][0].toString() === txId) {
        inbox.getRange(i + 1, 2).setValue(JSON.stringify(body));
        inbox.getRange(i + 1, 3).setValue('UNPROCESSED');
        inbox.getRange(i + 1, 4).setValue((rows[i][3] || 0) + 1);
        inbox.getRange(i + 1, 6).setValue(new Date());
        return jsonOut({ success: true });
      }
    }
    inbox.appendRow([txId, JSON.stringify(body), 'UNPROCESSED', 0, '', new Date(), '']);
  } finally {
    lock.releaseLock();
  }
  return jsonOut({ success: true });
}

function reprocessDurableInbox() {
  var ss = getSpreadsheet();
  var processed = 0;
  var failed = 0;

  ['dh8', 'dh9', 'dhl', 'dh10', 'dh11'].forEach(function(laneKey) {
    var lane = getLaneConfig_(laneKey);
    var inbox = ss.getSheetByName(lane.inboxSheetName);
    if (!inbox) return;

    var rows = inbox.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var state = rows[i][2];
      if (state !== 'UNPROCESSED' && state !== 'ERROR') continue;

      try {
        var payload = JSON.parse(rows[i][1] || '{}');
        handleSePayWebhook(payload, lane.laneKey);
        inbox.getRange(i + 1, 3).setValue('PROCESSED');
        inbox.getRange(i + 1, 5).setValue('');
        inbox.getRange(i + 1, 7).setValue(new Date());
        processed++;
      } catch (err) {
        failed++;
        inbox.getRange(i + 1, 3).setValue('ERROR');
        inbox.getRange(i + 1, 4).setValue((rows[i][3] || 0) + 1);
        inbox.getRange(i + 1, 5).setValue(err.message);
      }
    }
  });

  writeSystemLog(ss, failed ? 'WARN' : 'INFO', 'Durable inbox reprocess complete',
    'processed=' + processed + ', failed=' + failed);
  return { success: failed === 0, processed: processed, failed: failed };
}

function cleanupProcessedInbox(retentionDays) {
  var ss = getSpreadsheet();
  var days = parseInt(retentionDays, 10);
  if (!days || days < 1) days = 30;

  var cutoff = new Date(new Date().getTime() - days * 24 * 60 * 60000);
  var deleted = 0;

  ['dh8', 'dh9', 'dhl', 'dh10', 'dh11'].forEach(function(laneKey) {
    var inbox = ss.getSheetByName(getLaneConfig_(laneKey).inboxSheetName);
    if (!inbox) return;
    var rows = inbox.getDataRange().getValues();
    for (var i = rows.length - 1; i >= 1; i--) {
      var state = rows[i][2];
      var processedAt = rows[i][6] ? new Date(rows[i][6]) : null;
      if (state === 'PROCESSED' && processedAt && processedAt < cutoff) {
        inbox.deleteRow(i + 1);
        deleted++;
      }
    }
  });

  writeSystemLog(ss, 'INFO', 'Durable inbox retention cleanup', 'deleted=' + deleted + ', retentionDays=' + days);
  return { success: true, deleted: deleted };
}

// ─── EMAIL OUTBOX ─────────────────────────────────────────────
function enqueueEmail(ss, registrationUuid, emailType, recipient, subject, laneKey) {
  var lane = getLaneConfig_(laneKey);
  var outbox = ss.getSheetByName(lane.outboxSheetName);
  if (!outbox) {
    outbox = ss.insertSheet(lane.outboxSheetName);
    outbox.appendRow([
      'Job Key','Registration UUID','Email Type','Recipient','Subject',
      'Lease Owner','State','Attempt Count','Next Attempt At',
      'Lease Expires At','Last Error','Sent At','Template Data','Lane Key'
    ]);
    outbox.setFrozenRows(1);
  }
  var jobKey = lane.laneKey + ':' + registrationUuid + ':' + emailType;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var rows = outbox.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (rows[i][0] === jobKey) return; // đã tồn tại
    }
    outbox.appendRow([
      jobKey, registrationUuid, emailType, recipient, subject,
      '', 'PENDING', 0, new Date(), '', '', '',
      JSON.stringify({ templateType: emailType, registrationUuid: registrationUuid, laneKey: lane.laneKey }),
      lane.laneKey
    ]);
  } finally {
    lock.releaseLock();
  }
}

// ─── EMAIL QUEUE PROCESSOR ────────────────────────────────────
function processEmailQueue() {
  var props = getScriptProperties_();
  if (props.getProperty('KILL_SWITCH_EMAIL') === 'true') return;

  processEmailQueueForLane_('dh8');
  processEmailQueueForLane_('dh9');
  processEmailQueueForLane_('dhl');
  processEmailQueueForLane_('dh10');
  processEmailQueueForLane_('dh11');
}

function processEmailQueueForLane_(laneKey) {
  var props = getScriptProperties_();
  var lane = getLaneConfig_(laneKey);
  var ss = getSpreadsheet();
  var outbox = ss.getSheetByName(lane.outboxSheetName);
  if (!outbox) return;

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var now = new Date();
  var toProcess = [];

  try {
    var rows = outbox.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var state = rows[i][6];
      var nextAt = rows[i][8] ? new Date(rows[i][8]) : null;
      var leaseExp = rows[i][9] ? new Date(rows[i][9]) : null;
      if (state === 'PENDING' ||
          (state === 'RETRY' && nextAt && nextAt <= now) ||
          (state === 'SENDING' && leaseExp && leaseExp <= now)) {
        toProcess.push({ rowNum: i + 1, data: rows[i] });
        if (toProcess.length >= 10) break;
      }
    }

    // Fix Bug #1: tạo leaseOwner trước khi claim, gắn vào mỗi item để dùng khi update
    var leaseOwner = 'worker-' + Utilities.getUuid();
    var leaseExp5 = new Date(now.getTime() + 5 * 60000);
    toProcess.forEach(function(item) {
      outbox.getRange(item.rowNum, 6).setValue(leaseOwner);
      outbox.getRange(item.rowNum, 7).setValue('SENDING');
      outbox.getRange(item.rowNum, 10).setValue(leaseExp5);
      item.claimedLeaseOwner = leaseOwner; // lưu leaseOwner mới claim vào item
    });
  } finally {
    lock.releaseLock();
  }

  var testMode = props.getProperty('TEST_MODE') === 'true';
  var allowlistStr = props.getProperty('RECIPIENT_ALLOWLIST') || '';
  var allowlist = allowlistStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean);

  toProcess.forEach(function(item) {
    var row = item.data;
    var jobKey = row[0];
    var regUuid = row[1];
    var emailType = row[2];
    var recipient = row[3];
    var subject = row[4];
    var leaseOwner = row[5]; // snapshot cũ - không dùng cho update
    var claimedLeaseOwner = item.claimedLeaseOwner; // Fix Bug #1: dùng leaseOwner đã claim
    var attempts = parseInt(row[7]) || 0;
    var maxAttempts = emailType.indexOf('BTC') === 0 ? 5 : 3;

    var recipientCount = (recipient.split(',').length);
    if (getRemainingQuota() < recipientCount + 5) {
      writeSystemLog(ss, 'WARN', 'Quota không đủ, dừng xử lý', jobKey);
      return;
    }

    var toAddress = testMode ? allowlist.join(',') : recipient;
    if (!toAddress) return;

    try {
      var bodyHtml = renderEmailBody(ss, emailType, regUuid, lane.laneKey);
      writeSystemLog(ss, 'INFO', 'Chuẩn bị gửi email', jobKey);
      MailApp.sendEmail({ to: toAddress, subject: subject, htmlBody: bodyHtml });
      updateOutboxRow(outbox, jobKey, claimedLeaseOwner, 'SENT', attempts, null); // Fix Bug #1
    } catch (err) {
      attempts++;
      var nextState = attempts >= maxAttempts ? 'DEAD' : 'RETRY';
      var nextAttempt = new Date(now.getTime() + Math.pow(2, attempts) * 5 * 60000);
      updateOutboxRow(outbox, jobKey, claimedLeaseOwner, nextState, attempts, err.message, nextAttempt); // Fix Bug #1
      writeSystemLog(ss, 'ERROR', 'Lỗi gửi email: ' + err.message, jobKey);
    }
  });
}

function updateOutboxRow(outbox, jobKey, leaseOwner, state, attempts, lastError, nextAttemptAt) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var rows = outbox.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (rows[i][0] === jobKey && rows[i][5] === leaseOwner) {
        outbox.getRange(i + 1, 7).setValue(state);
        outbox.getRange(i + 1, 8).setValue(attempts);
        if (nextAttemptAt) outbox.getRange(i + 1, 9).setValue(nextAttemptAt);
        if (lastError) outbox.getRange(i + 1, 11).setValue(lastError);
        if (state === 'SENT') outbox.getRange(i + 1, 12).setValue(new Date());
        return;
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function getEmailOutboxSummary_(ss, laneKey) {
  var outbox = ss.getSheetByName(getLaneConfig_(laneKey || 'dh8').outboxSheetName);
  var summary = { total: 0, states: {} };
  if (!outbox) return summary;
  var rows = outbox.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    var state = rows[i][6] || '(blank)';
    summary.total++;
    summary.states[state] = (summary.states[state] || 0) + 1;
  }
  return summary;
}

function kickEmailQueueSafely_(ss, detail) {
  // Chỉ tối ưu hóa đối với luồng đăng ký mới (registration) để bảo vệ trải nghiệm học viên
  if (detail && detail.indexOf('registration:') === 0) {
    try {
      var triggerInfo = getProcessEmailQueueTriggerInfo_();
      if (triggerInfo.present && triggerInfo.count >= 1) {
        writeSystemLog(ss, 'INFO', 'Bỏ qua kích hoạt email đồng bộ (Trigger hoạt động tốt)', detail);
        return; // Thoát ngay, nhường việc gửi email cho trigger chạy ngầm xử lý sau ít giây
      } else {
        writeSystemLog(ss, 'WARN', 'Trigger thiếu hoặc lỗi, chạy đồng bộ làm fallback phòng mất email', detail);
      }
    } catch (e_trigger) {
      writeSystemLog(ss, 'ERROR', 'Lỗi kiểm tra trigger, chạy đồng bộ làm fallback', detail + ' | Err: ' + e_trigger.message);
    }
  }

  // Thực hiện xử lý gửi thư ngay lập tức (cho webhook payment hoặc khi trigger bị lỗi/thiếu)
  try {
    processEmailQueue();
  } catch (err) {
    writeSystemLog(ss, 'ERROR', 'Inline email queue kick failed: ' + err.message, detail || '');
  }
}

function escapeHtml_(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getRegistrationEmailData_(ss, regUuid, laneKey) {
  var lane = getLaneConfig_(laneKey);
  var dataSheet = ss.getSheetByName(lane.dataSheetName);
  var data = {
    name: '(Học viên)',
    email: '',
    phone: '',
    company: '',
    paymentStatus: '',
    paymentCode: '',
    laneKey: lane.laneKey
  };
  if (dataSheet) {
    var rows = dataSheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (rows[i][17] === regUuid) {
        data.name = rows[i][1] || data.name;
        data.email = rows[i][2] || '';
        data.phone = normalizePhone(rows[i][3] || '');
        data.company = rows[i][5] || '';
        data.paymentStatus = rows[i][15] || '';
        data.learningLocation = rows[i][18] || '';
        data.paymentCode = getPaymentCodeInfo_(data.phone, regUuid, lane.laneKey).paymentCode;
        break;
      }
    }
  }
  return data;
}

function renderEmailShell_(title, preheader, bodyHtml) {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>' +
    'body { font-family: "Segoe UI", Arial, sans-serif; line-height: 1.6; color: #333333; margin: 0; padding: 0; background-color: #eae6df; } ' +
    '.container { max-width: 600px; margin: 30px auto; background: #ffffff; border-radius: 12px; border: 1px solid #d1c9bd; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.08); } ' +
    '.header { background-color: #1a1a1a; padding: 35px 25px; text-align: center; color: #ffffff; } ' +
    '.header img { width: 120px; height: auto; display: block; margin: 0 auto; border-radius: 8px; } ' +
    '.header h1 { margin: 15px 0 0 0; font-size: 22px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; } ' +
    '.header p { margin: 8px 0 0 0; opacity: 0.8; font-size: 13px; font-weight: 500; line-height: 1.5; color: #aaaaaa; } ' +
    '.content { padding: 35px 30px; background-color: #ffffff; } ' +
    '.greeting { font-size: 16px; font-weight: bold; margin-bottom: 15px; color: #1a1a1a; } ' +
    '.paragraph { margin-bottom: 15px; text-align: justify; font-size: 14.5px; color: #444444; } ' +
    '.event-box { background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 20px; margin: 25px 0; position: relative; } ' +
    '.event-badge { display: inline-block; font-size: 10px; font-weight: bold; text-transform: uppercase; background-color: #dbeafe; color: #1e40af; padding: 3px 8px; border-radius: 4px; margin-bottom: 10px; } ' +
    '.event-title { font-size: 18px; font-weight: bold; color: #1d4ed8; margin: 0 0 10px 0; } ' +
    '.event-detail { font-size: 14px; margin: 6px 0; color: #374151; } ' +
    '.event-detail strong { color: #111827; } ' +
    '.event-link { display: inline-block; margin-top: 12px; color: #1d4ed8; font-weight: bold; text-decoration: underline; font-size: 13.5px; } ' +
    '.footer { background-color: #ffffff; padding: 25px 30px; border-top: 1px solid #f3f4f6; } ' +
    '.footer-table { width: 100%; border-collapse: collapse; } ' +
    '.footer-left { text-align: left; vertical-align: top; } ' +
    '.footer-right { text-align: right; vertical-align: top; width: 100px; } ' +
    '.footer-logo { width: 90px; height: auto; display: block; margin-left: auto; border-radius: 4px; } ' +
    '.closing { font-size: 14.5px; font-weight: bold; color: #1a1a1a; margin: 0; } ' +
    '.team-name { font-size: 14.5px; font-weight: bold; color: #1a1a1a; margin: 4px 0 0 0; } ' +
    '.box { background:#f8fafc; border:1px solid #e5e7eb; border-radius:10px; padding:16px; margin:16px 0; } ' +
    '.success { background:#ecfdf5; border-color:#a7f3d0; } ' +
    '.warning { background:#fffbeb; border-color:#fde68a; } ' +
    '.code { font-family:Consolas,monospace; font-weight:700; background:#e5e7eb; border-radius:6px; padding:3px 7px; color:#b91c1c; } ' +
    '.btn { display:inline-block; background:#0068ff; color:#fff!important; text-decoration:none; font-weight:700; border-radius:9px; padding:12px 18px; }' +
    '</style></head><body>' +
    '<div class="container">' +
      '<div class="header">' +
        '<img src="https://culturecode-feedforward.vercel.app/assets/culturecode-logo-dark.jpg" alt="CultureCode Logo" width="120" style="width: 120px !important; max-width: 120px !important; height: auto !important; display: block; margin: 0 auto; border-radius: 8px;" />' +
        '<h1>' + escapeHtml_(title) + '</h1>' +
        '<p>' + escapeHtml_(preheader) + '</p>' +
      '</div>' +
      '<div class="content">' + bodyHtml + '</div>' +
      '<div class="footer" style="background-color: #ffffff; padding: 25px 30px; border-top: 1px solid #f3f4f6;">' +
        '<table class="footer-table" style="width: 100%; border-collapse: collapse;"><tr>' +
          '<td class="footer-left" style="text-align: left; vertical-align: top;">' +
            '<p class="closing" style="margin: 0; color: #4b5563; font-size: 14px;">Trân trọng,</p>' +
            '<p class="team-name" style="margin: 4px 0 8px 0; font-size: 15px; font-weight: bold; color: #1a1a1a;">CultureCode Team</p>' +
            '<p style="margin: 0; font-size: 13px; line-height: 1.6; color: #6b7280;">' +
              '🌐 Website: <a href="https://culturecode-feedforward.vercel.app/" target="_blank" style="color: #0f766e; text-decoration: none; font-weight: 500;">culturecode-feedforward.vercel.app</a><br>' +
              '🔗 LinkedIn: <a href="https://www.linkedin.com/company/culturecodecommunity" target="_blank" style="color: #0f766e; text-decoration: none; font-weight: 500;">CultureCode Community</a>' +
            '</p>' +
          '</td>' +
          '<td class="footer-right" style="text-align: right; vertical-align: top; width: 100px;">' +
            '<img src="https://culturecode-feedforward.vercel.app/assets/culturecode-logo-light.jpg" alt="CultureCode Logo" width="90" style="width: 90px !important; max-width: 90px !important; height: auto !important; display: block; margin-left: auto; border-radius: 4px;" class="footer-logo" />' +
          '</td>' +
        '</tr></table>' +
      '</div>' +
    '</div></body></html>';
}

// ─── EMAIL RENDERER (PII Minimization) ───────────────────────
function renderEmailBody(ss, emailType, regUuid, laneKey) {
  var lane = getLaneConfig_(laneKey);
  var data = getRegistrationEmailData_(ss, regUuid, lane.laneKey);
  var name = escapeHtml_(data.name);
  var paymentCode = escapeHtml_(data.paymentCode || (lane.paymentPrefix + '...'));
  var paymentConfig = getPaymentConfig_(lane.laneKey);
  var paymentAmountLabel = escapeHtml_(formatVndAmount_(paymentConfig.amount) + 'đ');
  var paymentAccountLabel = escapeHtml_(paymentConfig.accountLabel);
  var paymentQrUrl = escapeHtml_(buildPaymentQrUrl_(data.paymentCode || '', lane.laneKey));
  var paymentResumeUrl = escapeHtml_(buildPaymentResumeUrl_(regUuid, data.paymentCode || '', lane.laneKey));

  if (emailType === 'CHECKIN') {
    var checkinUrl = 'https://delivering-happiness.vercel.app/checkin.html?email=' + encodeURIComponent(data.email) + '&name=' + encodeURIComponent(name);
    return renderEmailShell_(
      lane.titleShort + ' - Xác nhận thông tin trước buổi học',
      'Chuẩn bị tham dự ' + lane.titleShort,
      '<div class="greeting">Thân gửi Anh/Chị ' + name + ',</div>' +
      '<p class="paragraph">Chương trình ' + escapeHtml_(lane.titleShort) + ' sắp diễn ra. Để việc đón tiếp và chuẩn bị tài liệu tại bàn đón tiếp được chu đáo và nhanh chóng, Anh/Chị vui lòng hoàn tất thông tin trước buổi học tại liên kết bên dưới:</p>' +
      '<p><a class="btn" href="' + checkinUrl + '" target="_blank">Xác nhận thông tin tham dự</a></p>' +
      '<div class="event-box" style="margin-top: 25px;"><div class="event-title">📌 Lưu ý:</div><div class="event-detail">Những thông tin này giúp CultureCode Team hiểu rõ hơn kỳ vọng của Anh/Chị và chuẩn bị tài liệu học tập phù hợp nhất.</div></div>'
    );
  }

  if (emailType === 'PENDING') {
    var pendingScheduleBlock = (lane.scheduleLabel || lane.venueLabel)
      ? '<div class="event-box">' +
        '<div class="event-title">Thông tin chương trình</div>' +
        (lane.scheduleLabel ? '<div class="event-detail"><strong>Thời gian tập trung:</strong> ' + escapeHtml_(lane.scheduleLabel) + '</div>' : '') +
        (lane.onlineSessionLabel ? '<div class="event-detail"><strong>Phiên khởi động:</strong> ' + escapeHtml_(lane.onlineSessionLabel) + '</div>' : '') +
        (lane.venueLabel ? '<div class="event-detail"><strong>Địa điểm:</strong> ' + escapeHtml_(lane.venueLabel) + '</div>' : '') +
        '</div>'
      : '';
    return renderEmailShell_(
      lane.titleShort + ' - Xác nhận đăng ký',
      'CultureCode Team đã nhận được thông tin đăng ký của Anh/Chị',
      '<div class="greeting">Thân gửi Anh/Chị ' + name + ',</div>' +
      '<p class="paragraph">CultureCode Team đã nhận được thông tin đăng ký khóa ' + escapeHtml_(lane.classLabel) + ' của Anh/Chị.</p>' +
      pendingScheduleBlock +
      '<div class="event-box" style="background-color: #fffbeb; border-color: #fde68a;"><div class="event-title" style="color: #b45309;">Bước tiếp theo:</div><div class="event-detail">Anh/Chị vui lòng hoàn tất chi phí hậu cần theo thông tin dưới đây để giữ chỗ chính thức.</div></div>' +
      '<div class="event-box" style="background-color: #f8fafc; border-color: #e5e7eb;">' +
      '<div class="event-detail"><strong>Chi phí hậu cần:</strong> ' + paymentAmountLabel + ' / học viên</div>' +
      '<div class="event-detail"><strong>Tài khoản nhận:</strong> ' + paymentAccountLabel + '</div>' +
      '<div class="event-detail"><strong>Nội dung chuyển khoản:</strong> <span class="code">' + paymentCode + '</span></div>' +
      '</div>' +
      (paymentQrUrl
        ? '<div style="text-align:center; margin:20px 0;">' +
          '<img src="' + paymentQrUrl + '" alt="QR thanh toán ' + escapeHtml_(lane.titleShort) + '" width="260" style="display:block; width:100%; max-width:260px !important; margin:0 auto; background:#ffffff; border:1px solid #e5e7eb; border-radius:12px; padding:10px;">' +
          '</div>'
        : '') +
      '<p><a class="btn" href="' + paymentResumeUrl + '" target="_blank">Mở lại trang thanh toán</a></p>' +
      '<p style="font-size:13px; color:#6b7280; font-style: italic;">Anh/Chị có thể mở liên kết này trên thiết bị khác để xem lại mã QR và theo dõi trạng thái thanh toán.</p>' +
      '<p class="paragraph">Sau khi hệ thống ghi nhận chuyển khoản thành công, Anh/Chị sẽ nhận được email xác nhận chỗ tham dự chính thức kèm liên kết tham gia nhóm Zalo lớp ' + escapeHtml_(lane.titleShort) + ' ' + escapeHtml_(lane.cityLabel) + '.</p>'
    );
  }
  if (emailType === 'PAID') {
    var paidScheduleBlock = (lane.scheduleLabel || lane.venueLabel)
      ? '<div class="event-box">' +
        '<div class="event-title">Lịch học &amp; Địa điểm</div>' +
        (lane.scheduleLabel ? '<div class="event-detail"><strong>Thời gian tập trung:</strong> ' + escapeHtml_(lane.scheduleLabel) + '</div>' : '') +
        (lane.onlineSessionLabel ? '<div class="event-detail"><strong>Phiên khởi động:</strong> ' + escapeHtml_(lane.onlineSessionLabel) + '</div>' : '') +
        (lane.venueLabel ? '<div class="event-detail"><strong>Địa điểm:</strong> ' + escapeHtml_(lane.venueLabel) + '</div>' : '') +
        '</div>'
      : '';
    return renderEmailShell_(
      lane.titleShort + ' - Đã xác nhận thanh toán',
      'Hệ thống đã ghi nhận thanh toán chi phí hậu cần của Anh/Chị',
      '<div class="greeting">Thân gửi Anh/Chị ' + name + ',</div>' +
      '<div class="box success"><strong>Chúc mừng Anh/Chị!</strong><br>Hệ thống đã ghi nhận thanh toán chi phí hậu cần thành công. Đăng ký tham dự ' + escapeHtml_(lane.classLabel) + ' của Anh/Chị đã được xác nhận chính thức.</div>' +
      paidScheduleBlock +
      '<p class="paragraph">Anh/Chị vui lòng tham gia nhóm Zalo lớp ' + escapeHtml_(lane.titleShort) + ' ' + escapeHtml_(lane.cityLabel) + ' để nhận thông báo từ CultureCode Team, cập nhật tài liệu học tập và kết nối cùng lớp học:</p>' +
      '<p><a class="btn" href="' + escapeHtml_(lane.zaloGroupUrl) + '" target="_blank">Tham gia nhóm Zalo lớp ' + escapeHtml_(lane.titleShort) + ' ' + escapeHtml_(lane.cityLabel) + '</a></p>' +
      '<div class="box"><strong>Lưu ý nhanh:</strong><br>CultureCode Team sẽ tiếp tục gửi thông tin hướng dẫn và chuẩn bị trước ngày học qua email này và nhóm Zalo của lớp.</div>'
    );
  }
  if (emailType === 'BTC' || emailType === 'BTC_PAID') {
    var isPaidNotice = emailType === 'BTC_PAID';
    var dataSheet = ss.getSheetByName(lane.dataSheetName);
    var paidCount = getRegistrationPaidCount_(dataSheet);

    if (lane.laneKey === 'dhl') {
      var dhlTitle = isPaidNotice
        ? 'Leadership Workshop - Thông báo hoàn tất chi phí hậu cần (catering)'
        : 'Leadership Workshop - Thông báo đăng ký mới';
      var dhlPreheader = isPaidNotice
        ? 'Học viên ' + name + ' đã hoàn tất chi phí hậu cần (catering)'
        : 'Có học viên vừa xác nhận thông tin tham dự';

      var dhlBody =
        '<div class="greeting">Kính gửi Ban Tổ Chức,</div>' +
        '<div class="badge-congrats" style="display:inline-block; background-color:' + (isPaidNotice ? '#dcfce7' : '#fef3c7') + '; color:' + (isPaidNotice ? '#166534' : '#92400e') + '; border:1px solid ' + (isPaidNotice ? '#bbf7d0' : '#fde68a') + '; padding:6px 12px; border-radius:6px; font-size:13px; font-weight:700; margin-bottom:18px; text-transform:uppercase;">' +
        (isPaidNotice ? '✓ Học viên đã hoàn tất chi phí hậu cần (catering) Leadership' : '📌 Học viên đã xác nhận tham dự (Chờ thanh toán)') +
        '</div>' +
        '<div class="event-box" style="background-color:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:20px; margin:20px 0;">' +
        '<div class="event-title" style="font-size:16px; font-weight:bold; color:#1d4ed8; margin-bottom:10px;">📋 Chi tiết thông tin học viên:</div>' +
        '<div class="event-detail"><strong>Họ và tên:</strong> ' + name + '</div>' +
        '<div class="event-detail"><strong>Số điện thoại:</strong> ' + escapeHtml_(data.phone) + '</div>' +
        '<div class="event-detail"><strong>Email:</strong> ' + escapeHtml_(data.email) + '</div>' +
        (data.company ? '<div class="event-detail"><strong>Đơn vị / Công ty:</strong> ' + escapeHtml_(data.company) + '</div>' : '') +
        '<div class="event-detail"><strong>Khoản thu:</strong> Chi phí hậu cần &amp; in ấn tài liệu (catering): <strong>250,000 VNĐ</strong></div>' +
        '<div class="event-detail"><strong>Mã chuyển khoản:</strong> <span style="font-family:monospace; font-weight:bold; color:#0f766e; background:#f0fdf4; padding:2px 6px; border-radius:4px;">' + paymentCode + '</span></div>' +
        '<div class="event-detail"><strong>Trạng thái:</strong> ' + (isPaidNotice ? '<span style="color:#16a34a; font-weight:bold;">PAID (Đã khớp lệnh SePay)</span>' : '<span style="color:#d97706; font-weight:bold;">PENDING (Đang chờ thanh toán)</span>') + '</div>' +
        '</div>' +
        '<div class="event-box" style="background-color:#fefce8; border:1px solid #fef08a; border-radius:8px; padding:15px 20px; margin:15px 0;">' +
        '<div style="font-size:14px; color:#854d0e;">' +
        '📊 <strong>Tiến độ hoàn tất chi phí hậu cần (catering):</strong> Đã có <strong>' + paidCount + ' / 22</strong> học viên chính thức hoàn thành chi phí hậu cần cho khóa <strong>Leadership (20/09/2026)</strong>.' +
        '</div>' +
        '</div>' +
        '<p class="paragraph" style="font-size:13.5px; color:#6b7280; font-style:italic; margin-top:15px;">Email này được gửi tự động từ hệ thống Delivering Happiness khi có cập nhật trạng thái từ học viên.</p>';

      return renderEmailShell_(dhlTitle, dhlPreheader, dhlBody);
    }

    return renderEmailShell_(
      lane.titleShort + ' - Thông báo nội bộ BTC',
      isPaidNotice ? 'Học viên vừa hoàn tất thanh toán' : 'Cập nhật trạng thái đăng ký học viên',
      '<div class="event-box">' +
      '<div class="event-title">Thông tin học viên (' + escapeHtml_(lane.titleShort) + ')</div>' +
      '<div class="event-detail"><strong>Họ và tên:</strong> ' + name + '</div>' +
      '<div class="event-detail"><strong>Số điện thoại:</strong> ' + escapeHtml_(data.phone) + '</div>' +
      '<div class="event-detail"><strong>Email:</strong> ' + escapeHtml_(data.email) + '</div>' +
      (lane.cityLabel ? '<div class="event-detail"><strong>Khu vực:</strong> ' + escapeHtml_(lane.cityLabel) + '</div>' : '') +
      '<div class="event-detail"><strong>Trạng thái thanh toán:</strong> ' + escapeHtml_(data.paymentStatus) + '</div>' +
      '</div>' +
      (isPaidNotice ? '<p class="paragraph"><strong>Cập nhật:</strong> Học viên đã hoàn tất thanh toán chi phí hậu cần.</p>' : '') +
      '<p class="paragraph">Tổng số học viên đã hoàn tất thanh toán của ' + escapeHtml_(lane.titleShort) + ': <strong>' + paidCount + ' người</strong>.</p>' +
      '<p style="font-size:12px; color:#6b7280;">Mã tham chiếu: ' + escapeHtml_(regUuid) + '</p>'
    );
  }
  return '<p>Email notification - ' + escapeHtml_(lane.titleShort) + '</p>';
}

// ─── HELPER ──────────────────────────────────────────────────
function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ─── CHECKIN SERVICES ────────────────────────────────────────
function handleCheckin(data, laneKey) {
  var lane = getLaneConfig_(laneKey);
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(lane.dataSheetName);
  if (!sheet) return jsonOut({ success: false, error: 'SHEET_NOT_FOUND' });

  var email = (data.email || '').toString().trim().toLowerCase();
  if (!email) return jsonOut({ success: false, error: 'MISSING_EMAIL' });

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var dataRows = sheet.getDataRange().getValues();
    var rowIndex = -1;
    for (var i = 1; i < dataRows.length; i++) {
      if (String(dataRows[i][2]).trim().toLowerCase() === email) {
        rowIndex = i + 1;
        break;
      }
    }

    if (rowIndex === -1) {
      return jsonOut({ success: false, error: 'EMAIL_NOT_FOUND' });
    }

    if (data.linkedin) sheet.getRange(rowIndex, 5).setValue(data.linkedin);
    if (data.company) sheet.getRange(rowIndex, 6).setValue(data.company);
    if (data.jobTitle) sheet.getRange(rowIndex, 7).setValue(data.jobTitle);
    if (data.companySize) sheet.getRange(rowIndex, 8).setValue(data.companySize);
    if (data.sourceHearing) sheet.getRange(rowIndex, 9).setValue(data.sourceHearing);
    if (data.attendedPrograms) sheet.getRange(rowIndex, 10).setValue(data.attendedPrograms);
    if (data.purpose) sheet.getRange(rowIndex, 11).setValue(data.purpose);
    if (data.happinessKnowledge) sheet.getRange(rowIndex, 12).setValue(data.happinessKnowledge);
    if (data.expectations) sheet.getRange(rowIndex, 13).setValue(data.expectations);

    return jsonOut({ success: true, message: 'CHECKIN_SUCCESS' });
  } finally {
    lock.releaseLock();
  }
}

function sendPersonalizedEmails(laneKey) {
  var lane = getLaneConfig_(laneKey || 'dh8');
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(lane.dataSheetName);
  if (!sheet) return 'Sheet not found';
  
  var dataRows = sheet.getDataRange().getValues();
  var count = 0;
  for (var i = 1; i < dataRows.length; i++) {
    var email = String(dataRows[i][2]).trim();
    var status = String(dataRows[i][15]).trim().toUpperCase(); 
    var uuid = String(dataRows[i][17]).trim(); 
    
    if (email && status === 'PAID') {
      enqueueEmail(ss, uuid, 'CHECKIN', email, 'Thông tin Check-in ' + lane.titleShort + ' (Vui lòng điền trước sự kiện)', lane.laneKey);
      count++;
    }
  }
  return 'Đã đưa ' + count + ' email check-in vào hàng đợi.';
}

// ─── PERSONAL VALUES ASSESSMENT SERVICES ─────────────────────
function handlePersonalValuesSubmission(body) {
  var ss = getSpreadsheet();
  var props = getScriptProperties_();
  
  // 1. Kill switch
  if (props.getProperty('KILL_SWITCH_PV') === 'true') {
    return { success: false, error: 'PV_DISABLED', message: 'Hệ thống khảo sát đang tạm đóng. Vui lòng liên hệ BTC.' };
  }
  
  // 2. Input validation
  var fullName = (body.fullName || '').trim();
  var email = (body.email || '').trim();
  var rankedDataStr = body.rankedData || '';
  var duelHistoryStr = body.duelHistory || '';
  
  if (!fullName || fullName.length > 100) {
    return { success: false, error: 'INVALID_NAME', message: 'Họ và tên không hợp lệ hoặc quá dài.' };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { success: false, error: 'INVALID_EMAIL', message: 'Địa chỉ Email không hợp lệ.' };
  }
  
  // CAPTCHA verification
  var num1 = parseInt(body.num1, 10);
  var num2 = parseInt(body.num2, 10);
  var captchaAnswer = parseInt(body.captchaAnswer, 10);
  var captchaToken = parseInt(body.captchaToken, 10);
  
  if (isNaN(num1) || isNaN(num2) || isNaN(captchaAnswer) || isNaN(captchaToken)) {
    return { success: false, error: 'INVALID_CAPTCHA_INPUT', message: 'Thiếu thông tin xác minh người dùng.' };
  }
  
  var expectedToken = (num1 * 3 + num2 * 7) ^ 90;
  if (captchaToken !== expectedToken || captchaAnswer !== (num1 + num2)) {
    return { success: false, error: 'CAPTCHA_FAILED', message: 'Mã xác minh không chính xác.' };
  }
  
  // 3. Parse and validate rankedData
  var parsedRanked = [];
  try {
    parsedRanked = JSON.parse(rankedDataStr);
  } catch(e) {
    return { success: false, error: 'INVALID_RANKED_JSON', message: 'Dữ liệu xếp hạng không hợp lệ.' };
  }
  
  if (!Array.isArray(parsedRanked) || parsedRanked.length !== 7) {
    return { success: false, error: 'INVALID_RANKED_SIZE', message: 'Báo cáo bắt buộc phải chứa đúng 7 giá trị.' };
  }
  
  for (var i = 0; i < parsedRanked.length; i++) {
    var item = parsedRanked[i];
    if (!item.name || typeof item.name !== 'string') {
      return { success: false, error: 'INVALID_RANKED_ITEM', message: 'Tên giá trị không hợp lệ.' };
    }
    item.score = parseInt(item.score, 10);
    if (isNaN(item.score) || item.score < 0 || item.score > 6) {
      return { success: false, error: 'INVALID_RANKED_SCORE', message: 'Điểm số của giá trị không hợp lệ.' };
    }
    // Escape HTML for security
    item.name = escapeHtml_(item.name);
    item.details = escapeHtml_(item.details || item.desc || '');
  }
  
  // 4. Rate Limiting by Email (Max 3 submissions in 5 minutes)
  var sheetName = 'PV_Data';
  var sheet = ss.getSheetByName(sheetName);
  
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow([
      'Timestamp', 
      'Full Name', 
      'Email', 
      'Top 7 Values (Ranked)', 
      'Duel History (JSON)'
    ]);
    sheet.getRange(1, 1, 1, 5).setFontWeight('bold').setBackground('#f59e0b');
    sheet.setFrozenRows(1);
  } else {
    var now = new Date();
    var fiveMinsAgo = new Date(now.getTime() - 5 * 60 * 1000);
    var emailSubmissions = 0;
    var rows = sheet.getDataRange().getValues();
    for (var j = rows.length - 1; j >= 1; j--) {
      var rowEmail = rows[j][2];
      var rowTime = rows[j][0] ? new Date(rows[j][0]) : null;
      if (rowEmail === email && rowTime && rowTime >= fiveMinsAgo) {
        emailSubmissions++;
        if (emailSubmissions >= 3) {
          return { success: false, error: 'RATE_LIMIT_EXCEEDED', message: 'Bạn đã gửi yêu cầu quá nhiều lần. Vui lòng thử lại sau ít phút.' };
        }
      }
    }
  }
  
  // 5. Append to sheet (Write to Sheet)
  var timestamp = new Date();
  var escapedFullName = escapeHtml_(fullName);
  var escapedEmail = escapeHtml_(email);
  
  var rankedDisplay = parsedRanked.map(function(item, idx) {
    return (idx + 1) + '. ' + item.name + ' (' + item.score + 'đ)';
  }).join(', ');
  
  if (duelHistoryStr.length > 5000) {
    duelHistoryStr = duelHistoryStr.substring(0, 5000);
  }
  var escapedDuelHistoryStr = escapeHtml_(duelHistoryStr);
  
  sheet.appendRow([
    timestamp,
    escapedFullName,
    escapedEmail,
    rankedDisplay,
    escapedDuelHistoryStr
  ]);
  
  // 6. Quota check & Send Email
  var emailSent = false;
  var emailMessage = '';
  
  var killEmail = props.getProperty('KILL_SWITCH_EMAIL') === 'true';
  if (killEmail) {
    writeSystemLog(ss, 'INFO', 'KILL_SWITCH_EMAIL is true, skipping PV email to ' + escapedEmail);
    emailMessage = 'Gửi email tạm tắt từ hệ thống.';
  } else if (getRemainingQuota() < 5) {
    writeSystemLog(ss, 'WARN', 'Daily email quota low, skipping PV email to ' + escapedEmail);
    emailMessage = 'Hạn mức gửi thư của hệ thống đã hết hôm nay. Kết quả vẫn được ghi nhận.';
  } else {
    try {
      sendPersonalValuesEmail(escapedEmail, escapedFullName, parsedRanked);
      emailSent = true;
    } catch(mailErr) {
      writeSystemLog(ss, 'ERROR', 'Failed to send PV email to ' + escapedEmail, mailErr.message);
      emailMessage = 'Gửi email gặp lỗi: ' + mailErr.message;
    }
  }
  
  return { 
    success: true, 
    emailSent: emailSent, 
    emailMessage: emailMessage,
    message: emailSent ? 'Đã gửi báo cáo! Vui lòng kiểm tra hộp thư của bạn sau vài phút.' : ('Đăng ký thành công. ' + emailMessage)
  };
}

function calculateSchwartzDimensions(ranked) {
  var mapping = {
    "Thành tựu": "SE", "Sự thăng tiến": "SE", "Thu nhập cao": "SE", "Tính Độc Lập": "SE", "Lãnh đạo": "SE", "Được ghi nhận": "SE", "Thành công": "SE", "Nổi tiếng": "SE", "Độc lập": "SE", "Ảnh hưởng": "SE", "Sức mạnh": "SE", "Thanh thế": "SE", "Chất lượng làm việc": "SE", "Tài sản": "SE", "Cạnh tranh": "SE",
    "Phiêu lưu": "OC", "Sự tự chủ": "OC", "Sự sáng tạo": "OC", "Sự đa dạng": "OC", "Linh hoạt/Thích ứng": "OC", "Tự do": "OC", "Sự hài hước": "OC", "Học tập, phát triển": "OC", "Tự khám phá": "OC", "Niềm vui": "OC", "Tiến bộ": "OC", "Mạo hiểm": "OC", "Cảm nhận về nghệ thuật": "OC", "Sáng tạo": "OC", "Học văn": "OC", "Phát triển cá nhân": "OC", "Thoải mái": "OC",
    "Tình cảm": "ST", "Sự cân bằng": "ST", "Gắn kết cộng đồng": "ST", "Gắn kết gia đình": "ST", "Sự phục vụ": "ST", "Làm việc nhóm": "ST", "Bao dung/Tha thứ": "ST", "Tình bạn": "ST", "Sự bình đẳng": "ST", "Sự cống hiến": "ST", "Lãng mạn": "ST", "Đóng góp": "ST", "Hợp tác": "ST", "Công bằng": "ST", "Hạnh phúc gia đình": "ST", "Tha thứ": "ST", "Giúp đỡ": "ST", "Lòng khoan dung": "ST", "Tính phong phú": "ST",
    "Sự cam kết": "CO", "Sự tự tin": "CO", "Sức khoẻ": "CO", "Sức khỏe": "CO", "Sự trung thực": "CO", "Môi trường làm việc": "CO", "Năng suất": "CO", "Tôn giáo/Tín ngưỡng": "CO", "Sự an toàn": "CO", "An toàn": "CO", "Bình yên": "CO", "Trí tuệ": "CO", "Lòng dũng cảm": "CO", "Tính dũng cảm": "CO", "Tự kỷ luật": "CO", "Trách nhiệm": "CO", "Kiềm chế": "CO", "Bảo đảm kinh tế": "CO", "Sự tĩnh tâm": "CO", "Sự chính trực": "CO", "Trung thành": "CO", "Trật tự": "CO", "Tôn trọng bản thân": "CO", "Tâm linh": "CO", "Chính thống": "CO"
  };

  var scores = { ST: 0, SE: 0, OC: 0, CO: 0 };
  var total = 0;

  if (!Array.isArray(ranked)) {
    return { selfTranscendence: 25, selfEnhancement: 25, opennessToChange: 25, conservation: 25 };
  }

  ranked.forEach(function(item) {
    if (item && item.name) {
      var dim = mapping[item.name];
      if (dim) {
        var scoreVal = Number(item.score);
        if (!isNaN(scoreVal)) {
          scores[dim] += scoreVal;
          total += scoreVal;
        }
      }
    }
  });

  if (total === 0) {
    return { selfTranscendence: 25, selfEnhancement: 25, opennessToChange: 25, conservation: 25 };
  }

  return {
    selfTranscendence: Math.round((scores.ST / total) * 100),
    selfEnhancement: Math.round((scores.SE / total) * 100),
    opennessToChange: Math.round((scores.OC / total) * 100),
    conservation: Math.round((scores.CO / total) * 100)
  };
}

function sendPersonalValuesEmail(recipientEmail, fullName, parsedRanked) {
  var props = getScriptProperties_();
  var ss = getSpreadsheet();
  
  var testMode = props.getProperty('TEST_MODE') === 'true';
  var allowlistStr = props.getProperty('RECIPIENT_ALLOWLIST') || '';
  var allowlist = allowlistStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean);
  
  var toAddress = testMode ? allowlist.join(',') : recipientEmail;
  if (!toAddress) {
    writeSystemLog(ss, 'WARN', 'Skipping PV email: testMode is true but RECIPIENT_ALLOWLIST is empty');
    return;
  }
  
  var subject = '[Delivering Happiness] La Bàn Giá Trị Cốt Lõi Của Bạn';
  
  var valuesHtml = parsedRanked.map(function(item, index) {
    var desc = item.details || '';
    return '<tr style="border-bottom: 1px solid rgba(0,0,0,0.05);">' +
           '<td style="padding: 10px; font-weight: bold; color: #ea580c; width: 40px;">#' + (index + 1) + '</td>' +
           '<td style="padding: 10px; font-weight: bold; color: #1c1917;">' + item.name + '</td>' +
           '<td style="padding: 10px; color: #ea580c; font-weight: bold; text-align: center; width: 60px;">' + item.score + ' đ</td>' +
           '<td style="padding: 10px; color: #44403c; font-size: 0.9rem;">' + desc + '</td>' +
           '</tr>';
  }).join('');
  
  // [YC-1 DISABLED 2026-07-17] Schwartz đã được thay thế bằng Ý Nghĩa La Bàn trong email
  // var dimensions = calculateSchwartzDimensions(parsedRanked);
  // var dimensionsHtml = '<div ...>...</div>';

  // [YC-1 MỚI] Ý Nghĩa La Bàn Giá Trị — thay thế Schwartz
  var explanationHtml =
    '<div style="background-color: #ffffff; border: 1px solid #f3f3f3; border-radius: 12px; padding: 20px; margin-top: 25px; text-align: left; font-family: sans-serif; font-size: 14px; line-height: 1.6; color: #333333;">' +
    '<h3 style="color: #ea580c; margin-top: 0; margin-bottom: 15px; font-size: 16px; font-weight: bold;">💡 Ý Nghĩa La Bàn Giá Trị Của Bạn</h3>' +
    '<p style="margin-bottom: 15px;">Chúc mừng Anh/Chị đã hoàn thành bài khảo sát La Bàn Giá Trị. Kết quả dưới đây phản ánh các giá trị ưu tiên của Anh/Chị theo mô hình Delivering Happiness:</p>' +
    '<ul style="padding-left: 20px; margin: 0;">' +
    '<li style="margin-bottom: 10px;"><strong>Giá trị thực tế vs. Giá trị tuyên bố:</strong> Bài đối kháng giúp Anh/Chị nhìn rõ lựa chọn ưu tiên thực tế thay vì những giá trị trên lý thuyết. Hãy nhớ công thức: <em>La bàn (Định hướng) + Đồng hồ (Thời gian) = Giá trị thực tế</em>. Nhìn thẳng vào giá trị thật giúp ta bớt áp lực phải gồng mình theo kỳ vọng bên ngoài.</li>' +
    '<li style="margin-bottom: 10px;"><strong>Những khoảnh khắc quyết định:</strong> 21 lần so sánh vừa qua mô phỏng các tình huống phải chọn lựa trong đời sống. Điều gì thực sự quan trọng với mỗi người thường bộc lộ rõ nhất khi ta buộc phải đặt hai điều tốt lên bàn cân.</li>' +
    '<li style="margin-bottom: 10px;"><strong>Sự đồng bộ &amp; Cảm giác thuộc về:</strong> Khi hiểu rõ giá trị cốt lõi của mình, Anh/Chị dễ tìm thấy điểm chung với gia đình, đội ngũ và tổ chức để làm việc an vui, gắn kết hơn.</li>' +
    '</ul>' +
    '</div>';

  var htmlBody = 
    '<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid rgba(0,0,0,0.06); border-radius: 16px; background-color: #ffffff; color: #1c1917;">' +
    '<div style="text-align: center; margin-bottom: 20px;">' +
    '<h2 style="color: #ea580c; margin-bottom: 5px; font-weight: bold;">LA BÀN GIÁ TRỊ CỐT LÕI CỦA BẠN</h2>' +
    '<p style="color: #78716c; font-size: 0.95rem; margin-top: 0;">Thân gửi Anh/Chị <strong>' + fullName + '</strong>, dưới đây là kết quả phân tích La Bàn Giá Trị của Anh/Chị.</p>' +
    '</div>' +
    
    explanationHtml +
    
    '<h3 style="color: #44403c; margin-bottom: 10px;">🏆 Bảng Xếp Hạng Top 7 Giá Trị Cốt Lõi:</h3>' +
    '<table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">' +
    '<thead>' +
    '<tr style="background-color: #f59e0b; color: #1c1917; font-weight: bold; text-align: left;">' +
    '<th style="padding: 10px; border-radius: 8px 0 0 8px;">Hạng</th>' +
    '<th style="padding: 10px;">Giá trị</th>' +
    '<th style="padding: 10px; text-align: center;">Điểm</th>' +
    '<th style="padding: 10px; border-radius: 0 8px 8px 0;">Ý nghĩa hành vi</th>' +
    '</tr>' +
    '</thead>' +
    '<tbody>' +
    valuesHtml +
    '</tbody>' +
    '</table>' +
    
    '<div style="margin-top: 30px; padding: 15px; background-color: #fdf2f8; border-radius: 12px; text-align: center;">' +
    '<h3 style="color: #db2777; margin-top: 0; margin-bottom: 5px;">🎯 Cùng Kết Nối &amp; Thực Hành</h3>' +
    '<p style="color: #44403c; font-size: 0.9rem; margin-bottom: 15px; line-height: 1.5;">Mời Anh/Chị tham gia cộng đồng Delivering Happiness để cùng trao đổi, chia sẻ kinh nghiệm thực hành và nuôi dưỡng các giá trị cốt lõi trong công việc lẫn đời sống.</p>' +
    '<a href="https://zalo.me/g/xdqgta913" style="background-color: #ea580c; color: white; text-decoration: none; padding: 10px 20px; border-radius: 999px; font-weight: bold; display: inline-block; box-shadow: 0 4px 10px rgba(234, 88, 12, 0.2);">Tham gia nhóm Zalo cộng đồng</a>' +
    '</div>' +
    
    '<div style="text-align: center; margin-top: 30px; font-size: 0.8rem; color: #78716c; border-top: 1px solid rgba(0,0,0,0.06); padding-top: 15px;">' +
    '<p>Báo cáo này được tự động tạo bởi Hệ thống Delivering Happiness &copy; 2026</p>' +
    '</div>' +
    '</div>';
    
  MailApp.sendEmail({
    to: toAddress,
    subject: subject,
    htmlBody: htmlBody
  });
}

function handleGetPvHistory_(email) {
  try {
    if (!email) {
      return jsonOut({ success: false, error: 'MISSING_EMAIL', message: 'Vui lòng cung cấp email hợp lệ.' });
    }
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName('PV_Data');
    if (!sheet) {
      return jsonOut({ success: true, email: email, history: [] });
    }
    var rows = sheet.getDataRange().getValues();
    var history = [];
    var targetEmail = email.toLowerCase().trim();
    
    // Cột 0: Timestamp, Cột 1: Full Name, Cột 2: Email, Cột 3: Top 7 Values (Ranked), Cột 4: Duel History (JSON)
    for (var i = rows.length - 1; i >= 1; i--) {
      var row = rows[i];
      var rowEmail = String(row[2] || '').trim().toLowerCase();
      if (rowEmail === targetEmail) {
        var rawRanked = String(row[3] || '');
        var top7 = [];
        if (rawRanked) {
          var parts = rawRanked.split(',');
          for (var p = 0; p < parts.length; p++) {
            var itemStr = parts[p].trim();
            var match = itemStr.match(/^\d+\.\s*([^(]+)(?:\((\d+)[đd]?\))?/);
            if (match) {
              top7.push({
                name: match[1].trim(),
                score: match[2] ? parseInt(match[2], 10) : 0
              });
            } else if (itemStr) {
              top7.push({ name: itemStr.replace(/^\d+\.\s*/, '').trim() });
            }
          }
        }
        
        var ts = row[0];
        var isoTimestamp = '';
        if (ts instanceof Date) {
          isoTimestamp = ts.toISOString();
        } else if (ts) {
          isoTimestamp = new Date(ts).toISOString();
        }

        history.push({
          timestamp: isoTimestamp,
          fullName: String(row[1] || ''),
          email: rowEmail,
          rankedDisplay: rawRanked,
          top7: top7,
          source: 'sheet'
        });

        if (history.length >= 20) break;
      }
    }

    return jsonOut({
      success: true,
      email: targetEmail,
      history: history
    });
  } catch (err) {
    return jsonOut({ success: false, error: 'PV_HISTORY_ERROR', message: err.message });
  }
}

function abcdeBytesToHex_(bytes) {
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var unsignedByte = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += ('0' + unsignedByte.toString(16)).slice(-2);
  }
  return hex;
}

function abcdeSha256Hex_(input) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(input || ''), Utilities.Charset.UTF_8);
  return abcdeBytesToHex_(bytes);
}

function abcdeHmacSha256Hex_(message, secret) {
  var bytes = Utilities.computeHmacSha256Signature(String(message || ''), String(secret || ''), Utilities.Charset.UTF_8);
  return abcdeBytesToHex_(bytes);
}

function abcdeConstantTimeEqual_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length === 0 || sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= (sa.charCodeAt(i) ^ sb.charCodeAt(i));
  }
  return diff === 0;
}

function sortAbcdeCanonicalValue_(val) {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    return val.map(function(item) { return item === undefined ? null : sortAbcdeCanonicalValue_(item); });
  }
  var keys = Object.keys(val).sort();
  var out = {};
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (val[k] !== undefined) {
      out[k] = sortAbcdeCanonicalValue_(val[k]);
    }
  }
  return out;
}

function canonicalAbcdeJsonStringify_(val) {
  return JSON.stringify(sortAbcdeCanonicalValue_(val));
}

function buildAbcdeCanonicalActionObject_(body, expectedAction) {
  if (expectedAction === 'submit_abcde') {
    return {
      action: 'submit_abcde',
      submissionId: String(body.submissionId || '').trim(),
      fullName: String(body.fullName || '').trim(),
      email: String(body.email || '').trim().toLowerCase(),
      passcode: String(body.passcode || '').trim().toUpperCase(),
      chatVersion: String(body.chatVersion || 'stable').trim(),
      emailAuthVerified: Boolean(body.emailAuthVerified),
      data: (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) ? body.data : {},
      history: Array.isArray(body.history) ? body.history : []
    };
  }
  if (expectedAction === 'abcde_verify_lms_owner') {
    return {
      action: 'abcde_verify_lms_owner',
      email: String(body.email || '').trim().toLowerCase(),
      password: String(body.password || '').trim()
    };
  }
  if (expectedAction === 'abcde_request_email_otp') {
    return {
      action: 'abcde_request_email_otp',
      email: String(body.email || '').trim().toLowerCase()
    };
  }
  if (expectedAction === 'abcde_verify_email_otp') {
    return {
      action: 'abcde_verify_email_otp',
      email: String(body.email || '').trim().toLowerCase(),
      otp: String(body.otp || '').trim()
    };
  }
  return { action: expectedAction };
}

function verifyAbcdeGatewaySignature_(body, expectedAction) {
  var props = getScriptProperties_();
  var hmacMode = String(props.getProperty('ABCDE_HMAC_MODE') || 'STRICT').trim().toUpperCase();
  var sharedToken = String(props.getProperty('DHM8_APPS_SCRIPT_TOKEN') || '').trim();
  var signature = String((body && body.signature) || '').trim().toLowerCase();
  var payloadHash = String((body && body.payloadHash) || '').trim().toLowerCase();
  var nonce = String((body && body.nonce) || '').trim();
  var ts = Number(body && body.timestamp);

  // Chế độ chuyển tiếp OBSERVE chỉ dùng tạm trong cửa sổ phát hành ngắn khi không có token/signature mới
  if (!sharedToken) {
    if (hmacMode === 'OBSERVE') {
      return { ok: true, mode: 'OBSERVE', observeWarning: 'MISSING_DHM8_APPS_SCRIPT_TOKEN' };
    }
    return { ok: false, error: 'GAS_CONFIG_ERROR', message: 'Thiếu cấu hình khóa bảo mật DHM8_APPS_SCRIPT_TOKEN trên Apps Script.' };
  }

  if (!signature || !payloadHash || !nonce || isNaN(ts)) {
    if (hmacMode === 'OBSERVE') {
      return { ok: true, mode: 'OBSERVE', observeWarning: 'MISSING_SIGNATURE_FIELDS' };
    }
    return { ok: false, error: 'INVALID_SIGNATURE', message: 'Thiếu chữ ký xác thực từ cổng API.' };
  }

  if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
    return { ok: false, error: 'INVALID_SIGNATURE', message: 'Nonce không hợp lệ.' };
  }

  var nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > 300) {
    return { ok: false, error: 'SIGNATURE_EXPIRED', message: 'Chữ ký xác thực đã hết hạn (> 300 giây).' };
  }

  var canonicalObj = buildAbcdeCanonicalActionObject_(body, expectedAction);
  var expectedHash = abcdeSha256Hex_(canonicalAbcdeJsonStringify_(canonicalObj));
  if (!abcdeConstantTimeEqual_(expectedHash, payloadHash)) {
    if (hmacMode === 'OBSERVE') {
      return { ok: true, mode: 'OBSERVE', observeWarning: 'PAYLOAD_HASH_MISMATCH' };
    }
    return { ok: false, error: 'INVALID_SIGNATURE', message: 'Nội dung dữ liệu không khớp chữ ký xác thực.' };
  }

  var stringToSign = expectedAction + '.' + ts + '.' + nonce + '.' + expectedHash;
  var expectedSig = abcdeHmacSha256Hex_(stringToSign, sharedToken);
  if (!abcdeConstantTimeEqual_(expectedSig, signature)) {
    if (hmacMode === 'OBSERVE') {
      return { ok: true, mode: 'OBSERVE', observeWarning: 'SIGNATURE_MISMATCH' };
    }
    return { ok: false, error: 'INVALID_SIGNATURE', message: 'Chữ ký HMAC không hợp lệ.' };
  }

  var cache = CacheService.getScriptCache();
  var nonceKey = 'abcde_nonce_' + abcdeSha256Hex_(nonce).slice(0, 32);
  if (cache.get(nonceKey)) {
    return { ok: false, error: 'REPLAY_DETECTED', message: 'Yêu cầu đã được xử lý (trùng nonce).' };
  }
  cache.put(nonceKey, '1', 600);

  return { ok: true, mode: hmacMode };
}

function getLatestLmsPasswordHash_(email) {
  var cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return '';
  var sheetsToCheck = [];
  try {
    if (typeof APOLLO_IAM_SPREADSHEET_ID !== 'undefined' && APOLLO_IAM_SPREADSHEET_ID) {
      var apolloSs = SpreadsheetApp.openById(APOLLO_IAM_SPREADSHEET_ID);
      if (apolloSs) sheetsToCheck.push(apolloSs);
    }
  } catch (eApollo) {}
  try {
    var mainSs = getSpreadsheet();
    if (mainSs) sheetsToCheck.push(mainSs);
  } catch (eMain) {}

  var latestHash = '';
  var latestTime = '';
  for (var s = 0; s < sheetsToCheck.length; s++) {
    try {
      var sheet = sheetsToCheck[s].getSheetByName('LMS_Password_Updates');
      if (!sheet) continue;
      var rows = sheet.getDataRange().getValues();
      for (var i = rows.length - 1; i >= 1; i--) {
        if (String(rows[i][1] || '').trim().toLowerCase() === cleanEmail) {
          var h = String(rows[i][2] || '').trim().toLowerCase();
          var ts = String(rows[i][0] || '').trim();
          if (h && (!latestHash || ts > latestTime)) {
            latestHash = h;
            latestTime = ts;
          }
          break;
        }
      }
    } catch (eRead) {}
  }
  return latestHash;
}

function findEligibleAbcdeLearner_(email, allowAuthGateVerified) {
  var cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return null;

  // 1. Tra cứu Master_Roster (ưu tiên tài khoản ACTIVE)
  try {
    var rosterSs = getMasterRosterSpreadsheet_();
    var rosterSheet = getOrCreateMasterRosterSheet(rosterSs);
    var rows = rosterSheet.getDataRange().getValues();
    var disabledFound = false;

    for (var i = 1; i < rows.length; i++) {
      var rEmail = String(rows[i][1] || '').trim().toLowerCase();
      if (rEmail !== cleanEmail) continue;
      var status = String(rows[i][5] || '').trim().toUpperCase();
      if (status === 'ACTIVE') {
        return {
          source: 'MASTER_ROSTER',
          email: cleanEmail,
          fullName: String(rows[i][3] || '').trim() || cleanEmail,
          phone: String(rows[i][2] || '').trim(),
          passwordHash: String(rows[i][9] || '').trim().toLowerCase(),
          defaultPassword: String(rows[i][10] || '').trim()
        };
      }
      if (status === 'DISABLED') {
        disabledFound = true;
      }
    }
    if (disabledFound && !allowAuthGateVerified) {
      return { source: 'DISABLED', email: cleanEmail };
    }
  } catch (eRoster) {
    Logger.log('findEligibleAbcdeLearner_ roster err: ' + eRoster.toString());
  }

  // 2. Nếu được phép, tra cứu Leads_Directory (Auth Gate đã verified)
  if (allowAuthGateVerified) {
    try {
      var mainSs = getSpreadsheet();
      var leadsSheet = mainSs.getSheetByName(AUTH_GATE_CONFIG.SHEET_LEADS);
      if (leadsSheet) {
        var leadsRows = leadsSheet.getDataRange().getValues();
        for (var j = 1; j < leadsRows.length; j++) {
          var lEmail = String(leadsRows[j][3] || '').trim().toLowerCase();
          var lStatus = String(leadsRows[j][4] || '').trim().toLowerCase();
          if (lEmail === cleanEmail && lStatus === 'verified') {
            return {
              source: 'AUTH_GATE',
              email: cleanEmail,
              fullName: String(leadsRows[j][1] || '').trim() || cleanEmail
            };
          }
        }
      }
    } catch (eLeads) {
      Logger.log('findEligibleAbcdeLearner_ leads err: ' + eLeads.toString());
    }
  }

  return null;
}

function handleAbcdeVerifyLmsOwner(body) {
  var sigCheck = verifyAbcdeGatewaySignature_(body, 'abcde_verify_lms_owner');
  if (!sigCheck.ok) {
    return { success: false, verified: false, error: sigCheck.error, message: sigCheck.message };
  }

  var email = String((body && body.email) || '').trim().toLowerCase();
  var password = String((body && body.password) || '').trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password) {
    return { success: false, verified: false, error: 'INVALID_INPUT', message: 'Vui lòng nhập đầy đủ Email và Mật khẩu LMS.' };
  }

  var learner = findEligibleAbcdeLearner_(email, false);
  if (!learner) {
    return {
      success: false,
      verified: false,
      error: 'NOT_FOUND_OR_INACTIVE',
      message: 'Email này chưa có tài khoản LMS đang hoạt động. Bạn có thể dùng phương thức OTP 6 số (nếu đã kích hoạt Auth Gate) hoặc lưu PDF ngay trên màn hình.'
    };
  }
  if (learner.source === 'DISABLED') {
    return { success: false, verified: false, error: 'ACCOUNT_DISABLED', message: 'Tài khoản LMS của bạn hiện đang tạm ngưng.' };
  }

  var updatedHash = getLatestLmsPasswordHash_(email);
  var effectiveHash = updatedHash || learner.passwordHash;
  var matched = false;

  if (effectiveHash) {
    matched = abcdeSha256Hex_(password) === effectiveHash;
  } else {
    if (learner.defaultPassword && learner.defaultPassword.length >= 4 && password === learner.defaultPassword) {
      matched = true;
    } else {
      var normPhone = normalizePhone(learner.phone);
      if (normPhone && normPhone.length >= 4 && password === normPhone.slice(-4)) {
        matched = true;
      }
    }
  }

  if (!matched) {
    return { success: false, verified: false, error: 'INVALID_CREDENTIALS', message: 'Mật khẩu LMS chưa chính xác.' };
  }

  return {
    success: true,
    verified: true,
    email: learner.email,
    fullName: learner.fullName
  };
}

function generateAbcdeSixDigitOtp_() {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + ':' + new Date().getTime() + ':' + Math.random(),
    Utilities.Charset.UTF_8
  );
  var num = 0;
  for (var i = 0; i < 4; i++) {
    var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    num = (num * 256 + b) >>> 0;
  }
  return ('000000' + (num % 1000000)).slice(-6);
}

function sendAbcdeOtpEmail_(recipientEmail, fullName, otp) {
  var props = getScriptProperties_();
  var ss = getSpreadsheet();
  var testMode = props.getProperty('TEST_MODE') === 'true';
  var allowlistStr = props.getProperty('RECIPIENT_ALLOWLIST') || '';
  var allowlist = allowlistStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean);

  var toAddress = testMode ? allowlist.join(',') : recipientEmail;
  if (!toAddress) {
    writeSystemLog(ss, 'WARN', 'Skipping ABCDE OTP email: TEST_MODE active but RECIPIENT_ALLOWLIST empty');
    return { sent: false, message: 'TEST_MODE đang bật nhưng chưa có RECIPIENT_ALLOWLIST.' };
  }

  var safeName = formatAbcdeHtmlField_(fullName || 'bạn');
  var subject = 'Mã xác thực OTP nhận báo cáo ABCDE - Delivering Happiness';
  var htmlBody =
    '<div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff; color: #1e293b;">' +
    '<h2 style="color: #0284c7; margin-top: 0;">🔐 Xác thực nhận báo cáo Thực hành ABCDE</h2>' +
    '<p>Xin chào <strong>' + safeName + '</strong>,</p>' +
    '<p>Mã OTP dùng 1 lần để xác thực quyền sở hữu email nhận báo cáo thực hành ABCDE của bạn là:</p>' +
    '<div style="text-align: center; margin: 20px 0;">' +
    '<span style="display: inline-block; font-size: 28px; letter-spacing: 6px; font-weight: bold; color: #0f172a; background: #f1f5f9; padding: 12px 24px; border-radius: 8px; border: 1px dashed #64748b;">' + otp + '</span>' +
    '</div>' +
    '<p style="font-size: 13px; color: #475569;">Mã này có hiệu lực trong <strong>10 phút</strong> và chỉ dùng được 1 lần. Nếu không phải bạn yêu cầu, vui lòng bỏ qua email này.</p>' +
    '</div>';

  MailApp.sendEmail({
    to: toAddress,
    subject: subject,
    htmlBody: htmlBody
  });

  return { sent: true, message: 'Đã gửi mã OTP qua email.' };
}

function handleAbcdeRequestEmailOtp(body) {
  var sigCheck = verifyAbcdeGatewaySignature_(body, 'abcde_request_email_otp');
  if (!sigCheck.ok) {
    return { success: false, error: sigCheck.error, message: sigCheck.message };
  }

  var email = String((body && body.email) || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { success: false, error: 'INVALID_EMAIL', message: 'Địa chỉ Email không hợp lệ.' };
  }

  var learner = findEligibleAbcdeLearner_(email, true);
  if (!learner || learner.source === 'DISABLED') {
    return {
      success: false,
      error: 'NOT_AUTHORIZED_LEARNER',
      message: 'Email này chưa thuộc danh sách Học viên LMS đang hoạt động hoặc tài khoản đã kích hoạt Auth Gate. Bạn vẫn có thể xem, sao chép hoặc lưu PDF ngay trên màn hình!'
    };
  }

  var props = getScriptProperties_();
  if (props.getProperty('KILL_SWITCH_EMAIL') === 'true') {
    return { success: false, error: 'EMAIL_DISABLED', message: 'Hệ thống gửi email hiện đang tạm tắt.' };
  }
  if (getRemainingQuota() < 30) {
    return {
      success: false,
      error: 'QUOTA_LOW',
      message: 'Hạn mức email hệ thống trong ngày sắp đạt ngưỡng bảo toàn. Vui lòng dùng tính năng Sao chép hoặc Lưu PDF ngay trên màn hình.'
    };
  }

  var cache = CacheService.getScriptCache();
  var emailHash = abcdeSha256Hex_(email).slice(0, 32);
  var cdKey = 'abcde_otp_cd_' + emailHash;
  if (cache.get(cdKey)) {
    return {
      success: false,
      error: 'OTP_COOLDOWN',
      message: 'Vui lòng chờ 60 giây trước khi yêu cầu gửi lại mã OTP.'
    };
  }

  var otp = generateAbcdeSixDigitOtp_();
  var otpKey = 'abcde_otp_' + emailHash;
  var otpRecord = {
    codeHash: abcdeSha256Hex_(email + ':' + otp),
    attempts: 0,
    exp: new Date().getTime() + 600000,
    fullName: learner.fullName
  };

  cache.put(otpKey, JSON.stringify(otpRecord), 600);
  cache.put(cdKey, '1', 60);

  try {
    var mailRes = sendAbcdeOtpEmail_(email, learner.fullName, otp);
    if (!mailRes.sent) {
      cache.remove(otpKey);
      return { success: false, error: 'EMAIL_SEND_FAILED', message: mailRes.message };
    }
  } catch (mailErr) {
    cache.remove(otpKey);
    return { success: false, error: 'EMAIL_SEND_FAILED', message: 'Không thể gửi email OTP: ' + mailErr.toString() };
  }

  return {
    success: true,
    email: email,
    cooldownSeconds: 60,
    message: 'Mã OTP 6 số đã được gửi tới hộp thư của bạn (có hiệu lực 10 phút).'
  };
}

function handleAbcdeVerifyEmailOtp(body) {
  var sigCheck = verifyAbcdeGatewaySignature_(body, 'abcde_verify_email_otp');
  if (!sigCheck.ok) {
    return { success: false, verified: false, error: sigCheck.error, message: sigCheck.message };
  }

  var email = String((body && body.email) || '').trim().toLowerCase();
  var otp = String((body && body.otp) || '').trim();
  if (!email || !/^\d{6}$/.test(otp)) {
    return { success: false, verified: false, error: 'INVALID_OTP_FORMAT', message: 'Vui lòng nhập Email và mã OTP gồm 6 chữ số.' };
  }

  var cache = CacheService.getScriptCache();
  var emailHash = abcdeSha256Hex_(email).slice(0, 32);
  var otpKey = 'abcde_otp_' + emailHash;
  var raw = cache.get(otpKey);
  if (!raw) {
    return { success: false, verified: false, error: 'OTP_EXPIRED', message: 'Mã OTP không tồn tại hoặc đã hết hạn. Vui lòng yêu cầu mã mới.' };
  }

  var rec = null;
  try {
    rec = JSON.parse(raw);
  } catch (eParse) {
    cache.remove(otpKey);
    return { success: false, verified: false, error: 'OTP_INVALID_STATE', message: 'Phiên OTP không hợp lệ. Vui lòng yêu cầu mã mới.' };
  }

  var nowMs = new Date().getTime();
  if (!rec || nowMs > rec.exp || rec.attempts >= 5) {
    cache.remove(otpKey);
    return { success: false, verified: false, error: 'OTP_LOCKED', message: 'Mã OTP đã hết hạn hoặc nhập sai quá 5 lần.' };
  }

  var expectedHash = abcdeSha256Hex_(email + ':' + otp);
  if (!abcdeConstantTimeEqual_(expectedHash, rec.codeHash)) {
    rec.attempts = Number(rec.attempts || 0) + 1;
    if (rec.attempts >= 5) {
      cache.remove(otpKey);
      return { success: false, verified: false, error: 'OTP_LOCKED', message: 'Bạn đã nhập sai OTP 5 lần. Vui lòng yêu cầu mã mới.' };
    }
    var remSec = Math.max(10, Math.ceil((rec.exp - nowMs) / 1000));
    cache.put(otpKey, JSON.stringify(rec), remSec);
    return {
      success: false,
      verified: false,
      error: 'INVALID_OTP',
      remainingAttempts: 5 - rec.attempts,
      message: 'Mã OTP chưa đúng (còn ' + (5 - rec.attempts) + ' lần thử).'
    };
  }

  cache.remove(otpKey);
  return {
    success: true,
    verified: true,
    email: email,
    fullName: String(rec.fullName || '').trim() || email
  };
}

function handleAbcdeSubmission(body) {
  var sigCheck = verifyAbcdeGatewaySignature_(body, 'submit_abcde');
  if (!sigCheck.ok) {
    return { success: false, error: sigCheck.error, message: sigCheck.message };
  }

  var ss = getSpreadsheet();
  var props = getScriptProperties_();

  if (props.getProperty('KILL_SWITCH_ABCDE') === 'true') {
    return { success: false, error: 'ABCDE_DISABLED', message: 'Hệ thống thực hành đang tạm đóng. Vui lòng liên hệ BTC.' };
  }

  if (sigCheck.mode !== 'OBSERVE' && !body.emailAuthVerified) {
    return { success: false, error: 'EMAIL_AUTH_REQUIRED', message: 'Cần xác thực quyền sở hữu email trước khi gửi báo cáo.' };
  }

  var fullName = String((body && body.fullName) || '').replace(/[\r\n]+/g, ' ').trim();
  var email = String((body && body.email) || '').trim().toLowerCase();
  var passcode = String((body && body.passcode) || '').trim().toUpperCase();
  var chatVersion = String((body && body.chatVersion) || 'stable').trim();
  var submissionId = String((body && body.submissionId) || '').trim();
  var data = (body && body.data && typeof body.data === 'object' && !Array.isArray(body.data)) ? body.data : {};
  var history = Array.isArray(body && body.history) ? body.history : [];

  if (!fullName || fullName.length > 100) {
    return { success: false, error: 'INVALID_NAME', message: 'Họ và tên không hợp lệ.' };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { success: false, error: 'INVALID_EMAIL', message: 'Địa chỉ Email không hợp lệ.' };
  }
  if (!submissionId || submissionId.length > 128) {
    return { success: false, error: 'INVALID_SUBMISSION_ID', message: 'Thiếu mã định danh lượt nộp bài.' };
  }

  // Chống trùng submissionId bằng Cache + ScriptLock + cột 11 Submission_ID
  var cache = CacheService.getScriptCache();
  var subCacheKey = 'abcde_sub_' + abcdeSha256Hex_(submissionId).slice(0, 32);
  if (cache.get(subCacheKey)) {
    return {
      success: true,
      duplicate: true,
      sheetSaved: true,
      emailSent: false,
      emailMessage: 'Bài thực hành này đã được ghi nhận trước đó.'
    };
  }

  var lock = LockService.getScriptLock();
  var hasLock = false;
  try {
    hasLock = lock.tryLock(10000);
  } catch (eLock) {
    hasLock = false;
  }
  if (!hasLock) {
    return { success: false, error: 'LOCK_TIMEOUT', message: 'Hệ thống đang bận xử lý. Vui lòng thử lại sau ít giây.' };
  }

  var sheetSaved = false;
  try {
    if (cache.get(subCacheKey)) {
      return {
        success: true,
        duplicate: true,
        sheetSaved: true,
        emailSent: false,
        emailMessage: 'Bài thực hành này đã được ghi nhận trước đó.'
      };
    }

    var sheetName = 'ABCDE_Data';
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      sheet.appendRow([
        'Timestamp', 'FullName', 'Email', 'Passcode',
        'A_Adversity', 'B_Belief', 'C_Consequence', 'D_Disputation', 'E_Energization',
        'ChatVersion', 'Submission_ID'
      ]);
      sheet.getRange(1, 1, 1, 11).setFontWeight('bold');
    } else {
      var lastCol = sheet.getLastColumn();
      if (lastCol < 10) {
        sheet.getRange(1, 10).setValue('ChatVersion').setFontWeight('bold');
      }
      if (lastCol < 11) {
        sheet.getRange(1, 11).setValue('Submission_ID').setFontWeight('bold');
      }
      var lastRow = sheet.getLastRow();
      if (lastRow > 1) {
        var startRow = Math.max(2, lastRow - 199);
        var checkCount = lastRow - startRow + 1;
        var recentSubIds = sheet.getRange(startRow, 11, checkCount, 1).getValues();
        for (var r = recentSubIds.length - 1; r >= 0; r--) {
          if (String(recentSubIds[r][0] || '').trim() === submissionId) {
            cache.put(subCacheKey, '1', 21600);
            return {
              success: true,
              duplicate: true,
              sheetSaved: true,
              emailSent: false,
              emailMessage: 'Bài thực hành này đã được ghi nhận trước đó.'
            };
          }
        }
      }
    }

    sheet.appendRow([
      new Date(),
      fullName,
      email,
      passcode,
      data.A || '',
      data.B || '',
      data.C || '',
      data.D || '',
      data.E || '',
      chatVersion,
      submissionId
    ]);
    sheetSaved = true;
    cache.put(subCacheKey, '1', 21600);
  } finally {
    if (hasLock) {
      try { lock.releaseLock(); } catch (eRel) {}
    }
  }

  var emailSent = false;
  var emailMessage = '';
  if (props.getProperty('KILL_SWITCH_EMAIL') === 'true') {
    writeSystemLog(ss, 'INFO', 'KILL_SWITCH_EMAIL is true, skipping ABCDE email to ' + email);
    emailMessage = 'Chức năng gửi email hiện đang tạm tắt.';
  } else if (getRemainingQuota() < 20) {
    writeSystemLog(ss, 'WARN', 'Daily email quota < 20, preserving quota and skipping ABCDE email to ' + email);
    emailMessage = 'Hạn mức gửi thư dùng chung trong ngày sắp hết nên hệ thống ưu tiên bảo toàn cho đăng ký/học phí. Kết quả ABCDE của bạn đã được lưu; vui lòng dùng nút Sao chép hoặc Lưu PDF ngay trên màn hình.';
  } else {
    try {
      var mailRes = sendAbcdeEmailReport_(email, fullName, data, chatVersion, history);
      emailSent = Boolean(mailRes && mailRes.sent);
      emailMessage = (mailRes && mailRes.message) || '';
    } catch (mailErr) {
      writeSystemLog(ss, 'ERROR', 'ABCDE send email failed for ' + email, mailErr.toString());
      emailSent = false;
      emailMessage = 'Gửi email gặp lỗi: ' + (mailErr.message || mailErr.toString());
    }
  }

  return {
    success: true,
    duplicate: false,
    sheetSaved: sheetSaved,
    emailSent: emailSent,
    emailMessage: emailMessage
  };
}

function formatAbcdeHtmlField_(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\n/g, '<br/>');
}

function sendAbcdeEmailReport_(email, fullName, data, chatVersion, history) {
  var props = getScriptProperties_();
  var ss = getSpreadsheet();
  var testMode = props.getProperty('TEST_MODE') === 'true';
  var allowlistStr = props.getProperty('RECIPIENT_ALLOWLIST') || '';
  var allowlist = allowlistStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean);

  var toAddress = testMode ? allowlist.join(',') : email;
  if (!toAddress) {
    writeSystemLog(ss, 'WARN', 'Skipping ABCDE email: TEST_MODE active but RECIPIENT_ALLOWLIST empty');
    return { sent: false, message: 'TEST_MODE đang bật nhưng chưa có RECIPIENT_ALLOWLIST.' };
  }

  var cleanSubjectName = String(fullName || '').replace(/[\r\n]+/g, ' ').trim();
  var subject = '☀️ Báo cáo Thực hành Lạc quan ABCDE - ' + cleanSubjectName;
  var safeFullNameHtml = formatAbcdeHtmlField_(fullName);
  var versionText = chatVersion === 'beta' ? 'Bản thử nghiệm (Có tri thức lớp học RAG)' : 'Bản ổn định (Thực hành nhanh)';

  var dialogueHtml = '';
  if (history && history.length > 0) {
    dialogueHtml +=
      '<div style="margin-top: 25px; border-top: 2px dashed #cbd5e1; padding-top: 20px;">' +
      '<h3 style="color: #334155; font-size: 1.15rem; margin-bottom: 12px; text-align: center;">📜 Nhật Ký Đối Thoại Socratic (Martin Seligman)</h3>' +
      '<p style="font-size: 0.85rem; color: #64748b; text-align: center; margin-top: 0; margin-bottom: 16px;">Toàn bộ tiến trình đối thoại giúp Anh/Chị nhận diện và chuyển hóa các niềm tin giới hạn</p>';

    for (var i = 0; i < history.length; i++) {
      var item = history[i] || {};
      var role = item.role;
      var rawContent = String(item.content || '').replace(/\[NEXT_STATE:[^\]]+\]/gi, '').trim();
      if (!rawContent) continue;

      var isAi = (role === 'ai' || role === 'model');
      var bgColor = isAi ? '#f8fafc' : '#eff6ff';
      var borderColor = isAi ? '#94a3b8' : '#2563eb';
      var roleTitle = isAi ? '🤖 Trợ lý Socratic:' : '👤 ' + safeFullNameHtml + ':';
      var titleColor = isAi ? '#475569' : '#1d4ed8';

      dialogueHtml +=
        '<div style="background-color: ' + bgColor + '; border-left: 3px solid ' + borderColor + '; padding: 10px 14px; margin-bottom: 10px; border-radius: 4px; font-size: 0.95rem;">' +
        '<strong style="color: ' + titleColor + '; font-size: 0.85rem; display: block; margin-bottom: 4px;">' + roleTitle + '</strong>' +
        '<div style="color: #1e293b; line-height: 1.5;">' + formatAbcdeHtmlField_(rawContent) + '</div>' +
        '</div>';
    }
    dialogueHtml += '</div>';
  }

  var htmlBody =
    '<div style="font-family: \'Segoe UI\', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 10px; background-color: #fcfbf7; color: #2c2520;">' +
    '<h2 style="color: #c97d54; text-align: center; border-bottom: 2px solid #c97d54; padding-bottom: 10px; margin-top: 0;">☀️ Báo cáo Thực hành Lạc quan ABCDE</h2>' +
    '<p>Thân gửi Anh/Chị <strong>' + safeFullNameHtml + '</strong>,</p>' +
    '<p>Anh/Chị vừa hoàn thành quy trình thực hành ABCDE của Martin Seligman để tự điều chỉnh cảm xúc và góc nhìn. Dưới đây là bản tổng hợp kết quả thực hành của Anh/Chị:</p>' +
    '<p style="font-size: 0.9rem; color: #64748b; margin-bottom: 20px;"><strong>Phiên bản thực hành:</strong> ' + versionText + '</p>' +

    '<div style="margin-top: 20px;">' +
    '<div style="background-color: #fff; padding: 15px; border-left: 4px solid #d45d55; margin-bottom: 15px; border-radius: 0 8px 8px 0; box-shadow: 0 2px 5px rgba(0,0,0,0.05);">' +
    '<strong style="color: #d45d55; font-size: 1.1rem;">A - Nghịch cảnh (Adversity)</strong>' +
    '<p style="margin: 5px 0 0 0; line-height: 1.5; color: #334155;">' + formatAbcdeHtmlField_(data.A) + '</p>' +
    '</div>' +

    '<div style="background-color: #fff; padding: 15px; border-left: 4px solid #e2a85c; margin-bottom: 15px; border-radius: 0 8px 8px 0; box-shadow: 0 2px 5px rgba(0,0,0,0.05);">' +
    '<strong style="color: #e2a85c; font-size: 1.1rem;">B - Niềm tin tự động (Belief)</strong>' +
    '<p style="margin: 5px 0 0 0; line-height: 1.5; color: #334155;">' + formatAbcdeHtmlField_(data.B) + '</p>' +
    '</div>' +

    '<div style="background-color: #fff; padding: 15px; border-left: 4px solid #6b9e78; margin-bottom: 15px; border-radius: 0 8px 8px 0; box-shadow: 0 2px 5px rgba(0,0,0,0.05);">' +
    '<strong style="color: #6b9e78; font-size: 1.1rem;">C - Hệ quả (Consequence)</strong>' +
    '<p style="margin: 5px 0 0 0; line-height: 1.5; color: #334155;">' + formatAbcdeHtmlField_(data.C) + '</p>' +
    '</div>' +

    '<div style="background-color: #fff; padding: 15px; border-left: 4px solid #4a90e2; margin-bottom: 15px; border-radius: 0 8px 8px 0; box-shadow: 0 2px 5px rgba(0,0,0,0.05);">' +
    '<strong style="color: #4a90e2; font-size: 1.1rem;">D - Phản biện (Disputation)</strong>' +
    '<p style="margin: 5px 0 0 0; line-height: 1.5; color: #334155;">' + formatAbcdeHtmlField_(data.D) + '</p>' +
    '</div>' +

    '<div style="background-color: #fff; padding: 15px; border-left: 4px solid #9c27b0; margin-bottom: 15px; border-radius: 0 8px 8px 0; box-shadow: 0 2px 5px rgba(0,0,0,0.05);">' +
    '<strong style="color: #9c27b0; font-size: 1.1rem;">E - Thiết lập Năng lượng (Energization)</strong>' +
    '<p style="margin: 5px 0 0 0; line-height: 1.5; color: #334155;">' + formatAbcdeHtmlField_(data.E) + '</p>' +
    '</div>' +
    '</div>' +

    dialogueHtml +

    '<p style="margin-top: 25px; font-size: 0.9rem; color: #7f756d; text-align: center; border-top: 1px solid #e0e0e0; padding-top: 15px;">' +
    'Được phát triển bởi CultureCode Community &amp; Delivering Happiness Masterclass © 2026.' +
    '</p>' +
    '</div>';

  MailApp.sendEmail({
    to: toAddress,
    subject: subject,
    htmlBody: htmlBody
  });

  return { sent: true, message: 'Đã gửi báo cáo ABCDE qua email thành công.' };
}

function testSendCheckinEmailToLastRow() {
  var laneKey = 'dh8';
  var lane = getLaneConfig_(laneKey);
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(lane.dataSheetName);
  var dataRows = sheet.getDataRange().getValues();
  
  if (dataRows.length <= 1) return 'Không có dữ liệu học viên để test';
  
  var lastRow = dataRows[dataRows.length - 1];
  var email = String(lastRow[2]).trim();
  var uuid = String(lastRow[17]).trim();
  
  if (!email || !uuid) return 'Dòng cuối thiếu email hoặc uuid, không thể test.';
  
  enqueueEmail(ss, uuid, 'CHECKIN', email, '[TEST] Thông tin Check-in ' + lane.titleShort, laneKey);
  return 'Đã đưa email check-in của dòng cuối (' + email + ') vào hàng đợi test. Vui lòng chờ 1 phút hoặc chạy thủ công processEmailQueue để xem kết quả.';
}

// ==============================================================================
// ─── CỔNG ĐĂNG NHẬP & KÍCH HOẠT EMAIL (AUTH GATE: SS, TKI, GTCL) ──────────────
// ==============================================================================

var AUTH_GATE_CONFIG = {
  APP_NAME: "Delivering Happiness Assessment Gate",
  SHEET_LEADS: "Leads_Directory",
  SHEET_TOKENS: "Activation_Tokens",
  SHEET_LOGS: "Activation_Logs",
  TOKEN_EXPIRATION_MS: 60 * 60 * 1000, // 1 giờ
  RATE_LIMIT_COOLDOWN_MS: 60 * 1000,
  SURVEY_CONFIG: {
    "SS": {
      id: "SS",
      name: "Khảo sát Phong cách Xã hội (Social Styles)",
      url: "https://khao-sat-tinh-cach.vercel.app"
    },
    "TKI": {
      id: "TKI",
      name: "Khảo sát Xử lý Xung đột (Thomas-Kilmann)",
      url: "https://khao-sat-xung-dot-tki.vercel.app"
    },
    "GTCL": {
      id: "GTCL",
      name: "La bàn Giá trị Cốt lõi Cá nhân (Core Values Compass)",
      url: "https://culturecode-feedforward.vercel.app/personal-value.html"
    },
    "LMS_TRIAL": {
      id: "LMS_TRIAL",
      name: "Trải nghiệm Học thử Chặng 1 - Delivering Happiness LMS",
      url: "https://culturecode-feedforward.vercel.app/lms/"
    },
    "ABCDE": {
      id: "ABCDE",
      name: "Thực hành Lạc quan Thông thái (Socratic ABCDE)",
      url: "https://culturecode-feedforward.vercel.app/practice-abcde.html"
    }
  }
};

/**
 * Đảm bảo 3 bảng dữ liệu của Auth Gate tồn tại trong Spreadsheet hiện tại
 * Tuyệt đối không can thiệp hay xóa các sheet nghiệp vụ hiện hữu
 */
function ensureAuthGateTables_(ss) {
  ss = ss || getSpreadsheet();

  // 1. Leads_Directory
  var leadsSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_LEADS);
  if (!leadsSheet) {
    leadsSheet = ss.insertSheet(AUTH_GATE_CONFIG.SHEET_LEADS);
    leadsSheet.appendRow([
      "lead_id", "full_name", "phone", "email", "status",
      "registered_at", "verified_at", "first_touch_survey",
      "ss_completed", "tki_completed", "gtcl_completed"
    ]);
    leadsSheet.setFrozenRows(1);
    leadsSheet.getRange(1, 1, 1, 11).setFontWeight("bold").setBackground("#F3F4F6");
  }

  // 2. Activation_Tokens
  var tokensSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_TOKENS);
  if (!tokensSheet) {
    tokensSheet = ss.insertSheet(AUTH_GATE_CONFIG.SHEET_TOKENS);
    tokensSheet.appendRow([
      "token", "email", "target_survey", "created_at",
      "expires_at", "is_used", "used_at"
    ]);
    tokensSheet.setFrozenRows(1);
    tokensSheet.getRange(1, 1, 1, 7).setFontWeight("bold").setBackground("#F3F4F6");
  }

  // 3. Activation_Logs
  var logsSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_LOGS);
  if (!logsSheet) {
    logsSheet = ss.insertSheet(AUTH_GATE_CONFIG.SHEET_LOGS);
    logsSheet.appendRow([
      "log_id", "timestamp", "event_type", "email", "survey_type", "details"
    ]);
    logsSheet.setFrozenRows(1);
    logsSheet.getRange(1, 1, 1, 6).setFontWeight("bold").setBackground("#F3F4F6");
  }

  return { leadsSheet: leadsSheet, tokensSheet: tokensSheet, logsSheet: logsSheet };
}

/**
 * Tiếp nhận đăng ký hoặc yêu cầu gửi liên kết Magic Link kích hoạt
 */
function handleAuthGateRegisterOrRequestLink_(payload) {
  try {
    var email = (payload.email || '').trim().toLowerCase();
    var fullName = (payload.full_name || '').trim();
    var phone = (payload.phone || '').trim();
    var surveyType = (payload.survey_type || 'SS').trim().toUpperCase();

    if (!email || email.indexOf('@') === -1) {
      return jsonOut({ success: false, error: 'INVALID_EMAIL', message: 'Email không hợp lệ.' });
    }

    var ss = getSpreadsheet();
    ensureAuthGateTables_(ss);

    // Kiểm tra Rate limit 60s
    var rateLimit = checkAuthGateRateLimit_(ss, email);
    if (!rateLimit.allowed) {
      logAuthGateActivity_(ss, 'RATE_LIMIT_BLOCKED', email, surveyType, 'Thử lại sau ' + rateLimit.remainingSeconds + 's');
      return jsonOut({
        success: false,
        error: 'RATE_LIMIT_EXCEEDED',
        message: 'Vui lòng chờ ' + rateLimit.remainingSeconds + ' giây trước khi gửi lại yêu cầu.',
        retry_after_seconds: rateLimit.remainingSeconds
      });
    }

    var leadsSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_LEADS);
    var leadsData = leadsSheet.getDataRange().getValues();
    var now = new Date();
    var targetRow = -1;
    var leadId = '';

    for (var i = 1; i < leadsData.length; i++) {
      if (leadsData[i][3] && String(leadsData[i][3]).toLowerCase().trim() === email) {
        targetRow = i + 1;
        leadId = leadsData[i][0];
        break;
      }
    }

    if (targetRow === -1) {
      leadId = 'LEAD_' + Utilities.formatDate(now, 'GMT+7', 'yyyyMMdd_HHmmss') + '_' + Math.floor(100 + Math.random() * 900);
      leadsSheet.appendRow([
        leadId,
        fullName || 'Học viên',
        phone || '',
        email,
        'pending_activation',
        now.toISOString(),
        '',
        surveyType,
        'FALSE',
        'FALSE',
        'FALSE'
      ]);
      logAuthGateActivity_(ss, 'LEAD_REGISTERED', email, surveyType, 'Đăng ký mới: ' + fullName);
    } else {
      if (fullName) leadsSheet.getRange(targetRow, 2).setValue(fullName);
      if (phone) leadsSheet.getRange(targetRow, 3).setValue(phone);
      logAuthGateActivity_(ss, 'LEAD_UPDATED', email, surveyType, 'Yêu cầu liên kết lại');
    }

    // Sinh Token 32 ký tự hex
    var token = generateAuthGateHexToken_(32);
    var expiresAt = new Date(now.getTime() + AUTH_GATE_CONFIG.TOKEN_EXPIRATION_MS);

    var tokensSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_TOKENS);
    tokensSheet.appendRow([
      token,
      email,
      surveyType,
      now.toISOString(),
      expiresAt.toISOString(),
      false,
      ''
    ]);

    var surveyInfo = AUTH_GATE_CONFIG.SURVEY_CONFIG[surveyType] || AUTH_GATE_CONFIG.SURVEY_CONFIG['SS'];
    var sep = surveyInfo.url.indexOf('?') === -1 ? '?' : '&';
    var activationUrl = surveyInfo.url + sep + 'token=' + encodeURIComponent(token) + '&email=' + encodeURIComponent(email) + '&action=verify';

    // Gửi email kích hoạt
    var emailResult = sendAuthGateActivationEmail_({
      toEmail: email,
      fullName: fullName || 'Học viên',
      surveyType: surveyType,
      surveyName: surveyInfo.name,
      activationUrl: activationUrl,
      expirationMinutes: 60
    });

    if (!emailResult.success) {
      logAuthGateActivity_(ss, 'EMAIL_SEND_FAILED', email, surveyType, emailResult.error);
      return jsonOut({
        success: false,
        error: 'EMAIL_SEND_FAILED',
        message: 'Lỗi khi gửi email kích hoạt: ' + emailResult.error
      });
    }

    logAuthGateActivity_(ss, 'TOKEN_SENT', email, surveyType, 'Đã gửi token kích hoạt qua email');

    return jsonOut({
      success: true,
      message: 'Liên kết kích hoạt đã được gửi đến email của bạn. Vui lòng kiểm tra hòm thư (kể cả mục Spam).',
      email: email,
      cooldown_seconds: 60
    });

  } catch (err) {
    return jsonOut({ success: false, error: 'SERVER_ERROR', message: err.message });
  }
}

/**
 * Xác thực mã Token kích hoạt qua GET hoặc POST
 */
function handleAuthGateVerifyToken_(token, email) {
  try {
    if (!token) {
      return jsonOut({ success: false, verified: false, error: 'MISSING_TOKEN', message: 'Thiếu mã token xác thực.' });
    }

    var ss = getSpreadsheet();
    ensureAuthGateTables_(ss);

    var tokensSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_TOKENS);
    var tokensData = tokensSheet.getDataRange().getValues();
    var now = new Date();
    var foundIndex = -1;
    var tokenRecord = null;

    for (var i = 1; i < tokensData.length; i++) {
      var rowToken = String(tokensData[i][0]).trim();
      if (rowToken === token) {
        foundIndex = i + 1;
        tokenRecord = {
          token: rowToken,
          email: String(tokensData[i][1]).toLowerCase().trim(),
          targetSurvey: tokensData[i][2],
          createdAt: new Date(tokensData[i][3]),
          expiresAt: new Date(tokensData[i][4]),
          isUsed: tokensData[i][5] === true || String(tokensData[i][5]).toLowerCase() === 'true',
          usedAt: tokensData[i][6]
        };
        break;
      }
    }

    if (!tokenRecord) {
      logAuthGateActivity_(ss, 'VERIFY_FAIL_NOT_FOUND', email, '', 'Token không tồn tại');
      return jsonOut({ success: false, verified: false, error: 'TOKEN_NOT_FOUND', message: 'Mã xác thực không tồn tại.' });
    }

    if (tokenRecord.isUsed) {
      logAuthGateActivity_(ss, 'VERIFY_FAIL_ALREADY_USED', tokenRecord.email, tokenRecord.targetSurvey, 'Token đã sử dụng');
      return jsonOut({ success: false, verified: false, error: 'TOKEN_ALREADY_USED', message: 'Mã xác thực này đã được sử dụng trước đó.' });
    }

    if (now.getTime() > tokenRecord.expiresAt.getTime()) {
      logAuthGateActivity_(ss, 'VERIFY_FAIL_EXPIRED', tokenRecord.email, tokenRecord.targetSurvey, 'Token đã hết hạn 1h');
      return jsonOut({ success: false, verified: false, error: 'TOKEN_EXPIRED', message: 'Liên kết kích hoạt đã hết hạn (hiệu lực 1 giờ). Vui lòng yêu cầu gửi lại.' });
    }

    if (email && email.toLowerCase() !== tokenRecord.email) {
      logAuthGateActivity_(ss, 'VERIFY_FAIL_EMAIL_MISMATCH', email, tokenRecord.targetSurvey, 'Mismatch với ' + tokenRecord.email);
      return jsonOut({ success: false, verified: false, error: 'EMAIL_MISMATCH', message: 'Địa chỉ email không khớp với mã xác thực.' });
    }

    // Đánh dấu token đã sử dụng
    tokensSheet.getRange(foundIndex, 6).setValue(true);
    tokensSheet.getRange(foundIndex, 7).setValue(now.toISOString());

    // Cập nhật trạng thái verified trong Leads_Directory
    var leadsSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_LEADS);
    var leadsData = leadsSheet.getDataRange().getValues();
    var userProfile = null;

    for (var j = 1; j < leadsData.length; j++) {
      if (leadsData[j][3] && String(leadsData[j][3]).toLowerCase().trim() === tokenRecord.email) {
        leadsSheet.getRange(j + 1, 5).setValue('verified');
        leadsSheet.getRange(j + 1, 7).setValue(now.toISOString());
        userProfile = {
          lead_id: leadsData[j][0],
          full_name: leadsData[j][1],
          phone: leadsData[j][2],
          email: leadsData[j][3],
          status: 'verified',
          verified_at: now.toISOString()
        };
        break;
      }
    }

    logAuthGateActivity_(ss, 'VERIFY_SUCCESS', tokenRecord.email, tokenRecord.targetSurvey, 'Kích hoạt thành công');

    return jsonOut({
      success: true,
      verified: true,
      message: 'Xác thực danh tính thành công! Đang mở khóa bài khảo sát cho bạn.',
      user: userProfile || { email: tokenRecord.email, status: 'verified' },
      survey_type: tokenRecord.targetSurvey
    });

  } catch (err) {
    return jsonOut({ success: false, verified: false, error: 'SERVER_ERROR', message: err.message });
  }
}

/**
 * Ghi nhận tiến độ hoàn thành các bài khảo sát vào bảng Leads_Directory
 */
function handleAuthGateSyncSurveyCompletion_(payload) {
  try {
    var email = (payload.email || '').trim().toLowerCase();
    var surveyType = (payload.survey_type || '').trim().toUpperCase();
    var resultSummary = payload.result_summary || '';

    if (!email || !AUTH_GATE_CONFIG.SURVEY_CONFIG[surveyType]) {
      return jsonOut({ success: false, error: 'INVALID_PARAMS', message: 'Thiếu thông tin email hoặc loại khảo sát.' });
    }

    var ss = getSpreadsheet();
    ensureAuthGateTables_(ss);

    var leadsSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_LEADS);
    var leadsData = leadsSheet.getDataRange().getValues();
    var now = new Date();
    var targetRow = -1;

    for (var i = 1; i < leadsData.length; i++) {
      if (leadsData[i][3] && String(leadsData[i][3]).toLowerCase().trim() === email) {
        targetRow = i + 1;
        break;
      }
    }

    if (targetRow === -1) {
      return jsonOut({ success: false, error: 'LEAD_NOT_FOUND', message: 'Không tìm thấy hồ sơ người dùng.' });
    }

    // Cột I (9): ss_completed, Cột J (10): tki_completed, Cột K (11): gtcl_completed, Cột L (12): abcde_completed
    var colIndex = -1;
    if (surveyType === 'SS') colIndex = 9;
    else if (surveyType === 'TKI') colIndex = 10;
    else if (surveyType === 'GTCL') colIndex = 11;
    else if (surveyType === 'ABCDE') colIndex = 12;

    if (colIndex === 12 && leadsSheet.getMaxColumns() < 12) {
      leadsSheet.insertColumnAfter(11);
      leadsSheet.getRange(1, 12).setValue("abcde_completed").setFontWeight("bold").setBackground("#F3F4F6");
    }

    if (colIndex > 0) {
      var completionValue = 'TRUE (' + Utilities.formatDate(now, 'GMT+7', 'yyyy-MM-dd HH:mm') + ')';
      leadsSheet.getRange(targetRow, colIndex).setValue(completionValue);
    }

    logAuthGateActivity_(ss, 'SYNC_COMPLETION', email, surveyType, 'Kết quả: ' + (resultSummary || 'Hoàn thành'));

    return jsonOut({
      success: true,
      message: 'Đã ghi nhận hoàn tất bài khảo sát ' + surveyType + ' thành công.',
      email: email,
      survey_type: surveyType,
      completed_at: now.toISOString()
    });

  } catch (err) {
    return jsonOut({ success: false, error: 'SERVER_ERROR', message: err.message });
  }
}

/**
 * Kiểm tra giới hạn tần suất gửi email (Tối đa 1 email / 60 giây)
 */
function checkAuthGateRateLimit_(ss, email) {
  try {
    var tokensSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_TOKENS);
    var lastRow = tokensSheet.getLastRow();
    if (lastRow <= 1) return { allowed: true, remainingSeconds: 0 };

    var now = new Date().getTime();
    var startRow = Math.max(2, lastRow - 20);
    var numRows = (lastRow - startRow) + 1;
    var recentTokens = tokensSheet.getRange(startRow, 1, numRows, 4).getValues();
    var latestCreatedTime = 0;

    for (var i = recentTokens.length - 1; i >= 0; i--) {
      var rowEmail = String(recentTokens[i][1]).toLowerCase().trim();
      if (rowEmail === email) {
        var createdTime = new Date(recentTokens[i][3]).getTime();
        if (createdTime > latestCreatedTime) {
          latestCreatedTime = createdTime;
        }
      }
    }

    if (latestCreatedTime > 0) {
      var elapsed = now - latestCreatedTime;
      if (elapsed < AUTH_GATE_CONFIG.RATE_LIMIT_COOLDOWN_MS) {
        var remainingSeconds = Math.ceil((AUTH_GATE_CONFIG.RATE_LIMIT_COOLDOWN_MS - elapsed) / 1000);
        return { allowed: false, remainingSeconds: remainingSeconds };
      }
    }

    return { allowed: true, remainingSeconds: 0 };
  } catch (err) {
    return { allowed: true, remainingSeconds: 0 };
  }
}

/**
 * Ghi nhật ký vào Activation_Logs
 */
function logAuthGateActivity_(ss, eventType, email, surveyType, details) {
  try {
    var logsSheet = ss.getSheetByName(AUTH_GATE_CONFIG.SHEET_LOGS);
    if (!logsSheet) return;
    var now = new Date();
    var logId = 'LOG_' + Utilities.formatDate(now, 'GMT+7', 'yyyyMMdd_HHmmss') + '_' + Math.floor(100 + Math.random() * 900);
    logsSheet.appendRow([
      logId,
      now.toISOString(),
      eventType,
      email || '',
      surveyType || '',
      details || ''
    ]);
  } catch (e) {
    console.warn('Ghi log AuthGate thất bại:', e);
  }
}

/**
 * Sinh mã token hex 32 ký tự an toàn
 */
function generateAuthGateHexToken_(length) {
  length = length || 32;
  var byteCount = Math.ceil(length / 2);
  var randomBytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + '_' + (new Date().getTime()) + '_' + Math.random()
  );
  var hexString = '';
  for (var i = 0; i < byteCount && i < randomBytes.length; i++) {
    var byte = randomBytes[i];
    var unsignedByte = byte < 0 ? byte + 256 : byte;
    var hex = unsignedByte.toString(16);
    hexString += (hex.length === 1 ? '0' : '') + hex;
  }
  while (hexString.length < length) {
    hexString += Math.floor(Math.random() * 16).toString(16);
  }
  return hexString.substring(0, length);
}

/**
 * Gửi email kích hoạt Corporate Minimalist Swiss Design
 */
function sendAuthGateActivationEmail_(opts) {
  try {
    var toEmail = opts.toEmail;
    var fullName = opts.fullName;
    var surveyType = opts.surveyType || '';
    var surveyName = opts.surveyName;
    var activationUrl = opts.activationUrl;
    var expirationMinutes = opts.expirationMinutes || 60;

    var isLmsTrial = (surveyType === 'LMS_TRIAL') || (activationUrl && activationUrl.indexOf('/lms') !== -1);

    var subject = isLmsTrial
      ? '[Delivering Happiness] Liên kết kích hoạt học thử Chặng 1'
      : ('[Delivering Happiness] Liên kết mở khóa bài ' + surveyName);

    var headerTitle = isLmsTrial
      ? 'Kích Hoạt Tài Khoản Học Thử'
      : 'Xác Thực Danh Tính Học Viên';

    var greetingIntro = isLmsTrial
      ? 'Anh/Chị vừa yêu cầu mở khóa tài khoản học thử Chặng 1 chương trình Delivering Happiness.'
      : ('Anh/Chị vừa yêu cầu thực hiện bài khảo sát <strong>' + escapeHtml_(surveyName) + '</strong> trong khuôn khổ chương trình <em>Delivering Happiness</em>.');

    var callToActionText = isLmsTrial
      ? 'KÍCH HOẠT TÀI KHOẢN VÀ HỌC THỬ NGAY'
      : 'BẮT ĐẦU LÀM BÀI KHẢO SÁT NGAY';

    var ctaInstruction = isLmsTrial
      ? 'Anh/Chị vui lòng nhấp vào nút bên dưới để mở khóa học phần chuẩn bị trước lớp (Pre-Class) miễn phí:'
      : 'Anh/Chị vui lòng nhấp vào nút bên dưới để mở khóa bài làm của mình:';

    var htmlBody = '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      '<style>' +
      'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;background-color:#FAFAFA;color:#111827;margin:0;padding:24px;}' +
      '.container{max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E5E7EB;border-radius:12px;overflow:hidden;}' +
      '.header{padding:28px 32px 20px;border-bottom:1px solid #F3F4F6;}' +
      '.brand{font-size:11px;font-weight:700;letter-spacing:0.1em;color:#D97706;text-transform:uppercase;}' +
      '.title{font-size:20px;font-weight:700;margin:8px 0 0;color:#111827;}' +
      '.body{padding:32px;line-height:1.6;font-size:15px;color:#374151;}' +
      '.btn-wrap{margin:28px 0;text-align:center;}' +
      '.btn{display:inline-block;padding:14px 28px;background-color:#D97706;color:#FFFFFF!important;text-decoration:none;font-weight:600;font-size:15px;border-radius:8px;}' +
      '.meta{background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;padding:14px;font-size:13px;color:#92400E;margin-top:20px;}' +
      '.footer{background:#F9FAFB;padding:20px 32px;font-size:12px;color:#9CA3AF;text-align:center;border-top:1px solid #F3F4F6;}' +
      '</style></head><body><div class="container">' +
      '<div class="header"><div class="brand">DELIVERING HAPPINESS &bull; CULTURECODE</div><h1 class="title">' + headerTitle + '</h1></div>' +
      '<div class="body">' +
      '<p>Thân gửi Anh/Chị <strong>' + escapeHtml_(fullName) + '</strong>,</p>' +
      '<p>' + greetingIntro + '</p>' +
      '<p>' + ctaInstruction + '</p>' +
      '<div class="btn-wrap"><a class="btn" href="' + activationUrl + '" target="_blank">' + callToActionText + '</a></div>' +
      '<div class="meta"><strong>Lưu ý bảo mật:</strong> Liên kết có hiệu lực trong <strong>1 giờ</strong> và chỉ sử dụng được <strong>một lần duy nhất</strong>. Thiết bị của Anh/Chị sẽ tự động được nhận diện trong 30 ngày.</div>' +
      '<p style="font-size:12px;color:#6B7280;word-break:break-all;margin-top:20px;">Hoặc sao chép liên kết sau:<br><a href="' + activationUrl + '" style="color:#D97706;">' + activationUrl + '</a></p>' +
      '</div>' +
      '<div class="footer">Thư gửi tự động từ Cổng Khảo Sát & Đo Lường Delivering Happiness Model.</div>' +
      '</div></body></html>';

    var plainIntro = isLmsTrial
      ? 'Anh/Chị vừa yêu cầu mở khóa tài khoản học thử Chặng 1 chương trình Delivering Happiness.'
      : ('Anh/Chị vừa yêu cầu thực hiện bài khảo sát: ' + surveyName + '.');

    var plainBody = 'Thân gửi Anh/Chị ' + fullName + ',\n\n' +
      plainIntro + '\n' +
      'Anh/Chị vui lòng truy cập liên kết sau (hiệu lực trong 1 giờ):\n' +
      activationUrl + '\n\n' +
      'Trân trọng,\nCultureCode Team';

    var props = getScriptProperties_();
    var testMode = props.getProperty('TEST_MODE') === 'true';
    var actualTo = toEmail;
    var actualSubject = subject;
    if (testMode) {
      var allowlistStr = props.getProperty('RECIPIENT_ALLOWLIST') || '';
      var allowlist = allowlistStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean);
      if (!allowlist.length) {
        return { success: false, error: 'TEST_MODE_EMPTY_ALLOWLIST' };
      }
      actualTo = allowlist.join(',');
      actualSubject = '[TEST -> ' + toEmail + '] ' + subject;
    }

    MailApp.sendEmail({
      to: actualTo,
      subject: actualSubject,
      body: plainBody,
      htmlBody: htmlBody,
      name: 'Delivering Happiness Model'
    });

    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ─── LMS TELEMETRY, CHECKPOINT I•A•M & 5 TRẠM APOLLO HANDLERS ─────────
var APOLLO_IAM_SPREADSHEET_ID = '1Ju4y-KNDe7eiMvpbyq2mPfKTijH_1NIC3j8Rykl7cak';
var SHEET_APOLLO_SUMMARY = 'Tổng Hợp Học Viên';
var SHEET_APOLLO_LOGS = 'Nhật Ký Từng Trạm';
var SHEET_LMS_CHECKPOINTS = 'Thu Hoạch LMS & Checkpoints';
var SHEET_BLOOMING_5LANG = 'Blooming_On_5_Languages';
var SHEET_BLOOMING_IAM = 'Blooming_On_Workshop_IAM';
var SHEET_BLOOMING_FUNNEL = 'Blooming_On_Funnel_Interests';

function formatIamSetsColumn_(sets, fieldKey) {
  if (!sets || !Array.isArray(sets) || sets.length === 0) return '';
  var parts = [];
  for (var i = 0; i < sets.length; i++) {
    var s = sets[i] || {};
    var val = String(s[fieldKey] || '').trim();
    if (val) {
      parts.push(sets.length > 1 ? ('[Bộ #' + (i + 1) + '] ' + val) : val);
    }
  }
  return parts.join('\n---\n');
}

function normalizeIamSetsFromPayload_(setsArr, legacyObj, prefix) {
  var result = [];
  if (Array.isArray(setsArr) && setsArr.length > 0) {
    for (var i = 0; i < setsArr.length; i++) {
      var item = setsArr[i] || {};
      var iVal = String(item.I || item.interestedText || '').trim();
      var aVal = String(item.A || item.actionableText || '').trim();
      var mVal = String(item.M || item.meaningfulText || '').trim();
      if (iVal || aVal || mVal) {
        result.push({
          id: item.id || (prefix + '_' + (i + 1)),
          I: iVal,
          A: aVal,
          M: mVal,
          createdAt: item.createdAt || ''
        });
      }
    }
  }
  if (result.length === 0 && legacyObj && typeof legacyObj === 'object') {
    var li = String(legacyObj.I || legacyObj.interestedText || '').trim();
    var la = String(legacyObj.A || legacyObj.actionableText || '').trim();
    var lm = String(legacyObj.M || legacyObj.meaningfulText || '').trim();
    if (li || la || lm) {
      result.push({
        id: prefix + '_legacy',
        I: li,
        A: la,
        M: lm,
        createdAt: ''
      });
    }
  }
  return result;
}

function mergeIamSets_(existingSets, incomingSets, prefix) {
  var merged = [];
  var seenContent = {};

  function addSet(item, idx) {
    if (!item || typeof item !== 'object') return;
    var iVal = String(item.I || item.interestedText || '').trim();
    var aVal = String(item.A || item.actionableText || '').trim();
    var mVal = String(item.M || item.meaningfulText || '').trim();
    if (!iVal && !aVal && !mVal) return;

    var contentSig = iVal.toLowerCase() + '||' + aVal.toLowerCase() + '||' + mVal.toLowerCase();
    if (seenContent[contentSig]) {
      return;
    }
    seenContent[contentSig] = true;
    merged.push({
      id: item.id || ((prefix || 'set') + '_' + (merged.length + 1)),
      I: iVal,
      A: aVal,
      M: mVal,
      createdAt: item.createdAt || ''
    });
  }

  if (Array.isArray(existingSets)) {
    for (var i = 0; i < existingSets.length; i++) {
      addSet(existingSets[i], i);
    }
  }
  if (Array.isArray(incomingSets)) {
    for (var j = 0; j < incomingSets.length; j++) {
      addSet(incomingSets[j], j);
    }
  }
  return merged;
}

function enqueueRawTelemetryFallback_(body) {
  var queued = false;
  var nowStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');
  var profile = (body && body.profile) ? body.profile : {};
  var email = String(profile.email || (body && body.email) || '').trim().toLowerCase();
  var fullName = String(profile.fullName || (body && body.name) || '').trim();
  var phone = String(profile.phone || (body && body.phone) || '').trim();
  var actionType = String((body && (body.action || body.type)) || 'telemetry').trim();
  var rawJson = '';
  try {
    rawJson = JSON.stringify(body || {});
  } catch (eJson) {
    rawJson = '{}';
  }

  var targetSheetId = (body && body.target_sheet_id) || APOLLO_IAM_SPREADSHEET_ID;
  var candidateSpreadsheets = [];
  if (targetSheetId) {
    try {
      var apolloSs = SpreadsheetApp.openById(targetSheetId);
      if (apolloSs) candidateSpreadsheets.push(apolloSs);
    } catch (e1) {}
  }
  try {
    var mainSs = getSpreadsheet();
    if (mainSs) candidateSpreadsheets.push(mainSs);
  } catch (e2) {}

  for (var idx = 0; idx < candidateSpreadsheets.length; idx++) {
    try {
      var ss = candidateSpreadsheets[idx];
      var qSheet = ss.getSheetByName('Raw_Telemetry_Queue');
      if (!qSheet) {
        qSheet = ss.insertSheet('Raw_Telemetry_Queue');
        qSheet.appendRow(['Thời Gian', 'Action / Type', 'Email', 'Họ Tên', 'Số Điện Thoại', 'Raw Payload JSON']);
      }
      qSheet.appendRow([nowStr, actionType, email, fullName, phone, rawJson]);
      queued = true;
      break;
    } catch (eQueue) {}
  }
  return queued;
}

function handleLmsUpdatePassword_(body) {
  var email = String((body && body.email) || '').trim().toLowerCase();
  var passwordHash = String((body && body.password_hash) || '').trim();
  var forcePwdChange = Boolean(body && body.force_pwd_change);
  var nowStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');

  var sheetsToUpdate = [];
  try {
    var apolloSs = SpreadsheetApp.openById(APOLLO_IAM_SPREADSHEET_ID);
    if (apolloSs) sheetsToUpdate.push(apolloSs);
  } catch (eApollo) {}
  try {
    var mainSs = getSpreadsheet();
    if (mainSs && (!apolloSs || mainSs.getId() !== APOLLO_IAM_SPREADSHEET_ID)) {
      sheetsToUpdate.push(mainSs);
    }
  } catch (eMain) {}

  for (var i = 0; i < sheetsToUpdate.length; i++) {
    try {
      var ss = sheetsToUpdate[i];
      var sheet = ss.getSheetByName('LMS_Password_Updates');
      if (!sheet) {
        sheet = ss.insertSheet('LMS_Password_Updates');
        sheet.appendRow(['Thời Gian', 'Email', 'Password Hash', 'Force Change']);
      }
      sheet.appendRow([nowStr, email, passwordHash, forcePwdChange]);
    } catch (e) {}
  }

  return {
    success: true,
    action: 'update_password',
    email: email,
    updated: true,
    timestamp: nowStr
  };
}

function handleContactCulturecode_(body) {
  var senderName = String((body && body.sender_name) || '').trim();
  var senderEmail = String((body && body.sender_email) || '').trim();
  var subject = String((body && body.subject) || '[Liên hệ DHM LMS]').trim();
  var message = String((body && body.message) || '').trim();
  var stageContext = String((body && body.stage_context) || '').trim();
  var nowStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');

  var sheetsToUpdate = [];
  try {
    var apolloSs = SpreadsheetApp.openById(APOLLO_IAM_SPREADSHEET_ID);
    if (apolloSs) sheetsToUpdate.push(apolloSs);
  } catch (eApollo) {}
  try {
    var mainSs = getSpreadsheet();
    if (mainSs && (!apolloSs || mainSs.getId() !== APOLLO_IAM_SPREADSHEET_ID)) {
      sheetsToUpdate.push(mainSs);
    }
  } catch (eMain) {}

  for (var j = 0; j < sheetsToUpdate.length; j++) {
    try {
      var ss = sheetsToUpdate[j];
      var sheet = ss.getSheetByName('LMS_Contact_Messages');
      if (!sheet) {
        sheet = ss.insertSheet('LMS_Contact_Messages');
        sheet.appendRow(['Thời Gian', 'Người Gửi', 'Email', 'Chặng', 'Tiêu Đề', 'Nội Dung']);
      }
      sheet.appendRow([nowStr, senderName, senderEmail, stageContext, subject, message]);
    } catch (e) {}
  }

  return {
    success: true,
    action: 'contact_culturecode',
    sender_email: senderEmail,
    timestamp: nowStr
  };
}

function handleLmsAndIamTelemetry_(body) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  try {
    hasLock = lock.tryLock(25000);
  } catch (e) {
    hasLock = false;
  }

  // Tuyệt đối không chạy không khóa vào writeIamAndLmsToSpreadsheet_
  if (!hasLock) {
    var queued = enqueueRawTelemetryFallback_(body);
    return {
      success: false,
      error: 'LOCK_TIMEOUT',
      retry: true,
      queued: queued
    };
  }

  try {
    var now = new Date();
    var timestamp = Utilities.formatDate(now, 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');
    var wroteApollo = false;
    var wroteMain = false;
    var errors = [];
    var apolloSs = null;

    // 1. Ghi vào bảng tính Team Happiness Apollo - Thu Hoạch IAM (nếu có quyền truy cập)
    var targetSheetId = body.target_sheet_id || APOLLO_IAM_SPREADSHEET_ID;
    if (targetSheetId) {
      try {
        apolloSs = SpreadsheetApp.openById(targetSheetId);
        if (apolloSs) {
          writeIamAndLmsToSpreadsheet_(apolloSs, body, timestamp);
          wroteApollo = true;
        }
      } catch (errApollo) {
        errors.push('apollo_sheet: ' + errApollo.message);
      }
    }

    // 2. Ghi đồng thời vào bảng tính chính của hệ thống (Bảo hiểm 100% không mất dữ liệu)
    try {
      var mainSs = getSpreadsheet();
      if (mainSs && (!apolloSs || mainSs.getId() !== targetSheetId)) {
        writeIamAndLmsToSpreadsheet_(mainSs, body, timestamp);
        wroteMain = true;
      }
    } catch (errMain) {
      errors.push('main_sheet: ' + errMain.message);
    }

    return {
      success: wroteApollo || wroteMain,
      wroteApollo: wroteApollo,
      wroteMain: wroteMain,
      timestamp: timestamp,
      errors: errors
    };
  } catch (err) {
    return {
      success: false,
      error: err.message
    };
  } finally {
    if (hasLock) {
      try { lock.releaseLock(); } catch (e2) {}
    }
  }
}

function writeIamAndLmsToSpreadsheet_(ss, body, timestamp) {
  var isFiveStationApp = (body.type === 'station_saved' || body.type === 'full_submission' || Boolean(body.profile && (body.entry || body.allEntries)));

  if (isFiveStationApp) {
    var profile = body.profile || {};
    var fullName = String(profile.fullName || body.name || 'Ẩn danh').trim();
    var phone = String(profile.phone || body.phone || '').trim();
    var email = String(profile.email || body.email || '').trim().toLowerCase();
    var apolloCenter = String(profile.apolloCenter || body.cohort || '').trim();
    var department = String(profile.department || '').trim();

    var logSheet = ensureApolloLogsSheet_(ss);
    function logEntrySets_(ent) {
      if (!ent) return;
      if (Array.isArray(ent.sets) && ent.sets.length > 0) {
        for (var sIdx = 0; sIdx < ent.sets.length; sIdx++) {
          var cSet = ent.sets[sIdx] || {};
          appendDeduplicatedIamLog_(logSheet, timestamp, {
            email: email,
            fullName: fullName,
            phone: phone,
            apolloCenter: apolloCenter,
            department: department,
            stationId: String(ent.stationId || '') + (ent.sets.length > 1 ? ('-#' + (sIdx + 1)) : ''),
            stationTitle: String(ent.stationTitle || ''),
            category: ent.sets.length > 1 ? ('5-Station App (Bộ #' + (sIdx + 1) + ')') : String(ent.category || '5-Station App'),
            selectedTag: String(cSet.selectedTag || ent.selectedTag || ''),
            interestedText: String(cSet.interestedText || ''),
            actionableText: String(cSet.actionableText || ''),
            meaningfulText: String(cSet.meaningfulText || '')
          });
        }
      } else {
        appendDeduplicatedIamLog_(logSheet, timestamp, {
          email: email,
          fullName: fullName,
          phone: phone,
          apolloCenter: apolloCenter,
          department: department,
          stationId: String(ent.stationId || ''),
          stationTitle: String(ent.stationTitle || ''),
          category: String(ent.category || '5-Station App'),
          selectedTag: String(ent.selectedTag || ''),
          interestedText: String(ent.interestedText || ''),
          actionableText: String(ent.actionableText || ''),
          meaningfulText: String(ent.meaningfulText || '')
        });
      }
    }

    if (body.entry) {
      logEntrySets_(body.entry);
    } else if (Array.isArray(body.allEntries)) {
      for (var i = 0; i < body.allEntries.length; i++) {
        logEntrySets_(body.allEntries[i]);
      }
    }

    var allEntries = body.allEntries || (body.entry ? [body.entry] : []);
    if (email || phone) {
      var summarySheet = ensureApolloSummarySheet_(ss);
      upsertApolloSummaryRow_(summarySheet, timestamp, {
        fullName: fullName,
        phone: phone,
        email: email,
        apolloCenter: apolloCenter,
        department: department
      }, allEntries, body.analytics, null);
    }

    if (body.quick_notes) {
      try {
        var lmsCpSheet = ensureLmsCheckpointsSheet_(ss);
        upsertLmsCheckpointsRow_(lmsCpSheet, timestamp, {
          email: email,
          phone: phone,
          name: fullName,
          cohort: apolloCenter,
          quick_notes: body.quick_notes,
          action: 'apollo_quick_notes_sync'
        }, [], [], [], [], [], []);
      } catch (eQuickNotes) {}
    }
    return;
  }

  // Luồng LMS (sync_full_progress, auto_boot_sync, sync_quiz_result, sync_me_values, v.v.)
  var lmsEmail = String(body.email || '').trim().toLowerCase();
  var lmsPhone = String(body.phone || '').trim();
  var lmsName = String(body.name || lmsEmail || 'Học viên LMS').trim();
  var lmsCohort = String(body.cohort || 'Team Happiness Apollo').trim();

  var cp1Sets = normalizeIamSetsFromPayload_(body.stage1_iam_cp1_sets, body.stage1_iam_cp1, 'cp1');
  var cp2Sets = normalizeIamSetsFromPayload_(body.stage1_iam_cp2_sets, body.stage1_iam_cp2, 'cp2');
  var iam11Sets = normalizeIamSetsFromPayload_(null, body.stage1_iam_1_1, 'm1_1');
  var iam12Sets = normalizeIamSetsFromPayload_(null, body.stage1_iam_1_2, 'm1_2');
  var iam13Sets = normalizeIamSetsFromPayload_(null, body.stage1_iam_1_3, 'm1_3');
  var capstoneSets = normalizeIamSetsFromPayload_(body.stage2_capstone_sets, body.stage2_capstone, 'capstone');

  // 1. Ghi vào trang tính chuyên biệt Thu Hoạch LMS & Checkpoints (có High-Water Mark & hợp nhất cp1_sets/cp2_sets)
  var lmsSheet = ensureLmsCheckpointsSheet_(ss);
  var upsertedLms = upsertLmsCheckpointsRow_(lmsSheet, timestamp, body, cp1Sets, cp2Sets, iam11Sets, iam12Sets, iam13Sets, capstoneSets);
  var mergedCp1Sets = (upsertedLms && Array.isArray(upsertedLms.cp1Sets)) ? upsertedLms.cp1Sets : cp1Sets;
  var mergedCp2Sets = (upsertedLms && Array.isArray(upsertedLms.cp2Sets)) ? upsertedLms.cp2Sets : cp2Sets;

  // 2. Ghi từng bộ I•A•M vào Nhật Ký Từng Trạm (chống trùng lặp)
  var logSheetLms = ensureApolloLogsSheet_(ss);
  for (var c1 = 0; c1 < mergedCp1Sets.length; c1++) {
    appendDeduplicatedIamLog_(logSheetLms, timestamp, {
      email: lmsEmail,
      fullName: lmsName,
      phone: lmsPhone,
      apolloCenter: lmsCohort,
      department: 'LMS Chặng 1',
      stationId: 'CP1-#' + (c1 + 1),
      stationTitle: 'Checkpoint 1: Nhận Thức & La Bàn Giá Trị',
      category: 'LMS Checkpoint 1',
      selectedTag: mergedCp1Sets[c1].id || ('Bộ #' + (c1 + 1)),
      interestedText: mergedCp1Sets[c1].I,
      actionableText: mergedCp1Sets[c1].A,
      meaningfulText: mergedCp1Sets[c1].M
    });
  }
  for (var c2 = 0; c2 < mergedCp2Sets.length; c2++) {
    appendDeduplicatedIamLog_(logSheetLms, timestamp, {
      email: lmsEmail,
      fullName: lmsName,
      phone: lmsPhone,
      apolloCenter: lmsCohort,
      department: 'LMS Chặng 1',
      stationId: 'CP2-#' + (c2 + 1),
      stationTitle: 'Checkpoint 2: Đòn Bẩy Hạnh Phúc & Small Wins',
      category: 'LMS Checkpoint 2',
      selectedTag: mergedCp2Sets[c2].id || ('Bộ #' + (c2 + 1)),
      interestedText: mergedCp2Sets[c2].I,
      actionableText: mergedCp2Sets[c2].A,
      meaningfulText: mergedCp2Sets[c2].M
    });
  }

  // 3. Đồng bộ sang bảng Tổng Hợp Học Viên
  if (lmsEmail || lmsPhone) {
    var summarySheetLms = ensureApolloSummarySheet_(ss);
    var syntheticEntries = [];
    var effectiveCp1 = mergedCp1Sets.length > 0 ? mergedCp1Sets : iam11Sets.concat(iam12Sets);
    if (effectiveCp1.length > 0) {
      syntheticEntries.push({
        stationId: 1,
        selectedTag: 'LMS Checkpoint 1 (' + effectiveCp1.length + ' bộ)',
        interestedText: formatIamSetsColumn_(effectiveCp1, 'I'),
        actionableText: formatIamSetsColumn_(effectiveCp1, 'A'),
        meaningfulText: formatIamSetsColumn_(effectiveCp1, 'M')
      });
    }
    var effectiveCp2 = mergedCp2Sets.length > 0 ? mergedCp2Sets : iam13Sets;
    if (effectiveCp2.length > 0) {
      syntheticEntries.push({
        stationId: 2,
        selectedTag: 'LMS Checkpoint 2 (' + effectiveCp2.length + ' bộ)',
        interestedText: formatIamSetsColumn_(effectiveCp2, 'I'),
        actionableText: formatIamSetsColumn_(effectiveCp2, 'A'),
        meaningfulText: formatIamSetsColumn_(effectiveCp2, 'M')
      });
    }
    var topVals = Array.isArray(body.top7_values) && body.top7_values.length > 0
      ? body.top7_values
      : (Array.isArray(body.stage1_values) ? body.stage1_values : []);
    if (topVals.length > 0) {
      syntheticEntries.push({
        stationId: 3,
        selectedTag: 'La Bàn Giá Trị (Me Values)',
        interestedText: 'Top Giá trị cốt lõi: ' + topVals.join(', '),
        actionableText: body.quick_notes ? ('Ghi chú nhanh: ' + String(body.quick_notes).trim()) : '',
        meaningfulText: ''
      });
    }
    if (capstoneSets.length > 0) {
      syntheticEntries.push({
        stationId: 5,
        selectedTag: 'Capstone Chặng 2',
        interestedText: formatIamSetsColumn_(capstoneSets, 'I'),
        actionableText: formatIamSetsColumn_(capstoneSets, 'A'),
        meaningfulText: formatIamSetsColumn_(capstoneSets, 'M')
      });
    }

    var quizMetaForSummary = (upsertedLms && upsertedLms.quizScore !== '' && upsertedLms.quizScore !== null && upsertedLms.quizScore !== undefined)
      ? {
          score: upsertedLms.quizScore,
          percentage: upsertedLms.quizPct,
          passed: upsertedLms.quizStatusStr === 'Đạt chuẩn'
        }
      : null;

    upsertApolloSummaryRow_(summarySheetLms, timestamp, {
      fullName: lmsName,
      phone: lmsPhone,
      email: lmsEmail,
      apolloCenter: lmsCohort,
      department: 'LMS'
    }, syntheticEntries, null, quizMetaForSummary);
  }
}

function ensureApolloSummarySheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_APOLLO_SUMMARY);
  if (sheet) return sheet;
  sheet = ss.insertSheet(SHEET_APOLLO_SUMMARY);
  var headers = [
    'Thời Gian Cập Nhật', 'Họ Và Tên', 'Số Điện Thoại', 'Email', 'Cơ Sở Apollo', 'Phòng Ban',
    'Số Trạm Hoàn Thành', 'Trạng Thái',
    'Trạm 1 - Tag', 'Trạm 1 - Thấu Hiểu (Interested)', 'Trạm 1 - Ứng Dụng (Actionable)', 'Trạm 1 - Ý Nghĩa (Meaningful)',
    'Trạm 2 - Tag', 'Trạm 2 - Thấu Hiểu (Interested)', 'Trạm 2 - Ứng Dụng (Actionable)', 'Trạm 2 - Ý Nghĩa (Meaningful)',
    'Trạm 3 - Tag', 'Trạm 3 - Thấu Hiểu (Interested)', 'Trạm 3 - Ứng Dụng (Actionable)', 'Trạm 3 - Ý Nghĩa (Meaningful)',
    'Trạm 4 - Tag', 'Trạm 4 - Thấu Hiểu (Interested)', 'Trạm 4 - Ứng Dụng (Actionable)', 'Trạm 4 - Ý Nghĩa (Meaningful)',
    'Trạm 5 - Tag', 'Trạm 5 - Thấu Hiểu (Interested)', 'Trạm 5 - Ứng Dụng (Actionable)', 'Trạm 5 - Ý Nghĩa (Meaningful)',
    'Trạm 6 - Tag', 'Trạm 6 - Thấu Hiểu (Interested)', 'Trạm 6 - Ứng Dụng (Actionable)', 'Trạm 6 - Ý Nghĩa (Meaningful)',
    'Điểm Hạnh Phúc (Happiness)', 'Điểm Lãnh Đạo (Leadership)', 'Chỉ Số Cân Bằng (%)'
  ];
  sheet.appendRow(headers);
  var headerRange = sheet.getRange(1, 1, 1, headers.length);
  headerRange.setBackground('#991B1B');
  headerRange.setFontColor('#FFFFFF');
  headerRange.setFontWeight('bold');
  sheet.setFrozenRows(1);
  return sheet;
}

function ensureApolloLogsSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_APOLLO_LOGS);
  if (sheet) return sheet;
  sheet = ss.insertSheet(SHEET_APOLLO_LOGS);
  var headers = [
    'Thời Gian', 'Email', 'Họ Tên', 'Số Điện Thoại', 'Cơ Sở Apollo', 'Phòng Ban',
    'Trạm Số', 'Tên Trạm', 'Phân Loại', 'Tag Đã Chọn',
    'Thấu Hiểu (Interested)', 'Ứng Dụng (Actionable)', 'Ý Nghĩa (Meaningful)'
  ];
  sheet.appendRow(headers);
  var headerRange = sheet.getRange(1, 1, 1, headers.length);
  headerRange.setBackground('#1E293B');
  headerRange.setFontColor('#FFFFFF');
  headerRange.setFontWeight('bold');
  sheet.setFrozenRows(1);
  return sheet;
}

function ensureLmsCheckpointsSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_LMS_CHECKPOINTS);
  if (sheet) return sheet;
  sheet = ss.insertSheet(SHEET_LMS_CHECKPOINTS);
  var headers = [
    'Thời Gian Cập Nhật', 'Mã Học Viên', 'Họ Và Tên', 'Email', 'Số Điện Thoại', 'Khóa / Cơ Sở',
    'Nguồn Đồng Bộ', 'Điểm Quiz Chặng 1', 'Tỷ Lệ Đúng (%)', 'Trạng Thái Quiz', 'Số Lần Làm Quiz',
    'Chi Tiết Đáp Án Quiz (JSON)', 'Top 7 Giá Trị Cốt Lõi (Me Values)',
    'Số Bộ Checkpoint 1', 'Checkpoint 1 - I (Interested)', 'Checkpoint 1 - A (Actionable)', 'Checkpoint 1 - M (Meaningful)',
    'Số Bộ Checkpoint 2', 'Checkpoint 2 - I (Interested)', 'Checkpoint 2 - A (Actionable)', 'Checkpoint 2 - M (Meaningful)',
    'Bài 1.1 / 1.2 / 1.3 I•A•M', 'Chặng 2 - Capstone I•A•M', 'Chặng 2 - 5 Thói Quen (JSON)',
    'Ghi Chú Nhanh (Quick Notes)', 'Dữ Liệu Gốc Đầy Đủ (Raw JSON Sets)'
  ];
  sheet.appendRow(headers);
  var headerRange = sheet.getRange(1, 1, 1, headers.length);
  headerRange.setBackground('#D97706');
  headerRange.setFontColor('#FFFFFF');
  headerRange.setFontWeight('bold');
  sheet.setFrozenRows(1);
  return sheet;
}

function appendDeduplicatedIamLog_(sheet, timestamp, entryObj) {
  var interested = String(entryObj.interestedText || '').trim();
  var actionable = String(entryObj.actionableText || '').trim();
  var meaningful = String(entryObj.meaningfulText || '').trim();
  if (!interested && !actionable && !meaningful) return;

  var email = String(entryObj.email || '').trim().toLowerCase();
  var stationId = String(entryObj.stationId || '').trim();
  var data = sheet.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    var rEmail = String(data[i][1] || '').trim().toLowerCase();
    var rStation = String(data[i][6] || '').trim();
    var rI = String(data[i][10] || '').trim();
    var rA = String(data[i][11] || '').trim();
    var rM = String(data[i][12] || '').trim();
    if (rEmail === email && rStation === stationId && rI === interested && rA === actionable && rM === meaningful) {
      return; // Đã tồn tại bản ghi y hệt, không ghi trùng
    }
  }

  sheet.appendRow([
    timestamp,
    entryObj.email || '',
    entryObj.fullName || '',
    entryObj.phone || '',
    entryObj.apolloCenter || '',
    entryObj.department || '',
    stationId,
    entryObj.stationTitle || '',
    entryObj.category || '',
    entryObj.selectedTag || '',
    interested,
    actionable,
    meaningful
  ]);
}

function isLmsSyntheticTag_(tagStr) {
  var t = String(tagStr || '').trim();
  if (!t) return false;
  return t.indexOf('LMS Checkpoint') === 0 ||
         t.indexOf('La Bàn Giá Trị') === 0 ||
         t.indexOf('Capstone Chặng 2') === 0;
}

function upsertApolloSummaryRow_(sheet, timestamp, profile, entries, analytics, lmsQuizMeta) {
  var data = sheet.getDataRange().getValues();
  var emailColIdx = 3;
  var phoneColIdx = 2;

  var targetRowIdx = -1;
  var targetEmail = String(profile.email || '').trim().toLowerCase();
  var targetPhone = normalizePhone(profile.phone || '');

  for (var i = 1; i < data.length; i++) {
    var rowEmail = String(data[i][emailColIdx] || '').trim().toLowerCase();
    var rowPhone = normalizePhone(data[i][phoneColIdx] || '');
    if ((targetEmail && rowEmail === targetEmail) || (targetPhone && rowPhone === targetPhone)) {
      targetRowIdx = i + 1;
      break;
    }
  }

  var isLmsSource = String(profile.department || '').trim().toUpperCase() === 'LMS';
  var stationMap = {};
  if (Array.isArray(entries)) {
    for (var j = 0; j < entries.length; j++) {
      var e = entries[j];
      if (e && e.stationId) {
        stationMap[e.stationId] = e;
      }
    }
  }

  var prevRow = targetRowIdx > 0 ? data[targetRowIdx - 1] : null;
  var maxPrevStation = (prevRow && prevRow.length > 31) ? 6 : 5;
  if (prevRow) {
    for (var sId = 1; sId <= maxPrevStation; sId++) {
      var baseCol = 8 + (sId - 1) * 4;
      var exTag = prevRow[baseCol];
      var exIntr = prevRow[baseCol + 1];
      var exAct = prevRow[baseCol + 2];
      var exMng = prevRow[baseCol + 3];
      var hasExistingStation = Boolean(exTag || exIntr || exAct || exMng);
      var existingIsFromFiveStationApp = hasExistingStation && !isLmsSyntheticTag_(exTag);

      // Bảo vệ không để syntheticEntries từ LMS ghi đè lên dữ liệu Trạm đã có
      if (hasExistingStation && (!stationMap[sId] || (isLmsSource && existingIsFromFiveStationApp))) {
        stationMap[sId] = {
          stationId: sId,
          selectedTag: exTag || '',
          interestedText: exIntr || '',
          actionableText: exAct || '',
          meaningfulText: exMng || ''
        };
      }
    }
  }

  var completedStations = Object.keys(stationMap).length;
  var prevStatusStr = prevRow ? String(prevRow[7] || '').trim() : '';
  var prevQuizPrefix = '';
  if (prevStatusStr.indexOf('Đạt Quiz ') === 0 || prevStatusStr.indexOf('Quiz ') === 0) {
    prevQuizPrefix = prevStatusStr.split(' • ')[0].trim();
  }

  var incomingQuizPrefix = '';
  if (lmsQuizMeta && lmsQuizMeta.score !== null && lmsQuizMeta.score !== undefined && lmsQuizMeta.score !== '') {
    var scoreNum = Number(lmsQuizMeta.score);
    var isRealAttempt = !isNaN(scoreNum) && (scoreNum > 0 || lmsQuizMeta.passed === true);
    if (isRealAttempt) {
      var pctStr = (lmsQuizMeta.percentage !== null && lmsQuizMeta.percentage !== undefined && lmsQuizMeta.percentage !== '')
        ? (lmsQuizMeta.percentage + '%')
        : (scoreNum + '/10');
      incomingQuizPrefix = lmsQuizMeta.passed ? ('Đạt Quiz ' + pctStr) : ('Quiz ' + pctStr);
    }
  }

  // High-Water Mark cho tiền tố 'Đạt Quiz ...' trên cột H (Trạng Thái)
  var effectiveQuizPrefix = incomingQuizPrefix || prevQuizPrefix;
  if (prevQuizPrefix.indexOf('Đạt Quiz ') === 0 && incomingQuizPrefix.indexOf('Đạt Quiz ') !== 0) {
    effectiveQuizPrefix = prevQuizPrefix;
  }

  var statusStr = '';
  if (effectiveQuizPrefix) {
    if (!isLmsSource && completedStations >= 6) {
      statusStr = effectiveQuizPrefix + ' • Đã hoàn thành 6 trạm';
    } else if (completedStations > 0) {
      statusStr = effectiveQuizPrefix + ' • IAM (' + completedStations + ' mục)';
    } else {
      statusStr = effectiveQuizPrefix;
    }
  } else {
    statusStr = completedStations >= 6 ? 'Đã hoàn thành 6 trạm' : ('Đang làm (' + completedStations + '/6)');
  }

  var resolvedDept = profile.department || (prevRow ? prevRow[5] : '');
  if (isLmsSource && prevRow && prevRow[5] && String(prevRow[5]).trim() !== '' && String(prevRow[5]).trim().toUpperCase() !== 'LMS') {
    resolvedDept = prevRow[5];
  }

  var rowValues = [
    timestamp,
    profile.fullName || (prevRow ? prevRow[1] : ''),
    profile.phone || (prevRow ? prevRow[2] : ''),
    profile.email || (prevRow ? prevRow[3] : ''),
    profile.apolloCenter || (prevRow ? prevRow[4] : ''),
    resolvedDept,
    completedStations > 0 ? ("'" + completedStations + '/6') : (prevRow && prevRow[6] ? prevRow[6] : "'0/6"),
    statusStr,
    stationMap[1] ? (stationMap[1].selectedTag || '') : '',
    stationMap[1] ? (stationMap[1].interestedText || '') : '',
    stationMap[1] ? (stationMap[1].actionableText || '') : '',
    stationMap[1] ? (stationMap[1].meaningfulText || '') : '',
    stationMap[2] ? (stationMap[2].selectedTag || '') : '',
    stationMap[2] ? (stationMap[2].interestedText || '') : '',
    stationMap[2] ? (stationMap[2].actionableText || '') : '',
    stationMap[2] ? (stationMap[2].meaningfulText || '') : '',
    stationMap[3] ? (stationMap[3].selectedTag || '') : '',
    stationMap[3] ? (stationMap[3].interestedText || '') : '',
    stationMap[3] ? (stationMap[3].actionableText || '') : '',
    stationMap[3] ? (stationMap[3].meaningfulText || '') : '',
    stationMap[4] ? (stationMap[4].selectedTag || '') : '',
    stationMap[4] ? (stationMap[4].interestedText || '') : '',
    stationMap[4] ? (stationMap[4].actionableText || '') : '',
    stationMap[4] ? (stationMap[4].meaningfulText || '') : '',
    stationMap[5] ? (stationMap[5].selectedTag || '') : '',
    stationMap[5] ? (stationMap[5].interestedText || '') : '',
    stationMap[5] ? (stationMap[5].actionableText || '') : '',
    stationMap[5] ? (stationMap[5].meaningfulText || '') : '',
    stationMap[6] ? (stationMap[6].selectedTag || '') : '',
    stationMap[6] ? (stationMap[6].interestedText || '') : '',
    stationMap[6] ? (stationMap[6].actionableText || '') : '',
    stationMap[6] ? (stationMap[6].meaningfulText || '') : '',
    (analytics && analytics.averageHappinessScore) ? analytics.averageHappinessScore : (prevRow ? (prevRow.length > 31 ? prevRow[32] : prevRow[28]) : ''),
    (analytics && analytics.averageLeadershipScore) ? analytics.averageLeadershipScore : (prevRow ? (prevRow.length > 31 ? prevRow[33] : prevRow[29]) : ''),
    (analytics && analytics.balanceIndex) ? (analytics.balanceIndex + '%') : (prevRow ? (prevRow.length > 31 ? prevRow[34] : prevRow[30]) : '')
  ];

  if (targetRowIdx > 0) {
    sheet.getRange(targetRowIdx, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }
}

function upsertLmsCheckpointsRow_(sheet, timestamp, body, cp1Sets, cp2Sets, iam11Sets, iam12Sets, iam13Sets, capstoneSets) {
  var data = sheet.getDataRange().getValues();
  var emailColIdx = 3;
  var phoneColIdx = 4;

  var targetEmail = String(body.email || '').trim().toLowerCase();
  var targetPhone = normalizePhone(body.phone || '');
  var targetRowIdx = -1;

  for (var i = 1; i < data.length; i++) {
    var rEmail = String(data[i][emailColIdx] || '').trim().toLowerCase();
    var rPhone = normalizePhone(data[i][phoneColIdx] || '');
    if ((targetEmail && rEmail === targetEmail) || (targetPhone && rPhone === targetPhone)) {
      targetRowIdx = i + 1;
      break;
    }
  }

  var prev = targetRowIdx > 0 ? data[targetRowIdx - 1] : null;

  // 1. High-Water Mark Protection cho điểm Quiz
  var rawScore = body.score !== undefined && body.score !== null
    ? body.score
    : (body.stage1_quiz_score !== undefined && body.stage1_quiz_score !== null ? body.stage1_quiz_score : null);
  var rawScoreVal = (rawScore !== null && rawScore !== '' && !isNaN(Number(rawScore))) ? Number(rawScore) : null;

  var rawPct = body.percentage !== undefined && body.percentage !== null
    ? body.percentage
    : (body.stage1_quiz_percentage !== undefined && body.stage1_quiz_percentage !== null ? body.stage1_quiz_percentage : null);
  var rawPctVal = (rawPct !== null && rawPct !== '' && !isNaN(Number(rawPct))) ? Number(rawPct) : null;

  var rawPassedVal = body.passed !== undefined && body.passed !== null
    ? Boolean(body.passed)
    : (body.stage1_quiz_passed !== undefined && body.stage1_quiz_passed !== null ? Boolean(body.stage1_quiz_passed) : null);

  var quizAnswersObj = body.answers || body.stage1_quiz_answers || {};
  var incomingAnswersCount = (quizAnswersObj && typeof quizAnswersObj === 'object') ? Object.keys(quizAnswersObj).length : 0;

  var prevScore = (prev && prev[7] !== '' && prev[7] !== null && prev[7] !== undefined && !isNaN(Number(prev[7])))
    ? Number(prev[7])
    : null;
  var prevPct = (prev && prev[8] !== '' && prev[8] !== null && prev[8] !== undefined && !isNaN(Number(prev[8])))
    ? Number(prev[8])
    : null;
  var prevStatusStr = prev ? String(prev[9] || '') : '';
  var prevPassed = prevStatusStr === 'Đạt chuẩn' || (prevPct !== null && prevPct >= 80) || (prevScore !== null && prevScore >= 8);

  var hasValidIncomingQuiz = (rawScoreVal !== null && !isNaN(rawScoreVal)) && (incomingAnswersCount > 0 || rawScoreVal > 0 || rawPassedVal === true);
  var useIncomingQuiz = hasValidIncomingQuiz && (
    prevScore === null ||
    rawScoreVal > prevScore ||
    (rawScoreVal === prevScore && incomingAnswersCount > 0)
  );
  if (prevPassed && rawPassedVal === false && (rawScoreVal === null || rawScoreVal < (prevScore !== null ? prevScore : 8))) {
    useIncomingQuiz = false;
  }

  var quizScore = '';
  var quizPct = '';
  var quizStatusStr = '';
  var quizAttempts = '';
  var quizAnswersJson = '';

  if (useIncomingQuiz) {
    quizScore = rawScoreVal;
    var totalQ = Number(body.total_questions || body.stage1_quiz_total || 10) || 10;
    quizPct = rawPctVal !== null ? rawPctVal : Math.round((rawScoreVal / totalQ) * 100);
    var effectivePassed = (rawPassedVal === true) || prevPassed || (quizPct >= 80);
    quizStatusStr = effectivePassed ? 'Đạt chuẩn' : 'Chưa đạt';
    quizAttempts = body.attempt_number || body.stage1_quiz_attempts || (prev && prev[10] ? prev[10] : 1);
    quizAnswersJson = incomingAnswersCount > 0 ? JSON.stringify(quizAnswersObj) : (prev ? prev[11] : '');
  } else {
    quizScore = prevScore !== null ? prevScore : (prev ? prev[7] : '');
    quizPct = prevPct !== null ? prevPct : (prev ? prev[8] : '');
    quizStatusStr = prev ? prev[9] : '';
    quizAttempts = prev && prev[10] ? prev[10] : '';
    quizAnswersJson = prev ? prev[11] : '';
  }

  var topVals = Array.isArray(body.top7_values) && body.top7_values.length > 0
    ? body.top7_values
    : (Array.isArray(body.stage1_values) && body.stage1_values.length > 0 ? body.stage1_values : []);
  var topValsStr = topVals.length > 0 ? topVals.join(', ') : (prev ? prev[12] : '');

  // 2. Giải mã prev[25] (rawSetsJson) và dùng mergeIamSets_ hợp nhất cp1_sets, cp2_sets giữa các thiết bị
  var prevCp1Sets = [];
  var prevCp2Sets = [];
  if (prev && prev[25]) {
    try {
      var parsedRawSets = JSON.parse(String(prev[25]));
      if (parsedRawSets && typeof parsedRawSets === 'object') {
        if (Array.isArray(parsedRawSets.cp1_sets)) prevCp1Sets = parsedRawSets.cp1_sets;
        if (Array.isArray(parsedRawSets.cp2_sets)) prevCp2Sets = parsedRawSets.cp2_sets;
      }
    } catch (eParseRaw) {}
  }

  var mergedCp1Sets = mergeIamSets_(prevCp1Sets, cp1Sets, 'cp1');
  var mergedCp2Sets = mergeIamSets_(prevCp2Sets, cp2Sets, 'cp2');

  var cp1Count = mergedCp1Sets.length > 0 ? mergedCp1Sets.length : (prev ? prev[13] : 0);
  var cp1I = mergedCp1Sets.length > 0 ? formatIamSetsColumn_(mergedCp1Sets, 'I') : (prev ? prev[14] : '');
  var cp1A = mergedCp1Sets.length > 0 ? formatIamSetsColumn_(mergedCp1Sets, 'A') : (prev ? prev[15] : '');
  var cp1M = mergedCp1Sets.length > 0 ? formatIamSetsColumn_(mergedCp1Sets, 'M') : (prev ? prev[16] : '');

  var cp2Count = mergedCp2Sets.length > 0 ? mergedCp2Sets.length : (prev ? prev[17] : 0);
  var cp2I = mergedCp2Sets.length > 0 ? formatIamSetsColumn_(mergedCp2Sets, 'I') : (prev ? prev[18] : '');
  var cp2A = mergedCp2Sets.length > 0 ? formatIamSetsColumn_(mergedCp2Sets, 'A') : (prev ? prev[19] : '');
  var cp2M = mergedCp2Sets.length > 0 ? formatIamSetsColumn_(mergedCp2Sets, 'M') : (prev ? prev[20] : '');

  var lessonsIamArr = [];
  if (iam11Sets.length > 0) lessonsIamArr.push('1.1: I=' + iam11Sets[0].I + ' | A=' + iam11Sets[0].A + ' | M=' + iam11Sets[0].M);
  if (iam12Sets.length > 0) lessonsIamArr.push('1.2: I=' + iam12Sets[0].I + ' | A=' + iam12Sets[0].A + ' | M=' + iam12Sets[0].M);
  if (iam13Sets.length > 0) lessonsIamArr.push('1.3: I=' + iam13Sets[0].I + ' | A=' + iam13Sets[0].A + ' | M=' + iam13Sets[0].M);
  var lessonsIamStr = lessonsIamArr.length > 0 ? lessonsIamArr.join('\n') : (prev ? prev[21] : '');

  var capstoneStr = capstoneSets.length > 0
    ? ('I: ' + formatIamSetsColumn_(capstoneSets, 'I') + '\nA: ' + formatIamSetsColumn_(capstoneSets, 'A') + '\nM: ' + formatIamSetsColumn_(capstoneSets, 'M'))
    : (prev ? prev[22] : '');

  var habitsObj = body.stage2_habits || {};
  var habitsStr = Object.keys(habitsObj).length > 0 ? JSON.stringify(habitsObj) : (prev ? prev[23] : '');
  var quickNotesStr = body.quick_notes ? String(body.quick_notes).trim() : (prev ? prev[24] : '');

  var rawSetsJson = (mergedCp1Sets.length > 0 || mergedCp2Sets.length > 0)
    ? JSON.stringify({ cp1_sets: mergedCp1Sets, cp2_sets: mergedCp2Sets })
    : (prev ? prev[25] : '');

  var rowValues = [
    timestamp,
    body.learner_id || (prev ? prev[1] : 'DHM-USER'),
    body.name || (prev ? prev[2] : ''),
    targetEmail || (prev ? prev[3] : ''),
    body.phone || (prev ? prev[4] : ''),
    body.cohort || (prev ? prev[5] : 'Team Happiness Apollo'),
    body.action || body.type || 'sync',
    quizScore,
    quizPct,
    quizStatusStr,
    quizAttempts,
    quizAnswersJson,
    topValsStr,
    cp1Count,
    cp1I,
    cp1A,
    cp1M,
    cp2Count,
    cp2I,
    cp2A,
    cp2M,
    lessonsIamStr,
    capstoneStr,
    habitsStr,
    quickNotesStr,
    rawSetsJson
  ];

  if (targetRowIdx > 0) {
    sheet.getRange(targetRowIdx, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }

  return {
    cp1Sets: mergedCp1Sets,
    cp2Sets: mergedCp2Sets,
    quizScore: quizScore,
    quizPct: quizPct,
    quizStatusStr: quizStatusStr
  };
}

function handleGetLmsIamSubmissions_(params) {
  var results = {
    success: true,
    apolloSummary: [],
    apolloLogs: [],
    lmsCheckpoints: [],
    blooming5Lang: [],
    bloomingIam: [],
    bloomingFunnel: []
  };

  var sheetsToTry = [];
  try {
    var apolloSs = SpreadsheetApp.openById(APOLLO_IAM_SPREADSHEET_ID);
    if (apolloSs) sheetsToTry.push(apolloSs);
  } catch (e1) {}
  try {
    var mainSs = getSpreadsheet();
    if (mainSs) sheetsToTry.push(mainSs);
  } catch (e2) {}

  for (var idx = 0; idx < sheetsToTry.length; idx++) {
    var ss = sheetsToTry[idx];
    var sumSheet = ss.getSheetByName(SHEET_APOLLO_SUMMARY);
    if (sumSheet && results.apolloSummary.length === 0) {
      results.apolloSummary = sumSheet.getDataRange().getValues();
    }
    var logSheet = ss.getSheetByName(SHEET_APOLLO_LOGS);
    if (logSheet && results.apolloLogs.length === 0) {
      results.apolloLogs = logSheet.getDataRange().getValues();
    }
    var cpSheet = ss.getSheetByName(SHEET_LMS_CHECKPOINTS);
    if (cpSheet && results.lmsCheckpoints.length === 0) {
      results.lmsCheckpoints = cpSheet.getDataRange().getValues();
    }
    try {
      var b5Sheet = ss.getSheetByName(SHEET_BLOOMING_5LANG);
      if (b5Sheet && results.blooming5Lang.length === 0) {
        results.blooming5Lang = b5Sheet.getDataRange().getValues();
      }
      var bIamSheet = ss.getSheetByName(SHEET_BLOOMING_IAM);
      if (bIamSheet && results.bloomingIam.length === 0) {
        results.bloomingIam = bIamSheet.getDataRange().getValues();
      }
      var bFunnelSheet = ss.getSheetByName(SHEET_BLOOMING_FUNNEL);
      if (bFunnelSheet && results.bloomingFunnel.length === 0) {
        results.bloomingFunnel = bFunnelSheet.getDataRange().getValues();
      }
    } catch (eBloomRead) {}
  }

  return results;
}

function migrateApolloSheetTo35Columns_() {
  var ss = SpreadsheetApp.openById(APOLLO_IAM_SPREADSHEET_ID);
  var sheet = ss.getSheetByName(SHEET_APOLLO_SUMMARY);
  if (!sheet) return 'Sheet not found';

  var maxCols = sheet.getMaxColumns();
  if (maxCols < 35) {
    sheet.insertColumnsAfter(maxCols, 35 - maxCols);
  }

  var headers = [
    'Thời Gian Cập Nhật', 'Họ Và Tên', 'Số Điện Thoại', 'Email', 'Cơ Sở Apollo', 'Phòng Ban',
    'Số Trạm Hoàn Thành', 'Trạng Thái',
    'Trạm 1 - Tag', 'Trạm 1 - Thấu Hiểu (Interested)', 'Trạm 1 - Ứng Dụng (Actionable)', 'Trạm 1 - Ý Nghĩa (Meaningful)',
    'Trạm 2 - Tag', 'Trạm 2 - Thấu Hiểu (Interested)', 'Trạm 2 - Ứng Dụng (Actionable)', 'Trạm 2 - Ý Nghĩa (Meaningful)',
    'Trạm 3 - Tag', 'Trạm 3 - Thấu Hiểu (Interested)', 'Trạm 3 - Ứng Dụng (Actionable)', 'Trạm 3 - Ý Nghĩa (Meaningful)',
    'Trạm 4 - Tag', 'Trạm 4 - Thấu Hiểu (Interested)', 'Trạm 4 - Ứng Dụng (Actionable)', 'Trạm 4 - Ý Nghĩa (Meaningful)',
    'Trạm 5 - Tag', 'Trạm 5 - Thấu Hiểu (Interested)', 'Trạm 5 - Ứng Dụng (Actionable)', 'Trạm 5 - Ý Nghĩa (Meaningful)',
    'Trạm 6 - Tag', 'Trạm 6 - Thấu Hiểu (Interested)', 'Trạm 6 - Ứng Dụng (Actionable)', 'Trạm 6 - Ý Nghĩa (Meaningful)',
    'Điểm Hạnh Phúc (Happiness)', 'Điểm Lãnh Đạo (Leadership)', 'Chỉ Số Cân Bằng (%)'
  ];
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  var headerRange = sheet.getRange(1, 1, 1, headers.length);
  headerRange.setBackground('#991B1B');
  headerRange.setFontColor('#FFFFFF');
  headerRange.setFontWeight('bold');

  // Di chuyển 3 cột Analytics cũ của các hàng hiện có (từ cột 29..31 sang 33..35)
  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    // Format cột Điểm Hạnh Phúc và Điểm Lãnh Đạo dạng số, Chỉ Số Cân Bằng dạng %
    sheet.getRange(2, 33, lastRow - 1, 2).setNumberFormat('0.0');
    for (var ri = 2; ri <= lastRow; ri++) {
      var hVal = sheet.getRange(ri, 33).getValue();
      var lVal = sheet.getRange(ri, 34).getValue();
      if (typeof hVal === 'number' && hVal > 10) {
        sheet.getRange(ri, 33).setValue(Math.round(hVal / 10) / 10);
      }
      if (typeof lVal === 'number' && lVal > 10) {
        sheet.getRange(ri, 34).setValue(Math.round(lVal / 10) / 10);
      }
    }
  }

  // Tự động đồng bộ ngược Trạm 6 từ tab SHEET_APOLLO_LOGS nếu đã nộp
  var logSheet = ss.getSheetByName(SHEET_APOLLO_LOGS);
  var backfilled = 0;
  if (logSheet) {
    var logs = logSheet.getDataRange().getValues();
    var sumData = sheet.getDataRange().getValues();
    for (var i = 1; i < logs.length; i++) {
      var sNum = String(logs[i][6] || '').replace(/\D+/g, '');
      if (sNum === '6') {
        var logEmail = String(logs[i][1] || '').trim().toLowerCase();
        var logPhone = normalizePhone(logs[i][3] || '');
        for (var r = 1; r < sumData.length; r++) {
          var sumEmail = String(sumData[r][3] || '').trim().toLowerCase();
          var sumPhone = normalizePhone(sumData[r][2] || '');
          if ((logEmail && sumEmail === logEmail) || (logPhone && sumPhone === logPhone)) {
            var tag = logs[i][9] || '';
            var intr = logs[i][10] || '';
            var act = logs[i][11] || '';
            var mng = logs[i][12] || '';
            sheet.getRange(r + 1, 29, 1, 4).setValues([[tag, intr, act, mng]]);
            // Tính lại số trạm hoàn thành
            var comp = 0;
            for (var st = 1; st <= 6; st++) {
              var stVal = sheet.getRange(r + 1, 8 + (st - 1) * 4 + 1).getValue();
              if (stVal) comp++;
            }
            sheet.getRange(r + 1, 7).setValue("'" + comp + "/6");
            var stStatus = comp >= 6 ? 'Đã hoàn thành 6 trạm' : ('Đang làm (' + comp + '/6)');
            var curStat = String(sheet.getRange(r + 1, 8).getValue() || '');
            if (curStat.indexOf(' • ') > -1) {
              var prefix = curStat.split(' • ')[0].trim();
              sheet.getRange(r + 1, 8).setValue(prefix + ' • ' + (comp >= 6 ? 'Đã hoàn thành 6 trạm' : ('IAM (' + comp + ' mục)')));
            } else {
              sheet.getRange(r + 1, 8).setValue(stStatus);
            }
            backfilled++;
            break;
          }
        }
      }
    }
  }

  return 'Migration complete: ' + lastRow + ' rows processed, backfilled ' + backfilled + ' station 6 entries.';
}



// =============================================================================
// CENTRALIZED MASTER ROSTER & COMPOUND KEY ADMIN MANAGEMENT API
// =============================================================================

function getMasterRosterSpreadsheet_() {
  if (typeof APOLLO_IAM_SPREADSHEET_ID !== 'undefined' && APOLLO_IAM_SPREADSHEET_ID) {
    try {
      var ss = SpreadsheetApp.openById(APOLLO_IAM_SPREADSHEET_ID);
      if (ss) return ss;
    } catch (e) {
      console.warn("Could not open APOLLO_IAM_SPREADSHEET_ID:", e);
    }
  }
  return getSpreadsheet();
}

function generateSecureHexToken(length) {
  length = length || 32;
  var byteCount = Math.ceil(length / 2);
  var randomBytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + "_" + (new Date().getTime()) + "_" + Math.random()
  );
  var hexString = "";
  for (var i = 0; i < byteCount && i < randomBytes.length; i++) {
    var byte = randomBytes[i];
    var unsignedByte = byte < 0 ? byte + 256 : byte;
    var hex = unsignedByte.toString(16);
    hexString += (hex.length === 1 ? "0" : "") + hex;
  }
  while (hexString.length < length) {
    hexString += Math.floor(Math.random() * 16).toString(16);
  }
  return hexString.substring(0, length);
}

function validateEmail(email) {
  if (!email || typeof email !== 'string') return false;
  var re = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  return re.test(email);
}

function validatePhone(phone) {
  if (!phone || typeof phone !== 'string') return false;
  var cleanPhone = phone.replace(/[\s.-]/g, '');
  var re = /^(0|\+84)[3|5|7|8|9][0-9]{8}$/;
  return re.test(cleanPhone);
}

function logMasterRosterActivity_(eventType, email, cohort, details) {
  try {
    var ss = getMasterRosterSpreadsheet_();
    var logsSheet = ss.getSheetByName('Activation_Logs');
    if (!logsSheet) {
      logsSheet = ss.insertSheet('Activation_Logs');
      logsSheet.appendRow(['Log_ID', 'Timestamp', 'Event_Type', 'Email', 'Cohort', 'Details']);
    }
    var now = new Date();
    var logId = 'LOG_' + Utilities.formatDate(now, 'GMT+7', 'yyyyMMdd_HHmmss') + '_' + Math.floor(100 + Math.random() * 900);
    logsSheet.appendRow([logId, now.toISOString(), eventType, email || '', cohort || '', details || '']);
  } catch (e) {
    console.warn('logMasterRosterActivity_ error:', e);
  }
}

var MASTER_ROSTER_HEADERS = [
  "Compound_Key", "Email", "Phone", "Full_Name", "Cohort_ID",
  "Enrollment_Status", "Activation_Status", "Activation_Type", "Role",
  "Password_Hash", "Default_Password", "Force_Pwd_Change", "Is_Paid",
  "Payment_Status", "Created_At", "Activated_At", "Admin_Notes"
];

function getOrCreateMasterRosterSheet(ss) {
  if (!ss) ss = getMasterRosterSpreadsheet_();
  var sheet = ss.getSheetByName('Master_Roster');
  if (!sheet) {
    sheet = ss.insertSheet('Master_Roster');
    sheet.appendRow(MASTER_ROSTER_HEADERS);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, MASTER_ROSTER_HEADERS.length).setFontWeight("bold").setBackground("#F3F4F6");
  }
  return sheet;
}

function normalizeCohortSlug(cohort) {
  if (!cohort) return "DHM8";
  return String(cohort).trim().toUpperCase()
    .replace(/\s+/g, '_')
    .replace(/[^A-Z0-9_]/g, '');
}

/**
 * Thêm học viên bằng tay vào Master_Roster
 */
function handleAdminAddLearner(data) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return jsonOut({ success: false, error: "LOCK_TIMEOUT", message: "Hệ thống đang bận, vui lòng thử lại sau giây lát." });
  }

  try {
    var fullName = data.full_name ? data.full_name.trim() : "";
    var email = data.email ? data.email.trim().toLowerCase() : "";
    var rawPhone = data.phone ? data.phone.trim().replace(/\D/g, "") : "";
    var phone = rawPhone.startsWith("84") ? "0" + rawPhone.slice(2) : rawPhone;
    var cohort = data.cohort ? data.cohort.trim() : "DHM10";
    var cohortSlug = normalizeCohortSlug(cohort);
    var instantActivate = data.instant_activate === true || data.instantActivate === true || data.instant_activate === "true";

    if (!fullName) {
      return jsonOut({ success: false, error: "MISSING_NAME", message: "Vui lòng nhập họ và tên học viên." });
    }
    if (!validateEmail(email)) {
      return jsonOut({ success: false, error: "INVALID_EMAIL", message: "Địa chỉ email không đúng định dạng." });
    }
    if (phone && phone.length < 9) {
      return jsonOut({ success: false, error: "INVALID_PHONE", message: "Số điện thoại không hợp lệ." });
    }

    var ss = getMasterRosterSpreadsheet_();
    var sheet = getOrCreateMasterRosterSheet(ss);
    var rows = sheet.getDataRange().getValues();

    var versionCount = 0;
    var existingActiveRowIdx = -1;

    for (var i = 1; i < rows.length; i++) {
      var rEmail = String(rows[i][1] || "").toLowerCase().trim();
      var rCohort = normalizeCohortSlug(rows[i][4]);
      var rStatus = String(rows[i][5] || "").toUpperCase().trim();

      if (rEmail === email && rCohort === cohortSlug) {
        versionCount++;
        if (rStatus === "ACTIVE") {
          existingActiveRowIdx = i + 1;
        }
      }
    }

    if (existingActiveRowIdx !== -1) {
      return jsonOut({
        success: false,
        error: "DUPLICATE_ACTIVE_LEARNER",
        message: "Học viên với email này đã có hồ sơ ACTIVE trong khóa " + cohort + ". Vui lòng vô hiệu hóa trước nếu muốn tạo bản ghi mới."
      });
    }

    var newVersion = "V" + (versionCount + 1);
    var compoundKey = email + "#" + cohortSlug + "#" + newVersion;
    var nowIso = new Date().toISOString();
    var last4 = phone.length >= 4 ? phone.slice(-4) : "1234";
    var defaultPwd = last4;
    var pwdHash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, defaultPwd)
      .map(function(b) { return (b < 0 ? b + 256 : b).toString(16).padStart(2, '0'); })
      .join('');

    var enrollmentStatus = "ACTIVE";
    var activationStatus = instantActivate ? "ACTIVATED" : "PENDING";
    var activationType = instantActivate ? "INSTANT_MANUAL" : "MAGIC_LINK";
    var activatedAt = instantActivate ? nowIso : "";

    sheet.appendRow([
      compoundKey,
      email,
      "'" + phone,
      fullName,
      cohort,
      enrollmentStatus,
      activationStatus,
      activationType,
      "Learner",
      pwdHash,
      "'" + defaultPwd,
      true, // Force_Pwd_Change
      true, // Is_Paid
      "PAID",
      nowIso,
      activatedAt,
      data.admin_notes || ("Added manually by Admin (" + activationType + ")")
    ]);

    var activationLink = "";
    if (!instantActivate) {
      var token = generateSecureHexToken(32);
      var tokensSheet = ss.getSheetByName("Activation_Tokens");
      if (tokensSheet) {
        tokensSheet.appendRow([
          Utilities.getUuid(),
          nowIso,
          email,
          token,
          new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
          "ACTIVE",
          "",
          cohort
        ]);
      }
      activationLink = "https://culturecode-feedforward.vercel.app/lms/?action=activate_account&token=" + token + "&email=" + encodeURIComponent(email) + "&compound_key=" + encodeURIComponent(compoundKey);
      
      try {
        var activationHtml = renderEmailShell_(
          'Kích hoạt tài khoản học tập — Khóa ' + cohort,
          'Liên kết kích hoạt tài khoản trên hệ thống Delivering Happiness LMS',
          '<div class="greeting">Thân gửi Anh/Chị ' + escapeHtml_(fullName) + ',</div>' +
          '<p class="paragraph">CultureCode Team trân trọng gửi Anh/Chị liên kết kích hoạt tài khoản học tập trên hệ thống Delivering Happiness LMS cho khóa <strong>' + escapeHtml_(cohort) + '</strong>:</p>' +
          '<p><a class="btn" href="' + escapeHtml_(activationLink) + '" target="_blank">Kích hoạt tài khoản học tập</a></p>' +
          '<p style="font-size:13px; color:#6b7280;">Liên kết có hiệu lực trong vòng 72 giờ. Hoặc sao chép liên kết sau:<br>' + escapeHtml_(activationLink) + '</p>'
        );
        GmailApp.sendEmail(
          email,
          "[Delivering Happiness] Kích hoạt tài khoản học tập - Khóa " + cohort,
          "Thân gửi Anh/Chị " + fullName + ",\n\nCultureCode Team trân trọng gửi Anh/Chị liên kết kích hoạt tài khoản học tập trên hệ thống Delivering Happiness LMS:\n" + activationLink + "\n\nLiên kết có hiệu lực trong vòng 72 giờ.\n\nTrân trọng,\nCultureCode Team",
          { name: "Delivering Happiness", htmlBody: activationHtml }
        );
      } catch (mailErr) {
        console.warn("Lỗi gửi mail kích hoạt:", mailErr);
      }
    }

    logMasterRosterActivity_("ADMIN_ADD_LEARNER", email, cohort, "CompoundKey: " + compoundKey + ", Instant: " + instantActivate);

    return jsonOut({
      success: true,
      message: instantActivate ? "Đã thêm và kích hoạt học viên thành công!" : "Đã thêm học viên và gửi email kích hoạt!",
      compound_key: compoundKey,
      activation_status: activationStatus,
      default_password: defaultPwd,
      activation_link: activationLink
    });

  } catch (err) {
    return jsonOut({ success: false, error: "SERVER_ERROR", message: err.toString() });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Kích hoạt học viên bằng tay tức thì
 */
function handleAdminInstantActivate(data) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return jsonOut({ success: false, error: "LOCK_TIMEOUT", message: "Hệ thống đang bận, vui lòng thử lại sau giây lát." });
  }

  try {
    var compoundKey = data.compound_key ? data.compound_key.trim() : "";
    var email = data.email ? data.email.trim().toLowerCase() : "";
    var cohort = data.cohort ? normalizeCohortSlug(data.cohort) : "";

    if (!compoundKey && (!email || !cohort)) {
      return jsonOut({ success: false, error: "MISSING_IDENTIFIER", message: "Cần cung cấp Compound_Key hoặc Email + Cohort." });
    }

    var ss = getMasterRosterSpreadsheet_();
    var sheet = getOrCreateMasterRosterSheet(ss);
    var rows = sheet.getDataRange().getValues();

    var targetRowIdx = -1;
    for (var i = 1; i < rows.length; i++) {
      var rKey = String(rows[i][0] || "").trim();
      var rEmail = String(rows[i][1] || "").toLowerCase().trim();
      var rCohort = normalizeCohortSlug(rows[i][4]);

      if (compoundKey && rKey === compoundKey) {
        targetRowIdx = i + 1;
        break;
      } else if (!compoundKey && rEmail === email && rCohort === cohort) {
        targetRowIdx = i + 1;
        break;
      }
    }

    if (targetRowIdx === -1) {
      return jsonOut({ success: false, error: "LEARNER_NOT_FOUND", message: "Không tìm thấy học viên trong danh bạ tập trung." });
    }

    var nowIso = new Date().toISOString();
    var currentPhone = String(rows[targetRowIdx - 1][2] || "").replace(/\D/g, "");
    var last4 = currentPhone.length >= 4 ? currentPhone.slice(-4) : "1234";
    var defaultPwd = last4;
    var pwdHash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, defaultPwd)
      .map(function(b) { return (b < 0 ? b + 256 : b).toString(16).padStart(2, '0'); })
      .join('');

    sheet.getRange(targetRowIdx, 6).setValue("ACTIVE");
    sheet.getRange(targetRowIdx, 7).setValue("ACTIVATED");
    sheet.getRange(targetRowIdx, 8).setValue("INSTANT_MANUAL");
    sheet.getRange(targetRowIdx, 10).setValue(pwdHash);
    sheet.getRange(targetRowIdx, 11).setValue(defaultPwd);
    sheet.getRange(targetRowIdx, 12).setValue(true);
    sheet.getRange(targetRowIdx, 16).setValue(nowIso);

    logMasterRosterActivity_("ADMIN_INSTANT_ACTIVATE", email, cohort, "Row: " + targetRowIdx + ", CompoundKey: " + compoundKey);

    return jsonOut({
      success: true,
      message: "Đã kích hoạt học viên thành công!",
      compound_key: rows[targetRowIdx - 1][0],
      default_password: defaultPwd
    });

  } catch (err) {
    return jsonOut({ success: false, error: "SERVER_ERROR", message: err.toString() });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Vô hiệu hóa hoặc Kích hoạt lại quyền truy cập học viên
 */
function handleAdminToggleEnrollmentStatus(data) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return jsonOut({ success: false, error: "LOCK_TIMEOUT", message: "Hệ thống đang bận, vui lòng thử lại sau giây lát." });
  }

  try {
    var compoundKey = data.compound_key ? data.compound_key.trim() : "";
    var targetStatus = String(data.target_status || "").toUpperCase().trim();

    if (!compoundKey) {
      return jsonOut({ success: false, error: "MISSING_COMPOUND_KEY", message: "Thiếu Compound_Key định danh bản ghi." });
    }
    if (targetStatus !== "ACTIVE" && targetStatus !== "DISABLED" && targetStatus !== "ARCHIVED") {
      return jsonOut({ success: false, error: "INVALID_STATUS", message: "Trạng thái chỉ có thể là ACTIVE, DISABLED hoặc ARCHIVED." });
    }

    var ss = getMasterRosterSpreadsheet_();
    var sheet = getOrCreateMasterRosterSheet(ss);
    var rows = sheet.getDataRange().getValues();

    var targetRowIdx = -1;
    for (var i = 1; i < rows.length; i++) {
      var rKey = String(rows[i][0] || "").trim();
      if (rKey === compoundKey) {
        targetRowIdx = i + 1;
        break;
      }
    }

    if (targetRowIdx === -1) {
      return jsonOut({ success: false, error: "LEARNER_NOT_FOUND", message: "Không tìm thấy học viên với Compound_Key đã cung cấp." });
    }

    sheet.getRange(targetRowIdx, 6).setValue(targetStatus);
    var currentNotes = String(rows[targetRowIdx - 1][16] || "");
    var updateNote = "[" + new Date().toISOString() + "] Status changed to " + targetStatus + " by Admin.";
    sheet.getRange(targetRowIdx, 17).setValue(currentNotes ? currentNotes + " | " + updateNote : updateNote);

    logMasterRosterActivity_("ADMIN_TOGGLE_STATUS", String(rows[targetRowIdx - 1][1]), String(rows[targetRowIdx - 1][4]), "NewStatus: " + targetStatus);

    return jsonOut({
      success: true,
      message: "Đã cập nhật trạng thái học viên thành " + targetStatus + "!",
      compound_key: compoundKey,
      enrollment_status: targetStatus
    });

  } catch (err) {
    return jsonOut({ success: false, error: "SERVER_ERROR", message: err.toString() });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Lưu ghi chú khai vấn (Coach Notes) trực tiếp vào Master_Roster Google Sheets
 */
function handleSaveCoachNote(data) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return jsonOut({ success: false, error: "LOCK_TIMEOUT", message: "Hệ thống đang bận, vui lòng thử lại sau giây lát." });
  }

  try {
    var compoundKey = data.compound_key ? data.compound_key.trim() : "";
    var email = data.email ? data.email.trim().toLowerCase() : "";
    var coachNote = data.coach_note !== undefined ? String(data.coach_note) : "";

    var ss = getMasterRosterSpreadsheet_();
    var sheet = getOrCreateMasterRosterSheet(ss);
    var rows = sheet.getDataRange().getValues();

    var targetRowIdx = -1;
    for (var i = 1; i < rows.length; i++) {
      var rKey = String(rows[i][0] || "").trim();
      var rEmail = String(rows[i][1] || "").toLowerCase().trim();

      if (compoundKey && rKey === compoundKey) {
        targetRowIdx = i + 1;
        break;
      } else if (!compoundKey && email && rEmail === email) {
        targetRowIdx = i + 1;
        break;
      }
    }

    if (targetRowIdx === -1) {
      return jsonOut({ success: false, error: "LEARNER_NOT_FOUND", message: "Không tìm thấy học viên để lưu ghi chú." });
    }

    sheet.getRange(targetRowIdx, 17).setValue(coachNote);

    return jsonOut({
      success: true,
      message: "Đã lưu ghi chú khai vấn vào Master Roster Google Sheets!",
      compound_key: rows[targetRowIdx - 1][0]
    });

  } catch (err) {
    return jsonOut({ success: false, error: "SERVER_ERROR", message: err.toString() });
  } finally {
    lock.releaseLock();
  }
}

/**
 * SEC-01 HARDENING: Khóa endpoint lộ danh bạ & mật khẩu khởi tạo
 */
function handleGetMasterRoster(params) {
  var disabledPayload = {
    success: false,
    error: "ENDPOINT_DISABLED",
    count: 0,
    learners: [],
    message: "Endpoint get_master_roster đã bị khóa vì lý do bảo mật; vui lòng dùng /api/admin/roster."
  };
  var callback = (params && params.callback) ? String(params.callback) : "";
  if (callback && typeof CALLBACK_REGEX !== 'undefined' && CALLBACK_REGEX.test(callback)) {
    return ContentService.createTextOutput(callback + "(" + JSON.stringify(disabledPayload) + ");")
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return jsonOut(disabledPayload);
}

/**
 * SEC-01 HARDENING: Khóa endpoint phân giải mật khẩu khởi tạo phía GAS
 */
function handleResolveLoginIdentity(data) {
  return jsonOut({
    success: false,
    error: "ENDPOINT_DISABLED",
    message: "Endpoint resolve_login_identity đã bị khóa vì lý do bảo mật; vui lòng dùng Central Auth API (/api/auth/login)."
  });
}

// ─── BLOOMING ON 1 (5 NGÔN NGỮ TRÂN TRỌNG & HỆ SINH THÁI ĐA NHÁNH) ──────────
function getBloomingTargetSpreadsheets_() {
  var list = [];
  var seenIds = {};
  try {
    var mainSs = getSpreadsheet();
    if (mainSs && !seenIds[mainSs.getId()]) {
      seenIds[mainSs.getId()] = true;
      list.push(mainSs);
    }
  } catch (e1) {}
  try {
    if (typeof APOLLO_IAM_SPREADSHEET_ID !== 'undefined' && APOLLO_IAM_SPREADSHEET_ID) {
      var extraSs = SpreadsheetApp.openById(APOLLO_IAM_SPREADSHEET_ID);
      if (extraSs && !seenIds[extraSs.getId()]) {
        seenIds[extraSs.getId()] = true;
        list.push(extraSs);
      }
    }
  } catch (e2) {}
  return list;
}

function ensureBloomingSheet_(ss, sheetName, headers, headerBgColor) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow(headers);
    var hdr = sheet.getRange(1, 1, 1, headers.length);
    hdr.setBackground(headerBgColor || '#BE123C');
    hdr.setFontColor('#FFFFFF');
    hdr.setFontWeight('bold');
  }
  return sheet;
}

function upsertBloomingRowByEmail_(sheet, email, matchColIdxOneBased, rowValues) {
  var normEmail = String(email || '').trim().toLowerCase();
  if (normEmail && sheet.getLastRow() > 1) {
    var colVals = sheet.getRange(2, matchColIdxOneBased, sheet.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < colVals.length; i++) {
      if (String(colVals[i][0] || '').trim().toLowerCase() === normEmail) {
        sheet.getRange(i + 2, 1, 1, rowValues.length).setValues([rowValues]);
        return 'updated';
      }
    }
  }
  sheet.appendRow(rowValues);
  return 'inserted';
}

function handleBlooming5LangSubmission_(body) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  try { hasLock = lock.tryLock(15000); } catch (e) { hasLock = false; }

  try {
    var nowStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');
    var name = String(body.full_name || body.name || 'Khách Blooming On').trim();
    var email = String(body.email || '').trim().toLowerCase();
    var phone = String(body.phone || '').trim();
    var company = String(body.company || '').trim();
    var cohort = String(body.cohort || 'Blooming On 1').trim();
    var headers = [
      'Thời Gian Cập Nhật', 'Họ Và Tên', 'Email', 'Số Điện Thoại', 'Đơn Vị / Công Ty',
      'Cohort', 'Ngôn Ngữ #1 (Mã)', 'Ngôn Ngữ #1', 'Điểm #1', 'Phần Trăm #1',
      'Ngôn Ngữ #2', 'Điểm Mù #5', 'Tóm Tắt Thứ Hạng', 'Điểm Chi Tiết (JSON)'
    ];
    var rowValues = [
      nowStr,
      name,
      email,
      phone,
      company,
      cohort,
      String(body.primary_code || ''),
      String(body.primary_language || ''),
      Number(body.primary_score || 0) || 0,
      Number(body.primary_percentage || 0) || 0,
      String(body.secondary_language || ''),
      String(body.blindspot_language || ''),
      String(body.ranked_summary || ''),
      body.scores_json ? JSON.stringify(body.scores_json) : ''
    ];

    var targets = getBloomingTargetSpreadsheets_();
    for (var idx = 0; idx < targets.length; idx++) {
      try {
        var sheet = ensureBloomingSheet_(targets[idx], SHEET_BLOOMING_5LANG, headers, '#BE123C');
        upsertBloomingRowByEmail_(sheet, email, 3, rowValues);
      } catch (eWrite) {}
    }

    return jsonOut({
      success: true,
      action: 'sync_5lang_result',
      email: email,
      primary_code: body.primary_code || '',
      timestamp: nowStr
    });
  } catch (err) {
    return jsonOut({ success: false, error: 'BLOOMING_5LANG_ERROR', message: err.toString() });
  } finally {
    if (hasLock) { try { lock.releaseLock(); } catch (e2) {} }
  }
}

function handleBloomingCheckinSubmission_(body) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  try { hasLock = lock.tryLock(15000); } catch (e) { hasLock = false; }

  try {
    var nowStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');
    var name = String(body.name || body.fullName || 'Khách Blooming On').trim();
    var email = String(body.email || '').trim().toLowerCase();
    var phone = String(body.phone || '').trim();
    var company = String(body.company || '').trim();
    var cohort = String(body.cohort || 'Blooming On 1').trim();
    var headers = [
      'Thời Gian Cập Nhật', 'Họ Và Tên', 'Email', 'Số Điện Thoại', 'Đơn Vị / Công Ty',
      'Cohort', 'Chế Độ I•A•M', 'Insight (I)', 'Action (A)', 'Mindset (M)',
      'Cam Kết 7 Ngày', 'Ngôn Ngữ #1', 'Điểm Mù #5', 'Trạm 1-3 Chi Tiết (JSON)', 'Thảo Luận Nhóm (JSON)'
    ];

    var targets = getBloomingTargetSpreadsheets_();
    for (var idx = 0; idx < targets.length; idx++) {
      try {
        var sheet = ensureBloomingSheet_(targets[idx], SHEET_BLOOMING_IAM, headers, '#9F1239');
        var alreadyExists = false;
        if (email && sheet.getLastRow() > 1) {
          var emails = sheet.getRange(2, 3, sheet.getLastRow() - 1, 1).getValues();
          for (var r = 0; r < emails.length; r++) {
            if (String(emails[r][0] || '').trim().toLowerCase() === email) {
              alreadyExists = true;
              break;
            }
          }
        }
        if (!alreadyExists) {
          sheet.appendRow([nowStr, name, email, phone, company, cohort, '1_STATION', '', '', '', '', '', '', '', '']);
        }
      } catch (eWrite) {}
    }

    return jsonOut({
      success: true,
      action: 'sync_blooming_checkin',
      email: email,
      cohort: cohort,
      timestamp: nowStr
    });
  } catch (err) {
    return jsonOut({ success: false, error: 'BLOOMING_CHECKIN_ERROR', message: err.toString() });
  } finally {
    if (hasLock) { try { lock.releaseLock(); } catch (e2) {} }
  }
}

function handleBloomingWorkshopSubmission_(body) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  try { hasLock = lock.tryLock(15000); } catch (e) { hasLock = false; }

  try {
    var nowStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');
    var name = String(body.name || 'Khách Blooming On').trim();
    var email = String(body.email || '').trim().toLowerCase();
    var phone = String(body.phone || '').trim();
    var company = String(body.company || '').trim();
    var cohort = String(body.cohort || 'Blooming On 1').trim();
    var iam = body.iam || {};
    var headers = [
      'Thời Gian Cập Nhật', 'Họ Và Tên', 'Email', 'Số Điện Thoại', 'Đơn Vị / Công Ty',
      'Cohort', 'Chế Độ I•A•M', 'Insight (I)', 'Action (A)', 'Mindset (M)',
      'Cam Kết 7 Ngày', 'Ngôn Ngữ #1', 'Điểm Mù #5', 'Trạm 1-3 Chi Tiết (JSON)', 'Thảo Luận Nhóm (JSON)'
    ];
    var rowValues = [
      nowStr,
      name,
      email,
      phone,
      company,
      cohort,
      String(body.iamMode || '1_STATION'),
      String(iam.I || ''),
      String(iam.A || ''),
      String(iam.M || ''),
      String(body.commit7d || ''),
      String(body.primaryLangLabel || body.primaryLangCode || ''),
      String(body.blindSpotCode || ''),
      body.stations ? JSON.stringify(body.stations) : '',
      body.discussions ? JSON.stringify(body.discussions) : ''
    ];

    var targets = getBloomingTargetSpreadsheets_();
    for (var idx = 0; idx < targets.length; idx++) {
      try {
        var sheet = ensureBloomingSheet_(targets[idx], SHEET_BLOOMING_IAM, headers, '#9F1239');
        upsertBloomingRowByEmail_(sheet, email, 3, rowValues);
      } catch (eWrite) {}
    }

    return jsonOut({
      success: true,
      action: 'sync_blooming_workshop',
      email: email,
      iamMode: body.iamMode || '1_STATION',
      timestamp: nowStr
    });
  } catch (err) {
    return jsonOut({ success: false, error: 'BLOOMING_WORKSHOP_ERROR', message: err.toString() });
  } finally {
    if (hasLock) { try { lock.releaseLock(); } catch (e2) {} }
  }
}

function handleBloomingFunnelOptin_(body) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  try { hasLock = lock.tryLock(15000); } catch (e) { hasLock = false; }

  try {
    var nowStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');
    var name = String(body.name || 'Khách Blooming On').trim();
    var email = String(body.email || '').trim().toLowerCase();
    var phone = String(body.phone || '').trim();
    var company = String(body.company || '').trim();
    var cohort = String(body.cohort || 'Blooming On 1').trim();
    var interests = Array.isArray(body.interests) ? body.interests : [];
    var note = String(body.note || '').trim();
    var headers = [
      'Thời Gian Cập Nhật', 'Họ Và Tên', 'Email', 'Số Điện Thoại', 'Đơn Vị / Công Ty',
      'Cohort', 'Chương Trình Quan Tâm', 'DHM 11', 'NVC', 'AI Happiness', 'In-house', 'Ghi Chú'
    ];
    var rowValues = [
      nowStr,
      name,
      email,
      phone,
      company,
      cohort,
      interests.join(', '),
      interests.indexOf('DHM11') !== -1 ? 'TRUE' : 'FALSE',
      interests.indexOf('NVC') !== -1 ? 'TRUE' : 'FALSE',
      interests.indexOf('AI_HAPPINESS') !== -1 ? 'TRUE' : 'FALSE',
      interests.indexOf('INHOUSE') !== -1 ? 'TRUE' : 'FALSE',
      note
    ];

    var targets = getBloomingTargetSpreadsheets_();
    for (var idx = 0; idx < targets.length; idx++) {
      try {
        var sheet = ensureBloomingSheet_(targets[idx], SHEET_BLOOMING_FUNNEL, headers, '#047857');
        upsertBloomingRowByEmail_(sheet, email, 3, rowValues);
      } catch (eWrite) {}
    }

    return jsonOut({
      success: true,
      action: 'blooming_funnel_optin',
      email: email,
      interests: interests,
      timestamp: nowStr
    });
  } catch (err) {
    return jsonOut({ success: false, error: 'BLOOMING_FUNNEL_ERROR', message: err.toString() });
  } finally {
    if (hasLock) { try { lock.releaseLock(); } catch (e2) {} }
  }
}

function ensureOnlineKickoffSheet_(ss) {
  var sheetName = 'DHM_Online_Kickoff';
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow([
      'Thời gian (GMT+7)',
      'Interest UUID',
      'Họ và tên',
      'Email',
      'Số điện thoại',
      'Công ty / Tổ chức',
      'Chức danh',
      'Quyền LMS',
      'Trạng thái Email'
    ]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#1f2937').setFontColor('#ffffff');
  }
  return sheet;
}

function sendOnlineKickoffFacultyNotification_(ss, data, interestUuid) {
  var props = getScriptProperties_();
  var facultyStr = props.getProperty('FACULTY_EMAILS') || '';
  var facultyList = facultyStr ? facultyStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean) : [].concat(BTC_EMAILS);
  if (!facultyList || !facultyList.length) {
    facultyList = [].concat(BTC_EMAILS);
  }

  var name = escapeHtml_(data.fullName || '(Chưa nhập tên)');
  var email = escapeHtml_(data.email || 'Chưa cung cấp');
  var phone = escapeHtml_(data.phone || 'Chưa cung cấp');
  var company = escapeHtml_(data.company || 'Chưa cung cấp');
  var jobTitle = escapeHtml_(data.jobTitle || 'Chưa cung cấp');
  var lmsCohort = escapeHtml_(data.lmsCohort || 'DHM_TRIAL_STAGE1');
  var timeStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'HH:mm:ss dd/MM/yyyy');

  var subject = '[CultureCode] Thông báo Ban Giảng Huấn: Đăng ký Phiên Online Khởi động với hạnh phúc - ' + (data.fullName || 'Học viên');

  var body =
    '<div class="greeting">Kính gửi Ban Giảng Huấn &amp; CultureCode Team,</div>' +
    '<div class="badge-congrats" style="display:inline-block; background-color:#eff6ff; color:#1e40af; border:1px solid #bfdbfe; padding:6px 14px; border-radius:6px; font-size:13px; font-weight:700; margin-bottom:18px; text-transform:uppercase;">' +
    '✨ Có học viên mới đăng ký Phiên Online: Khởi động với hạnh phúc' +
    '</div>' +
    '<div class="event-box" style="background-color:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:20px; margin:20px 0;">' +
    '<div class="event-title" style="font-size:16px; font-weight:bold; color:#0f766e; margin-bottom:12px;">📋 Thông tin học viên đăng ký:</div>' +
    '<div class="event-detail"><strong>Họ và tên:</strong> ' + name + '</div>' +
    '<div class="event-detail"><strong>Email:</strong> ' + email + '</div>' +
    '<div class="event-detail"><strong>Số điện thoại / Zalo:</strong> ' + phone + '</div>' +
    '<div class="event-detail"><strong>Công ty / Tổ chức:</strong> ' + company + '</div>' +
    '<div class="event-detail"><strong>Chức danh:</strong> ' + jobTitle + '</div>' +
    '<div class="event-detail"><strong>Quyền LMS đã cấp:</strong> ' + lmsCohort + ' (Chặng 1 — Khởi động với hạnh phúc)</div>' +
    '<div class="event-detail" style="margin-top:8px; font-size:12px; color:#64748b;"><strong>Thời gian ghi nhận:</strong> ' + timeStr + ' | <strong>Mã tham chiếu:</strong> ' + escapeHtml_(interestUuid || '') + '</div>' +
    '</div>' +
    '<p class="paragraph" style="font-size:13.5px; color:#64748b; font-style:italic;">Hệ thống đã tự động tạo tài khoản LMS cơ bản (Chặng 1) và gửi email kích hoạt cho học viên. Thông tin cũng đã được lưu tại tab DHM_Online_Kickoff.</p>';

  var fullHtml = renderEmailShell_(
    'Phiên Online: Khởi động với hạnh phúc — Thông báo Ban Giảng Huấn',
    'Đăng ký mới: ' + name,
    body
  );

  var testMode = props.getProperty('TEST_MODE') === 'true';
  var allowlistStr = props.getProperty('RECIPIENT_ALLOWLIST') || '';
  var allowlist = allowlistStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean);
  var targetTo = facultyList.join(',');
  var finalSubject = subject;
  if (testMode) {
    if (!allowlist.length) {
      writeSystemLog(ss, 'WARN', 'Skipping Online Kickoff faculty email: TEST_MODE active but RECIPIENT_ALLOWLIST empty');
      return;
    }
    targetTo = allowlist.join(',');
    finalSubject = '[TEST -> ' + facultyList.join(',') + '] ' + subject;
  }

  MailApp.sendEmail({
    to: targetTo,
    subject: finalSubject,
    htmlBody: fullHtml,
    name: 'CultureCode Team'
  });

  writeSystemLog(ss, 'INFO', 'Online kickoff faculty notification sent', (interestUuid || email) + ' to ' + targetTo);
}

function handleOnlineKickoffActivation_(body) {
  var payload = body || {};
  var interestUuid = String(payload.interestUuid || '').trim();
  var fullName = String(payload.fullName || 'Học viên').trim();
  var email = String(payload.email || '').trim().toLowerCase();
  var phone = String(payload.phone || '').trim();
  var company = String(payload.company || '').trim();
  var jobTitle = String(payload.jobTitle || '').trim();
  var activationUrl = String(payload.activationUrl || '').trim();
  var lmsCohort = String(payload.lmsCohort || 'DHM_TRIAL_STAGE1').trim();

  if (!email || email.indexOf('@') === -1) {
    return jsonOut({ success: false, error: 'INVALID_EMAIL' });
  }
  if (!activationUrl || !/^https?:\/\//i.test(activationUrl)) {
    return jsonOut({ success: false, error: 'INVALID_ACTIVATION_URL' });
  }

  var props = getScriptProperties_();
  var testMode = props.getProperty('TEST_MODE') === 'true';
  var allowlistStr = props.getProperty('RECIPIENT_ALLOWLIST') || '';
  var allowlist = allowlistStr.split(',').map(function(e) { return e.trim(); }).filter(Boolean);
  var toAddress = testMode ? allowlist.join(',') : email;

  if (!toAddress) {
    return jsonOut({ success: false, error: 'TEST_MODE_EMPTY_ALLOWLIST' });
  }
  if (typeof getRemainingQuota === 'function' && getRemainingQuota() < 5) {
    return jsonOut({ success: false, error: 'MAIL_QUOTA_LOW' });
  }

  var ss = getSpreadsheet();
  var lock = LockService.getScriptLock();
  var hasLock = false;
  var targetRow = -1;
  var isDuplicate = false;
  var nowStr = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');

  try {
    hasLock = lock.tryLock(10000);
    var sheet = ensureOnlineKickoffSheet_(ss);
    var lastRow = sheet.getLastRow();
    if (interestUuid && lastRow > 1) {
      var uuids = sheet.getRange(2, 2, lastRow - 1, 2).getValues();
      var statuses = sheet.getRange(2, 9, lastRow - 1, 1).getValues();
      for (var i = 0; i < uuids.length; i++) {
        if (String(uuids[i][0] || '').trim() === interestUuid) {
          targetRow = i + 2;
          if (String(statuses[i][0] || '').trim() === 'SENT') {
            isDuplicate = true;
          }
          break;
        }
      }
    }

    if (isDuplicate) {
      return jsonOut({ success: true, duplicate: true, email_sent: true });
    }

    if (targetRow === -1) {
      sheet.appendRow([
        nowStr,
        interestUuid || ('OK_' + new Date().getTime()),
        fullName,
        email,
        phone,
        company,
        jobTitle,
        lmsCohort,
        'SENDING'
      ]);
      targetRow = sheet.getLastRow();
    }
  } finally {
    if (hasLock) { try { lock.releaseLock(); } catch (eLock) {} }
  }

  try {
    var safeName = escapeHtml_(fullName);
    var safeUrl = escapeHtml_(activationUrl);
    var interestZaloUrl = 'https://zalo.me/g/7loppdh386fvvj0l6tom';
    var bodyHtml = '' +
      '<div class="greeting">Thân gửi Anh/Chị ' + safeName + ',</div>' +
      '<p class="paragraph">Cảm ơn Anh/Chị đã đăng ký tham gia <strong>Phiên Trực Tuyến: Khởi động với hạnh phúc</strong> (Chặng 1 — Delivering Happiness Movement cùng CultureCode).</p>' +
      '<div class="event-box">' +
        '<span class="event-badge">Chặng 1 • ONLINE – Khởi động với hạnh phúc</span>' +
        '<div class="event-title">Tài khoản LMS cơ bản của Anh/Chị đã sẵn sàng</div>' +
        '<div class="event-detail"><strong>Phạm vi truy cập:</strong> Chặng 1 — Khởi động với hạnh phúc (Hệ thống học tập trực tuyến LMS).</div>' +
        '<div class="event-detail"><strong>Hình thức &amp; Link Zoom:</strong> Thời gian chi tiết và đường dẫn phòng học Zoom sẽ được CultureCode Team gửi tới Anh/Chị trong Nhóm Zalo Quan Tâm &amp; qua email trước khi chương trình diễn ra.</div>' +
      '</div>' +
      '<p class="paragraph">Để sẵn sàng cho phiên trực tuyến sắp tới, mời Anh/Chị nhấp vào nút bên dưới để kích hoạt tài khoản và trải nghiệm trước phần nội dung mở đầu của Chặng 1 (bao gồm định vị <strong>Giá Trị Cốt Lõi Cá Nhân (Me Values)</strong>):</p>' +
      '<p style="text-align:center; margin: 26px 0;">' +
        '<a class="btn" href="' + safeUrl + '" target="_blank" style="background:#d97706; color:#ffffff!important;">KÍCH HOẠT TÀI KHOẢN &amp; VÀO HỌC CHẶNG 1</a>' +
      '</p>' +
      '<div class="box warning">' +
        '<strong>⏱️ Lưu ý quan trọng khi mở liên kết:</strong><br>' +
        '1. Liên kết kích hoạt <strong>chỉ có hiệu lực trong 1 giờ và sử dụng một lần</strong>. Hãy bấm nút màu cam ở trên ngay bây giờ.<br>' +
        '2. Nếu mở email muộn quá 1 giờ và liên kết đã hết hạn, Anh/Chị chỉ cần truy cập <a href="https://culturecode-feedforward.vercel.app/lms" target="_blank" style="color:#b45309; font-weight:700; text-decoration:underline;">https://culturecode-feedforward.vercel.app/lms</a>, bấm <em>"Người mới chưa có tài khoản? Nhận liên kết kích hoạt học thử Chặng 1"</em> để nhận liên kết mới ngay trong 10 giây.' +
      '</div>' +
      '<div class="box" style="background:#eff6ff; border-color:#93c5fd;">' +
        '<strong style="color:#1d4ed8;">📲 Tham gia ngay Nhóm Zalo Quan Tâm (Nhận lịch Zoom &amp; Hỗ trợ kích hoạt):</strong><br>' +
        '<p style="margin:8px 0 12px 0; font-size:13.5px; color:#1e3a8a;">Do email tự động đôi khi bị nhà cung cấp lọc/chặn, mời Anh/Chị tham gia Nhóm Zalo Quan Tâm để nhận lịch học Zoom và được CultureCode Team hỗ trợ vào LMS ngay khi cần.</p>' +
        '<p style="text-align:center; margin:12px 0 8px 0;">' +
          '<a class="btn" href="' + interestZaloUrl + '" target="_blank" style="background:#0068ff; color:#ffffff!important;">💬 Tham gia Nhóm Zalo Quan Tâm →</a>' +
        '</p>' +
        '<div style="font-size:12px; color:#334155; text-align:center; word-break:break-all;">Link nhóm: <a href="' + interestZaloUrl + '" target="_blank" style="color:#1d4ed8;">' + interestZaloUrl + '</a></div>' +
      '</div>';

    var htmlBody = renderEmailShell_(
      'Khởi động với hạnh phúc',
      'Kích hoạt tài khoản LMS Chặng 1 & chuẩn bị cho phiên Online',
      bodyHtml
    );

    MailApp.sendEmail({
      to: toAddress,
      subject: '[Delivering Happiness] Kích hoạt tài khoản LMS — Phiên Online: Khởi động với hạnh phúc',
      htmlBody: htmlBody,
      name: 'CultureCode Team'
    });

    var sheetAfter = ss.getSheetByName('DHM_Online_Kickoff');
    if (sheetAfter && targetRow > 1) {
      sheetAfter.getRange(targetRow, 9).setValue(testMode ? 'SENT_TEST_MODE' : 'SENT');
    }
    writeSystemLog(ss, 'INFO', 'Online kickoff activation email sent', interestUuid || email);
    try {
      sendOnlineKickoffFacultyNotification_(ss, {
        fullName: fullName,
        email: email,
        phone: phone,
        company: company,
        jobTitle: jobTitle,
        lmsCohort: lmsCohort
      }, interestUuid);
    } catch (facErr) {
      writeSystemLog(ss, 'WARN', 'Online kickoff faculty email failed: ' + (facErr.message || facErr), interestUuid || email);
    }
    return jsonOut({ success: true, duplicate: false, email_sent: true });
  } catch (mailErr) {
    var sheetErr = ss.getSheetByName('DHM_Online_Kickoff');
    if (sheetErr && targetRow > 1) {
      sheetErr.getRange(targetRow, 9).setValue('FAILED: ' + String(mailErr.message || mailErr).slice(0, 100));
    }
    writeSystemLog(ss, 'ERROR', 'Online kickoff email failed: ' + (mailErr.message || mailErr), interestUuid || email);
    return jsonOut({ success: false, error: 'GAS_MAIL_FAILED', message: String(mailErr.message || mailErr) });
  }
}

