// ============================================================
//  GOOGLE APPS SCRIPT — ระบบจำหน่ายบุคลากร กองบิน ๒๓
// ============================================================

function doGet(e) {
  e = e || {};
  e.parameter = e.parameter || {};
  const action = e.parameter.action || '';
  let result;

  if      (action === 'ping')          result = { ok: true };   // ใช้ "อุ่นเครื่อง" GAS ตอนเปิดหน้าล็อกอิน
  else if (action === 'getDepts')      result = getDepts();
  else if (action === 'getDeptList')   result = getDeptList();                    // ชื่อแผนกอย่างเดียว (เล็ก เร็ว)
  else if (action === 'getDeptNames')  result = getDeptNames(e.parameter.dept);   // รายชื่อบุคลากรของแผนกเดียว
  else if (action === 'getLeaves')     result = getLeaves(e.parameter);
  else if (action === 'getStatusData') result = getStatusData();
  else if (action === 'getDeleteSetting') result = getDeleteSetting_();
  else if (action === 'getVersion')    result = getDataVersion_();                  // เลขเวอร์ชันข้อมูลการลา — หน้าเว็บถามทุก ~30 วิ เพื่อรู้ว่ามีคนอื่นบันทึก/ลบ
  else result = { error: 'Unknown action: ' + action };

  return ContentService
    .createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  let data;
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ error: 'Invalid JSON body' }))
      .setMimeType(ContentService.MimeType.JSON);
  }

  const action = data.action;
  let result;

  if      (action === 'login')       result = handleLogin(data);
  else if (action === 'saveLeave')   result = withLeavesLock_(function () { return saveLeave(data); });
  else if (action === 'saveLeaves')  result = withLeavesLock_(function () { return saveLeaves(data); });
  else if (action === 'deleteLeave') result = withLeavesLock_(function () { return deleteLeave(data); });
  else if (action === 'undoLeaves')  result = withLeavesLock_(function () { return undoLeaves(data); });
  else if (action === 'updateLeave') result = withLeavesLock_(function () { return updateLeave(data); });
  else if (action === 'setDeleteSetting') result = setDeleteSetting_(data);
  else if (action === 'saveDepts')   result = saveDepts(data.depts);
  else result = { error: 'Unknown action: ' + action };

  return ContentService
    .createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

// =============================================================
//  Login — ตรวจ username / password กับชีต "login"
//
//  ชีต "login" ต้องมีหัวตาราง (แถวที่ 1) 3 คอลัมน์ ลำดับไหนก็ได้:
//      username | password | name
//  - username ไม่สนตัวพิมพ์เล็ก/ใหญ่ ส่วน password ต้องตรงตามตัวอักษร
//  - name คือชื่อที่จะแสดงหลังล็อกอิน
//
//  การเทียบทำฝั่งเซิร์ฟเวอร์ทั้งหมด เบราว์เซอร์ไม่เคยได้รับข้อมูลในชีตนี้
//  กันเดารหัส: ผิดครบ 5 ครั้ง (ต่อ username) จะถูกล็อก 10 นาที
//  บันทึกประวัติการเข้าระบบ (สำเร็จ/ล้มเหลว) ที่ชีต "loginLog" — ไม่บันทึกรหัสผ่าน
// =============================================================
const LOGIN_SHEET     = 'login';
const LOGIN_LOG_SHEET = 'loginLog';
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_SEC  = 600;   // 10 นาที

// ครอบเพื่อวัดเวลาทำงานฝั่งเซิร์ฟเวอร์ (ms) ส่งกลับไปให้หน้าเว็บ log ใน console ไว้ไล่ปัญหาความช้า
function handleLogin(data) {
  const t0 = Date.now();
  const r = handleLoginCore_(data);
  r.ms = Date.now() - t0;
  return r;
}

function handleLoginCore_(data) {
  data = data || {};
  const username = String(data.username || '').trim();
  const password = String(data.password || '').trim();
  if (!username || !password) {
    return { success: false, message: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' };
  }

  const cache   = CacheService.getScriptCache();
  const failKey = 'loginfail_' + md5Hex_(username.toLowerCase());
  const fails   = parseInt(cache.get(failKey) || '0', 10);
  if (fails >= LOGIN_MAX_FAILS) {
    writeLoginLog_(username, '', 'ถูกล็อก (ลองผิดเกินกำหนด)');
    return { success: false, locked: true,
             message: 'ลองผิดหลายครั้งเกินไป กรุณารอ 10 นาทีแล้วลองใหม่' };
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(LOGIN_SHEET);
  if (!sheet) {
    return { success: false, message: 'ไม่พบชีต "' + LOGIN_SHEET + '" ในระบบ กรุณาติดต่อแอดมิน' };
  }

  const values = sheet.getDataRange().getValues();
  const head   = (values[0] || []).map(function (h) { return String(h).trim().toLowerCase(); });
  const iU = head.indexOf('username'), iP = head.indexOf('password'), iN = head.indexOf('name');
  if (iU < 0 || iP < 0 || iN < 0) {
    return { success: false, message: 'ชีต "' + LOGIN_SHEET + '" ต้องมีหัวตาราง username, password, name' };
  }

  const uLower = username.toLowerCase();
  let found = null;
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (String(row[iU]).trim().toLowerCase() !== uLower) continue;
    if (safeEqual_(String(row[iP]).trim(), password)) { found = row; break; }
  }

  if (!found) {
    cache.put(failKey, String(fails + 1), LOGIN_LOCK_SEC);
    writeLoginLog_(username, '', 'ล้มเหลว');
    Utilities.sleep(400);   // หน่วงเล็กน้อย ให้การเดารหัสช้าลง
    return { success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  }

  cache.remove(failKey);
  const name = String(found[iN] || '').trim() || username;
  writeLoginLog_(username, name, 'สำเร็จ');
  return { success: true, name: name, username: username };
}

// เทียบสตริงแบบใช้เวลาเท่ากันไม่ว่าจะผิดตัวไหน
function safeEqual_(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function md5Hex_(str) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, str, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function writeLoginLog_(username, name, result) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let log = ss.getSheetByName(LOGIN_LOG_SHEET);
    if (!log) {
      log = ss.insertSheet(LOGIN_LOG_SHEET);
      log.appendRow(['วันที่', 'เวลา', 'username', 'ชื่อ', 'ผลลัพธ์']);
    }
    const now = new Date(), tz = Session.getScriptTimeZone();
    log.appendRow([
      Utilities.formatDate(now, tz, 'dd/MM/yyyy'),
      Utilities.formatDate(now, tz, 'HH:mm:ss'),
      username, name, result
    ]);
  } catch (err) {
    // เขียน log ไม่ได้ ไม่ควรทำให้ล็อกอินล้ม
  }
}

// =============================================================
//  Departments
//  ── เพิ่ม cache ฝั่งเซิร์ฟเวอร์ (CacheService) ──
//  แผนกแทบไม่เปลี่ยนบ่อย จึงแคชผลลัพธ์ไว้ 30 นาที
//  ทำให้ครั้งถัดๆ ไปไม่ต้องเปิด/อ่านชีตใหม่ทุกครั้ง (เร็วขึ้นมาก)
// =============================================================
const DEPTS_CACHE_KEY = 'depts_v2';
const DEPTS_CACHE_TTL = 1800; // 30 นาที (ล้างทันทีเมื่อ saveDepts หรือแก้ชีต Departments ด้วยมือ)

const DEPTLIST_CACHE_KEY = 'deptlist_v1';

// รายชื่อแผนกอย่างเดียว — เล็กมาก (ไม่มีรายชื่อบุคคล) ใช้เติม dropdown ให้ขึ้นทันที
function getDeptList() {
  const cache = CacheService.getScriptCache();
  try { const hit = cache.get(DEPTLIST_CACHE_KEY); if (hit) return JSON.parse(hit); } catch (err) {}

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Departments');
  if (!sheet) return Object.keys(getDepts());   // getDepts() สร้างชีตเปล่าให้

  const out = [], seen = {};
  const last = sheet.getLastRow();
  if (last >= 2) {
    sheet.getRange(2, 1, last - 1, 2).getValues().forEach(function (row) {
      const dept = row[0] == null ? '' : String(row[0]).trim();
      const emps = row[1] == null ? '' : String(row[1]).trim();
      if (!dept && !emps) return;
      const key = dept || 'ไม่ระบุ';
      if (!seen[key]) { seen[key] = true; out.push(key); }
    });
  }
  try { cache.put(DEPTLIST_CACHE_KEY, JSON.stringify(out), DEPTS_CACHE_TTL); } catch (err) {}
  return out;
}

// รายชื่อบุคลากรของแผนกเดียว (ใช้ cache เดียวกับ getDepts)
function getDeptNames(dept) {
  const all = getDepts();
  return all[String(dept || '').trim()] || [];
}

function getDepts() {
  const cache = CacheService.getScriptCache();
  const hit = readChunked_(cache, DEPTS_CACHE_KEY);
  if (hit) {
    const out = {};
    hit.forEach(function (pair) { out[pair[0]] = pair[1]; });
    return out;
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName('Departments');

  if (!sheet) {
    sheet = ss.insertSheet('Departments');
    sheet.getRange('A1:B1').setValues([['Department', 'Employees']]);
    sheet.setColumnWidth(1, 120);
    sheet.setColumnWidth(2, 300);
  }

  const data   = sheet.getDataRange().getValues();
  const result = {};

  for (let i = 1; i < data.length; i++) {
    const dept     = data[i][0] == null ? '' : String(data[i][0]).trim();
    const empsCell = data[i][1] == null ? '' : String(data[i][1]).trim();
    if (!dept && !empsCell) continue;
    const key = dept || 'ไม่ระบุ';
    if (!result[key]) result[key] = [];
    if (empsCell) {
      const parts = empsCell.split(/[,\n;\/]+/).map(s => s.trim()).filter(Boolean);
      result[key] = result[key].concat(parts);
    }
  }

  // สร้าง Collator ครั้งเดียวแล้วใช้ซ้ำ — localeCompare(…, 'th') ในลูป sort สร้างตัวเทียบใหม่ทุกคู่ ช้ามากเมื่อรายชื่อเยอะ
  let cmp = function (a, b) { return a < b ? -1 : a > b ? 1 : 0; };
  try { cmp = new Intl.Collator('th').compare; } catch (err) {}

  Object.keys(result).forEach(k => {
    result[k] = [...new Set(result[k])];
    result[k].sort(cmp);
  });

  writeChunked_(cache, DEPTS_CACHE_KEY,
    Object.keys(result).map(function (k) { return [k, result[k]]; }),
    DEPTS_CACHE_TTL);

  return result;
}

function saveDepts(depts) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName('Departments');
  if (!sheet) sheet = ss.insertSheet('Departments');
  sheet.clearContents();
  sheet.getRange('A1:B1').setValues([['Department', 'Employees']]);
  let row = 2;
  for (const [dept, emps] of Object.entries(depts)) {
    sheet.getRange(row, 1).setValue(dept);
    sheet.getRange(row, 2).setValue(Array.isArray(emps) ? emps.join(',') : String(emps));
    row++;
  }
  // แผนกเปลี่ยนแล้ว → ล้าง cache ทันที ไม่งั้นจะเห็นข้อมูลเก่าไปอีก 30 นาที
  invalidateDeptsCache_();
  return { success: true, message: 'บันทึกแผนกแล้ว' };
}

// =============================================================
//  Helper: normalize date → "YYYY-MM-DD"
//  รองรับทุก format ที่พบจริงใน Sheets:
//  1) YYYYMMDD number เช่น 20260514  → "2026-05-14"
//  2) Date object                     → formatDate yyyy-MM-dd
//  3) Sheets Serial number (< 100000) → แปลงจาก epoch
//  4) String "yyyy-MM-dd"             → คืนตรง
//  5) String "yyyy-M-d"               → เติม leading zero
//  6) String "dd/MM/yyyy"             → สลับ
// =============================================================
function normDate(val) {
  if (val === null || val === undefined || val === '') return '';

  // Date Object
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val)) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }

  // ตัวเลข
  if (typeof val === 'number') {
    var n = Math.round(val);

    // YYYYMMDD เช่น 20260514 (ตัวเลข 8 หลัก ปี > 9999*365)
    if (n >= 19000101 && n <= 21001231) {
      var ys = String(n).slice(0, 4);
      var ms = String(n).slice(4, 6);
      var ds = String(n).slice(6, 8);
      return ys + '-' + ms + '-' + ds;
    }

    // Sheets Serial Number (ตัวเลขน้อยกว่า 19000101)
    var jsDate = new Date(Math.round((n - 25569) * 86400000));
    return Utilities.formatDate(jsDate, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }

  var s = String(val).trim();
  if (!s) return '';

  // YYYYMMDD string เช่น "20260514"
  if (/^\d{8}$/.test(s)) {
    return s.slice(0,4) + '-' + s.slice(4,6) + '-' + s.slice(6,8);
  }

  // yyyy-MM-dd (leading zero ครบ)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  // yyyy-M-d (ไม่มี leading zero)
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
    const p = s.split('-');
    return p[0] + '-' + p[1].padStart(2,'0') + '-' + p[2].padStart(2,'0');
  }

  // dd/MM/yyyy หรือ d/M/yyyy
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
    const p = s.split('/');
    return p[2] + '-' + p[1].padStart(2,'0') + '-' + p[0].padStart(2,'0');
  }

  return s;
}

// =============================================================
//  Leaves (การจำหน่าย)
//  Sheet "Leaves": A=Name B=Department C=LeaveType D=DateFrom E=DateTo F=Remark G=CreatedAt H=CreatedBy(username ผู้คีย์)
//  Sheet "LeavesLog": ประวัติการลบ (ใครลบ/ลบรายการอะไร/ตอนไหน)
// =============================================================
function ensureLeavesSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName('Leaves');
  if (!sheet) {
    sheet = ss.insertSheet('Leaves');
    sheet.getRange('A1:H1').setValues([['Name','Department','LeaveType','DateFrom','DateTo','Remark','CreatedAt','CreatedBy']]);
    sheet.setFrozenRows(1);
    sheet.setColumnWidths(1, 8, 130);
    const hdr = sheet.getRange('A1:H1');
    hdr.setBackground('#1a1a2e');
    hdr.setFontColor('#ffffff');
    hdr.setFontWeight('bold');
  } else if (!String(sheet.getRange('H1').getValue() || '').trim()) {
    // ชีตเดิมที่สร้างไว้ก่อนมีคอลัมน์ CreatedBy → เติมหัวคอลัมน์ H ให้ (แถวเก่าปล่อยว่าง = ไม่ทราบ)
    const h = sheet.getRange('H1');
    h.setValue('CreatedBy');
    h.setBackground('#1a1a2e');
    h.setFontColor('#ffffff');
    h.setFontWeight('bold');
    sheet.setColumnWidth(8, 130);
  }
  return sheet;
}

// ── ประวัติการลบ: เขียนลงชีต "LeavesLog" (สร้างอัตโนมัติ) — เขียนไม่ได้ไม่ทำให้การลบล้ม ──
const LEAVES_LOG_SHEET = 'LeavesLog';
function writeLeaveDeleteLog_(deletedBy, row, tz) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let log = ss.getSheetByName(LEAVES_LOG_SHEET);
    if (!log) {
      log = ss.insertSheet(LEAVES_LOG_SHEET);
      log.appendRow(['วันที่', 'เวลา', 'ผู้ลบ', 'ชื่อ', 'แผนก', 'ประเภท', 'วันที่ไป', 'วันที่กลับ', 'หมายเหตุ', 'บันทึกเมื่อ', 'ผู้บันทึก']);
      log.setFrozenRows(1);
    }
    const now = new Date();
    log.appendRow([
      Utilities.formatDate(now, tz, 'dd/MM/yyyy'),
      Utilities.formatDate(now, tz, 'HH:mm:ss'),
      deletedBy || '',
      String(row[0] || ''), String(row[1] || ''), String(row[2] || ''),
      normDate(row[3]), normDate(row[4]),
      String(row[5] || ''),
      (row[6] instanceof Date) ? Utilities.formatDate(row[6], tz, 'dd/MM/yyyy HH:mm:ss') : String(row[6] || ''),
      String(row[7] || '')
    ]);
  } catch (err) {}
}

// ── กติกาเช็คซ้ำแบบรู้ช่วงเวลา (ต้องตรงกับ findConflicts ในหน้า leave-form.html) ──
// ประเภทที่มีช่วงเวลา เก็บเป็น "ประเภท|08.00 - 16.00" วันเดียวกันบันทึกได้ถ้าเป็นประเภทเดียวกันและ "เวลา" ไม่ทับกัน
// นอกนั้น (คนละประเภท / ประเภทที่ไม่มีเวลา / รายการเดิมไม่มีเวลา) ถือว่าซ้ำเมื่อวันที่ทับกัน
const TIME_SLOT_TYPES_ = ['รับเสด็จ', 'ล่วงเวลาเฉพาะ รพ.', 'นอกเวลาเฉพาะ รพ.'];

function leaveBase_(t) { t = String(t || ''); const i = t.indexOf('|'); return (i > -1 ? t.slice(0, i) : t).trim(); }
function leaveSlot_(t) { t = String(t || ''); const i = t.indexOf('|'); return i > -1 ? t.slice(i + 1).trim() : ''; }
function slotMinutes_(slot) {
  const m = String(slot).split('-');
  if (m.length !== 2) return null;
  function toMin(x) { const q = x.trim().split('.'); return (+q[0]) * 60 + (+q[1] || 0); }
  const a = toMin(m[0]), b = toMin(m[1]);
  return (isNaN(a) || isNaN(b)) ? null : [a, b];
}
function slotsOverlap_(s1, s2) {
  const a = slotMinutes_(s1), b = slotMinutes_(s2);
  if (!a || !b) return true;               // อ่านเวลาไม่ออก → ถือว่าทับ (ปลอดภัยไว้ก่อน)
  return a[0] < b[1] && a[1] > b[0];
}
// true = รายการใหม่ (newType) ชนกับรายการเดิม (exType) ซึ่งวันที่ทับกันอยู่แล้ว
function leaveTypesConflict_(newType, exType) {
  const nb = leaveBase_(newType), eb = leaveBase_(exType);
  if (nb !== eb || TIME_SLOT_TYPES_.indexOf(nb) < 0) return true;
  const ns = leaveSlot_(newType), es = leaveSlot_(exType);
  if (!ns || !es) return true;             // ฝั่งใดไม่มีเวลา → ถือว่าซ้ำทั้งวัน
  return slotsOverlap_(ns, es);
}

// ── รายละเอียด (เก็บในคอลัมน์ F = Remark) ──
// ประเภทเหล่านี้ "ต้อง" มีรายละเอียด (ตรวจซ้ำที่ฝั่งเซิร์ฟเวอร์ ไม่ให้ข้ามได้ด้วยการยิงคำขอตรง)
// ประเภทอื่น (เวร / รับเสด็จ / ล่วงเวลาเฉพาะ รพ. / นอกเวลาเฉพาะ รพ.) กรอกหรือไม่กรอกก็ได้
const DETAIL_REQUIRED_TYPES_ = ['ลา', 'ศึกษา', 'ราชการ', 'ล่วงเวลา', 'อื่นๆ'];
function detailMissing_(leaveType, remark) {
  return DETAIL_REQUIRED_TYPES_.indexOf(leaveBase_(leaveType)) > -1 && !String(remark || '').trim();
}
const DETAIL_MISSING_MSG_ = 'กรุณากรอกรายละเอียด (บังคับสำหรับประเภท ลา / ศึกษา / ราชการ / ล่วงเวลา / อื่นๆ)';

// =============================================================
//  สิทธิ์การลบ
//  - tor (ไม่สนตัวพิมพ์เล็ก/ใหญ่) ลบได้เสมอ และเป็นคนเดียวที่เปิด/ปิดสวิตช์ได้
//  - สวิตช์เปิด = ทุกคนลบได้ · สวิตช์ปิด = ลบได้เฉพาะ tor
//  - ค่าเริ่มต้นเมื่อยังไม่เคยตั้งค่า = ปิด (เฉพาะ tor)
//  สถานะเก็บใน Script Properties คีย์ "deleteEnabled" ('1' = เปิด)
// =============================================================
const DELETE_ADMIN_USER_ = 'tor';
function isDeleteAdmin_(username) {
  return String(username || '').trim().toLowerCase() === DELETE_ADMIN_USER_;
}
function isDeleteEnabled_() {
  return PropertiesService.getScriptProperties().getProperty('deleteEnabled') === '1';
}
function getDeleteSetting_() {
  return { success: true, enabled: isDeleteEnabled_() };
}
function setDeleteSetting_(data) {
  data = data || {};
  if (!isDeleteAdmin_(data.username)) {
    return { success: false, message: 'เฉพาะผู้ดูแล (tor) เท่านั้นที่เปิด/ปิดระบบลบได้' };
  }
  const on = (data.enabled === true || data.enabled === '1' || data.enabled === 1);
  PropertiesService.getScriptProperties().setProperty('deleteEnabled', on ? '1' : '0');
  return { success: true, enabled: on };
}

// =============================================================
//  เลขเวอร์ชันข้อมูลการลา: เปลี่ยนทุกครั้งที่ชีต Leaves ถูกแก้ (บันทึก/ลบ/ยกเลิก/แก้ชีตด้วยมือ)
//  หน้าเว็บถาม getVersion ทุก ~30 วินาที ถ้าเลขเปลี่ยนจากที่จำไว้ → ดึงข้อมูลใหม่
//  (เบามาก: อ่านค่าเดียว ไม่แตะชีต)
// =============================================================
const DATA_VERSION_KEY_ = 'dataVersion';
function bumpDataVersion_() {
  try { PropertiesService.getScriptProperties().setProperty(DATA_VERSION_KEY_, Date.now() + '-' + Math.floor(Math.random() * 1e6)); } catch (e) {}
}
function getDataVersion_() {
  let v = '0';
  try { v = PropertiesService.getScriptProperties().getProperty(DATA_VERSION_KEY_) || '0'; } catch (e) {}
  return { success: true, version: v };
}

// =============================================================
//  ยกเลิกการบันทึกทันที (Undo)
//  - ตอนบันทึกสำเร็จ เซิร์ฟเวอร์ออก "โทเคนยกเลิก" ให้ เก็บใน CacheService 10 นาที
//  - ยกเลิกได้เฉพาะ "คนที่บันทึกรายการนั้นเอง" และต้องมีโทเคน (จึงไม่ผ่านสวิตช์ระบบลบ และไม่เปิดช่องให้ลบรายการเก่า)
//  - โทเคนใช้ได้ครั้งเดียว และการยกเลิกถูกบันทึกลง LeavesLog เหมือนการลบ
// =============================================================
const UNDO_TTL_SEC_ = 600;
function makeUndoToken_(user, items) {
  try {
    const payload = JSON.stringify({ u: String(user || '').trim().toLowerCase(), items: items });
    if (payload.length > 90000) return '';      // เกินขนาด CacheService → ไม่ออกโทเคน (บันทึกยังสำเร็จตามปกติ)
    const t = Utilities.getUuid();
    CacheService.getScriptCache().put('undo_' + t, payload, UNDO_TTL_SEC_);
    return t;
  } catch (e) { return ''; }
}
function undoLeaves(data) {
  data = data || {};
  const user = String(data.user || '').trim().toLowerCase();
  const tokens = Array.isArray(data.tokens) ? data.tokens.slice(0, 300) : [];
  if (!user || !tokens.length) return { success: false, message: 'ข้อมูลไม่ครบ', removed: [] };

  const cache = CacheService.getScriptCache();
  let todo = [];
  tokens.forEach(function (t) {
    const raw = cache.get('undo_' + t);
    if (!raw) return;
    let o; try { o = JSON.parse(raw); } catch (e) { return; }
    if (!o || o.u !== user) return;            // ไม่ใช่เจ้าของรายการ
    todo = todo.concat(o.items || []);
    cache.remove('undo_' + t);                 // ใช้ได้ครั้งเดียว
  });
  if (!todo.length) return { success: false, message: 'ยกเลิกไม่ได้แล้ว (ยกเลิกได้ภายใน 10 นาทีหลังบันทึก และเฉพาะผู้บันทึก)', removed: [] };

  const sheet = ensureLeavesSheet();
  const rows = sheet.getDataRange().getValues();
  const removed = [], del = [];
  todo.forEach(function (it) {
    for (let i = rows.length - 1; i >= 1; i--) {
      if (del.indexOf(i) > -1) continue;
      const r = rows[i];
      if (!r[0]) continue;
      if (String(r[0]).trim() === String(it.name).trim() &&
          String(r[2]).trim() === String(it.leaveType).trim() &&
          normDate(r[3]) === normDate(it.dateFrom) &&
          normDate(r[4]) === normDate(it.dateTo) &&
          String(r[7] || '').trim().toLowerCase() === user) {       // คีย์โดยคนนี้เท่านั้น
        del.push(i); removed.push(it); break;
      }
    }
  });
  const tz = Session.getScriptTimeZone();
  del.sort(function (a, b) { return b - a; });                      // ลบจากล่างขึ้นบน ดัชนีไม่เลื่อน
  del.forEach(function (i) {
    try { writeLeaveDeleteLog_(String(data.user).trim() + ' (ยกเลิกทันที)', sheet.getRange(i + 1, 1, 1, 8).getValues()[0], tz); } catch (e) {}
    sheet.deleteRow(i + 1);
  });
  return { success: removed.length > 0, removed: removed, message: removed.length ? 'ยกเลิกการบันทึกแล้ว' : 'ไม่พบรายการที่จะยกเลิก' };
}

function saveLeave(data) {
  if (!data.name || !data.leaveType || !data.dateFrom || !data.dateTo) {
    return { success: false, message: 'ข้อมูลไม่ครบ' };
  }
  if (detailMissing_(data.leaveType, data.remark)) {
    return { success: false, message: DETAIL_MISSING_MSG_ };
  }

  const newFrom   = normDate(data.dateFrom);
  const newTo     = normDate(data.dateTo);
  const sheet     = ensureLeavesSheet();
  const lastRow   = sheet.getLastRow();
  const rows      = lastRow >= 1 ? sheet.getRange(1, 1, lastRow, 5).getValues() : [];   // อ่านเฉพาะ A:E ที่ใช้เช็คซ้ำ
  const conflicts = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row[0]) continue;
    if (String(row[0]).trim() !== String(data.name).trim()) continue;
    const exFrom = normDate(row[3]);
    const exTo   = normDate(row[4]);
    if (!exFrom || !exTo) continue;
    if (newFrom <= exTo && newTo >= exFrom && leaveTypesConflict_(data.leaveType, row[2])) {
      conflicts.push({ leaveType: String(row[2]), dateFrom: exFrom, dateTo: exTo });
    }
  }

  if (conflicts.length > 0) {
    const TH_M = ['','ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
    function thDate(s) {
      if (!s) return s;
      const p = s.split('-');
      return `${+p[2]} ${TH_M[+p[1]]} ${+p[0]+543}`;
    }
    const detail = conflicts.map(c =>
      `• ${c.leaveType}: ${thDate(c.dateFrom)}${c.dateFrom !== c.dateTo ? ' → ' + thDate(c.dateTo) : ''}`
    ).join('\n');
    return { success: false, duplicate: true, message: `${data.name} มีรายการที่วันที่ซ้ำกันอยู่แล้ว:\n${detail}` };
  }

  const tz = Session.getScriptTimeZone();
  sheet.appendRow([
    data.name,
    data.dept      || '',
    data.leaveType,
    normDate(data.dateFrom),
    normDate(data.dateTo),
    data.remark    || '',
    Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss'),
    String(data.createdBy || '').trim()      // H = username ผู้คีย์
  ]);
  return {
    success: true, message: 'บันทึกการจำหน่ายเรียบร้อย',
    undoToken: makeUndoToken_(data.createdBy, [{ name: data.name, dept: data.dept || '', leaveType: data.leaveType, dateFrom: normDate(data.dateFrom), dateTo: normDate(data.dateTo) }])
  };
}

// บันทึกหลายรายการในคำขอเดียว (ใช้ lock ครั้งเดียว · อ่านชีตครั้งเดียว · เขียนครั้งเดียว)
// data.items = [{name,dept,leaveType,dateFrom,dateTo,remark?,createdBy?}, ...]
// คืน results[] ตามลำดับเดียวกับ items: {ok, duplicate, message}
function saveLeaves(data) {
  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) return { success: false, message: 'ไม่มีรายการ', results: [] };

  const sheet   = ensureLeavesSheet();
  const lastRow = sheet.getLastRow();
  const exist   = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 5).getValues() : [];

  // จัดกลุ่มช่วงที่มีอยู่แล้วตามชื่อ เพื่อเช็คซ้ำเร็วๆ (และเช็คกับรายการที่เพิ่งเพิ่มในชุดเดียวกันด้วย)
  const byName = {};
  exist.forEach(function (row) {
    if (!row[0]) return;
    const f = normDate(row[3]), t = normDate(row[4]);
    if (!f || !t) return;
    const k = String(row[0]).trim();
    (byName[k] = byName[k] || []).push({ type: String(row[2]), from: f, to: t });
  });

  const tz = Session.getScriptTimeZone();
  const stamp = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');
  const results = [];
  const newRows = [];
  const savedItems = [];

  items.forEach(function (it) {
    if (!it || !it.name || !it.leaveType || !it.dateFrom || !it.dateTo) {
      results.push({ ok: false, message: 'ข้อมูลไม่ครบ' });
      return;
    }
    if (detailMissing_(it.leaveType, it.remark)) {
      results.push({ ok: false, message: DETAIL_MISSING_MSG_ });
      return;
    }
    const name = String(it.name).trim();
    const from = normDate(it.dateFrom), to = normDate(it.dateTo);
    const conflicts = (byName[name] || []).filter(function (c) { return from <= c.to && to >= c.from && leaveTypesConflict_(it.leaveType, c.type); });
    if (conflicts.length) {
      results.push({ ok: false, duplicate: true, message: leaveConflictMessage_(it.name, conflicts) });
      return;
    }
    newRows.push([
      it.name, it.dept || '', it.leaveType, from, to, it.remark || '', stamp,
      String(it.createdBy || data.createdBy || '').trim()
    ]);
    (byName[name] = byName[name] || []).push({ type: String(it.leaveType), from: from, to: to });
    savedItems.push({ name: it.name, dept: it.dept || '', leaveType: it.leaveType, dateFrom: from, dateTo: to });
    results.push({ ok: true });
  });

  if (newRows.length) {
    sheet.getRange(lastRow + 1, 1, newRows.length, 8).setValues(newRows);
  }
  return { success: true, saved: newRows.length, results: results, undoToken: savedItems.length ? makeUndoToken_(data.createdBy || (items[0] && items[0].createdBy), savedItems) : '' };
}

function leaveConflictMessage_(name, conflicts) {
  const TH_M = ['','ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
  function thDate(s) { const p = s.split('-'); return +p[2] + ' ' + TH_M[+p[1]] + ' ' + (+p[0] + 543); }
  const detail = conflicts.map(function (c) {
    return '• ' + (c.type || c.leaveType) + ': ' + thDate(c.from || c.dateFrom) +
      ((c.from || c.dateFrom) !== (c.to || c.dateTo) ? ' → ' + thDate(c.to || c.dateTo) : '');
  }).join('\n');
  return name + ' มีรายการที่วันที่ซ้ำกันอยู่แล้ว:\n' + detail;
}

function deleteLeave(data) {
  if (!isDeleteAdmin_(data.deletedBy) && !isDeleteEnabled_()) {
    return { success: false, message: 'ระบบลบถูกปิดอยู่ ลบได้เฉพาะผู้ดูแล (tor)' };
  }
  if (!data.name || !data.dateFrom || !data.dateTo) {
    return { success: false, message: 'ข้อมูลไม่ครบ' };
  }

  const targetFrom = normDate(data.dateFrom);
  const targetTo   = normDate(data.dateTo);
  const sheet      = ensureLeavesSheet();
  const rows       = sheet.getDataRange().getValues();

  for (let i = rows.length - 1; i >= 1; i--) {
    const row = rows[i];
    if (!row[0]) continue;
    if (
      String(row[0]).trim() === String(data.name).trim()      &&
      String(row[2]).trim() === String(data.leaveType).trim() &&
      normDate(row[3])      === targetFrom                    &&
      normDate(row[4])      === targetTo
    ) {
      // เก็บประวัติก่อนลบ (อ่านแถวจริงรวมคอลัมน์ H เพื่อรู้ว่าใครคีย์เดิม)
      const full = sheet.getRange(i + 1, 1, 1, 8).getValues()[0];
      writeLeaveDeleteLog_(String(data.deletedBy || '').trim(), full, Session.getScriptTimeZone());
      sheet.deleteRow(i + 1);
      return { success: true, message: 'ลบรายการเรียบร้อย' };
    }
  }
  return { success: false, message: 'ไม่พบรายการที่ต้องการลบ' };
}

// =============================================================
//  แก้ไขรายการที่บันทึกไว้แล้ว (เมนู 2)
//  - ทุกคนแก้ได้: "รายละเอียด" (คอลัมน์ F) เท่านั้น — ไม่กระทบวันที่/ประเภท จึงไม่ต้องตรวจวันซ้ำ (เร็ว)
//  - เฉพาะ tor: แก้ประเภท / วันที่ไป / วันที่กลับ — ตรวจวันซ้ำกับรายการอื่นของคนเดียวกันก่อนเสมอ
//  - ระบุแถวด้วยข้อมูลเดิมทั้งแถว (ชื่อ+แผนก+ประเภท+วันที่+รายละเอียดเดิม) ถ้ามีคนแก้/ลบไปก่อน → stale ไม่ทับกัน
//  - ทุกการแก้ถูกบันทึกลงชีต "LeavesEditLog" (ใคร/เมื่อไร/จากอะไรเป็นอะไร)
//  data = { user, key:{name,dept,leaveType,dateFrom,dateTo,remark}, changes:{remark?,leaveType?,dateFrom?,dateTo?} }
// =============================================================
const LEAVES_EDIT_LOG_SHEET = 'LeavesEditLog';
const ALL_LEAVE_TYPES_ = ['ลา', 'ศึกษา', 'ราชการ', 'ล่วงเวลา', 'เวร', 'อื่นๆ', 'รับเสด็จ', 'ล่วงเวลาเฉพาะ รพ.', 'นอกเวลาเฉพาะ รพ.'];
function writeLeaveEditLog_(user, name, dept, before, after, tz) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let log = ss.getSheetByName(LEAVES_EDIT_LOG_SHEET);
    if (!log) {
      log = ss.insertSheet(LEAVES_EDIT_LOG_SHEET);
      log.appendRow(['วันที่', 'เวลา', 'ผู้แก้', 'ชื่อ', 'แผนก', 'ประเภทเดิม', 'วันที่ไปเดิม', 'วันที่กลับเดิม', 'รายละเอียดเดิม', 'ประเภทใหม่', 'วันที่ไปใหม่', 'วันที่กลับใหม่', 'รายละเอียดใหม่']);
      log.setFrozenRows(1);
    }
    const now = new Date();
    log.appendRow([Utilities.formatDate(now, tz, 'dd/MM/yyyy'), Utilities.formatDate(now, tz, 'HH:mm:ss'), user, name, dept,
      before.type, before.from, before.to, before.remark, after.type, after.from, after.to, after.remark]);
  } catch (err) {}
}
function updateLeave(data) {
  data = data || {};
  const user = String(data.user || '').trim();
  const key = data.key || {}, ch = data.changes || {};
  if (!user || !key.name || !key.leaveType || !key.dateFrom || !key.dateTo) return { success: false, message: 'ข้อมูลไม่ครบ' };

  const sheet = ensureLeavesSheet();
  const rows = sheet.getDataRange().getValues();
  let idx = -1;
  for (let i = rows.length - 1; i >= 1; i--) {
    const r = rows[i];
    if (!r[0]) continue;
    if (String(r[0]).trim() === String(key.name).trim() &&
        String(r[1] || '').trim() === String(key.dept || '').trim() &&
        String(r[2]).trim() === String(key.leaveType).trim() &&
        normDate(r[3]) === normDate(key.dateFrom) &&
        normDate(r[4]) === normDate(key.dateTo) &&
        String(r[5] || '').trim() === String(key.remark || '').trim()) { idx = i; break; }
  }
  if (idx < 0) return { success: false, stale: true, message: 'ไม่พบรายการนี้ — อาจถูกแก้ไขหรือลบไปแล้ว กรุณารีเฟรชแล้วลองใหม่' };

  const r = rows[idx];
  const before = { type: String(r[2]).trim(), from: normDate(r[3]), to: normDate(r[4]), remark: String(r[5] || '').trim() };
  const after = {
    type:   ch.leaveType !== undefined ? String(ch.leaveType).trim() : before.type,
    from:   ch.dateFrom  !== undefined ? normDate(ch.dateFrom)       : before.from,
    to:     ch.dateTo    !== undefined ? normDate(ch.dateTo)         : before.to,
    remark: ch.remark    !== undefined ? String(ch.remark).replace(/\s+/g, ' ').trim() : before.remark
  };
  const structural = after.type !== before.type || after.from !== before.from || after.to !== before.to;
  if (structural && !isDeleteAdmin_(user)) return { success: false, message: 'แก้ประเภท/วันที่ได้เฉพาะผู้ดูแล (tor) — ผู้ใช้ทั่วไปแก้ได้เฉพาะรายละเอียด' };
  if (!structural && after.remark === before.remark) return { success: true, unchanged: true, message: 'ไม่มีการเปลี่ยนแปลง' };

  if (structural) {
    if (!after.from || !after.to) return { success: false, message: 'วันที่ไม่ถูกต้อง' };
    if (after.from > after.to) return { success: false, message: 'วันที่กลับต้องไม่ก่อนวันที่ไป' };
    if (ALL_LEAVE_TYPES_.indexOf(leaveBase_(after.type)) < 0) return { success: false, message: 'ประเภทไม่ถูกต้อง' };
    if (TIME_SLOT_TYPES_.indexOf(leaveBase_(after.type)) > -1 && !leaveSlot_(after.type)) return { success: false, message: 'ประเภทนี้ต้องระบุช่วงเวลา' };
  }
  if (detailMissing_(after.type, after.remark)) return { success: false, message: DETAIL_MISSING_MSG_ };

  if (structural) {               // เฉพาะ tor ที่แก้วัน/ประเภท: ตรวจซ้ำกับรายการอื่นของคนเดียวกัน (ไม่นับแถวตัวเอง)
    const conflicts = [];
    for (let i = 1; i < rows.length; i++) {
      if (i === idx) continue;
      const row = rows[i];
      if (!row[0] || String(row[0]).trim() !== String(key.name).trim()) continue;
      const exFrom = normDate(row[3]), exTo = normDate(row[4]);
      if (!exFrom || !exTo) continue;
      if (after.from <= exTo && after.to >= exFrom && leaveTypesConflict_(after.type, row[2])) conflicts.push({ t: String(row[2]), f: exFrom, e: exTo });
    }
    if (conflicts.length) {
      const TH_M = ['','ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
      const th = function (x) { const p = x.split('-'); return +p[2] + ' ' + TH_M[+p[1]] + ' ' + (+p[0] + 543); };
      return { success: false, duplicate: true, message: String(key.name) + ' มีรายการที่วันที่ซ้ำกันอยู่แล้ว:\n' + conflicts.map(function (c) { return '• ' + c.t + ': ' + th(c.f) + (c.f !== c.e ? ' → ' + th(c.e) : ''); }).join('\n') };
    }
  }

  const rowNo = idx + 1;
  if (after.type !== before.type)     sheet.getRange(rowNo, 3).setValue(after.type);
  if (after.from !== before.from)     sheet.getRange(rowNo, 4).setValue(after.from);
  if (after.to !== before.to)         sheet.getRange(rowNo, 5).setValue(after.to);
  if (after.remark !== before.remark) sheet.getRange(rowNo, 6).setValue(after.remark);
  writeLeaveEditLog_(user, String(key.name).trim(), String(key.dept || '').trim(), before, after, Session.getScriptTimeZone());
  return {
    success: true, message: 'แก้ไขเรียบร้อย',
    item: { name: String(key.name).trim(), dept: String(key.dept || '').trim(), leaveType: after.type, dateFrom: after.from, dateTo: after.to, remark: after.remark }
  };
}

// =============================================================
//  getLeaves — กรองฝั่งเซิร์ฟเวอร์ + cache (CacheService)
//
//  พารามิเตอร์ (ทั้งหมดไม่บังคับ — ถ้าไม่ส่งอะไรเลยจะได้ทุกแถวเหมือนเดิม
//  หน้าอื่นๆ ที่เรียก ?action=getLeaves เฉยๆ จึงไม่กระทบ):
//    dept    = ชื่อแผนก ('ALL' หรือว่าง = ทุกแผนก)
//    year    = ปี ค.ศ. 4 หลัก (ว่าง = ทุกปี)
//    month   = '01'..'12' (ว่าง = ทุกเดือน)
//    compact = '1' → ส่งเป็นอาร์เรย์ [name,dept,leaveType,dateFrom,dateTo,remark]
//              (เล็กกว่าออบเจกต์ และตัด createdAt ทิ้ง · remark = รายละเอียด)
//    nocache = '1' → ข้าม cache แล้วอ่านชีตใหม่ (ใช้กับปุ่มรีเฟรช)
//
//  Cache: เก็บทั้งชีตแบบย่อไว้ใน CacheService แบ่งเป็นก้อน ก้อนละ ≤ ~30,000 ตัวอักษร
//  (ขีดจำกัดต่อ key = 100KB และภาษาไทย 1 ตัว = 3 ไบต์) แบ่งตาม "แถว" ไม่ตัดกลางสตริง
//  ล้าง cache ทุกครั้งที่ saveLeave/deleteLeave และเมื่อแก้ชีต Leaves ด้วยมือ (onEdit)
// =============================================================
const LEAVES_CACHE_KEY   = 'leaves_v2';
const LEAVES_CACHE_TTL   = 900;    // 15 นาที — กันกรณีแก้ชีตด้วยวิธีที่ onEdit จับไม่ได้
const LEAVES_CHUNK_CHARS = 30000;

function getLeaves(p) {
  p = p || {};
  if (String(p.nocache) === '1') invalidateLeavesCache_();

  let rows = getLeavesRows_();

  const dept  = String(p.dept  || '').trim();
  const year  = String(p.year  || '').trim();
  let   month = String(p.month || '').trim();
  if (month) month = ('0' + month).slice(-2);
  const filterDept = dept && dept !== 'ALL';

  if (filterDept || year || month) {
    rows = rows.filter(function (r) {
      if (filterDept && r[1] !== dept) return false;
      return leaveOverlaps_(r[3], r[4], year, month);
    });
  }

  if (String(p.compact) === '1') {
    return rows.map(function (r) { return [r[0], r[1], r[2], r[3], r[4], r[5]]; });   // [5] = รายละเอียด (remark)
  }
  return rows.map(function (r) {
    return { name: r[0], dept: r[1], leaveType: r[2], dateFrom: r[3], dateTo: r[4], remark: r[5], createdAt: r[6] };
  });
}

// รายการ [from,to] ซ้อนทับกับ (ปี/เดือน) ที่เลือกหรือไม่ — logic เดียวกับ applyFilters ฝั่งหน้าเว็บ
function leaveOverlaps_(from, to, year, month) {
  if (!year && !month) return true;
  if (!from) return false;
  to = to || from;

  if (year) {
    let rs, re;
    if (month) {
      const last = new Date(+year, +month, 0).getDate();
      rs = year + '-' + month + '-01';
      re = year + '-' + month + '-' + ('0' + last).slice(-2);
    } else {
      rs = year + '-01-01';
      re = year + '-12-31';
    }
    return !(from > re || to < rs);
  }

  // เลือกเดือนอย่างเดียว (ทุกปี): ตรวจทุกปีที่รายการครอบคลุม
  const y1 = +from.slice(0, 4), y2 = +to.slice(0, 4);
  if (y2 - y1 >= 2) return true; // ครอบคลุมเกิน 1 ปี → ต้องคาบเกี่ยวทุกเดือนแน่นอน
  for (let y = y1; y <= y2; y++) {
    const last = new Date(y, +month, 0).getDate();
    const rs = y + '-' + month + '-01';
    const re = y + '-' + month + '-' + ('0' + last).slice(-2);
    if (!(from > re || to < rs)) return true;
  }
  return false;
}

// อ่านชีตจริง → แถวแบบย่อ [name,dept,leaveType,dateFrom,dateTo,remark,createdAt]
function readLeavesRows_() {
  const sheet = ensureLeavesSheet();
  const last  = sheet.getLastRow();
  if (last <= 1) return [];

  const data = sheet.getRange(2, 1, last - 1, 7).getValues(); // เฉพาะ 7 คอลัมน์ ไม่ใช้ getDataRange
  const tz   = Session.getScriptTimeZone();
  const rows = [];

  for (let i = 0; i < data.length; i++) {
    const row = data[i];
    if (!row[0]) continue;
    const createdAt = (row[6] instanceof Date)
      ? Utilities.formatDate(row[6], tz, 'dd/MM/yyyy HH:mm:ss')
      : String(row[6] || '');
    rows.push([
      String(row[0] || ''),
      String(row[1] || ''),
      String(row[2] || ''),
      normDate(row[3]),
      normDate(row[4]),
      String(row[5] || ''),
      createdAt
    ]);
  }
  return rows;
}

function getLeavesRows_() {
  const cache = CacheService.getScriptCache();
  const hit = readLeavesCache_(cache);
  if (hit) return hit;

  // cache miss → อ่านชีตภายใต้ lock เพื่อไม่ให้เขียน cache ทับข้อมูลที่เพิ่งถูกแก้
  const lock = LockService.getScriptLock();
  let locked = false;
  try { lock.waitLock(10000); locked = true; } catch (err) {}

  try {
    if (locked) {
      const again = readLeavesCache_(cache);   // คนอื่นอาจเติม cache ระหว่างรอ lock
      if (again) return again;
    }
    const rows = readLeavesRows_();
    if (locked) writeLeavesCache_(cache, rows);
    return rows;
  } finally {
    if (locked) lock.releaseLock();
  }
}

function readLeavesCache_(cache)        { return readChunked_(cache, LEAVES_CACHE_KEY); }
function writeLeavesCache_(cache, rows) { writeChunked_(cache, LEAVES_CACHE_KEY, rows, LEAVES_CACHE_TTL); }

// ── cache แบบแบ่งก้อนใช้ร่วมกัน (leaves / depts) ──
// rows = อาร์เรย์ของ "แถว" แต่ละก้อนเก็บหลายแถว ก้อนละ ≤ LEAVES_CHUNK_CHARS ตัวอักษร
// (CacheService จำกัด 100KB ต่อ key และภาษาไทย 1 ตัว = 3 ไบต์ — ถ้าเก็บก้อนเดียวใหญ่เกิน put() จะ throw
//  แล้วโค้ดเดิมกลืน error ทิ้ง ผลคือ "ไม่มี cache เลย" ทุกครั้งต้องอ่านชีตใหม่)
function readChunked_(cache, key) {
  try {
    const meta = cache.get(key + '_n');
    if (!meta) return null;
    const n = parseInt(meta, 10);
    const keys = [];
    for (let i = 0; i < n; i++) keys.push(key + '_' + i);
    const got = cache.getAll(keys);
    let rows = [];
    for (let i = 0; i < n; i++) {
      const part = got[keys[i]];
      if (part == null) return null;           // ก้อนใดก้อนหนึ่งหาย/หมดอายุ → ถือว่า miss
      rows = rows.concat(JSON.parse(part));
    }
    return rows;
  } catch (err) {
    return null;
  }
}

function writeChunked_(cache, key, rows, ttl) {
  try {
    const chunks = [];
    let cur = [], size = 2;
    rows.forEach(function (r) {
      const s = JSON.stringify(r).length + 1;
      if (cur.length && size + s > LEAVES_CHUNK_CHARS) { chunks.push(cur); cur = []; size = 2; }
      cur.push(r);
      size += s;
    });
    if (cur.length || !chunks.length) chunks.push(cur);

    const obj = {};
    chunks.forEach(function (c, i) { obj[key + '_' + i] = JSON.stringify(c); });
    obj[key + '_n'] = String(chunks.length);
    cache.putAll(obj, ttl);
  } catch (err) {
    // เขียน cache ไม่สำเร็จ ไม่เป็นไร รอบหน้าอ่านชีตตามปกติ
  }
}

// ลบแค่ key "_n" ก็พอ — ไม่มี _n = miss ก้อนที่เหลือจะหมดอายุเอง
// ล้าง cache อย่างเดียว (ใช้กับ nocache=1 ที่แค่ "อ่านใหม่" ไม่ได้แก้ข้อมูล — ห้ามเลื่อนเลขเวอร์ชัน
// ไม่งั้นทุกเครื่องจะเห็นว่า "ข้อมูลเปลี่ยน" แล้วต่างดึงแบบข้าม cache กันวนไม่จบ จน Apps Script หมดเวลา)
function invalidateLeavesCache_() {
  try { CacheService.getScriptCache().remove(LEAVES_CACHE_KEY + '_n'); } catch (err) {}
}
// ข้อมูลในชีตเปลี่ยนจริง (บันทึก/ลบ/แก้/ยกเลิก/แก้ชีตด้วยมือ) → ล้าง cache + เลื่อนเลขเวอร์ชันให้เครื่องอื่นรู้
function leavesChanged_() {
  invalidateLeavesCache_();
  bumpDataVersion_();
}

// ครอบ save/delete: ล็อกกันชนกับการเติม cache แล้วล้าง cache หลังเขียนชีตเสร็จ
function withLeavesLock_(fn) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);   // รอคิวได้นานขึ้น (เดิม 15 วินาที) — หน้าเว็บจะลองใหม่อัตโนมัติเองถ้ายังไม่ได้คิว
  } catch (err) {
    return { success: false, busy: true, message: 'ระบบกำลังประมวลผลคำขออื่นอยู่ กรุณาลองใหม่อีกครั้ง' };
  }
  try {
    const result = fn();
    invalidateLeavesCache_();                               // ล้าง cache เสมอ (ถูกไว้ก่อน)
    // เลื่อนเลขเวอร์ชันเฉพาะเมื่อมีการเปลี่ยนจริง — คำขอที่ถูกปฏิเสธ (ซ้ำ/ข้อมูลไม่ครบ/ไม่มีการเปลี่ยนแปลง) ไม่ปลุกเครื่องอื่น
    if (result && result.success && !result.unchanged && (result.saved === undefined || result.saved > 0)) bumpDataVersion_();
    return result;
  } finally {
    lock.releaseLock();
  }
}

// แก้ชีต Leaves ด้วยมือ → ล้าง cache ทันที (simple trigger, ไม่ต้องตั้งค่าอะไรเพิ่ม)
function onEdit(e) {
  try {
    const name = e && e.range ? e.range.getSheet().getName() : '';
    if (name === 'Leaves')           leavesChanged_();
    else if (name === 'Departments') invalidateDeptsCache_();
  } catch (err) {}
}

function invalidateDeptsCache_() {
  try { CacheService.getScriptCache().removeAll([DEPTS_CACHE_KEY + '_n', DEPTLIST_CACHE_KEY]); } catch (err) {}
}

function getStatusData() {
  const leaves = getLeaves();
  return { success: true, totalLeaves: leaves.length, leaves: leaves };
}
